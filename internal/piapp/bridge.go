package piapp

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/hypernewbie/phi/internal/attachments"
	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"github.com/hypernewbie/phi/pkg/pty"
	"github.com/hypernewbie/phi/pkg/system"
	"github.com/hypernewbie/phi/pkg/ws"
	wspb "github.com/hypernewbie/phi/pkg/ws/pb"
	"github.com/hypernewbie/phi/pkg/ws/wireproto"
	"google.golang.org/protobuf/proto"
)

// Child environment keys for Pi bridge provisioning. The extension reads
// them at session start and deletes them so agent-spawned tools cannot
// inherit credentials. Keep in sync with bonus/pi-phi and PROTOCOL.md.
const (
	piBridgeEnvTarget         = "PHI_PI_BRIDGE_ENDPOINT"
	piBridgeEnvPane           = "PHI_PI_BRIDGE_PANE_ID"
	piBridgeEnvProcess        = "PHI_PI_BRIDGE_PROCESS_ID"
	piBridgeEnvToken          = "PHI_PI_BRIDGE_TOKEN"
	piBridgeEnvAttachmentRoot = "PHI_PI_ATTACHMENT_ROOT"
)

// piBridgeArtifactName is the stable runtime filename under the phi data
// dir for manual Pi installs. Injected launches use the content-addressed
// sibling from piBridgeArtifactPath: --extension has no socket-length
// bound, and the data dir is never reaped by OS temp cleaners the way
// $TMPDIR is (macOS dirhelper, systemd-tmpfiles). Pi loads the
// self-contained CJS bundle without a loader shim.
const piBridgeArtifactName = "pi-phi-extension.cjs"

// piBridgeArtifactPath returns the durable, content-addressed path for
// the injected runtime bundle. Content addressing keeps concurrent phi
// builds on their own extension bytes without clobbering each other.
func piBridgeArtifactPath(data []byte) string {
	sum := sha256.Sum256(data)
	return filepath.Join(system.PhiDataDir(), piBridgeStableDir,
		fmt.Sprintf("pi-phi-extension-%x.cjs", sum[:8]))
}

// Bridge states published to the browser. "managed" means provisioned
// with credentials and extension args; "unavailable" means provisioning
// was attempted but failed (reason is nonsecret); "plain" means no
// provisioning was attempted for this pane.
const (
	piBridgeManaged     = "managed"
	piBridgeUnavailable = "unavailable"
	piBridgePlain       = "plain"
)

// Bridge owns the Pi↔Phi local-IPC server for this Phi process. It
// provisions per-pane leases before spawn, injects credentials and the
// materialized runtime path, revokes on every exit path, and publishes
// nonsecret bridge state plus settlement notifications to browsers.
var errNoRuntime = errors.New("pi-phi: extension runtime unavailable")

// API serves the Pi bridge endpoints. It owns the optional bridge plus the
// attachment store and pane registry those routes need, so a nil bridge
// degrades to a clear unavailable answer instead of a dead handler.
type API struct {
	bridge      func() *Bridge
	attachments func() *attachments.AttachmentStore
	pty         func() *pty.Manager
}

// NewAPI returns the Pi endpoint owner. Each provider may return nil; the
// handlers then answer unavailable without touching process state.
func NewAPI(bridge func() *Bridge, attachmentStore func() *attachments.AttachmentStore, panes func() *pty.Manager) *API {
	return &API{bridge: bridge, attachments: attachmentStore, pty: panes}
}

func (a *API) bridgeOrNil() *Bridge {
	if a == nil || a.bridge == nil {
		return nil
	}
	return a.bridge()
}

func (a *API) attachmentStore() *attachments.AttachmentStore {
	if a == nil || a.attachments == nil {
		return nil
	}
	return a.attachments()
}

func (a *API) paneManager() *pty.Manager {
	if a == nil || a.pty == nil {
		return nil
	}
	return a.pty()
}

type Bridge struct {
	server       *pibridge.Server
	endpoint     *pibridge.Endpoint
	listener     net.Listener
	listenerAddr *net.TCPAddr
	hub          *ws.Hub
	artifact     string
	reason       string
	runtime      func() ([]byte, error)
	version      string
	attachments  *attachments.AttachmentStore
	// Syncboard handles local sync writes; nil keeps remote-only behavior.
	Syncboard http.Handler
	// LoadConfig reads the live config for sync routing; nil refuses sync.
	LoadConfig func() (config.Config, error)
	// bindSession records a session ID the Pi runtime reported for a live
	// pane. nil leaves the pane's stored identity untouched.
	bindSession func(*pty.PTYInstance, string)

	mu     sync.Mutex
	panes  map[string]*bridgePane
	closed bool
}

type bridgePane struct {
	processID              string
	managed                bool
	reason                 string
	inst                   *pty.PTYInstance
	sessionID              string // identity last reported by the runtime
	pubRev                 uint64 // latest applied publication; 0 means unseeded
	gen                    uint64
	hasGen                 bool
	lastRun                uint64
	hasRun                 bool
	lastOutcome            string
	lastRunning            *bool
	lastModel              string
	lastThinkingLevel      string
	lastServiceTier        string
	lastServiceTierApplies *bool
	lastCaps               []string
	// lastUsage and lastReadiness are the retained telemetry
	// copies from the latest accepted snapshot, nil when it
	// carried none. Unknown usage is distinct from zero and
	// from an absent capability.
	lastUsage     *pibridge.ContextUsage
	lastReadiness *pibridge.Readiness
	// lastReload is the retained reload-readiness copy, nil when
	// the latest accepted snapshot carried none.
	lastReload *pibridge.ReloadReadiness
	// lastConnected tracks current stream availability: set on every
	// snapshot, cleared on peer-down. Nil until the first snapshot.
	// History recall uses it; bell behavior does not.
	lastConnected *bool
}

// startPiBridge creates the endpoint, materializes the runtime, and
// serves the bridge. A listener failure returns nil so Pi startup
// proceeds without integration. A runtime failure keeps the server but
// marks every provisioning unavailable.
// StartBridge serves the local IPC endpoint and returns the bridge owner. A
// nil result means integration is disabled; launches then run unmanaged.
// runtime returns the bundled extension bytes and version stamps the stable
// copy written for manual installs.
func StartBridge(hub *ws.Hub, runtime func() ([]byte, error), version string, store *attachments.AttachmentStore) *Bridge {
	endpoint, err := pibridge.NewEndpoint()
	if err != nil {
		log.Printf("[pi-bridge] endpoint unavailable, integration disabled: %v", err)
		return nil
	}
	listener, err := endpoint.Listen()
	if err != nil {
		endpoint.Cleanup()
		log.Printf("[pi-bridge] listen failed, integration disabled: %v", err)
		return nil
	}
	b := &Bridge{
		runtime:     runtime,
		version:     version,
		attachments: store,
		server:      pibridge.NewServer(),
		endpoint:    endpoint,
		listener:    listener,
		hub:         hub,
		panes:       map[string]*bridgePane{},
	}
	if err := b.materialize(); err != nil {
		b.reason = "runtime unavailable"
		log.Printf("[pi-bridge] %v, launches proceed unmanaged: %v", b.reason, err)
	}
	// The stable copy serves manual installs; its failure never
	// affects injection, so it only logs.
	if err := b.materializeStable(); err != nil {
		log.Printf("[pi-bridge] stable copy unavailable: %v", err)
	}
	b.server.SetOnSettled(b.onSettled)
	b.server.SetOnState(b.onStateUpdate)
	b.server.SetOnFastModeDowngraded(b.onFastModeDowngraded)
	b.server.SetOnPeerDown(b.onPeerDown)
	b.server.SetSyncboardHandler(b.handleSyncboard)
	// Push delivery is opt-in per server; a runtime that never advertises
	// pi.syncboard.push.v1 simply never receives one.
	b.server.EnableSyncboardPush(true)
	hub.SetBridgeAttach(b.encodeAttach)
	hub.SetTerminalRefresh(b.DispatchTerminalRefresh, b.terminalRefreshHint)
	hub.SetOnPaneExit(func(inst *pty.PTYInstance, _ int) { b.handlePaneExit(inst) })
	go func() {
		_ = b.server.GRPCServer().Serve(listener)
	}()
	log.Printf("[pi-bridge] serving local IPC")
	return b
}

// materialize writes the embedded runtime to its durable,
// content-addressed path under the phi data dir for Pi --extension
// loading. Content is public bundle code; the file is created 0600. An
// existing file with the right size is already the exact bundle (the
// name is its hash), so rewrites only happen when missing or partial.
func (b *Bridge) materialize() error {
	if b.runtime == nil {
		return errNoRuntime
	}
	data, err := b.runtime()
	if err != nil {
		return err
	}
	path := piBridgeArtifactPath(data)
	if info, err := os.Stat(path); err == nil && info.Size() == int64(len(data)) {
		b.artifact = path
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("pi-phi: artifact dir: %w", err)
	}
	if err := system.WriteFileAtomic(path, data, 0o600); err != nil {
		return err
	}
	b.artifact = path
	return nil
}

// piBridgeStableDir is the phi-owned directory holding the stable
// bridge bundle copy for manual Pi installs. Unlike the endpoint
// copy, this path survives restarts, so a settings file-path entry
// keeps working across upgrades.
const piBridgeStableDir = "pi-bridge"

// compareStamp orders two "<version> <hash>" stamps by their leading
// "X.Y.Z" version. The hash suffix marks the content, not the order.
// A stamp without three leading numbers sorts below every well-formed
// one, so a corrupt installed stamp always loses to the bundled one.
func compareStamp(a, b string) int {
	av, aok := stampVersion(a)
	bv, bok := stampVersion(b)
	switch {
	case !aok && !bok:
		return 0
	case !aok:
		return -1
	case !bok:
		return 1
	}
	for i := range av {
		if av[i] != bv[i] {
			if av[i] < bv[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

// stampVersion reads the leading "X.Y.Z" of a stamp.
func stampVersion(stamp string) ([3]int, bool) {
	var v [3]int
	if _, err := fmt.Sscanf(strings.TrimSpace(stamp), "%d.%d.%d", &v[0], &v[1], &v[2]); err != nil {
		return v, false
	}
	return v, true
}

// materializeStablePiBridge keeps the stable bundle copy current:
// it rewrites the directory only when the embedded stamp is newer
// than the installed one, or when the stamps differ at the same
// version (new content, same version number). An up-to-date copy
// costs one small file read per phi start.
func (b *Bridge) materializeStable() error {
	if testing.Testing() {
		// Tests cover this through MaterializeStableAt with a temp home.
		// The real home must stay untouched under `go test`.
		return nil
	}
	return MaterializeStableAt(b.runtime, b.version)
}

// MaterializeStableAt writes the stable bundle copy when the given stamp is
// newer than the installed one.
func MaterializeStableAt(runtime func() ([]byte, error), version string) error {
	if _, ok := stampVersion(version); !ok {
		return fmt.Errorf("pi-phi: bundled version %q unparsable", version)
	}
	dir := filepath.Join(system.PhiDataDir(), piBridgeStableDir)
	if raw, err := os.ReadFile(filepath.Join(dir, "VERSION")); err == nil {
		installed := strings.TrimSpace(string(raw))
		// The stamp carries the version and the content hash, so a
		// matching stamp means a matching bundle. A newer installed
		// version still wins and is left alone.
		if compareStamp(version, installed) < 0 {
			return nil
		}
		if installed == version {
			return nil
		}
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("pi-phi: read stable version: %w", err)
	}
	data, err := runtime()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("pi-phi: stable dir: %w", err)
	}
	if err := system.WriteFileAtomic(filepath.Join(dir, piBridgeArtifactName), data, 0o600); err != nil {
		return err
	}
	// VERSION lands last: a crash between the two files leaves the
	// old version gating a rewrite on the next start, never a new
	// version atop old bytes.
	return system.WriteFileAtomic(filepath.Join(dir, "VERSION"), []byte(version+"\n"), 0o600)
}

// Stop revokes every pane, stops the server, and releases owned paths.
func (b *Bridge) Stop() {
	if b == nil {
		return
	}
	b.mu.Lock()
	panes := make([]*bridgePane, 0, len(b.panes))
	for _, p := range b.panes {
		panes = append(panes, p)
	}
	b.panes = map[string]*bridgePane{}
	b.closed = true
	b.mu.Unlock()
	for _, p := range panes {
		b.server.Revoke(p.processID)
	}
	b.server.Stop()
	_ = b.listener.Close()
	b.endpoint.Cleanup()
}

// Provision registers a pending lease for a pane before spawn. It
// returns child env overrides and extension args. When inject is
// false (manual install), the lease and credentials are still
// provisioned but no --extension args are returned. When managed is
// false the caller launches normally without bridge injection, and
// the pane is recorded unavailable with a nonsecret reason.
func (b *Bridge) Provision(paneID string, inject bool) (env map[string]string, args []string, managed bool) {
	if b == nil {
		return nil, nil, false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		// Shutdown raced provisioning: launch unmanaged without
		// recording, so no lease leaks past the cleared map.
		return nil, nil, false
	}
	fail := func(reason string) (map[string]string, []string, bool) {
		b.panes[paneID] = &bridgePane{reason: reason}
		return nil, nil, false
	}
	if _, dup := b.panes[paneID]; dup {
		// Never clobber the live record: the first lease stays
		// authoritative and keeps its revoke path. The duplicate
		// launches unmanaged. Pane IDs are unique per spawn, so a
		// duplicate indicates a caller bug; log it loudly.
		log.Printf("[pi-bridge] duplicate provision for pane %q, launching unmanaged", paneID)
		return nil, nil, false
	}
	if b.artifact == "" {
		return fail(b.reason)
	}
	if inject {
		// Defense in depth for a bundle deleted mid-run (OS temp
		// cleanup, manual rm): re-materialize before handing the path
		// to Pi rather than passing a nonexistent --extension file.
		if _, err := os.Stat(b.artifact); err != nil {
			if merr := b.materialize(); merr != nil {
				return fail("runtime unavailable")
			}
		}
	}
	processID, token, err := b.server.RegisterPending(paneID)
	if err != nil {
		return fail("lease unavailable")
	}
	p := &bridgePane{processID: processID, managed: true}
	// Seed the retained view from the lease's empty baseline: the
	// floor sits above every publication of a prior pane-ID record,
	// so delayed callbacks from a dead lease can never apply.
	if rev, ok := b.server.PublicationRevision(processID); ok {
		p.pubRev = rev
	}
	b.panes[paneID] = p
	env = map[string]string{
		piBridgeEnvTarget:  b.endpoint.Target,
		piBridgeEnvPane:    paneID,
		piBridgeEnvProcess: processID,
		piBridgeEnvToken:   token,
	}
	if b.attachments != nil {
		if root, err := b.attachments.ProcessRoot(processID); err == nil {
			env[piBridgeEnvAttachmentRoot] = root
		}
	}
	if inject {
		args = []string{"--extension", b.artifact}
	}
	return env, args, true
}

// SetListenerAddr publishes a defensive copy of the primary HTTP listener
// address for the per-call Syncboard default. Before publication, an unset
// coordinator is unavailable rather than guessed.
func (b *Bridge) SetListenerAddr(addr net.Addr) {
	if b == nil {
		return
	}
	tcp, ok := addr.(*net.TCPAddr)
	if !ok {
		return
	}
	copy := *tcp
	copy.IP = append(net.IP(nil), tcp.IP...)
	b.mu.Lock()
	if !b.closed {
		b.listenerAddr = &copy
	}
	b.mu.Unlock()
}

// SetSessionBinder registers the sink for session IDs the runtime reports on
// Hello. A nil bridge or nil fn leaves the launched identity untouched.
func (b *Bridge) SetSessionBinder(fn func(*pty.PTYInstance, string)) {
	if b == nil {
		return
	}
	b.mu.Lock()
	b.bindSession = fn
	b.mu.Unlock()
}

// Complete binds the spawned instance and marks a provisioned lease live
// after successful spawn. Unknown panes are ignored. The first instance
// wins: a duplicate provision for a live pane never clobbers the owner.
func (b *Bridge) Complete(inst *pty.PTYInstance) {
	if b == nil || inst == nil {
		return
	}
	b.mu.Lock()
	p, ok := b.panes[inst.ID]
	if !ok {
		b.mu.Unlock()
		return
	}
	var bind func(*pty.PTYInstance, string)
	var bindID string
	if p.inst == nil {
		p.inst = inst
		// The runtime can state its identity before the spawn path
		// registers the instance; onState defers to this side, so the
		// first registration adopts an already reported identity.
		bind = b.bindSession
		bindID = p.sessionID
	}
	processID, managed := p.processID, p.managed
	b.mu.Unlock()
	if bindID != "" && bind != nil {
		bind(inst, bindID)
	}
	if !managed {
		return
	}
	b.server.Complete(processID)
}

// AttachmentPaneView returns one coherent nonsecret bridge state for a
// managed pane. The process record is rechecked after the lease snapshot so
// a replaced pane cannot supply a mixed context.
func (b *Bridge) AttachmentPaneView(paneID string) (string, pibridge.StateView, bool) {
	if b == nil {
		return "", pibridge.StateView{}, false
	}
	b.mu.Lock()
	pane, ok := b.panes[paneID]
	if !ok || !pane.managed {
		b.mu.Unlock()
		return "", pibridge.StateView{}, false
	}
	processID := pane.processID
	b.mu.Unlock()
	view, ok := b.server.PaneState(processID)
	if !ok {
		return "", pibridge.StateView{}, false
	}
	b.mu.Lock()
	current, stillCurrent := b.panes[paneID]
	stillCurrent = stillCurrent && current == pane && current.managed && current.processID == processID
	b.mu.Unlock()
	if !stillCurrent {
		return "", pibridge.StateView{}, false
	}
	return processID, view, true
}

// RequestPaneAttachmentPrompt rechecks the process owner before forwarding
// one prepared user message to the current bridge lease.
func (b *Bridge) RequestPaneAttachmentPrompt(ctx context.Context, paneID, processID string, generation uint64, sessionID, leafID string, model *pibridgepb.ModelSnapshot, text string, refs []pibridge.AttachmentRef, imageRequired bool) (pibridge.AttachmentPromptResult, error) {
	if b == nil {
		return pibridge.AttachmentPromptResult{}, &pibridge.AttachmentPromptRefusal{Reason: "unavailable"}
	}
	b.mu.Lock()
	pane, ok := b.panes[paneID]
	same := ok && pane.managed && pane.processID == processID
	b.mu.Unlock()
	if !same {
		return pibridge.AttachmentPromptResult{}, &pibridge.AttachmentPromptRefusal{Reason: "stale"}
	}
	return b.server.RequestAttachmentPrompt(ctx, processID, generation, sessionID, leafID, model, text, refs, imageRequired)
}

// RequestPaneHistory resolves a pane to its bridge process and reads
// the live Pi editor history. Unknown, unmanaged, and peerless panes
// fail; every error means "fall back to pre-bridge behavior". The
// caller owns the deadline: history is best-effort and must never
// hold an HTTP handler past its budget.
func (b *Bridge) RequestPaneHistory(ctx context.Context, paneID string) (pibridge.HistoryResult, error) {
	if b == nil {
		return pibridge.HistoryResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.HistoryResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestHistory(ctx, processID)
}

// RequestPaneTranscriptSearch resolves the current pane owner, then treats
// any echoed process ID as an origin fence rather than a routing choice.
func (b *Bridge) RequestPaneTranscriptSearch(ctx context.Context, paneID, expectedProcessID string, generation uint64, req pibridge.TranscriptSearchRequest) (pibridge.TranscriptSearchResult, error) {
	if b == nil {
		return pibridge.TranscriptSearchResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	processID, managed := "", false
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.TranscriptSearchResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	if expectedProcessID != "" && processID != expectedProcessID {
		return pibridge.TranscriptSearchResult{}, fmt.Errorf("pi-bridge: transcript search process stale")
	}
	res, err := b.server.RequestTranscriptSearch(ctx, processID, generation, req)
	if err != nil {
		return pibridge.TranscriptSearchResult{}, err
	}
	b.mu.Lock()
	current, ok := b.panes[paneID]
	sameProcess := ok && current.managed && current.processID == processID
	b.mu.Unlock()
	if !sameProcess || res.ProcessID != processID || res.Generation != generation {
		return pibridge.TranscriptSearchResult{}, fmt.Errorf("pi-bridge: transcript search pane replaced")
	}
	return res, nil
}

// RequestPaneModels resolves a pane to its bridge process and reads
// the live Pi selectable-model list. Unknown, unmanaged, and
// peerless panes fail; the picker displays the error. The caller
// owns the deadline: the list is best-effort and must never
// hold an HTTP handler past its budget.
func (b *Bridge) RequestPaneModels(ctx context.Context, paneID string) (pibridge.ModelsResult, error) {
	if b == nil {
		return pibridge.ModelsResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.ModelsResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestModels(ctx, processID)
}

// RequestPaneSkills resolves a pane to its bridge process and reads the
// live Pi skill list. Unknown, unmanaged, and peerless panes fail; the
// caller owns the deadline like history and models reads.
func (b *Bridge) RequestPaneSkills(ctx context.Context, paneID string) (pibridge.SkillsResult, error) {
	if b == nil {
		return pibridge.SkillsResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.SkillsResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestSkills(ctx, processID)
}

// RequestPaneCommands resolves a pane to its bridge process and reads
// the live host command catalog. Failure semantics mirror
// RequestPaneSkills: the caller owns the deadline, and only a pane
// whose peer negotiated pi.commands.v1 can answer.
func (b *Bridge) RequestPaneCommands(ctx context.Context, paneID string) (pibridge.CommandsResult, error) {
	if b == nil {
		return pibridge.CommandsResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.CommandsResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestCommands(ctx, processID)
}

// RequestPaneInvokeSkill requires the origin captured by the list that
// produced the row: it never resolves a replacement process or
// generation on the caller's behalf. A stale origin is refused before
// any dispatch, so the caller learns the skill never left Phi.
func (b *Bridge) RequestPaneInvokeSkill(ctx context.Context, paneID, originProcessID string, generation uint64, name string) (pibridge.InvokeSkillResult, error) {
	if b == nil {
		return pibridge.InvokeSkillResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.InvokeSkillResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	if processID != originProcessID {
		return pibridge.InvokeSkillResult{}, pibridge.ErrSkillOriginStale
	}
	return b.server.RequestInvokeSkill(ctx, originProcessID, generation, name)
}

// RequestPaneThinkingLevels reads supported levels and rejects a result if
// the pane was rebound to a different process while the request was in flight.
func (b *Bridge) RequestPaneThinkingLevels(ctx context.Context, paneID string) (pibridge.ThinkingLevelsResult, error) {
	if b == nil {
		return pibridge.ThinkingLevelsResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	processID, managed := "", false
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.ThinkingLevelsResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	res, err := b.server.RequestThinkingLevels(ctx, processID)
	if err != nil {
		return pibridge.ThinkingLevelsResult{}, err
	}
	b.mu.Lock()
	current, ok := b.panes[paneID]
	sameProcess := ok && current.managed && current.processID == processID && res.ProcessID == processID
	b.mu.Unlock()
	if !sameProcess {
		return pibridge.ThinkingLevelsResult{}, fmt.Errorf("pi-bridge: pane process replaced")
	}
	return res, nil
}

// RequestPaneSetThinking requires the origin captured by a successful list;
// it never resolves a replacement process or generation on the caller's behalf.
func (b *Bridge) RequestPaneSetThinking(ctx context.Context, paneID, processID string, generation uint64, level, provider, model string) (pibridge.SetThinkingResult, error) {
	if b == nil {
		return pibridge.SetThinkingResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	sameProcess := ok && p.managed && p.processID == processID
	b.mu.Unlock()
	if !sameProcess {
		return pibridge.SetThinkingResult{}, fmt.Errorf("pi-bridge: pane process changed")
	}
	return b.server.RequestSetThinking(ctx, processID, generation, level, provider, model)
}

// RequestPaneSetFastMode toggles psi's session-local OpenAI Fast mode on the
// pane's live process and generation. Unlike model or thinking changes, it has
// no model identity check or idle-boundary requirement.
func (b *Bridge) RequestPaneSetFastMode(ctx context.Context, paneID, processID string, generation uint64, on bool) (pibridge.SetFastModeResult, error) {
	if b == nil {
		return pibridge.SetFastModeResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	sameProcess := ok && p.managed && p.processID == processID
	b.mu.Unlock()
	if !sameProcess {
		return pibridge.SetFastModeResult{}, fmt.Errorf("pi-bridge: pane process changed")
	}
	return b.server.RequestSetFastMode(ctx, processID, generation, on)
}

// RequestPaneSetModel resolves a pane to its bridge process and asks
// the live Pi session to switch models. Unknown, unmanaged, and
// peerless panes fail; the caller owns the deadline like history
// and models reads.
func (b *Bridge) RequestPaneSetModel(ctx context.Context, paneID, provider, model string) (pibridge.SetModelResult, error) {
	if b == nil {
		return pibridge.SetModelResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.SetModelResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestSetModel(ctx, processID, provider, model)
}

// RequestPaneReload resolves a pane to its bridge process and asks
// the live Pi session to run its fixed native /reload command. The
// browser's process stamp must match the pane's current process;
// anything else is stale. Unknown, unmanaged, and peerless panes
// fail; every error means the host was never invoked or the outcome
// is unknown, never a silent fallback. The caller owns the deadline:
// the wait must not exceed 30 seconds.
func (b *Bridge) RequestPaneReload(ctx context.Context, paneID, processID string, generation, pubRev, runID, contextRev uint64) (pibridge.ReloadResult, error) {
	if b == nil {
		return pibridge.ReloadResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var current string
	var managed bool
	if ok {
		current, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.ReloadResult{}, &pibridge.ReloadRefusal{Reason: "stale"}
	}
	if current != processID {
		return pibridge.ReloadResult{}, &pibridge.ReloadRefusal{Reason: "stale"}
	}
	return b.server.RequestReload(ctx, processID, generation, pubRev, runID, contextRev)
}

// RequestPaneCompact resolves a pane to its bridge process and asks
// the live Pi session to run one native compaction. Unknown,
// unmanaged, and peerless panes fail; every error means the host was
// never invoked or the outcome is unknown, never a silent fallback.
// The caller owns the deadline: the wait must not exceed 120 seconds.
func (b *Bridge) RequestPaneCompact(ctx context.Context, paneID string, generation, pubRev uint64, instructions string) (pibridge.CompactResult, error) {
	if b == nil {
		return pibridge.CompactResult{}, fmt.Errorf("pi-bridge: disabled")
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var processID string
	var managed bool
	if ok {
		processID, managed = p.processID, p.managed
	}
	b.mu.Unlock()
	if !ok || !managed {
		return pibridge.CompactResult{}, fmt.Errorf("pi-bridge: pane not managed")
	}
	return b.server.RequestCompact(ctx, processID, generation, pubRev, instructions)
}

// terminalRefreshHint reports whether a pane's current Pi can repaint its own
// screen. It is advisory only: dispatch rechecks the PTY owner, the process,
// and the negotiated capability before anything is sent.
func (b *Bridge) terminalRefreshHint(paneID string) bool {
	st := b.PaneSnapshot(paneID)
	if st.State != piBridgeManaged {
		return false
	}
	if st.Connected != nil && !*st.Connected {
		return false
	}
	return slices.Contains(st.Capabilities, pibridge.CapabilityTerminalRefresh)
}

// DispatchTerminalRefresh asks the pane's current Pi for one in-place repaint.
// The requesting socket must still be the pane's PTY owner; a replaced owner,
// an unmanaged pane, or a missing capability is unavailable. DISPATCHED comes
// only from a host receipt, so a failed or silent host never looks like a
// repaint. Nothing is retried and nothing is written to the PTY.
func (b *Bridge) DispatchTerminalRefresh(ctx context.Context, paneID string, inst *pty.PTYInstance) (wspb.TerminalRefreshOutcome, string) {
	if b == nil || inst == nil {
		return wspb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_NOT_SENT, "unavailable"
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	managed := ok && p.managed && p.inst == inst
	processID := ""
	if ok {
		processID = p.processID
	}
	b.mu.Unlock()
	if !managed {
		return wspb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_NOT_SENT, "unavailable"
	}
	res := b.server.RequestTerminalRefresh(ctx, processID)
	switch res.Outcome {
	case pibridgepb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_DISPATCHED:
		return wspb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_DISPATCHED, ""
	case pibridgepb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_NOT_SENT:
		return wspb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_NOT_SENT, res.Reason
	default:
		return wspb.TerminalRefreshOutcome_TERMINAL_REFRESH_OUTCOME_UNKNOWN, "error"
	}
}

// RevokePane revokes a pane's lease and drops its record. Unknown panes
// and nil bridges are ignored. Idempotent.
func (b *Bridge) RevokePane(paneID string) {
	if b == nil {
		return
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	if ok {
		delete(b.panes, paneID)
	}
	b.mu.Unlock()
	if ok && p.managed {
		b.server.Revoke(p.processID)
	}
}

// handlePaneExit revokes a pane only when the exiting instance is the
// registered owner. A delayed old PTY exit after a restore retry reuses the
// same pane ID with a new instance pointer; that stale exit must not revoke
// the replacement lease.
func (b *Bridge) handlePaneExit(inst *pty.PTYInstance) {
	if b == nil || inst == nil {
		return
	}
	b.mu.Lock()
	p, ok := b.panes[inst.ID]
	if ok {
		if p.inst != inst {
			ok = false
		} else {
			delete(b.panes, inst.ID)
		}
	}
	b.mu.Unlock()
	if ok && p.managed {
		b.server.Revoke(p.processID)
	}
}

// BridgePaneState is the nonsecret per-pane bridge view for HTTP and
// attach snapshots. RunID and generation are decimal for JSON safety.
type BridgePaneState struct {
	State              string   `json:"state"`
	Reason             string   `json:"reason,omitempty"`
	Running            *bool    `json:"running,omitempty"`
	TelemetryRevision  string   `json:"telemetry_revision,omitempty"`
	Generation         string   `json:"generation,omitempty"`
	LastRun            string   `json:"last_run,omitempty"`
	LastOutcome        string   `json:"last_outcome,omitempty"`
	Model              string   `json:"model,omitempty"`
	ThinkingLevel      string   `json:"thinking_level"`
	ServiceTier        string   `json:"service_tier,omitempty"`
	ServiceTierApplies *bool    `json:"service_tier_applies,omitempty"`
	Capabilities       []string `json:"capabilities,omitempty"`
	Connected          *bool    `json:"connected,omitempty"`
	// Context telemetry, omitted when unknown. Explicit zero is a
	// present zero, never unknown. Same names as the WS frame.
	ContextTokens  *float64 `json:"context_tokens,omitempty"`
	ContextWindow  *float64 `json:"context_window,omitempty"`
	ContextPercent *float64 `json:"context_percent,omitempty"`
	// Compaction readiness, present as a group iff the snapshot
	// carried a sample. Same names as the WS frame.
	CompactIdle    *bool `json:"compact_idle,omitempty"`
	CompactQueued  *bool `json:"compact_queued,omitempty"`
	CompactActive  *bool `json:"compact_active,omitempty"`
	CompactPending *bool `json:"compact_pending,omitempty"`
	// Process identity and reload readiness. The process nonce is
	// nonsecret; counters are exact decimal strings with explicit
	// zero. Same names as the WS frame.
	ProcessID            string `json:"process_id,omitempty"`
	RunID                string `json:"run_id,omitempty"`
	ContextRevision      string `json:"context_revision,omitempty"`
	ReloadIdle           *bool  `json:"reload_idle,omitempty"`
	ReloadQueued         *bool  `json:"reload_queued,omitempty"`
	ReloadActive         *bool  `json:"reload_active,omitempty"`
	ReloadCompactPending *bool  `json:"reload_compact_pending,omitempty"`
	ReloadPending        *bool  `json:"reload_pending,omitempty"`
	ReloadHighWater      string `json:"reload_high_water,omitempty"`
}

// PaneSnapshot reports the bridge view for one pane. Unknown panes and
// nil bridges report plain. Model, thinking level, running, and capabilities
// come from one retained copy under b.mu, delivered by the ordered state
// callback, so HTTP can never mix them with a stale retained
// revision; only connection availability reads the live peer.
func (b *Bridge) PaneSnapshot(paneID string) BridgePaneState {
	if b == nil {
		return BridgePaneState{State: piBridgePlain}
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var view bridgeStateView
	var managed bool
	var reason, processID string
	if ok {
		managed, reason, processID = p.managed, p.reason, p.processID
		if managed {
			view = p.snapshot()
		}
	}
	b.mu.Unlock()
	if !ok {
		return BridgePaneState{State: piBridgePlain}
	}
	if !managed {
		return BridgePaneState{State: piBridgeUnavailable, Reason: reason}
	}
	st := BridgePaneState{State: piBridgeManaged, ProcessID: processID}
	if view.hasGen {
		st.Generation = strconv.FormatUint(view.gen, 10)
	}
	if view.hasRun {
		st.LastRun = strconv.FormatUint(view.lastRun, 10)
		st.LastOutcome = view.lastOutcome
	}
	// Availability is live, not ordered telemetry: it reads the
	// current peer. Model/running/thinking/caps stay retained.
	if srvView, ok := b.server.PaneState(processID); ok {
		connected := srvView.HasPeer
		st.Connected = &connected
	}
	if view.pubRev != 0 {
		st.TelemetryRevision = strconv.FormatUint(view.pubRev, 10)
	}
	if view.running != nil {
		running := *view.running
		st.Running = &running
	}
	if view.model != "" {
		st.Model = view.model
	}
	st.ThinkingLevel = view.thinkingLevel
	if view.serviceTier != "" {
		st.ServiceTier = view.serviceTier
	}
	if view.serviceTierApplies != nil {
		applies := *view.serviceTierApplies
		st.ServiceTierApplies = &applies
	}
	st.Capabilities = append(st.Capabilities, view.caps...)
	if u := view.usage; u != nil {
		if u.HasTokens {
			t := u.Tokens
			st.ContextTokens = &t
		}
		if u.HasWindow {
			w := u.Window
			st.ContextWindow = &w
		}
		if u.HasPercent {
			p := u.Percent
			st.ContextPercent = &p
		}
	}
	if r := view.readiness; r != nil {
		idle, queued, active, pending := r.Idle, r.HasPendingMessages, r.CompactionActive, r.BridgePending
		st.CompactIdle, st.CompactQueued, st.CompactActive, st.CompactPending = &idle, &queued, &active, &pending
	}
	if r := view.reload; r != nil {
		if r.HasRunID {
			st.RunID = strconv.FormatUint(r.RunID, 10)
		}
		if r.HasContextRevision {
			st.ContextRevision = strconv.FormatUint(r.ContextRevision, 10)
		}
		idle, queued, active, compactPending, pending := r.Idle, r.HasPendingMessages, r.CompactionActive, r.CompactPending, r.ReloadPending
		st.ReloadIdle, st.ReloadQueued, st.ReloadActive, st.ReloadCompactPending, st.ReloadPending = &idle, &queued, &active, &compactPending, &pending
		if r.HasHighWater {
			st.ReloadHighWater = strconv.FormatUint(r.HighWater, 10)
		}
	}
	return st
}

// onState pushes a fresh bridge view after each accepted snapshot so
// browsers track running state, model, thinking level, and capabilities without
// polling. Stale callbacks for revoked panes, older generations, or
// older-or-equal publication revisions are dropped. A newer
// generation clears the obsolete retained settlement and the stale
// model/usage of the old process. A callback without state advances
// the revision floor but keeps model/thinking unknown. The session
// identity is the one exception to arguments-only: it is read from the
// lease, which is owned by the Server, because the runtime states it
// on Hello and a pane launched without a forced --session-id adopts it
// here.
func (b *Bridge) onState(paneID, processID string, generation, pubRev uint64, running, hasState bool, model, thinkingLevel string, caps []string, usage *pibridge.ContextUsage, readiness *pibridge.Readiness, reload *pibridge.ReloadReadiness) {
	b.onStateUpdate(paneID, processID, generation, pubRev, running, hasState, model, thinkingLevel, caps, usage, readiness, reload, nil)
}

func (b *Bridge) onStateUpdate(paneID, processID string, generation, pubRev uint64, running, hasState bool, model, thinkingLevel string, caps []string, usage *pibridge.ContextUsage, readiness *pibridge.Readiness, reload *pibridge.ReloadReadiness, fastMode *pibridge.FastModeState) {
	// The runtime states its own session identity on Hello, so a pane launched
	// without a forced --session-id learns it here. Read outside b.mu: the
	// lease lock is a separate domain.
	sessionID := ""
	if state, ok := b.server.PaneState(processID); ok {
		sessionID = state.SessionID
	}
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var view bridgeStateView
	var bindInst *pty.PTYInstance
	var bindID string
	bind := b.bindSession
	if ok && p.managed && p.processID == processID {
		if p.hasGen && generation < p.gen {
			ok = false
		} else if pubRev <= p.pubRev {
			// Delayed duplicate or reordered delivery: the
			// retained view already reflects this publication
			// or a newer one.
			ok = false
		} else {
			if !p.hasGen || generation > p.gen {
				p.gen, p.hasGen = generation, true
				p.hasRun = false
				p.lastRun = 0
				p.lastOutcome = ""
				p.lastRunning = nil
				p.lastModel = ""
				p.lastThinkingLevel = ""
				p.lastServiceTier = ""
				p.lastServiceTierApplies = nil
				p.lastCaps = nil
				// A new generation clears old context and
				// request-specific results with the old state.
				p.lastUsage = nil
				p.lastReadiness = nil
				p.lastReload = nil
			}
			p.pubRev = pubRev
			// Capabilities are negotiated by Hello, not by the
			// snapshot: a stateless republish still carries the
			// current connection's set.
			p.lastCaps = append(p.lastCaps[:0], caps...)
			if hasState {
				r := running
				p.lastRunning = &r
				p.lastModel = model
				p.lastThinkingLevel = thinkingLevel
				if fastMode != nil {
					p.lastServiceTier = fastMode.ServiceTier
					p.lastServiceTierApplies = copyBoolPtr(fastMode.Applies)
				} else {
					p.lastServiceTier = ""
					p.lastServiceTierApplies = nil
				}
				// The accepted snapshot is authoritative: absent
				// telemetry clears to unknown, never inherits.
				p.lastUsage = copyUsage(usage)
				p.lastReadiness = copyReadiness(readiness)
				p.lastReload = copyReloadReadiness(reload)
			}
			connected := true
			p.lastConnected = &connected
			// A reported identity that differs from the stored one is
			// bound after the lock: the pane's saved identity is what a
			// restore resumes. Before the spawn path registers the
			// instance the identity is only recorded — Complete adopts
			// it on registration — so the bind happens exactly once.
			if sessionID != "" && sessionID != p.sessionID {
				p.sessionID = sessionID
				if p.inst != nil {
					bindInst, bindID = p.inst, sessionID
				}
			}
			view = p.snapshot()
		}
	} else {
		ok = false
	}
	b.mu.Unlock()
	if bindInst != nil && bind != nil {
		bind(bindInst, bindID)
	}
	if !ok {
		return
	}
	if frame, err := wireproto.EncodeBridgeStateFrame(encodeBridgeState(paneID, view)); err == nil {
		b.hub.BroadcastBridgeFrame(paneID, frame)
	}
}

// onPeerDown publishes current unavailability after a disconnect so
// history recall falls back without a round trip. Generation-fenced
// like onState: a delayed down for a replaced stream never clears a
// newer live view. Bell behavior is untouched.
func (b *Bridge) onPeerDown(paneID, processID string, generation uint64) {
	b.mu.Lock()
	p, ok := b.panes[paneID]
	var view bridgeStateView
	if ok && p.managed && p.processID == processID {
		if p.hasGen && generation < p.gen {
			ok = false
		} else {
			connected := false
			p.lastConnected = &connected
			view = p.snapshot()
		}
	} else {
		ok = false
	}
	b.mu.Unlock()
	if !ok {
		return
	}
	if frame, err := wireproto.EncodeBridgeStateFrame(encodeBridgeState(paneID, view)); err == nil {
		b.hub.BroadcastBridgeFrame(paneID, frame)
	}
}

// copyUsage retains one telemetry sample by value. Nil stays nil:
// unknown usage is never invented.
func copyUsage(u *pibridge.ContextUsage) *pibridge.ContextUsage {
	if u == nil {
		return nil
	}
	c := *u
	return &c
}

// copyReadiness retains one readiness sample by value. Nil stays
// nil: absent readiness is never invented.
func copyReadiness(r *pibridge.Readiness) *pibridge.Readiness {
	if r == nil {
		return nil
	}
	c := *r
	return &c
}

// copyReloadReadiness retains one reload-readiness sample by value.
// Nil stays nil: absent readiness is never invented.
func copyReloadReadiness(r *pibridge.ReloadReadiness) *pibridge.ReloadReadiness {
	if r == nil {
		return nil
	}
	c := *r
	return &c
}

func copyBoolPtr(v *bool) *bool {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

// bridgeStateView is a lock-free copy of one pane's retained view.
type bridgeStateView struct {
	pubRev             uint64
	hasGen             bool
	gen                uint64
	hasRun             bool
	lastRun            uint64
	lastOutcome        string
	running            *bool
	model              string
	thinkingLevel      string
	serviceTier        string
	serviceTierApplies *bool
	caps               []string
	connected          *bool
	usage              *pibridge.ContextUsage
	readiness          *pibridge.Readiness
	reload             *pibridge.ReloadReadiness
	processID          string
}

// snapshot copies the retained view. The caller must hold b.mu. The
// running flag is copied by value so later updates never mutate a
// published view.
func (p *bridgePane) snapshot() bridgeStateView {
	var running *bool
	if p.lastRunning != nil {
		r := *p.lastRunning
		running = &r
	}
	var connected *bool
	if p.lastConnected != nil {
		c := *p.lastConnected
		connected = &c
	}
	return bridgeStateView{
		pubRev:             p.pubRev,
		hasGen:             p.hasGen,
		gen:                p.gen,
		hasRun:             p.hasRun,
		lastRun:            p.lastRun,
		lastOutcome:        p.lastOutcome,
		running:            running,
		model:              p.lastModel,
		thinkingLevel:      p.lastThinkingLevel,
		serviceTier:        p.lastServiceTier,
		serviceTierApplies: copyBoolPtr(p.lastServiceTierApplies),
		caps:               append([]string(nil), p.lastCaps...),
		connected:          connected,
		usage:              copyUsage(p.lastUsage),
		readiness:          copyReadiness(p.lastReadiness),
		reload:             copyReloadReadiness(p.lastReload),
		processID:          p.processID,
	}
}

// encodeBridgeState renders the managed bridge view from a copy.
func encodeBridgeState(paneID string, view bridgeStateView) *wspb.TerminalBridgeState {
	state := &wspb.TerminalBridgeState{
		PaneId:        proto.String(paneID),
		State:         proto.String(piBridgeManaged),
		ThinkingLevel: proto.String(view.thinkingLevel),
	}
	if view.hasGen {
		state.Generation = proto.Uint64(view.gen)
	}
	if view.pubRev != 0 {
		state.TelemetryRevision = proto.Uint64(view.pubRev)
	}
	if view.hasRun {
		state.LastRun = proto.Uint64(view.lastRun)
		state.LastOutcome = proto.String(view.lastOutcome)
	}
	if view.running != nil {
		state.Running = proto.Bool(*view.running)
	}
	if view.connected != nil {
		state.Connected = proto.Bool(*view.connected)
	}
	if view.model != "" {
		state.Model = proto.String(view.model)
	}
	if view.serviceTier != "" {
		state.ServiceTier = proto.String(view.serviceTier)
	}
	if view.serviceTierApplies != nil {
		state.ServiceTierApplies = proto.Bool(*view.serviceTierApplies)
	}
	if len(view.caps) > 0 {
		state.Capabilities = append([]string(nil), view.caps...)
	}
	// Absent telemetry fields remain unknown rather than becoming zero/false.
	if u := view.usage; u != nil {
		if u.HasTokens {
			state.ContextTokens = proto.Float64(u.Tokens)
		}
		if u.HasWindow {
			state.ContextWindow = proto.Float64(u.Window)
		}
		if u.HasPercent {
			state.ContextPercent = proto.Float64(u.Percent)
		}
	}
	if r := view.readiness; r != nil {
		state.CompactIdle = proto.Bool(r.Idle)
		state.CompactQueued = proto.Bool(r.HasPendingMessages)
		state.CompactActive = proto.Bool(r.CompactionActive)
		state.CompactPending = proto.Bool(r.BridgePending)
	}
	if view.processID != "" {
		state.ProcessId = proto.String(view.processID)
	}
	if r := view.reload; r != nil {
		if r.HasRunID {
			state.RunId = proto.Uint64(r.RunID)
		}
		if r.HasContextRevision {
			state.ContextRevision = proto.Uint64(r.ContextRevision)
		}
		state.ReloadIdle = proto.Bool(r.Idle)
		state.ReloadQueued = proto.Bool(r.HasPendingMessages)
		state.ReloadActive = proto.Bool(r.CompactionActive)
		state.ReloadCompactPending = proto.Bool(r.CompactPending)
		state.ReloadPending = proto.Bool(r.ReloadPending)
		if r.HasHighWater {
			state.ReloadHighWater = proto.Uint64(r.HighWater)
		}
	}
	return state
}

// onSettled retains the latest settlement per pane and notifies
// browsers. Stale callbacks for revoked panes or older generations are
// dropped; a newer generation clears the obsolete retained run first.
func (b *Bridge) onSettled(paneID, processID string, generation, runID uint64, outcome pibridgepb.RunOutcome) {
	b.mu.Lock()
	p, ok := b.panes[paneID]
	if ok && p.managed && p.processID == processID {
		if p.hasGen && generation < p.gen {
			ok = false
		} else {
			if !p.hasGen || generation > p.gen {
				p.gen, p.hasGen = generation, true
				p.hasRun = false
				p.lastThinkingLevel = ""
			}
			p.lastRun, p.hasRun = runID, true
			p.lastOutcome = outcomeName(outcome)
		}
	} else {
		ok = false
	}
	b.mu.Unlock()
	if !ok {
		return
	}
	if frame, err := wireproto.EncodeSettlementFrame(paneID, generation, runID, outcomeName(outcome)); err == nil {
		b.hub.BroadcastBridgeFrame(paneID, frame)
	}
}

// onFastModeDowngraded forwards a fresh psi Fast-mode standard-tier downgrade
// notice to attached browsers. Generation-fenced like onSettled.
func (b *Bridge) onFastModeDowngraded(paneID, processID string, generation, seq, runID uint64) {
	b.mu.Lock()
	p, ok := b.panes[paneID]
	if !ok || !p.managed || p.processID != processID || (p.hasGen && generation < p.gen) {
		ok = false
	}
	b.mu.Unlock()
	if !ok {
		return
	}
	if frame, err := wireproto.EncodeFastModeDowngradedFrame(paneID, generation, seq, runID); err == nil {
		b.hub.BroadcastBridgeFrame(paneID, frame)
	}
}

func outcomeName(outcome pibridgepb.RunOutcome) string {
	switch outcome {
	case pibridgepb.RunOutcome_RUN_OUTCOME_COMPLETED:
		return "completed"
	case pibridgepb.RunOutcome_RUN_OUTCOME_ABORTED:
		return "aborted"
	case pibridgepb.RunOutcome_RUN_OUTCOME_ERROR:
		return "error"
	default:
		return "unknown"
	}
}

// encodeAttach renders the bridge attach snapshot for pi panes with a
// bridge record. Other panes get no frame. The retained last run lets
// a reconnecting browser catch up on a settlement it never saw.
func (b *Bridge) encodeAttach(snapshot pty.PTYInstanceSnapshot) *wspb.TerminalBridgeState {
	if b == nil || !ForCoder(snapshot.Coder) {
		return nil
	}
	b.mu.Lock()
	p, ok := b.panes[snapshot.ID]
	var view bridgeStateView
	var managed bool
	var reason string
	if ok {
		managed = p.managed
		reason = p.reason
		if managed {
			view = p.snapshot()
		}
	}
	b.mu.Unlock()
	if !ok {
		return nil
	}
	if !managed {
		state := &wspb.TerminalBridgeState{
			PaneId: proto.String(snapshot.ID),
			State:  proto.String(piBridgeUnavailable),
		}
		if reason != "" {
			state.Reason = proto.String(reason)
		}
		return state
	}
	return encodeBridgeState(snapshot.ID, view)
}

// syncConfig reads the live config for sync routing.
func (b *Bridge) syncConfig() (config.Config, error) {
	if b == nil || b.LoadConfig == nil {
		return config.Config{}, errors.New("pi-phi: config store unavailable")
	}
	return b.LoadConfig()
}

// ForCoder reports whether a coder ID gets bridge provisioning. Only
// interactive Pi PTY tabs are managed; shells and other backends never
// receive credentials or extension args.
func ForCoder(coderID string) bool {
	return coderID == "pi"
}

// PushSyncboard delivers one addressed mesh message to a pane's runtime.
// It reports pibridge.ErrPushUnavailable when the pane has no live lease with
// the push capability; the caller keeps the message and retries later.
func (b *Bridge) PushSyncboard(paneID string, push pibridge.SyncboardPush) error {
	if b == nil {
		return pibridge.ErrPushUnavailable
	}
	b.mu.Lock()
	pane, ok := b.panes[paneID]
	managed := ok && pane.managed
	b.mu.Unlock()
	if !managed {
		// An unmanaged pane has no bridge at all, so a push is not a failure
		// of this feature: it is simply not addressable here.
		return pibridge.ErrPushUnavailable
	}
	return b.server.SendSyncboardPush(paneID, push)
}
