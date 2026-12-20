package phic

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A pane's OSC title is the window-title convention of whatever runs in
// the pane. On Windows cmd.exe titles the console with the running
// command's C:\... path, and shells elsewhere use the cwd, so it must
// never replace the title the server gave the pane (spawn name, session
// title, user rename), and a path is never a name at all.
func TestPaneOSCTitleNeverReplacesTheServerTitle(t *testing.T) {
	m, tab, _ := closeControlsModel(t)
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: `C:\Users\x\AppData\Local\Programs\psi\psi.exe`})
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: "vim notes.md"})
	if tab.title != "Shell" {
		t.Fatalf("OSC title replaced the pane title: %q", tab.title)
	}
	if tab.label() != "Shell" {
		t.Fatalf("label followed the OSC title: %q", tab.label())
	}
}

func TestPaneOSCTitleNamesOnlyAnUntitledPaneAndNeverWithAPath(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	m := newModelWithServer(t, srv)
	t.Cleanup(m.closeAll)
	origin := m.currentOrigin()
	tab := m.ensureTab(origin, "untitled", spawnCapture{origin: origin, coder: "shell", project: "/work"})
	tab.dir = `C:\work\proj`

	// A path is where, not what: an unnamed pane keeps no title from it.
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: `C:\work\proj`})
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: `user@host: ~/work/proj`})
	if tab.title != "" {
		t.Fatalf("a path became the title: %q", tab.title)
	}
	if tab.label() != "shell" {
		t.Fatalf("unnamed pane is not named after its coder: %q", tab.label())
	}

	// A real name is adopted for a pane nobody has named.
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: "htop"})
	if tab.title != "htop" {
		t.Fatalf("OSC name not adopted for an untitled pane: %q", tab.title)
	}

	// The server's title always wins once it has one.
	tab.title = ""
	tab.view.Title = "Psi"
	m.handlePaneEvent(paneEvent{Key: tab.key, Kind: paneMetadata, Title: "htop"})
	if tab.title != "" || tab.label() != "Psi" {
		t.Fatalf("OSC title overrode the server title: %q / %q", tab.title, tab.label())
	}
}

func TestMetadataTitleIsPath(t *testing.T) {
	cases := map[string]bool{
		`C:\work\proj`:                      true,
		`C:/work/proj`:                      true,
		`c:\Users\x\psi.exe`:                true,
		`\\server\share\proj`:               true,
		`\Users\x`:                          true,
		`/home/x/proj`:                      true,
		`~/proj`:                            true,
		`user@host: ~/proj`:                 true,
		`user@host: /srv/app`:               true,
		`file:///home/x/proj`:               true,
		`  C:\work\proj  `:                  true,
		`Psi`:                               false,
		`+ Psi`:                             false,
		`htop`:                              false,
		`vim notes.md`:                      false,
		`✳ Claude Code`:                     false,
		`Fix login: redirect after refresh`: false,
		`Session: C`:                        false,
		``:                                  false,
	}
	for title, want := range cases {
		if got := metadataTitleIsPath(title); got != want {
			t.Fatalf("metadataTitleIsPath(%q) = %v, want %v", title, got, want)
		}
	}
}

// The same precedence as the web client: a pane nobody has named is its
// coder, then its directory's last element, then its id — never a full
// C:\... path.
func TestPaneLabelPrefersCoderThenDirectoryName(t *testing.T) {
	cases := []struct {
		tab  paneTab
		want string
	}{
		{paneTab{title: "Kept", coder: "psi", dir: `C:\work\proj`}, "Kept"},
		{paneTab{view: TerminalView{Title: "Server"}, coder: "psi", dir: `C:\work\proj`}, "Server"},
		{paneTab{coder: "psi", dir: `C:\work\proj`}, "psi"},
		{paneTab{view: TerminalView{Coder: "codex"}, dir: `C:\work\proj`}, "codex"},
		{paneTab{dir: `C:\work\proj`}, "proj"},
		{paneTab{dir: `C:\work\proj\`}, "proj"},
		{paneTab{dir: "/srv/app/"}, "app"},
		{paneTab{dir: `C:\`}, "C:"},
		{paneTab{key: paneKey{ID: "p9"}}, "p9"},
	}
	for _, c := range cases {
		if got := c.tab.label(); got != c.want {
			t.Fatalf("label(%+v) = %q, want %q", c.tab, got, c.want)
		}
	}
}

// A resumed session whose title could not be derived is still named after
// its coder, never left to fall back to its directory.
func TestResumeWithoutDerivedTitleIsNamedAfterItsCoder(t *testing.T) {
	got := make(chan map[string]any, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/terminals" && r.Method == http.MethodPost {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			got <- body
			_, _ = w.Write([]byte(`{"pane_id":"oc1","session_id":"session-1"}`))
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	m := newModelWithServer(t, srv)
	t.Cleanup(m.closeAll)
	cmd := m.spawnForCoder("opencode", false, "session-1", false, "")
	if cmd == nil {
		t.Fatal("resume spawn command missing")
	}
	if msg, ok := cmd().(spawnDoneMsg); !ok || msg.err != "" {
		t.Fatalf("resume spawn failed: %+v", msg)
	}
	select {
	case body := <-got:
		if body["title"] != "OpenCode" || body["session_id"] != "session-1" {
			t.Fatalf("resume spawn body = %v", body)
		}
	default:
		t.Fatal("no resume spawn request arrived")
	}
}
