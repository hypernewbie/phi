package phic

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestApplyPiAgentSpawn(t *testing.T) {
	pi := &SpawnRequest{Coder: "pi", Dir: "/x"}
	applyPiAgentSpawn(pi, true)
	if pi.PiMode != "psi" || !pi.PiPsi {
		t.Fatalf("psi spawn: %+v", pi)
	}
	plain := &SpawnRequest{Coder: "pi", Dir: "/x"}
	applyPiAgentSpawn(plain, false)
	if plain.PiMode != "" || plain.PiPsi {
		t.Fatalf("plain pi spawn touched: %+v", plain)
	}
	bash := &SpawnRequest{Coder: "bash", Dir: "/x"}
	applyPiAgentSpawn(bash, true)
	if bash.PiMode != "" || bash.PiPsi {
		t.Fatalf("non-pi spawn touched: %+v", bash)
	}
	applyPiAgentSpawn(nil, true)
}

func TestDisplayCoder(t *testing.T) {
	for _, tc := range []struct {
		pane TerminalView
		want string
	}{
		{TerminalView{Coder: "pi", PiMode: "psi"}, "psi"},
		{TerminalView{Coder: "pi", PiMode: "pi"}, "pi"},
		{TerminalView{Coder: "pi"}, "pi"},
		{TerminalView{Coder: "bash"}, "bash"},
	} {
		if got := displayCoder(tc.pane); got != tc.want {
			t.Fatalf("displayCoder(%+v)=%q want %q", tc.pane, got, tc.want)
		}
	}
}

func TestSpawnRequestPsiJSON(t *testing.T) {
	req := SpawnRequest{Coder: "pi", Dir: "/x"}
	applyPiAgentSpawn(&req, true)
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), `"pi_mode":"psi"`) || !strings.Contains(string(body), `"pi_psi":true`) {
		t.Fatalf("psi fields missing: %s", body)
	}
	plain, err := json.Marshal(SpawnRequest{Coder: "pi", Dir: "/x"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(plain), "pi_mode") || strings.Contains(string(plain), "pi_psi") {
		t.Fatalf("plain spawn leaks psi fields: %s", plain)
	}
}

func TestParseFlagsPsi(t *testing.T) {
	cfg, err := parseFlags([]string{"--psi"})
	if err != nil || !cfg.Psi {
		t.Fatalf("--psi: %+v %v", cfg, err)
	}
	if _, err := parseFlags([]string{"--pane", "p1", "--psi"}); err == nil || !strings.Contains(err.Error(), "--psi") {
		t.Fatalf("--pane --psi accepted: %v", err)
	}
}

func TestSelectNewPsiRequiresPiCoder(t *testing.T) {
	srv := selectionServer(t, nil)
	c := &client{cfg: config{Dir: t.TempDir(), NewPane: true, Coder: "bash", Psi: true}, api: mustAPI(t, srv.URL)}
	if _, err := c.Select(context.Background()); err == nil || !strings.Contains(err.Error(), "--psi") {
		t.Fatalf("wrong error: %v", err)
	}
}

func TestChooseSpawnPsi(t *testing.T) {
	srv := selectionServer(t, nil)
	c := &client{cfg: config{Psi: true}, api: mustAPI(t, srv.URL)}
	got, err := c.chooseSpawn(context.Background(), "/x", "pi")
	if err != nil || got.NewSpawn == nil {
		t.Fatalf("spawn: %+v %v", got, err)
	}
	if got.NewSpawn.PiMode != "psi" || !got.NewSpawn.PiPsi {
		t.Fatalf("psi spawn: %+v", got.NewSpawn)
	}
	c.cfg.Psi = false
	got, err = c.chooseSpawn(context.Background(), "/x", "pi")
	if err != nil || got.NewSpawn == nil {
		t.Fatalf("spawn: %+v %v", got, err)
	}
	if got.NewSpawn.PiMode != "" || got.NewSpawn.PiPsi {
		t.Fatalf("plain spawn touched: %+v", got.NewSpawn)
	}
}

func TestSpawnForCoderPsiBody(t *testing.T) {
	got := make(chan map[string]any, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/terminals" && r.Method == http.MethodPost {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			got <- body
			_, _ = w.Write([]byte(`{"pane_id":"psi1","session_id":"fresh"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	m := newModelWithServer(t, srv)
	m.psiToggle = true
	cmd := m.spawnForCoder("pi", false, "", m.psiAgentFor("pi"))
	if cmd == nil {
		t.Fatal("psi spawn command missing")
	}
	if msg, ok := cmd().(spawnDoneMsg); !ok || msg.err != "" {
		t.Fatalf("psi spawn failed: %+v", msg)
	}
	select {
	case body := <-got:
		if body["coder"] != "pi" || body["pi_mode"] != "psi" || body["pi_psi"] != true {
			t.Fatalf("psi spawn body = %v", body)
		}
	default:
		t.Fatal("no psi spawn request arrived")
	}

	m.psiToggle = false
	m.pendingSpawn[m.currentOrigin()] = false
	cmd = m.spawnForCoder("pi", false, "", m.psiAgentFor("pi"))
	if msg, ok := cmd().(spawnDoneMsg); !ok || msg.err != "" {
		t.Fatalf("pi spawn failed: %+v", msg)
	}
	select {
	case body := <-got:
		if body["coder"] != "pi" {
			t.Fatalf("pi spawn body = %v", body)
		}
		if _, present := body["pi_mode"]; present {
			t.Fatalf("plain pi spawn carried a mode: %v", body)
		}
	default:
		t.Fatal("no pi spawn request arrived")
	}
}

func TestResumeSessionPsiBody(t *testing.T) {
	got := make(chan map[string]any, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/terminals" && r.Method == http.MethodPost {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			got <- body
			_, _ = w.Write([]byte(`{"pane_id":"psi2","session_id":"saved"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	m := newModelWithServer(t, srv)
	m.psiToggle = true
	cmd := m.resumeSession(Session{ID: "saved-1", Title: "saved", Coder: "pi"})
	if cmd == nil {
		t.Fatal("psi resume command missing")
	}
	if msg, ok := cmd().(spawnDoneMsg); !ok || msg.err != "" {
		t.Fatalf("psi resume failed: %+v", msg)
	}
	select {
	case body := <-got:
		if body["session_id"] != "saved-1" || body["pi_mode"] != "psi" || body["pi_psi"] != true {
			t.Fatalf("psi resume body = %v", body)
		}
	default:
		t.Fatal("no psi resume request arrived")
	}
}

func TestPsiAgentFor(t *testing.T) {
	on := &tuiModel{psiToggle: true}
	if !on.psiAgentFor("pi") || on.psiAgentFor("bash") || on.psiAgentFor("opencode") {
		t.Fatal("toggle on misroutes")
	}
	off := &tuiModel{}
	if off.psiAgentFor("pi") {
		t.Fatal("toggle off launches psi")
	}
}
