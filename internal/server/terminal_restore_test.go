package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/pkg/coders"
	"github.com/hypernewbie/phi/pkg/pty"
	"github.com/hypernewbie/phi/pkg/rpc"
	"github.com/hypernewbie/phi/pkg/session"
	"github.com/hypernewbie/phi/pkg/ws"
)

func init() {
	if os.Getenv("PHI_TEST_RESTORE_CHILD") != "1" {
		return
	}
	data, _ := json.Marshal(os.Args[1:])
	argsPath := os.Getenv("PHI_TEST_RESTORE_ARGS")
	if os.Getenv("PHI_TEST_RESTORE_APPEND") == "1" {
		file, err := os.OpenFile(argsPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err == nil {
			_, _ = file.Write(append(data, '\n'))
			_ = file.Close()
		}
	} else {
		_ = os.WriteFile(argsPath, data, 0600)
	}
	if exitOn := os.Getenv("PHI_TEST_RESTORE_EXIT_ON"); exitOn != "" {
		for i := 0; i+1 < len(os.Args); i++ {
			if os.Args[i] == "--session" && os.Args[i+1] == exitOn {
				os.Exit(7)
			}
		}
	}
	if os.Getenv("PHI_TEST_RESTORE_REJECT_RESUME") == "1" {
		for _, arg := range os.Args[1:] {
			if arg == "resume" {
				os.Exit(2)
			}
		}
	}
	fmt.Println("ready")
	for {
		time.Sleep(time.Second)
	}
}

func restoreHarness(t *testing.T) string {
	t.Helper()
	withTempConfig(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PI_CODING_AGENT_DIR", "")
	t.Setenv("PSI_CODING_AGENT_DIR", "")
	oldManager, oldCoders, oldHub, oldCwd, oldTitleService := testServer.pty, testServer.coders, testServer.hub, testServer.activeCWD, testServer.titles
	testServer.pty = pty.NewManager()
	testServer.coders = coders.NewManager()
	testServer.hub = ws.NewHub(64 * 1024)
	testServer.activeCWD = home
	testServer.titles = nil
	t.Cleanup(func() {
		if testServer.titles != nil {
			testServer.titles.Close()
		}
		for _, inst := range testServer.pty.ListActive() {
			_ = testServer.pty.Kill(inst.ID)
		}
		_ = testServer.pty.FlushSaveState()
		testServer.pty, testServer.coders, testServer.hub, testServer.activeCWD, testServer.titles = oldManager, oldCoders, oldHub, oldCwd, oldTitleService
	})
	return home
}

func TestRestoreBackendSlotsKeepIdentityMetadataAndExactResumeArgs(t *testing.T) {
	home := restoreHarness(t)
	for _, id := range []string{"claude", "pi", "agy", "codex", "bash", "pwsh"} {
		c := testServer.coders.MustGet(id)
		c.Command = os.Args[0]
		c.Args = nil
		c.SessionSource = "none"
		path := filepath.Join(home, id+".args")
		c.Env = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": path}
		testServer.coders.Add(c)
		tab := pty.SavedTab{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{ID: "pane-" + id, Coder: id, SessionID: "exact-native-id", Cwd: home, Title: "Keep title", Workspace: "workspace", Pinned: true, Marked: true}}
		testServer.restoreSavedTab(tab)
		inst, ok := testServer.pty.Get(tab.ID)
		if !ok || inst.IsPtyDead() {
			t.Fatalf("%s restored as a ghost", id)
		}
		snapshot := inst.Snapshot()
		if snapshot.Title != tab.Title || snapshot.Cwd != home || snapshot.Workspace != tab.Workspace || !snapshot.Pinned || !snapshot.Marked {
			t.Fatalf("lost metadata: %+v", snapshot)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var args []string
		if err := json.Unmarshal(data, &args); err != nil {
			t.Fatal(err)
		}
		if c.IsShell {
			if len(args) != 0 || snapshot.SessionID != "" {
				t.Fatalf("shell given agent resume args: %+v", args)
			}
		} else if len(args) != 2 || args[1] != "exact-native-id" {
			t.Fatalf("%s resumed wrong conversation: %+v", id, args)
		}
	}
}

func TestSpawnedPiPaneRegistersThroughSharedLaunchPath(t *testing.T) {
	home := restoreHarness(t)
	coder := testServer.coders.MustGet("pi")
	coder.Command = os.Args[0]
	coder.Args = nil
	coder.SessionSource = "none"
	coder.Env = map[string]string{"PHI_TEST_RESTORE_CHILD": "1"}
	testServer.coders.Add(coder)
	service := NewPiTerminalTitleService(testServer.pty, testServer.hub)
	testServer.titles = service

	tab := pty.SavedTab{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{
		ID: "registered-pi-pane", Coder: "pi", Cwd: home, SessionID: "native-id", Title: "Saved title",
	}}
	testServer.restoreSavedTab(tab)
	instance, ok := testServer.pty.Get(tab.ID)
	if !ok || instance.IsPtyDead() {
		t.Fatal("Pi pane did not launch through the shared terminal path")
	}
	service.mu.Lock()
	track := service.panes[tab.ID]
	service.mu.Unlock()
	if track == nil || track.instance != instance || track.sessionID != "native-id" || track.cwd != home {
		t.Fatalf("spawned Pi pane was not registered with exact identity: %+v", track)
	}
}

func TestRestoreInvalidNativeResumeFallsBackWithoutAbortingOtherTabs(t *testing.T) {
	home := restoreHarness(t)
	c := testServer.coders.MustGet("codex")
	c.Command = os.Args[0]
	c.Args = nil
	c.SessionSource = "none"
	path := filepath.Join(home, "fallback.args")
	c.Env = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": path, "PHI_TEST_RESTORE_REJECT_RESUME": "1"}
	testServer.coders.Add(c)
	testServer.restoreSavedTab(pty.SavedTab{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{ID: "bad-resume", Coder: "codex", SessionID: "stale", Cwd: home, Title: "Keep tab"}})
	inst, ok := testServer.pty.Get("bad-resume")
	if !ok || inst.IsPtyDead() || inst.Snapshot().SessionID != "" {
		t.Fatal("failed resume did not become a fresh live tab")
	}
	data, _ := os.ReadFile(path)
	if string(data) != "[]" && string(data) != "null" {
		t.Fatalf("fresh fallback kept resume args: %s", data)
	}
}

func TestRestoreCorruptFileNeverAbortsStartup(t *testing.T) {
	home := restoreHarness(t)
	_ = os.MkdirAll(filepath.Join(home, ".phi"), 0700)
	_ = os.WriteFile(filepath.Join(home, ".phi", "tabs.json"), []byte("invalid"), 0600)
	testServer.restoreSavedTabs()
	if len(testServer.pty.ListActive()) != 0 {
		t.Fatal("corrupt state published ghost tabs")
	}
}

func TestRestoreKeepsSavedPiAgentUnderOppositeDefault(t *testing.T) {
	for _, test := range []struct {
		name     string
		saved    string
		def      string
		noInject bool
		want     string
	}{
		{"legacy pi pane under psi default", "", "psi", false, "pi"},
		{"explicit pi pane under psi default", "pi", "psi", false, "pi"},
		{"psi pane under pi default", "psi", "pi", false, "psi"},
		{"psi pane under psi default", "psi", "psi", false, "psi"},
		// The wrong mode must not be a fallback for an unavailable bridge: with
		// injection disabled and no bridge attached, a saved Psi pane is still
		// Psi.
		{"psi pane with bridge injection disabled", "psi", "pi", true, "psi"},
		{"psi pane under psi default with injection disabled", "psi", "psi", true, "psi"},
	} {
		t.Run(test.name, func(t *testing.T) {
			home := restoreHarness(t)
			// The configured default only picks agents for new panes; a saved
			// pane keeps the agent it was created with.
			if _, err := testStore.Update(func(cfg *config.Config) error {
				cfg.PiDefaultMode = test.def
				cfg.PsiCommand = os.Args[0]
				cfg.PiBridgeNoInject = test.noInject
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			pi := testServer.coders.MustGet("pi")
			pi.Command = os.Args[0]
			pi.Args = nil
			argsPath := filepath.Join(home, "restored.args")
			pi.Env = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": argsPath}
			testServer.coders.Add(pi)

			tab := pty.SavedTab{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{
				ID: "restored-pi", Coder: "pi", PiMode: test.saved, Cwd: home, Title: "Saved title", SessionID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
			}}
			writePiSessionFile(t, home, tab.SessionID)
			testServer.restoreSavedTab(tab)
			inst, ok := testServer.pty.Get(tab.ID)
			if !ok || inst.IsPtyDead() {
				t.Fatalf("restored pane is not live: ok=%v", ok)
			}
			// The child writes this file only when it really ran, so the mode
			// assertion cannot pass on a pane whose process never started.
			if _, err := os.Stat(argsPath); err != nil {
				t.Fatalf("configured command did not run: %v", err)
			}
			if got := inst.Snapshot().PiMode; got != test.want {
				t.Fatalf("saved mode %q under default %q restored as %q", test.saved, test.def, got)
			}
		})
	}
}

func TestPiBridgeInjectsExtensionOnlyForForeignCoders(t *testing.T) {
	cases := []struct {
		name   string
		coder  coders.Coder
		inject bool
	}{
		{"psi", coders.Coder{ID: "pi", PiMode: "psi"}, false},
		{"pi", coders.Coder{ID: "pi"}, true},
		{"pi-explicit", coders.Coder{ID: "pi", PiMode: "pi"}, true},
	}
	for _, tc := range cases {
		if got := piBridgeInjectsExtension(tc.coder); got != tc.inject {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.inject)
		}
	}
}

// workspaceProjectDir returns the default-store project directory for cwd.
// The encoding mirrors piSessionDirectory, including the Windows drive colon.
func workspaceProjectDir(cwd string) string {
	return workspaceProjectDirAt(os.Getenv("HOME"), cwd)
}

func workspaceProjectDirAt(home, cwd string) string {
	normalized := strings.ReplaceAll(strings.Trim(filepath.ToSlash(cwd), "/"), ":", "-")
	name := strings.ReplaceAll(normalized, "/", "-")
	return filepath.Join(home, ".pi", "agent", "sessions", "--"+name+"--")
}

// writeWorkspaceSessionFile writes one Pi-format session under the default
// workspace store for cwd and returns its absolute path.
func writeWorkspaceSessionFile(t *testing.T, cwd, basename, id, marker string) string {
	t.Helper()
	dir := workspaceProjectDir(cwd)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	header := fmt.Sprintf("{\"type\":\"session\",\"version\":3,\"id\":%q,\"cwd\":%q,\"timestamp\":%q}\n", id, cwd, "2026-01-01T00:00:00.000Z")
	message := fmt.Sprintf("{\"type\":\"message\",\"id\":\"entry-1\",\"parentId\":null,\"timestamp\":%q,\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":%q}]}}\n", "2026-01-01T00:00:01.000Z", marker)
	path := filepath.Join(dir, basename)
	if err := os.WriteFile(path, []byte(header+message), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestTerminalRefusesRPCOwnerBeforeLaunch(t *testing.T) {
	cwd := restoreHarness(t)
	path := writeWorkspaceSessionFile(t, cwd, "session.jsonl", "reserved", "owner")
	mgr := rpc.NewManagerWithSpawner(func(rpc.SpawnOptions) (rpc.Cmd, rpc.WriteCloser, rpc.ReadCloser, error) {
		return nil, nil, nil, errors.New("stop before start")
	})
	mgr.Claims = &testServer.claims
	entered, release := make(chan struct{}), make(chan struct{})
	done := make(chan error)
	go func() {
		_, err := mgr.Spawn(rpc.SpawnOptions{Agent: "psi", Cwd: cwd, SessionPath: path, LoadHistory: func() ([]rpc.Message, error) { close(entered); <-release; return nil, nil }})
		done <- err
	}()
	select {
	case <-entered:
	case err := <-done:
		t.Fatal(err)
	}
	c := testServer.coders.MustGet("pi")
	c.SessionSource = "pi_files"
	c.PiMode = "pi"
	_, err := testServer.spawnTerminal(context.Background(), c, SpawnRequest{Cwd: cwd, Coder: "pi", SessionID: "reserved"}, config.Config{}, pty.SpawnOptions{}, false)
	close(release)
	<-done
	var conflict terminalLaunchError
	if !errors.As(err, &conflict) || conflict.status != http.StatusConflict {
		t.Fatalf("expected conflict before launch, got %v", err)
	}
	key, err := session.PiFileIdentity(cwd, "reserved", path)
	if err != nil {
		t.Fatal(err)
	}
	claim, err := testServer.claims.Acquire(key)
	if err != nil {
		t.Fatal(err)
	}
	claim.Release()
}

// TestRestorePiPsiExactFile proves a default-store Pi/Psi restore launches
// the validated session file, not a bare native ID.
func TestRestorePiPsiExactFile(t *testing.T) {
	const (
		piID      = "11111111-2222-3333-4444-555555555555"
		psiID     = "66666666-7777-8888-9999-aaaaaaaaaaaa"
		legacyID  = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff"
		legacyRef = "legacy-pi-file.jsonl"
	)
	for _, test := range []struct {
		name       string
		mode       string
		basename   string
		headerID   string
		reference  func(cwd, legacyPath string) string
		extraArgs  []string
		wantRefArg bool
	}{
		{"pi id only", "pi", "2026-01-01T00-00-00_" + piID + ".jsonl", piID, func(string, string) string { return piID }, nil, false},
		{"psi id only", "psi", psiID + ".jsonl", psiID, func(string, string) string { return psiID }, nil, false},
		{"pi legacy absolute path", "pi", legacyRef, legacyID, func(_, legacyPath string) string { return legacyPath }, nil, false},
		{"pi explicit session dir keeps legacy operand", "pi", "2026-01-01T00-00-00_" + piID + ".jsonl", piID, func(string, string) string { return piID }, []string{"--session-dir", "/tmp/custom pi store"}, true},
		{"pi flags after the trailing terminator are positional", "pi", piID + ".jsonl", piID, func(string, string) string { return piID }, []string{"--", "--session-dir"}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			home := restoreHarness(t)
			cwd := filepath.Join(home, "work space")
			if err := os.MkdirAll(cwd, 0o755); err != nil {
				t.Fatal(err)
			}
			path := writeWorkspaceSessionFile(t, cwd, test.basename, test.headerID, "RESTORE-UNIT")
			argsPath := filepath.Join(home, "restore.args")
			if _, err := testStore.Update(func(cfg *config.Config) error {
				cfg.PiDefaultMode = "pi"
				cfg.PiCommand = os.Args[0]
				cfg.PsiCommand = os.Args[0]
				cfg.PiEnv = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": argsPath}
				cfg.PsiEnv = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": argsPath}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			pi := testServer.coders.MustGet("pi")
			pi.SessionSource = "pi_files"
			testServer.coders.Add(pi)

			reference := test.reference(cwd, path)
			tab := pty.SavedTab{
				PTYInstanceSnapshot: pty.PTYInstanceSnapshot{
					ID: "exact-file-" + test.mode, Coder: "pi", PiMode: test.mode, Cwd: cwd, SessionID: reference, Title: "Exact file",
				},
				ExtraArgs: test.extraArgs,
			}
			testServer.restoreSavedTab(tab)
			inst, ok := testServer.pty.Get(tab.ID)
			if !ok || inst.IsPtyDead() {
				t.Fatalf("restored pane is not live: ok=%v", ok)
			}
			snapshot := inst.Snapshot()
			if snapshot.PiMode != test.mode {
				t.Fatalf("mode %q restored as %q", test.mode, snapshot.PiMode)
			}
			if !test.wantRefArg {
				manager := rpc.NewManagerWithSpawner(func(rpc.SpawnOptions) (rpc.Cmd, rpc.WriteCloser, rpc.ReadCloser, error) {
					t.Fatal("started a competing RPC writer")
					return nil, nil, nil, nil
				})
				manager.Claims = &testServer.claims
				if _, err := manager.Spawn(rpc.SpawnOptions{Cwd: cwd, SessionPath: path}); !errors.Is(err, session.ErrPiInUse) {
					t.Fatalf("terminal did not hold session: %v", err)
				}
			}
			if snapshot.SessionID != test.headerID {
				t.Fatalf("native id %q, want header id %q", snapshot.SessionID, test.headerID)
			}
			data, err := os.ReadFile(argsPath)
			if err != nil {
				t.Fatal(err)
			}
			var args []string
			if err := json.Unmarshal(data, &args); err != nil {
				t.Fatal(err)
			}
			if contains(args, "--session-id") {
				t.Fatalf("restore used a fresh session flag: %q", args)
			}
			seen := 0
			wantOperand := path
			if test.wantRefArg {
				wantOperand = reference
			}
			for i := 0; i+1 < len(args); i++ {
				if args[i] != "--session" {
					continue
				}
				seen++
				if args[i+1] != wantOperand {
					t.Fatalf("--session operand %q, want %q (args %q)", args[i+1], wantOperand, args)
				}
			}
			if seen != 1 {
				t.Fatalf("expected one --session operand, got %d in %q", seen, args)
			}
			for i := 0; i+1 < len(test.extraArgs); i += 2 {
				found := false
				for j := 0; j+1 < len(args); j++ {
					if args[j] == test.extraArgs[i] && args[j+1] == test.extraArgs[i+1] {
						found = true
						break
					}
				}
				if !found {
					t.Fatalf("explicit override %q %q was not preserved in %q", test.extraArgs[i], test.extraArgs[i+1], args)
				}
			}
		})
	}
}

// TestRestorePiPsiSessionPathRoundTrip proves a validated restore persists
// the exact file as a private hint and reuses it on the next boot.
func TestRestorePiPsiSessionPathRoundTrip(t *testing.T) {
	home := restoreHarness(t)
	cwd := filepath.Join(home, "round trip")
	if err := os.MkdirAll(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	const id = "33333333-4444-5555-6666-777777777777"
	argsPath := filepath.Join(home, "roundtrip.args")
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.PiDefaultMode = "pi"
		cfg.PiCommand = os.Args[0]
		cfg.PiEnv = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": argsPath}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	pi := testServer.coders.MustGet("pi")
	pi.SessionSource = "pi_files"
	testServer.coders.Add(pi)

	path := writeWorkspaceSessionFile(t, cwd, "2026-01-01T00-00-00_"+id+".jsonl", id, "ROUND-TRIP")
	tab := pty.SavedTab{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{
		ID: "round-trip-pane", Coder: "pi", PiMode: "pi", Cwd: cwd, SessionID: id, Title: "Round trip",
	}}

	restore := func(tab pty.SavedTab) *pty.PTYInstance {
		t.Helper()
		testServer.restoreSavedTab(tab)
		inst, ok := testServer.pty.Get(tab.ID)
		if !ok || inst.IsPtyDead() {
			t.Fatalf("restored pane is not live: ok=%v", ok)
		}
		return inst
	}
	launchedPath := func() string {
		t.Helper()
		data, err := os.ReadFile(argsPath)
		if err != nil {
			t.Fatal(err)
		}
		var args []string
		if err := json.Unmarshal(data, &args); err != nil {
			t.Fatal(err)
		}
		for i := 0; i+1 < len(args); i++ {
			if args[i] == "--session" {
				return args[i+1]
			}
		}
		t.Fatalf("no --session operand in %q", args)
		return ""
	}
	savedPane := func() pty.SavedTab {
		t.Helper()
		if err := testServer.pty.FlushSaveState(); err != nil {
			t.Fatal(err)
		}
		tabs, err := pty.ReadSavedTabs()
		if err != nil {
			t.Fatal(err)
		}
		for _, saved := range tabs {
			if saved.ID == tab.ID {
				return saved
			}
		}
		t.Fatalf("pane %s missing from saved tabs", tab.ID)
		return pty.SavedTab{}
	}
	kill := func() {
		t.Helper()
		pane, ok := testServer.pty.Get(tab.ID)
		if !ok {
			t.Fatal("pane missing before kill")
		}
		if err := testServer.pty.Kill(tab.ID); err != nil {
			t.Fatal(err)
		}
		select {
		case <-pane.Pty.Closed:
		case <-t.Context().Done():
			t.Fatal("child did not exit")
		}
	}

	inst := restore(tab)
	if got := inst.Snapshot().SessionID; got != id {
		t.Fatalf("native id %q, want %q", got, id)
	}
	if got := launchedPath(); got != path {
		t.Fatalf("first launch used %q, want %q", got, path)
	}
	first := savedPane()
	if first.SessionPath != path || first.SessionID != id {
		t.Fatalf("first snapshot id=%q path=%q, want id=%q path=%q", first.SessionID, first.SessionPath, id, path)
	}
	reply := httptest.NewRecorder()
	testServer.handleSpawnTerminal(reply, httptest.NewRequest(http.MethodGet, "/api/terminals", nil))
	if strings.Contains(reply.Body.String(), "session_path") {
		t.Fatalf("/api/terminals exposed the private restore path: %s", reply.Body.String())
	}

	// The agent may rename the file, and an unrelated valid file may appear at
	// the stale hint. The expected ID still selects the moved session.
	kill()
	renamed := filepath.Join(filepath.Dir(path), "renamed-session.jsonl")
	if err := os.Rename(path, renamed); err != nil {
		t.Fatal(err)
	}
	replacement := fmt.Sprintf("{\"type\":\"session\",\"version\":3,\"id\":%q,\"cwd\":%q}\n", "99999999-8888-7777-6666-555555555555", cwd)
	if err := os.WriteFile(path, []byte(replacement), 0o600); err != nil {
		t.Fatal(err)
	}
	inst = restore(first)
	if got := inst.Snapshot().SessionID; got != id {
		t.Fatalf("moved session restored id %q, want %q", got, id)
	}
	if got := launchedPath(); got != renamed {
		t.Fatalf("stale hint launched %q, want the moved same-ID file %q", got, renamed)
	}
	if got := savedPane(); got.SessionPath != renamed {
		t.Fatalf("saved path %q was not repaired to %q", got.SessionPath, renamed)
	}

	// A different native ID invalidates the old path.
	testServer.pty.BindSession(inst, "different-native-id")
	if got := savedPane(); got.SessionPath != "" || got.SessionID != "different-native-id" {
		t.Fatalf("rebind saved id=%q path=%q, want id=different-native-id and no path", got.SessionID, got.SessionPath)
	}
}

// lockedBuffer serializes the test's log capture with restore goroutines
// that can still log after restoreSavedTabs returns.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestRestorePiPsiLookupSlotSurvivesDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		slots := make(chan struct{}, 1)
		ready := func() (session.Session, error) { return session.Session{ID: "ready"}, nil }
		func() {
			release := make(chan struct{})
			defer close(release)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			started := make(chan struct{})
			done := make(chan error, 1)
			go func() {
				_, err := awaitPiRestore(ctx, slots, func() (session.Session, error) {
					close(started)
					<-release // Simulate an I/O call that ignores cancellation.
					return ready()
				})
				done <- err
			}()
			<-started
			if err := <-done; !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("lookup returned %v, want deadline exceeded", err)
			}
			if _, err := awaitPiRestore(context.Background(), slots, ready); err == nil {
				t.Fatal("a second lookup ran while the timed-out lookup still held its slot")
			}
		}()
		synctest.Wait()
		got, err := awaitPiRestore(context.Background(), slots, ready)
		if err != nil || got.ID != "ready" || len(slots) != 0 {
			t.Fatalf("completed lookup: got %+v, %v, with %d slots held", got, err, len(slots))
		}
	})
}

// TestRestorePiPsiFailurePolicy proves a default-store pane with no verified
// session is left unopened, while a verified launch failure is not retried
// as a fresh agent or a shell.
func TestRestorePiPsiFailurePolicy(t *testing.T) {
	const (
		healthyID   = "aaaaaaaa-1111-2222-3333-444444444444"
		failedID    = "bbbbbbbb-5555-6666-7777-888888888888"
		healthyFile = "2026-01-01T00-00-00_" + healthyID + ".jsonl"
		failedFile  = "2026-01-01T00-00-00_" + failedID + ".jsonl"
	)
	for _, test := range []struct {
		name       string
		setup      func(t *testing.T, cwd string) (reference, fixture string)
		wantLog    string
		wantLaunch bool
	}{
		{
			name:    "no saved reference",
			setup:   func(t *testing.T, cwd string) (string, string) { return "", "" },
			wantLog: "no saved session reference",
		},
		{
			name: "id absent from a readable empty store",
			setup: func(t *testing.T, cwd string) (string, string) {
				if err := os.MkdirAll(workspaceProjectDir(cwd), 0o755); err != nil {
					t.Fatal(err)
				}
				return failedID, ""
			},
			wantLog: "Pi restore session absent",
		},
		{
			name: "project path is not a directory",
			setup: func(t *testing.T, cwd string) (string, string) {
				if err := os.MkdirAll(filepath.Dir(workspaceProjectDir(cwd)), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(workspaceProjectDir(cwd), []byte("not a directory"), 0o600); err != nil {
					t.Fatal(err)
				}
				return failedID, ""
			},
			wantLog: "Pi session store is not a directory",
		},
		{
			name: "child exits during the startup probe",
			setup: func(t *testing.T, cwd string) (string, string) {
				path := writeWorkspaceSessionFile(t, cwd, failedFile, failedID, "M3-FAILED-MARKER")
				return failedID, path
			},
			wantLog:    "verified session launch failed",
			wantLaunch: true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			home := restoreHarness(t)
			healthyCwd := filepath.Join(home, "healthy work")
			failedCwd := filepath.Join(home, "failed work")
			for _, dir := range []string{healthyCwd, failedCwd} {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			healthyPath := writeWorkspaceSessionFile(t, healthyCwd, healthyFile, healthyID, "M3-HEALTHY-MARKER")
			reference, fixture := test.setup(t, failedCwd)

			argsPath := filepath.Join(home, "failure.args")
			if _, err := testStore.Update(func(cfg *config.Config) error {
				cfg.PiDefaultMode = "pi"
				cfg.PiCommand = os.Args[0]
				cfg.PiEnv = map[string]string{
					"PHI_TEST_RESTORE_CHILD":   "1",
					"PHI_TEST_RESTORE_ARGS":    argsPath,
					"PHI_TEST_RESTORE_APPEND":  "1",
					"PHI_TEST_RESTORE_EXIT_ON": fixture,
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			pi := testServer.coders.MustGet("pi")
			pi.SessionSource = "pi_files"
			testServer.coders.Add(pi)

			tabs := []pty.SavedTab{
				{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{ID: "healthy-pane", Coder: "pi", PiMode: "pi", Cwd: healthyCwd, SessionID: healthyID}},
				{PTYInstanceSnapshot: pty.PTYInstanceSnapshot{ID: "failed-pane", Coder: "pi", PiMode: "pi", Cwd: failedCwd, SessionID: reference}},
			}
			encoded, err := json.Marshal(tabs)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(filepath.Join(home, ".phi"), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(home, ".phi", "tabs.json"), encoded, 0o600); err != nil {
				t.Fatal(err)
			}

			var logs lockedBuffer
			previousLog := log.Writer()
			log.SetOutput(&logs)
			t.Cleanup(func() { log.SetOutput(previousLog) })

			testServer.restoreSavedTabs()

			healthy, ok := testServer.pty.Get("healthy-pane")
			if !ok || healthy.IsPtyDead() || healthy.Snapshot().SessionID != healthyID {
				t.Fatalf("healthy pane lost its identity: ok=%v", ok)
			}
			if _, ok := testServer.pty.Get("failed-pane"); ok {
				t.Fatal("failed pane was published as a live tab")
			}

			reply := httptest.NewRecorder()
			testServer.handleSpawnTerminal(reply, httptest.NewRequest(http.MethodGet, "/api/terminals", nil))
			if strings.Contains(reply.Body.String(), "failed-pane") {
				t.Fatalf("/api/terminals resurrected the failed pane: %s", reply.Body.String())
			}

			saved, err := pty.ReadSavedTabs()
			if err != nil {
				t.Fatal(err)
			}
			if len(saved) != 1 || saved[0].ID != "healthy-pane" || saved[0].SessionID != healthyID {
				t.Fatalf("next snapshot kept a failed or changed pane: %+v", saved)
			}

			var launches [][]string
			if data, err := os.ReadFile(argsPath); err == nil {
				for _, line := range bytes.Split(bytes.TrimSpace(data), []byte("\n")) {
					if len(line) == 0 {
						continue
					}
					var args []string
					if err := json.Unmarshal(line, &args); err != nil {
						t.Fatalf("decode launch record %q: %v", line, err)
					}
					launches = append(launches, args)
				}
			}
			failedLaunches := 0
			healthyLaunches := 0
			for _, args := range launches {
				for i := 0; i+1 < len(args); i++ {
					if args[i] != "--session" {
						continue
					}
					switch args[i+1] {
					case healthyPath:
						healthyLaunches++
					case fixture:
						if fixture != "" {
							failedLaunches++
						}
					}
				}
			}
			if healthyLaunches != 1 {
				t.Fatalf("healthy pane launched %d times, want 1 (%q)", healthyLaunches, launches)
			}
			if test.wantLaunch {
				if failedLaunches != 1 || len(launches) != 2 {
					t.Fatalf("launches=%q, want the healthy pane plus exactly one failed-pane attempt", launches)
				}
			} else if failedLaunches != 0 || len(launches) != 1 {
				t.Fatalf("launches=%q, want only the healthy pane", launches)
			}

			if fixture != "" {
				data, err := os.ReadFile(fixture)
				if err != nil {
					t.Fatalf("failed fixture was removed: %v", err)
				}
				if !bytes.Contains(data, []byte("M3-FAILED-MARKER")) {
					t.Fatalf("failed fixture was modified: %q", data)
				}
			} else if test.name == "id absent from a readable empty store" {
				entries, err := os.ReadDir(workspaceProjectDir(failedCwd))
				if err != nil || len(entries) != 0 {
					t.Fatalf("empty store changed: entries=%d err=%v", len(entries), err)
				}
			} else if test.name == "project path is not a directory" {
				info, err := os.Stat(workspaceProjectDir(failedCwd))
				if err != nil || info.IsDir() {
					t.Fatalf("non-directory fault changed: info=%v err=%v", info, err)
				}
			}

			logText := logs.String()
			if !strings.Contains(logText, "failed-pane") || !strings.Contains(logText, test.wantLog) {
				t.Fatalf("missing diagnostic %q for failed-pane in:\n%s", test.wantLog, logText)
			}
			if strings.Contains(logText, "M3-FAILED-MARKER") || strings.Contains(logText, "M3-HEALTHY-MARKER") {
				t.Fatalf("restore logs included transcript text:\n%s", logText)
			}
			if strings.Contains(logText, "PHI_TEST_RESTORE") || strings.Contains(logText, argsPath) {
				t.Fatalf("restore logs included launch environment values:\n%s", logText)
			}
		})
	}
}

// writePiSessionFile creates a Pi-format session that ListPiSessions accepts.
func writePiSessionFile(t *testing.T, home, id string) {
	t.Helper()
	dir := workspaceProjectDirAt(home, home)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	header := fmt.Sprintf("{\"type\":\"session\",\"id\":%q,\"cwd\":%q}\n", id, home)
	if err := os.WriteFile(filepath.Join(dir, "2026-01-01T00-00-00_"+id+".jsonl"), []byte(header), 0o600); err != nil {
		t.Fatal(err)
	}
}

// A pane opened with --session-id has no session file until its first message,
// so a restart that sends the ID back must start fresh instead of running
// `pi --session <id>` against a session that Pi never saved.
func TestSpawnResumesOnlySavedPiSessions(t *testing.T) {
	id := "11111111-2222-3333-4444-555555555555"
	for _, test := range []struct {
		name     string
		saved    bool
		wantFlag string
	}{
		{"saved session resumes", true, "--session"},
		{"missing session starts fresh", false, "--session-id"},
	} {
		t.Run(test.name, func(t *testing.T) {
			home := restoreHarness(t)
			if test.saved {
				writePiSessionFile(t, home, id)
			}
			argsPath := filepath.Join(home, "spawn.args")
			if _, err := testStore.Update(func(cfg *config.Config) error {
				cfg.PiDefaultMode = "pi"
				cfg.PiCommand = os.Args[0]
				cfg.PiEnv = map[string]string{"PHI_TEST_RESTORE_CHILD": "1", "PHI_TEST_RESTORE_ARGS": argsPath}
				return nil
			}); err != nil {
				t.Fatal(err)
			}

			if cfg := testServer.loadConfig(); cfg.PiCommand != os.Args[0] || cfg.PiEnv["PHI_TEST_RESTORE_CHILD"] != "1" {
				t.Fatalf("config not applied: cmd=%q env=%v", cfg.PiCommand, cfg.PiEnv)
			}
			body := fmt.Sprintf(`{"coder":"pi","pi_mode":"pi","cwd":%q,"session_id":%q}`, home, id)
			reply := httptest.NewRecorder()
			testServer.handleSpawnTerminal(reply, httptest.NewRequest(http.MethodPost, "/api/terminals", strings.NewReader(body)))
			if reply.Code != http.StatusOK {
				t.Fatalf("spawn: %d %s", reply.Code, reply.Body.String())
			}
			// The child writes the file after exec, so poll instead of racing it.
			var data []byte
			for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
				var err error
				if data, err = os.ReadFile(argsPath); err == nil {
					break
				}
				time.Sleep(20 * time.Millisecond)
			}
			if len(data) == 0 {
				t.Fatal("configured command did not run")
			}
			var args []string
			if err := json.Unmarshal(data, &args); err != nil {
				t.Fatal(err)
			}
			if !contains(args, test.wantFlag) {
				t.Fatalf("args=%q want %s", args, test.wantFlag)
			}
			if contains(args, "--session") && contains(args, "--session-id") {
				t.Fatalf("both resume and fresh flags present: %q", args)
			}
			// Only a saved session may be resumed with the original ID.
			if test.saved {
				if !contains(args, id) {
					t.Fatalf("saved ID not resumed: %q", args)
				}
			} else if contains(args, id) {
				t.Fatalf("missing ID was used: %q", args)
			}
			// The pane must be live, not a process that already exited.
			for _, inst := range testServer.pty.ListActive() {
				if inst.IsPtyDead() {
					t.Fatal("spawned pane is dead")
				}
			}
		})
	}
}
