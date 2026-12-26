package phic

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/hypernewbie/phi/internal/termemu"
)

// focusRegion is the application focus target.
type focusRegion int

const (
	focusTerminal focusRegion = iota
	focusRail
	focusSessions
	focusTabs
	focusDiff
)

// modalKind enumerates the modal surfaces. A modal captures input until it is
// submitted or cancelled and never pauses the active pane's parser.
type modalKind int

const (
	modalNone modalKind = iota
	modalAddServer
	modalRenameServer
	modalRenamePane
	modalPassword
	modalProject
	modalWorktree
	modalCoder
	// modalOpenCode is the per-launch Open/Open Mini choice for OpenCode,
	// mirroring the web right-click opt-in: full TUI by default, Mini only
	// by explicit choice, retained per tab afterwards.
	modalOpenCode
	modalHelp
	modalMarkdown
	modalDiff
	modalDiffSelect
	modalQuit
	// modalBridge is the Pi controls panel: models, thinking levels, skills,
	// compaction, and reload for the active Pi pane.
	modalBridge
	// modalSync is the sync board panel: list, read, upsert, and delete the
	// server's addressed key/value messages.
	modalSync
)

type modalItem struct {
	label string
	value string
}

type textField struct {
	value  string
	cursor int // rune index
}

func (f *textField) set(s string) {
	f.value = s
	f.cursor = len([]rune(s))
}

func (f *textField) insert(s string) {
	runes := []rune(f.value)
	if f.cursor > len(runes) {
		f.cursor = len(runes)
	}
	ins := []rune(s)
	out := append([]rune{}, runes[:f.cursor]...)
	out = append(out, ins...)
	out = append(out, runes[f.cursor:]...)
	f.value = string(out)
	f.cursor += len(ins)
}

func (f *textField) backspace() {
	runes := []rune(f.value)
	if f.cursor <= 0 || len(runes) == 0 {
		return
	}
	if f.cursor > len(runes) {
		f.cursor = len(runes)
	}
	f.value = string(append(runes[:f.cursor-1], runes[f.cursor:]...))
	f.cursor--
}

func (f *textField) deleteForward() {
	runes := []rune(f.value)
	if f.cursor >= len(runes) {
		return
	}
	f.value = string(append(runes[:f.cursor], runes[f.cursor+1:]...))
}

func (f *textField) left() {
	if f.cursor > 0 {
		f.cursor--
	}
}

func (f *textField) right() {
	if f.cursor < len([]rune(f.value)) {
		f.cursor++
	}
}

func (f *textField) home() { f.cursor = 0 }
func (f *textField) end()  { f.cursor = len([]rune(f.value)) }

type modalState struct {
	kind   modalKind
	title  string
	field  textField
	field2 textField // secondary field (e.g. add server bulk)
	items  []modalItem
	cursor int
	scroll int
	err    string
	busy   bool
	origin string
	index  int // captured server index for dialogs
	masked bool
	help   string
	extra  string
	auth   authStatus
}

func (m *modalState) open(kind modalKind, title string) {
	m.kind = kind
	m.title = title
	m.field = textField{}
	m.field2 = textField{}
	m.items = nil
	m.cursor = 0
	m.scroll = 0
	m.err = ""
	m.busy = false
	m.masked = false
	m.help = ""
	m.extra = ""
}

// paneTab is one terminal tab. It may exist before its actor attaches: live
// panes listed by the server stay metadata-only until the user selects them.
type paneTab struct {
	key          paneKey
	view         TerminalView
	actor        *paneActor
	attached     bool
	exited       bool
	exitCode     int
	unread       bool
	status       string
	startupInput string
	title        string
	coder        string
	dir          string
	closeAt      time.Time
	closing      bool
	finalizing   bool
	fresh        bool
	token        int
	// rows caches the last rendered terminal row strings through the
	// shared termemu row delta. selGen/lastSel derive the selection
	// generation from m.selection at render time.
	rows         termemu.RowCache
	selGen       uint64
	lastSel      selectionState
	lastAgyTheme string
	// composeDraft is the unsent staged input for this tab, restored
	// when the compose box reopens.
	composeDraft string
	// bridge is the latest Pi bridge snapshot pushed for this pane; nil
	// when the pane never published bridge state.
	bridge *bridgeSnapshot
}

// bridgeLabel renders the footer bridge segment for this tab, or "" when
// the pane has no live Pi bridge state.
func (t *paneTab) bridgeLabel() string {
	b := t.bridge
	if b == nil {
		return ""
	}
	if !b.connected && b.state != "" {
		return "pi bridge: " + b.state
	}
	label := "pi"
	if b.model != "" {
		label += " " + b.model
		if b.serviceTier == "fast" && (!b.hasServiceTierApplies || b.serviceTierApplies) {
			label += " fast"
		}
	}
	if b.thinkingLevel != "" {
		label += " · " + b.thinkingLevel
	}
	if p := b.contextPercent; p > 0 {
		label += fmt.Sprintf(" · ctx %.0f%%", p)
	}
	return label
}

func (t *paneTab) label() string {
	title := t.title
	if title == "" {
		title = t.view.Title
	}
	// Same precedence as the web client: a pane nobody has named is its
	// coder, not its working directory. A cwd is a location, and on
	// Windows it is a long C:\... path.
	if title == "" {
		title = t.coder
	}
	if title == "" {
		title = t.view.Coder
	}
	if title == "" {
		title = dirLabel(t.dir)
	}
	if title == "" {
		title = t.key.ID
	}
	return menuLabel(title)
}

// dirLabel is the last path element of a directory, the final fallback
// for a pane no coder names either. Both separators are honoured so a
// Windows cwd is named, not printed.
func dirLabel(dir string) string {
	dir = strings.TrimRight(dir, "/\\")
	if dir == "" {
		return ""
	}
	if i := strings.LastIndexAny(dir, "/\\"); i >= 0 {
		return dir[i+1:]
	}
	return dir
}

// metadataTitleIsPath reports whether a pane's OSC title is a location
// rather than a name: an absolute or home-relative path, a Windows drive
// or UNC path, a file URL, or a "user@host: ~/dir" prompt title.
func metadataTitleIsPath(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" {
		return false
	}
	if strings.HasPrefix(t, "file://") {
		return true
	}
	if host, rest, ok := strings.Cut(t, ": "); ok && host != "" && metadataTitleIsPath(rest) {
		return true
	}
	if strings.HasPrefix(t, "/") || strings.HasPrefix(t, "~/") || strings.HasPrefix(t, `\`) {
		return true
	}
	if len(t) >= 3 && t[1] == ':' && (t[2] == '\\' || t[2] == '/') {
		if (t[0] >= 'a' && t[0] <= 'z') || (t[0] >= 'A' && t[0] <= 'Z') {
			return true
		}
	}
	return false
}

// serverData is the asynchronously loaded view of one saved server.
type serverData struct {
	identity      serverIdentity
	coders        []CoderDescriptor
	panes         []TerminalView
	sessions      []Session
	health        string
	err           string
	loaded        bool
	needAuth      bool
	loginWarning  string
	auth          authStatus
	sessionsCoder string
	sessionsDir   string
	project       string
	worktree      string
	coderID       string
}

// tuiModel is the Bubble Tea application model. It owns focus, selection,
// dialogs, layout, and action state; network work runs in commands.
type tuiModel struct {
	version          string
	cfg              config
	store            *desktopStore
	rememberSessions *sessionPersistence

	servers []*serverState
	active  int
	data    map[string]*serverData

	width, height             int
	ready                     bool
	sidebarHidden             bool
	sidebarWidth, readerWidth int
	panelDrag                 int
	chromeEscAt               time.Time
	chromeEscToken            int

	focus  focusRegion
	prefix bool // Ctrl-] was pressed; the next key is an application command

	modal modalState

	status    string
	statusErr bool

	project  string
	worktree string
	coderIdx int

	tabs         map[string][]*paneTab
	activeTab    map[string]int
	actors       map[paneKey]*paneActor
	pendingSpawn map[string]bool

	diff     diffState
	markdown markdownState

	// bridge is the Pi controls panel state (Ctrl-] P).
	bridge bridgePanelState

	// sync is the sync board panel state (Ctrl-] Y).
	sync syncPanelState

	sessionCursor int
	sessionSearch textField
	searchActive  bool

	// compose is the staged native input box (Ctrl-] e). Typing still
	// goes straight to the terminal by default; the box is opt-in.
	compose composeState

	// serverThemes is the last-seen validated theme_color per origin, loaded
	// from the phic-owned cache file at startup and refreshed on every live
	// identity arrival. The rail uses it when a server has no live identity
	// (offline, not yet loaded); unknown themes fall back to neutral grey.
	serverThemes     map[string]string
	serverThemesPath string

	// cpuTiers is the last CPU tier per server origin for the brand logo;
	// a missing entry means unseen (first classification never pulses).
	// cpuPulseUntil bounds the finite tier-change pulse window.
	cpuTiers      map[string]cpuTier
	cpuPulseUntil time.Time
	identityPolls map[string]time.Time

	refreshToken   int
	refreshing     bool
	retiringActors []*paneActor
	events         chan paneEvent
	gen            int

	selection    selectionState
	mouseCapture bool
	mouseButton  termemu.MouseButton

	uiIntent *uiIntent

	directPane string
	directExit bool
	quitOnce   bool
	cliApplied bool

	build func(termemu.Options) (termemu.Terminal, error)

	// psiToggle makes pi spawns (new panes and saved sessions)
	// launch under Psi. Toggled with A in the sessions sidebar,
	// seeded by --psi. Live panes attach unchanged.
	psiToggle bool
}

func newTUIModel(version string, cfg config, store *desktopStore, servers []*serverState, active int, build func(termemu.Options) (termemu.Terminal, error)) *tuiModel {
	m := &tuiModel{
		version:      version,
		cfg:          cfg,
		store:        store,
		servers:      servers,
		active:       active,
		data:         map[string]*serverData{},
		focus:        focusTerminal,
		tabs:         map[string][]*paneTab{},
		activeTab:    map[string]int{},
		actors:       map[paneKey]*paneActor{},
		pendingSpawn: map[string]bool{},
		events:       make(chan paneEvent, 1024),
		build:        build,
		psiToggle:    cfg.Psi,
		sidebarWidth: 27,
		readerWidth:  44,
	}
	if active < 0 && len(servers) > 0 {
		m.active = 0
	}
	if active >= 0 && active < len(servers) {
		m.data[m.originFor(active)] = &serverData{}
	}
	if cfg.Pane != "" {
		m.directPane = cfg.Pane
		m.directExit = true
	}
	if cfg.NewPane || cfg.Coder != "" {
		m.directExit = true
	}
	// The sessions panel takes the same focus the Ctrl-] s shortcut
	// selects, so the command line and the keyboard agree.
	if cfg.Sessions {
		m.focus = focusSessions
	}
	// An explicit CLI directory is the captured launch target and outranks
	// remembered UI intent for this run.
	if cfg.Dir != "" && cfg.Dir != "." {
		m.project = cfg.Dir
	}
	m.serverThemesPath = serverThemeCachePath(cfg.Profiles)
	m.serverThemes = loadServerThemes(m.serverThemesPath)
	return m
}

// originFor maps a server index to its origin key. Tabs, caches, and pending
// actions key on the origin so reordering or reloading the rail never moves
// state between servers.
func (m *tuiModel) originFor(index int) string {
	if index < 0 || index >= len(m.servers) {
		return ""
	}
	s := m.servers[index]
	if s == nil || s.api == nil {
		return ""
	}
	return s.api.base.String()
}

func (m *tuiModel) current() *serverData {
	if m.active < 0 || m.active >= len(m.servers) {
		return nil
	}
	origin := m.currentOrigin()
	if origin == "" {
		return nil
	}
	d := m.data[origin]
	if d == nil {
		d = &serverData{}
		m.data[origin] = d
	}
	return d
}

func (m *tuiModel) currentServer() *serverState {
	if m.active < 0 || m.active >= len(m.servers) {
		return nil
	}
	return m.servers[m.active]
}

func (m *tuiModel) currentOrigin() string {
	return m.originFor(m.active)
}

// Capture before starting a command: background work must not read mutable rail state.
func (m *tuiModel) serverForOrigin(origin string) *serverState {
	for _, s := range m.servers {
		if s.api != nil && s.api.base.String() == origin {
			return s
		}
	}
	return nil
}

// ---- messages ----

type msgPaneEvent struct{ ev paneEvent }
type msgCloseExpired struct {
	key   paneKey
	token int
	api   *apiClient
}

type serverLoadedMsg struct {
	gen      int
	index    int
	identity serverIdentity
	coders   []CoderDescriptor
	panes    []TerminalView
	health   string
	needAuth bool
	auth     authStatus
	err      string
	warning  string
}

type loginDoneMsg struct {
	gen     int
	index   int
	err     string
	warning string
}

type spawnDoneMsg struct {
	gen     int
	capture spawnCapture
	resp    SpawnResponse
	err     string
}

type deleteDoneMsg struct {
	key paneKey
	err string
}

type sessionsLoadedMsg struct {
	gen   int
	index int
	coder string
	dir   string
	items []Session
	err   string
}

type diffLoadedMsg struct {
	gen     int
	origin  string
	project string
	commits []GitCommit
	err     string
}

type diffContentLoadedMsg struct {
	gen, ticket int
	origin      string
	project     string
	commit      string
	raw         string
	lines       []string
	err         string
}

type storeDoneMsg struct {
	gen    int
	status string
	err    string
	reload bool
}

type paneActionDoneMsg struct {
	gen    int
	status string
	err    string
}

type spawnCapture struct {
	origin       string
	index        int
	project      string
	worktree     string
	coder        string
	mini         bool
	sessionID    string
	title        string
	psi          bool
	startupInput string
	cols         int
	rows         int
}

// ---- Init ----

func (m *tuiModel) Init() tea.Cmd {
	cmds := []tea.Cmd{m.waitEvent(), m.cpuPollTick()}
	if len(m.servers) == 0 {
		m.openAddServer()
		return tea.Batch(cmds...)
	}
	if m.active >= 0 {
		cmds = append(cmds, m.loadServerCmd(m.active))
	}
	return tea.Batch(cmds...)
}

func (m *tuiModel) waitEvent() tea.Cmd {
	return func() tea.Msg {
		ev, ok := <-m.events
		if !ok {
			return nil
		}
		return msgPaneEvent{ev: ev}
	}
}

// ---- async commands ----

func (m *tuiModel) loadServerCmd(index int) tea.Cmd {
	gen := m.gen
	remember := m.rememberSessions
	var s *serverState
	if index >= 0 && index < len(m.servers) {
		s = m.servers[index]
	}
	return func() tea.Msg {
		out := serverLoadedMsg{gen: gen, index: index}
		if s == nil || s.api == nil {
			out.err = "server profile has an invalid origin"
			return out
		}
		s.api.enableRememberedSession(remember)
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		out.health = probeHealth(ctx, s)
		st, err := s.api.AuthStatus(ctx)
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.auth = st
		out.warning = s.api.rememberWarning()
		if st.Enabled && !st.Authenticated {
			out.needAuth = true
			return out
		}
		var identity serverIdentity
		if err := s.api.getJSON(ctx, "/api/config", &identity); err != nil {
			out.err = err.Error()
			return out
		}
		out.identity = identity
		coders, err := s.api.ListCoders(ctx)
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.coders = coders
		panes, err := s.api.ListTerminals(ctx, "")
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.panes = panes
		return out
	}
}

func probeHealth(ctx context.Context, s *serverState) string {
	if s.api == nil {
		return "down"
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	probe := *s.api.http
	probe.Jar = nil
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.api.base.String()+"/healthz", nil)
	if err != nil {
		return "down"
	}
	resp, err := probe.Do(req)
	if err != nil {
		return "down"
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return "up"
	}
	return "down"
}

func (m *tuiModel) loginCmd(index int, status authStatus, password string) tea.Cmd {
	gen := m.gen
	var s *serverState
	if index >= 0 && index < len(m.servers) {
		s = m.servers[index]
	}
	return func() tea.Msg {
		out := loginDoneMsg{gen: gen, index: index}
		if s == nil || s.api == nil {
			out.err = "server profile has an invalid origin"
			return out
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := s.api.Login(ctx, status, password); err != nil {
			out.err = err.Error()
		}
		out.warning = s.api.rememberWarning()
		return out
	}
}

func (m *tuiModel) spawnCmd(cap spawnCapture) tea.Cmd {
	gen := m.gen
	s := m.serverForOrigin(cap.origin)
	return func() tea.Msg {
		out := spawnDoneMsg{gen: gen, capture: cap}
		if s == nil {
			out.err = "the captured server is no longer available"
			return out
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		req := SpawnRequest{
			Coder:        cap.coder,
			Dir:          launchDir(cap),
			Workspace:    cap.project,
			SessionID:    cap.sessionID,
			Title:        cap.title,
			OpenCodeMini: cap.mini,
			Cols:         uint16(cap.cols),
			Rows:         uint16(cap.rows),
		}
		applyPiAgentSpawn(&req, cap.psi)
		resp, err := s.api.Spawn(ctx, req)
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.resp = resp
		return out
	}
}

func launchDir(cap spawnCapture) string {
	if cap.worktree != "" {
		return cap.worktree
	}
	return cap.project
}

func (m *tuiModel) deletePaneCmd(key paneKey, captured ...*apiClient) tea.Cmd {
	s := m.serverForOrigin(key.Origin)
	if len(captured) > 0 && captured[0] != nil {
		s = &serverState{api: captured[0]}
	}
	return func() tea.Msg {
		out := deleteDoneMsg{key: key}
		if s == nil {
			out.err = "the pane origin is no longer available"
			return out
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := s.api.DeleteTerminal(ctx, key.ID); err != nil {
			out.err = err.Error()
		}
		return out
	}
}

func (m *tuiModel) sessionsCmd(index int, coder, dir string) tea.Cmd {
	gen := m.gen
	var s *serverState
	if index >= 0 && index < len(m.servers) {
		s = m.servers[index]
	}
	return func() tea.Msg {
		out := sessionsLoadedMsg{gen: gen, index: index, coder: coder, dir: dir}
		if s == nil || s.api == nil {
			out.err = "server profile has an invalid origin"
			return out
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		items, err := s.api.ListSessions(ctx, coder, dir)
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.items = items
		return out
	}
}

func (m *tuiModel) diffCmd(origin, project string) tea.Cmd {
	gen := m.gen
	s := m.serverForOrigin(origin)
	return func() tea.Msg {
		out := diffLoadedMsg{gen: gen, origin: origin, project: project}
		if s == nil || s.api == nil {
			out.err = "the diff origin is no longer available"
			return out
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		commits, err := s.api.Commits(ctx, project)
		if err != nil {
			out.err = err.Error()
			return out
		}
		out.commits = commits
		return out
	}
}

// ---- Update ----

func (m *tuiModel) Update(msg tea.Msg) (model tea.Model, cmd tea.Cmd) {
	// Real interaction wakes the active pane's presentation rate, including
	// chrome/compose input. Mere pointer motion and backend output do not.
	switch msg.(type) {
	case tea.KeyPressMsg, tea.PasteMsg, tea.MouseClickMsg, tea.MouseWheelMsg, tea.FocusMsg, tea.WindowSizeMsg:
		if tab := m.activeTabModel(); tab != nil && tab.actor != nil {
			tab.actor.noteInteraction(time.Now())
		}
	}
	if cmd := m.forwardComposeMsg(msg); cmd != nil {
		return m, cmd
	}
	oldCols, oldRows := m.terminalSize()
	oldReaderOrigin, oldReaderDir := m.currentOrigin(), m.markdownDir()
	defer func() {
		if m.diff.open && m.diff.markdown && (m.currentOrigin() != oldReaderOrigin || m.markdownDir() != oldReaderDir) {
			cmd = tea.Batch(cmd, m.refreshMarkdownList())
		}
		if c, r := m.terminalSize(); c != oldCols || r != oldRows {
			m.relayout()
		}
	}()
	switch msg := msg.(type) {
	case tea.FocusMsg:
		if tab := m.activeTabModel(); tab != nil && tab.actor != nil {
			tab.actor.sendFocus(true)
			m.resizeActivePane()
		}
		return m, nil
	case tea.BlurMsg:
		if tab := m.activeTabModel(); tab != nil && tab.actor != nil {
			tab.actor.sendFocus(false)
		}
		return m, nil
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		m.ready = true
		m.relayout()
		m.resizeActivePane()
		if d := m.current(); d != nil && d.loaded && !d.needAuth && d.err == "" && !m.cliApplied {
			return m.applyServerLoaded(serverLoadedMsg{gen: m.gen, index: m.active, identity: d.identity, coders: d.coders, panes: d.panes, health: d.health})
		}
		if m.diff.open && m.diff.markdown {
			return m, m.reflowMarkdown()
		}
		return m, nil
	case chromeEscapeExpiredMsg:
		if msg.token == m.chromeEscToken && !m.chromeEscAt.IsZero() {
			if m.modal.kind == modalNone && m.focus != focusTerminal {
				m.focus = focusTerminal
			}
			m.chromeEscAt = time.Time{}
		}
		return m, nil
	case msgCPUPoll:
		return m, tea.Batch(m.cpuPollCmd(), m.cpuPollTick())
	case msgCPUResult:
		return m, m.applyCPUResult(msg)
	case msgIdentityResult:
		return m, m.applyIdentityResult(msg)
	case msgCPUPulse:
		if time.Now().Before(m.cpuPulseUntil) {
			return m, tea.Tick(cpuPulseStep, func(time.Time) tea.Msg { return msgCPUPulse{} })
		}
		return m, nil
	case msgPaneEvent:
		cmd := m.handlePaneEvent(msg.ev)
		return m, tea.Batch(m.waitEvent(), cmd)
	case tea.KeyPressMsg:
		return m.handleKey(msg)
	case tea.KeyReleaseMsg:
		return m.handleKeyRelease(msg)
	case tea.PasteMsg:
		return m.handlePaste(msg)
	case tea.MouseMsg:
		return m.handleMouse(msg)
	case serverLoadedMsg:
		return m.applyServerLoaded(msg)
	case loginDoneMsg:
		return m.applyLoginDone(msg)
	case spawnDoneMsg:
		return m.applySpawnDone(msg)
	case deleteDoneMsg:
		return m.applyDeleteDone(msg)
	case sessionsLoadedMsg:
		return m.applySessionsLoaded(msg)
	case diffLoadedMsg:
		return m.applyDiffLoaded(msg)
	case diffContentLoadedMsg:
		return m.applyDiffContentLoaded(msg)
	case markdownLoadedMsg:
		return m.applyMarkdownLoaded(msg)
	case storeDoneMsg:
		return m.applyStoreDone(msg)
	case paneActionDoneMsg:
		return m.applyPaneActionDone(msg)
	case reloadedProfilesMsg:
		return m.applyReloadedProfiles(msg)
	case consoleResetMsg:
		return m.applyConsoleReset(msg)
	case worktreesMsg:
		return m.applyWorktrees(msg)
	case bridgePanelMsg:
		return m, m.handleBridgePanelMsg(msg)
	case bridgeActionMsg:
		return m, m.handleBridgeActionMsg(msg)
	case composeRecallMsg:
		return m, m.applyRecallMsg(msg)
	case syncLoadedMsg:
		return m, m.handleSyncLoadedMsg(msg)
	case syncMutationMsg:
		return m, m.handleSyncMutationMsg(msg)

	case msgCloseExpired:
		return m.applyCloseExpired(msg)
	}
	return m, nil
}

func (m *tuiModel) applyServerLoaded(msg serverLoadedMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen {
		return m, nil
	}
	origin := m.originFor(msg.index)
	if origin == "" {
		return m, nil
	}
	d := m.data[origin]
	if d == nil {
		d = &serverData{}
		m.data[origin] = d
	}
	d.health = msg.health
	m.servers[msg.index].health = msg.health
	d.loaded = true
	d.err = msg.err
	d.needAuth = msg.needAuth
	d.auth = msg.auth
	d.loginWarning = msg.warning
	if msg.identity.present() {
		d.identity = msg.identity
		if msg.index >= 0 && msg.index < len(m.servers) && m.servers[msg.index] != nil {
			m.servers[msg.index].identity = msg.identity
		}
		m.recordServerTheme(origin, msg.identity.Theme)
	}
	if msg.err != "" {
		m.setStatus(msg.err, true)
		return m, nil
	}
	if msg.needAuth {
		d.needAuth = true
		m.openPassword(msg.index, msg.auth)
		return m, nil
	}
	d.coders = msg.coders
	d.panes = msg.panes
	// The active server selection is only meaningful for the server the
	// result belongs to; stale results cannot change another server's view.
	if msg.index != m.active {
		return m, nil
	}
	m.chooseStartupProject()
	m.reconcileTabs(msg.panes)
	if !m.quitOnce {
		m.restoreIntent()
		m.quitOnce = true
	}
	m.restoreCoderSelection()
	if !m.cliApplied && (m.cfg.NewPane || m.cfg.Pane != "") {
		m.activeTab[origin] = -1 // No input may reach an incidental pane during direct entry.
	} else {
		m.activateCurrentTab()
	}
	if !m.cliApplied && m.cfg.Coder != "" {
		for i, c := range d.coders {
			if c.ID == m.cfg.Coder {
				m.coderIdx = i
				d.coderID = c.ID
				break
			}
		}
	}
	var cmds []tea.Cmd
	cmds = append(cmds, m.refreshSessions())
	if m.cliApplied {
		return m, tea.Batch(cmds...)
	}
	if c, r := m.terminalSize(); c <= 0 || r <= 0 {
		return m, tea.Batch(cmds...)
	}
	m.cliApplied = true
	if m.cfg.Diff {
		m.diff.open = true
		cmds = append(cmds, m.refreshDiff())
	}
	if m.cfg.Worktrees {
		cmds = append(cmds, m.openWorktreeModal())
	}
	if m.cfg.Pane != "" {
		if cmd := m.openPaneDirect(m.cfg.Pane); cmd != nil {
			cmds = append(cmds, cmd)
		}
	} else if m.cfg.NewPane && m.cfg.Coder != "" {
		cmds = append(cmds, m.spawnForCoder(m.cfg.Coder, false, "", m.psiAgentFor(m.cfg.Coder)))
	}
	return m, tea.Batch(cmds...)
}

func (m *tuiModel) applyLoginDone(msg loginDoneMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen {
		return m, nil
	}
	if msg.index != m.active || m.modal.kind != modalPassword || m.modal.index != msg.index {
		return m, nil
	}
	if msg.err != "" {
		if m.modal.kind == modalPassword {
			m.modal.err = msg.err
			m.modal.busy = false
			return m, nil
		}
		m.setStatus(msg.err, true)
		return m, nil
	}
	m.closeModal()
	m.setStatus("", false)
	if msg.warning != "" {
		m.setStatus("signed in; could not remember login: "+msg.warning, true)
	}
	return m, m.loadServerCmd(msg.index)
}

func (m *tuiModel) applySpawnDone(msg spawnDoneMsg) (tea.Model, tea.Cmd) {
	// The process already exists even if the user switched context during POST.
	// Retain it under the captured origin, but never steal focus with a stale result.
	index := -1
	for i, s := range m.servers {
		if s.api != nil && s.api.base.String() == msg.capture.origin {
			index = i
			break
		}
	}
	if index >= 0 {
		m.pendingSpawn[msg.capture.origin] = false
	}
	if msg.err != "" {
		m.setStatus("spawn failed: "+msg.err, true)
		return m, nil
	}
	if msg.resp.PaneID == "" {
		m.setStatus("spawn returned no pane ID", true)
		return m, nil
	}
	if index < 0 {
		m.setStatus("pane spawned on a server that is no longer listed", false)
		return m, nil
	}
	tab := m.ensureTab(msg.capture.origin, msg.resp.PaneID, msg.capture)
	tab.startupInput = msg.capture.startupInput
	tab.fresh = msg.capture.sessionID == "" // Compatibility with synthetic/older spawn replies.
	if msg.resp.NewPane != nil {
		tab.fresh = *msg.resp.NewPane
	}
	if msg.resp.OpenCodeMode != "" {
		tab.view.OpenCodeMode = msg.resp.OpenCodeMode
	}
	// Focus only when the capture still belongs to the active server.
	if index == m.active && msg.gen == m.gen {
		m.activateTab(msg.capture.origin, tab)
		m.focus = focusTerminal
	}
	if msg.gen == m.gen {
		m.setStatus("", false)
	}
	// Refresh the sidebar without changing the captured launch target.
	return m, tea.Batch(m.loadServerCmd(index), m.refreshDiff())
}

func (m *tuiModel) applyDeleteDone(msg deleteDoneMsg) (tea.Model, tea.Cmd) {
	if msg.err != "" {
		if tab := m.findTab(msg.key); tab != nil {
			tab.finalizing = false
		}
		m.setStatus("final close failed; the server process may still be alive: "+msg.err, true)
		return m, nil
	}
	m.removeTabEverywhere(msg.key)
	m.setStatus("closed", false)
	return m, m.loadServerCmd(m.active)
}

func (m *tuiModel) applySessionsLoaded(msg sessionsLoadedMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen || msg.index != m.active {
		return m, nil
	}
	d := m.data[m.originFor(msg.index)]
	if d == nil {
		return m, nil
	}
	if msg.coder != m.selectedCoderID() || msg.dir != m.contextDir() {
		// A late list result cannot overwrite another context.
		return m, nil
	}
	if msg.err != "" {
		d.sessions = nil
		m.setStatus("sessions: "+msg.err, true)
		return m, nil
	}
	d.sessions = msg.items
	d.sessionsCoder = msg.coder
	d.sessionsDir = msg.dir
	if m.sessionCursor >= len(msg.items) {
		m.sessionCursor = max(0, len(msg.items)-1)
	}
	return m, nil
}

func (m *tuiModel) applyDiffLoaded(msg diffLoadedMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen || msg.origin != m.currentOrigin() || msg.project != m.contextDir() {
		return m, nil
	}
	m.diff.loading = false
	m.diff.origin = msg.origin
	m.diff.project = msg.project
	if msg.err != "" {
		m.diff.err = msg.err
		m.diff.commits = nil
		m.diff.cursor = 0
		return m, nil
	}
	m.diff.err = ""
	m.diff.commits = msg.commits
	m.diff.cursor = min(m.diff.cursor, max(0, len(msg.commits)-1))
	return m, nil
}

func (m *tuiModel) applyPaneActionDone(msg paneActionDoneMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen {
		return m, nil
	}
	if msg.err != "" {
		if m.modal.kind == modalRenamePane {
			m.modal.busy = false
			m.modal.err = msg.err
			return m, nil
		}
		m.setStatus(msg.err, true)
		return m, nil
	}
	if m.modal.kind == modalRenamePane {
		m.closeModal()
	}
	if msg.status != "" {
		m.setStatus(msg.status, false)
	}
	// Refresh pane metadata without disturbing attachments.
	return m, m.loadServerCmd(m.active)
}

func (m *tuiModel) applyStoreDone(msg storeDoneMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen {
		return m, nil
	}
	if msg.err != "" {
		if m.modal.kind == modalAddServer || m.modal.kind == modalRenameServer {
			m.modal.busy = false
			m.modal.err = msg.err
			return m, nil
		}
		m.setStatus(msg.err, true)
		return m, nil
	}
	if m.modal.kind == modalAddServer || m.modal.kind == modalRenameServer {
		m.closeModal()
	}
	if msg.status != "" {
		m.setStatus(msg.status, false)
	}
	if msg.reload {
		return m, m.reloadServersCmd()
	}
	return m, nil
}

func (m *tuiModel) applyCloseExpired(msg msgCloseExpired) (tea.Model, tea.Cmd) {
	tab := m.findTab(msg.key)
	if tab == nil || !tab.closing || tab.token != msg.token {
		return m, nil
	}
	tab.closing = false
	tab.finalizing = true
	return m, m.deletePaneCmd(msg.key, msg.api)
}

func (m *tuiModel) handlePaneEvent(ev paneEvent) tea.Cmd {
	tab := m.findTab(ev.Key)
	if tab == nil || (ev.Actor != nil && tab.actor != ev.Actor) {
		return nil
	}
	switch ev.Kind {
	case paneOutput:
		tab.unread = tab.key != m.activeTabKeyOrZero()
		// Snapshot notifications are already paced by the pane actor. A
		// delayed model tick does not throttle View (Tea calls it after every
		// Update); it only adds an extra redraw and wakeup.
	case paneStatus:
		tab.status = ev.Status
		if ev.Status == "connected" {
			tab.status = ""
			if tab.startupInput != "" && tab.actor != nil {
				input := tab.startupInput
				tab.startupInput = ""
				tab.actor.enqueueInput([]byte(input))
			}
		}
	case paneError:
		m.setStatus(ev.Status, true)
	case paneExited:
		delete(m.actors, tab.key)
		tab.exited = true
		tab.exitCode = ev.Code
		tab.unread = true
		m.setStatus(fmt.Sprintf("%s exited (%d)", tab.label(), ev.Code), ev.Code != 0)
		if m.directExit && tab.key == m.activeTabKeyOrZero() {
			return tea.Quit
		}
	case paneMetadata:
		// An OSC title is the window-title convention of whatever runs in
		// the pane: cmd.exe titles the console with the running command's
		// C:\... path, and shells elsewhere use the cwd. It is adopted only
		// for a pane nobody has named, and never when it is a path: the
		// server's title (spawn name, session title, user rename) stands.
		if ev.Title != "" && tab.title == "" && tab.view.Title == "" &&
			!metadataTitleIsPath(ev.Title) {
			tab.title = sanitizeMetadata(ev.Title)
		}
	case paneBridge:
		snap := ev.Bridge
		tab.bridge = &snap
	}
	return nil
}

func (m *tuiModel) setStatus(s string, isErr bool) {
	m.status = s
	m.statusErr = isErr
}

func (m *tuiModel) reloadServersCmd() tea.Cmd {
	gen := m.gen
	store := m.store
	cfg := m.cfg
	return func() tea.Msg {
		profiles, selected, err := loadServerProfiles(cfg)
		if err != nil {
			return storeDoneMsg{gen: gen, err: err.Error()}
		}
		return reloadedProfilesMsg{gen: gen, profiles: profiles, selected: selected, store: store}
	}
}

type reloadedProfilesMsg struct {
	gen      int
	profiles []desktopProfile
	selected int
	store    *desktopStore
}

func (m *tuiModel) applyReloadedProfiles(msg reloadedProfilesMsg) (tea.Model, tea.Cmd) {
	if msg.gen != m.gen {
		return m, nil
	}
	currentOrigin := m.currentOrigin()
	old := m.servers
	var next []*serverState
	selected := -1
	for _, p := range msg.profiles {
		api, _ := newAPIClient(p.Origin)
		var state *serverState
		for _, prev := range old {
			if prev.profile.ID == p.ID && prev.profile.Origin == p.Origin {
				state = prev
				break
			}
		}
		if state == nil {
			state = &serverState{api: api}
		}
		state.profile = p
		if currentOrigin != "" && api != nil && api.base.String() == currentOrigin {
			selected = len(next)
		}
		next = append(next, state)
	}
	if selected < 0 && msg.selected >= 0 && msg.selected < len(next) {
		// The outgoing origin disappeared (removed or renamed). Follow the
		// shared last-used selection instead of leaving no active server.
		selected = msg.selected
	}
	m.gen++ // Reject index-addressed results from the outgoing rail snapshot.
	m.active = selected
	m.servers = next
	if m.currentOrigin() != currentOrigin {
		m.project, m.worktree = "", ""
		m.coderIdx = 0
		m.quitOnce = false
	}
	// A freshly added server has no loaded data; connect to it immediately
	// so the rail never shows an inert entry.
	origin := m.currentOrigin()
	if origin != "" {
		return m, m.loadServerCmd(m.active)
	}
	return m, nil
}

// resizeActivePane pushes the current widget geometry to the active pane.
func (m *tuiModel) resizeActivePane() {
	key, ok := m.activeTabKey()
	if !ok {
		return
	}
	tab := m.findTab(key)
	if tab == nil || tab.actor == nil {
		return
	}
	cols, rows := m.terminalSize()
	if cols <= 0 || rows <= 0 {
		return
	}
	tab.actor.forceResize(cols, rows)
}

// ---- tabs ----

func (m *tuiModel) ensureTab(origin, paneID string, cap spawnCapture) *paneTab {
	for _, t := range m.tabs[origin] {
		if t.key.ID == paneID && t.key.Origin == origin {
			return t
		}
	}
	tab := &paneTab{
		key:   paneKey{Origin: origin, ID: paneID},
		title: cap.title,
		coder: cap.coder,
		dir:   launchDir(cap),
		view: TerminalView{
			ID: paneID, Dir: launchDir(cap), Coder: cap.coder, Title: cap.title,
			Workspace: cap.project, OpenCodeMode: modeForMini(cap.mini),
		},
	}
	m.tabs[origin] = append(m.tabs[origin], tab)
	return tab
}

func modeForMini(mini bool) string {
	if mini {
		return "mini"
	}
	return ""
}

func (m *tuiModel) findTab(key paneKey) *paneTab {
	for _, tabs := range m.tabs {
		for _, t := range tabs {
			if t.key == key {
				return t
			}
		}
	}
	return nil
}

func (m *tuiModel) activeTabKey() (paneKey, bool) {
	origin := m.currentOrigin()
	tabs := m.tabs[origin]
	i := m.activeTab[origin]
	if i < 0 || i >= len(tabs) {
		return paneKey{}, false
	}
	return tabs[i].key, true
}

// reconcileTabs merges the server's live pane list into the tab order. Tabs
// already known keep their position and actor; new live panes append. Panes
// that vanished from the server are marked exited, never silently dropped.
func (m *tuiModel) reconcileTabs(panes []TerminalView) {
	origin := m.currentOrigin()
	if origin == "" {
		return
	}
	activeKey, hadActive := m.activeTabKey()
	existing := m.tabs[origin]
	seen := map[string]bool{}
	var next []*paneTab
	for _, t := range existing {
		if t.key.Origin != origin {
			next = append(next, t)
			continue
		}
		found := false
		for _, p := range panes {
			if p.ID == t.key.ID {
				found = true
				t.view = p
				t.title = p.Title
				if t.coder == "" {
					t.coder = p.Coder
				}
				if t.dir == "" {
					t.dir = p.Dir
				}
				break
			}
		}
		if !found && !t.attached {
			// It was only a listed pane; it no longer exists.
			continue
		}
		if !found && t.attached && !t.exited {
			t.exited = true
		}
		next = append(next, t)
		seen[t.key.ID] = true
	}
	for _, p := range panes {
		if seen[p.ID] {
			continue
		}
		// Live panes belong to the server, not the selected sidebar project.
		next = append(next, &paneTab{
			key:   paneKey{Origin: origin, ID: p.ID},
			view:  p,
			title: p.Title,
			coder: p.Coder,
			dir:   p.Dir,
		})
	}
	m.tabs[origin] = next
	// Keep the active index pointing at the same pane where possible.
	if hadActive {
		for i, t := range next {
			if t.key == activeKey {
				m.activeTab[origin] = i
				return
			}
		}
	}
	if m.activeTab[origin] >= len(next) {
		m.activeTab[origin] = len(next) - 1
	}
	if m.activeTab[origin] < 0 && len(next) > 0 {
		m.activeTab[origin] = 0
	}
}

func (m *tuiModel) activateTab(origin string, tab *paneTab) bool {
	if m.compose.open && m.compose.tab != tab.key {
		m.closeCompose() // draft kept on the old tab
	}
	if tab.actor != nil && !tab.exited {
		select {
		case <-tab.actor.done:
			tab.actor.close()
			tab.actor = nil
			tab.attached = false
			delete(m.actors, tab.key)
		default:
		}
	}
	for i, t := range m.tabs[origin] {
		if t == tab {
			m.activeTab[origin] = i
			break
		}
	}
	if tab.actor == nil && !tab.exited {
		m.attachTab(tab)
	} else {
		m.resizeActivePane()
	}
	return m.syncTabContext(tab)
}

// attachTab creates the pane actor for a listed live pane. Attaching replays
// the recording at the widget geometry; it never spawns or resumes a process.
func (m *tuiModel) attachTab(tab *paneTab) {
	s := m.serverForOrigin(tab.key.Origin)
	if s == nil || s.api == nil {
		return
	}
	cols, rows := m.terminalSize()
	if cols <= 0 || rows <= 0 {
		return
	}
	spec := paneSpec{
		Key:          tab.key,
		Title:        tab.label(),
		Coder:        tab.coder,
		Dir:          tab.dir,
		Workspace:    tab.view.Workspace,
		OpenCodeMode: tab.view.OpenCodeMode,
		Fresh:        tab.fresh,
		Cols:         cols,
		Rows:         rows,
	}
	if len(m.actors) >= 16 {
		m.setStatus("16 attached panes: detach an inactive tab with Ctrl-] D before attaching another", true)
		return
	}
	actor, err := newPaneActor(context.Background(), s.api, spec, m.events, m.build)
	if err != nil {
		m.setStatus("attach: "+err.Error(), true)
		return
	}
	tab.actor = actor
	tab.attached = true
	m.actors[tab.key] = actor
	tab.status = "attaching"
}

func (m *tuiModel) closeTab(tab *paneTab, final bool) tea.Cmd {
	if tab.finalizing {
		return nil
	}
	if tab.closing && !final {
		// A second explicit close terminates the process immediately.
		final = true
	}
	if !final {
		tab.closing = true
		tab.token++
		tab.closeAt = time.Now().Add(3 * time.Second)
		var syncCmd tea.Cmd
		if tab.key == m.activeTabKeyOrZero() {
			m.activeTab[tab.key.Origin] = -1
			for i, candidate := range m.tabs[tab.key.Origin] {
				if candidate != tab && !candidate.closing && !candidate.finalizing {
					m.activeTab[tab.key.Origin] = i
					break
				}
			}
			syncCmd = m.activateCurrentTab()
		}
		m.setStatus("closed tab; click [u] undo or press Ctrl-] u within 3 seconds", false)
		token := tab.token
		key := tab.key
		var api *apiClient
		if s := m.serverForOrigin(key.Origin); s != nil {
			api = s.api
		}
		expire := tea.Tick(3*time.Second, func(time.Time) tea.Msg {
			return msgCloseExpired{key: key, token: token, api: api}
		})
		if syncCmd != nil {
			return tea.Batch(expire, syncCmd)
		}
		return expire
	}
	tab.closing = false
	tab.finalizing = true
	// Retain the actor during the request: a failed DELETE must not pretend
	// that the server process or its connection has disappeared.
	return m.deletePaneCmd(tab.key)
}

func (m *tuiModel) undoClose(tab *paneTab) tea.Cmd {
	tab.closing = false
	tab.token++
	var syncCmd tea.Cmd
	if m.activateTab(tab.key.Origin, tab) {
		syncCmd = tea.Batch(m.refreshSessions(), m.refreshDiff(), m.persistIntent())
	}
	m.setStatus("restored "+tab.label(), false)
	return syncCmd
}

func (m *tuiModel) removeTabEverywhere(key paneKey) {
	origin := key.Origin
	tabs := m.tabs[origin]
	for i, t := range tabs {
		if t.key != key {
			continue
		}
		if t.actor != nil {
			t.actor.close()
		}
		delete(m.actors, key)
		m.tabs[origin] = append(tabs[:i], tabs[i+1:]...)
		if m.activeTab[origin] >= len(m.tabs[origin]) {
			m.activeTab[origin] = len(m.tabs[origin]) - 1
		}
		break
	}
}

// ---- project / coder context ----

func (m *tuiModel) selectedCoderID() string {
	d := m.current()
	if d == nil || len(d.coders) == 0 {
		return ""
	}
	if m.coderIdx < 0 || m.coderIdx >= len(d.coders) {
		m.coderIdx = 0
	}
	return d.coders[m.coderIdx].ID
}

func (m *tuiModel) selectedCoder() (CoderDescriptor, bool) {
	d := m.current()
	if d == nil || len(d.coders) == 0 {
		return CoderDescriptor{}, false
	}
	if m.coderIdx < 0 || m.coderIdx >= len(d.coders) {
		m.coderIdx = 0
	}
	return d.coders[m.coderIdx], true
}

// contextDir is the effective backend directory: the selected worktree when
// one is chosen, otherwise the selected project. Sessions, diff, and
// Markdown all follow this directory, mirroring the website's activeCWD.
func (m *tuiModel) contextDir() string {
	if m.worktree != "" {
		return m.worktree
	}
	return m.project
}

// syncTabContext mirrors the website's tab switch: the active terminal's
// workspace, cwd, and coder become the selected project, worktree, and
// coder. It returns true when the visible context changed and the
// Sessions/Diff/Markdown panels need a refresh.
func (m *tuiModel) syncTabContext(tab *paneTab) bool {
	if tab == nil {
		return false
	}
	if tab.key.Origin != m.currentOrigin() {
		return false
	}
	workspace := tab.view.Workspace
	cwd := tab.view.Dir
	if cwd == "" {
		cwd = tab.dir
	}
	coder := tab.coder
	if coder == "" {
		coder = tab.view.Coder
	}
	if workspace == "" {
		if cwd != "" {
			workspace = cwd
		} else {
			// No directory info; still sync the coder below.
			workspace = m.project
			if workspace == "" {
				return m.syncTabCoder(coder)
			}
		}
	}
	newProject := workspace
	newWorktree := ""
	if cwd != "" && !MatchDir(cwd, workspace) {
		newWorktree = cwd
	}
	changed := false
	if newProject != "" && newProject != m.project {
		m.project = newProject
		changed = true
	}
	if newWorktree != m.worktree {
		m.worktree = newWorktree
		changed = true
	}
	if m.syncTabCoder(coder) {
		changed = true
	}
	return changed
}

func (m *tuiModel) syncTabCoder(coder string) bool {
	if coder == "" {
		return false
	}
	d := m.current()
	if d == nil || len(d.coders) == 0 {
		return false
	}
	for i, c := range d.coders {
		if c.ID == coder {
			if m.coderIdx != i {
				m.coderIdx = i
				d.coderID = coder
				return true
			}
			if d.coderID != coder {
				d.coderID = coder
			}
			return false
		}
	}
	return false
}

// Restore by stable ID, including after the server reorders its catalog.
// In-session state wins over older disk state. Missing coders use the current
// advertised default rather than an unrelated remembered list index.
func (m *tuiModel) restoreCoderSelection() {
	d := m.current()
	if d == nil {
		return
	}
	id := d.coderID
	if id == "" {
		if intent := m.intentFor(m.active); intent != nil {
			id = intent.Coder
		}
	}
	m.coderIdx = 0
	for i, coder := range d.coders {
		if coder.ID == id {
			m.coderIdx = i
			break
		}
	}
	d.coderID = m.selectedCoderID()
}

// chooseStartupProject follows the website fallback order without a blocking
// project picker: remembered project, advertised active_cwd, first workspace.
func (m *tuiModel) chooseStartupProject() {
	d := m.current()
	if d == nil {
		return
	}
	if m.project != "" && m.projectValid() {
		return
	}
	if intent := m.intentFor(m.active); intent != nil && intent.Project != "" {
		if m.projectExists(intent.Project) {
			m.project = intent.Project
			m.worktree = intent.Worktree
			return
		}
	}
	if d.identity.ActiveCwd != "" {
		m.project = d.identity.ActiveCwd
		return
	}
	if len(d.identity.Workspaces) > 0 {
		m.project = d.identity.Workspaces[0]
		return
	}
	m.project = ""
}

func (m *tuiModel) projectExists(dir string) bool {
	d := m.current()
	if d == nil {
		return false
	}
	for _, w := range d.identity.Workspaces {
		if strings.TrimRight(w, "/") == strings.TrimRight(dir, "/") {
			return true
		}
	}
	for _, p := range d.panes {
		if MatchDir(p.Dir, dir) {
			return true
		}
	}
	// An absolute server path is validated by the server, not by a local
	// existence check. Accept it as a remembered context.
	return serverAbsolutePath(dir)
}

func (m *tuiModel) projectValid() bool { return m.project != "" }

func (m *tuiModel) refreshSessions() tea.Cmd {
	coder := m.selectedCoderID()
	dir := m.contextDir()
	if coder == "" || dir == "" {
		return nil
	}
	d := m.current()
	if d != nil && d.sessionsCoder == coder && d.sessionsDir == dir {
		return nil
	}
	m.sessionCursor = 0
	return m.sessionsCmd(m.active, coder, dir)
}

// ---- modal helpers ----

func (m *tuiModel) closeModal() { m.modal = modalState{} }

// Context pickers filter Sessions; accepting one is not a request to enter
// the existing terminal (which may belong to a different project/coder).
func (m *tuiModel) finishContextSelection() {
	m.closeModal()
	if m.focus == focusTerminal {
		m.focus = focusSessions
	}
}

func (m *tuiModel) openAddServer() {
	m.modal.open(modalAddServer, "Add Phi server")
	m.modal.help = "URL or several URLs; desktop normalization applies"
}

func (m *tuiModel) openRenameServer() {
	s := m.currentServer()
	if s == nil {
		return
	}
	m.modal.open(modalRenameServer, "Rename server")
	m.modal.index = m.active
	m.modal.field.set(s.profile.Name)
}

// openRenamePane renames one tab through the server's title endpoint.
func (m *tuiModel) openRenamePane() {
	tab := m.activeTabModel()
	if tab == nil {
		return
	}
	m.modal.open(modalRenamePane, "Rename tab")
	m.modal.field.set(tab.label())
}

func (m *tuiModel) openPassword(index int, status authStatus) {
	m.modal.open(modalPassword, "Phi server password")
	m.modal.index = index
	m.modal.masked = true
	m.modal.origin = ""
	m.modal.auth = status
}

func (m *tuiModel) openProjectModal() {
	d := m.current()
	if d == nil {
		return
	}
	m.modal.open(modalProject, "Project")
	m.modal.cursor = -1
	m.modal.items = nil
	for _, w := range d.identity.Workspaces {
		m.modal.items = append(m.modal.items, modalItem{label: menuLabel(w), value: w})
	}
	for _, p := range d.panes {
		if !serverAbsolutePath(p.Dir) {
			continue
		}
		dup := false
		for _, it := range m.modal.items {
			if it.value == p.Dir {
				dup = true
			}
		}
		if !dup {
			m.modal.items = append(m.modal.items, modalItem{label: menuLabel(p.Dir), value: p.Dir})
		}
	}
	m.modal.field.set(m.project)
	m.modal.help = "choose a workspace or type an absolute server path"
}

func (m *tuiModel) openCoderModal() {
	d := m.current()
	if d == nil {
		return
	}
	m.modal.open(modalCoder, "Coder")
	for i, c := range d.coders {
		mark := ""
		if i == m.coderIdx {
			mark = "● "
		}
		m.modal.items = append(m.modal.items, modalItem{label: mark + menuLabel(c.Name), value: c.ID})
	}
	m.modal.cursor = m.coderIdx
}

func (m *tuiModel) openWorktreeModal() tea.Cmd {
	s := m.currentServer()
	if s == nil || s.api == nil {
		return nil
	}
	origin := s.api.base.String()
	project := m.project
	gen := m.gen
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		items, err := s.api.Worktrees(ctx, project)
		if err != nil {
			return storeDoneMsg{gen: gen, err: "worktrees: " + err.Error()}
		}
		return worktreesMsg{gen: gen, origin: origin, project: project, items: items}
	}
}

type worktreesMsg struct {
	gen     int
	origin  string
	project string
	items   []Worktree
}

func (m *tuiModel) openHelp() {
	m.modal.open(modalHelp, "phic help")
	m.modal.help = `Prefix: Ctrl-]   (Ctrl-] Ctrl-] sends a literal prefix)

  Ctrl-] 1..9     switch server
  Ctrl-] b        focus server rail
  Ctrl-] s        focus sessions
  Ctrl-] B        hide/show Sessions sidebar
  Ctrl-] T        launch btop in a fresh Shell pane
  Ctrl-] R        refresh/redraw console
  [ / ]           resize the focused Sessions/reader panel
  Drag divider    resize Sessions/reader
  Esc twice       Quit dialog in client chrome (q confirms)
  Ctrl-] t        focus tabs
  Ctrl-] x        close active terminal (3s Undo)
  Ctrl-] u        undo the most recent close
  Ctrl-] d        toggle reader panel (Diff / Markdown)
  Ctrl-] M        Markdown file list and viewer
  Ctrl-] h        recording browser
  Ctrl-] PgUp     open local terminal scrollback
  Ctrl-] End      return to live output
  Ctrl-] p        project context
  Ctrl-] w        worktree context
  Ctrl-] c        coder selector
  Ctrl-] n        new session (OpenCode offers Open Mini)
  Ctrl-] e        compose input box (Enter sends, ↑ recalls Pi history)
  Ctrl-] o        new OpenCode Mini session
  Ctrl-] S        new Shell session
  Ctrl-] m        rename server
  Ctrl-] P        Pi controls (models, thinking, skills,
                  compact, reload) for the active Pi pane
  Ctrl-] Y        sync board (list, read, write, delete)
  Ctrl-] a        add server
  Ctrl-] r        reload servers
  Ctrl-] y        copy diff
  Ctrl-] ?        this help
  Ctrl-] q        quit phic

Sessions sidebar: n new, A Pi/Psi agent toggle, c coder,
p project, w worktree, r refresh, / search, ? this help.
New and resumed Pi sessions follow the agent toggle.

Tab strip: [x] soft close with 3s [u] undo, [X] final close,
[r] rename, [p] pin, [m] mark.
Switching tabs syncs project, worktree, coder, sessions, diff,
and Markdown to the active terminal.

In terminal focus: Tab, arrows, digits, Escape, and Ctrl-C go to the
backend. Wheel scrolling stays within the local 10,000-row buffer.
Ctrl-] PgUp opens local scrollback; Ctrl-] End returns to live output.
Application chrome: Tab cycles regions, Enter activates,
Esc returns to terminal focus; Esc twice in chrome opens the Quit dialog.`

	m.modal.help = strings.TrimRight(m.modal.help, "\n")
}

func (m *tuiModel) openHistory() tea.Cmd {
	if tab := m.activeTabModel(); tab != nil && tab.actor != nil {
		tab.actor.loadHistory()
		m.focus = focusTerminal
	}
	return nil
}

// ---- layout ----

type rect struct{ X, Y, W, H int }

func (r rect) empty() bool { return r.W <= 0 || r.H <= 0 }

func (m *tuiModel) showSidebar() bool { return m.width >= 80 && !m.sidebarHidden }

func (m *tuiModel) showDiffPanel() bool {
	if !m.diff.open {
		return false
	}
	return m.width >= 120
}

func (m *tuiModel) relayout() {
	cols, rows := m.terminalSize()
	if cols <= 0 || rows <= 0 {
		return
	}
	key, ok := m.activeTabKey()
	if !ok {
		return
	}
	tab := m.findTab(key)
	if tab == nil {
		m.activateCurrentTab()
		return
	}
	if tab.actor == nil {
		m.attachTab(tab)
		return
	}
	tab.actor.resize(cols, rows)
}

// terminalSize computes the inner widget geometry for the terminal panel.
func (m *tuiModel) terminalSize() (int, int) {
	sidebar := 0
	if m.showSidebar() {
		sidebar = m.sessionPanelWidth()
	}
	diff := 0
	if m.showDiffPanel() {
		diff = m.readerPanelWidth()
	}
	w := m.width - sidebar - diff - 2 // terminal border
	h := m.height - 6                 // rail, context, tabs, footer + border
	// Small host sizes never introduce an inert mode or block input/spawn.
	return max(1, w), max(1, h)
}

func (m *tuiModel) bodyRect() rect {
	return rect{X: 0, Y: 3, W: max(3, m.width), H: max(3, m.height-4)}
}

func (m *tuiModel) sidebarRect() rect {
	return rect{X: 0, Y: 3, W: m.sessionPanelWidth(), H: max(3, m.height-4)}
}

func (m *tuiModel) terminalRect() rect {
	b := m.bodyRect()
	x := 0
	w := m.width
	if m.showSidebar() {
		x += m.sessionPanelWidth()
		w -= m.sessionPanelWidth()
	}
	if m.showDiffPanel() {
		dw := m.readerPanelWidth()
		w -= dw
	}
	return rect{X: x, Y: b.Y, W: max(3, w), H: b.H}
}

func (m *tuiModel) diffRect() rect {
	if !m.diff.open || (!m.showDiffPanel() && m.focus != focusDiff) {
		return rect{}
	}
	dw := m.readerPanelWidth()
	return rect{X: max(0, m.width-dw), Y: m.bodyRect().Y, W: max(3, dw), H: m.bodyRect().H}
}

func (m *tuiModel) terminalInner() rect {
	r := m.terminalRect()
	if r.empty() {
		return rect{}
	}
	inner := rect{X: r.X + 1, Y: r.Y + 1, W: r.W - 2, H: r.H - 2}
	if inner.W < 1 || inner.H < 1 {
		return rect{}
	}
	return inner
}

// sortSessions orders saved sessions by recency, matching the website.
func sortSessions(items []Session) {
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].TimeUpdated.After(items[j].TimeUpdated)
	})
}

func (m *tuiModel) sidebarStart() int {
	visible := max(1, m.sidebarRect().H-5)
	return max(0, m.sessionCursor-visible+1)
}

func sanitizeMetadata(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	runes := []rune(b.String())
	if len(runes) > 120 {
		return string(runes[:120])
	}
	return b.String()
}
