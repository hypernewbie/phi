package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestKanbanConcurrentFirstVaultKey(t *testing.T) {
	withTempConfig(t)
	const workers = 32
	type result struct {
		key []byte
		err error
	}
	start := make(chan struct{})
	results := make(chan result, workers)
	for i := 0; i < workers; i++ {
		go func() {
			<-start
			key, err := testServer.vaultKey()
			results <- result{key, err}
		}()
	}
	close(start)
	var first []byte
	for i := 0; i < workers; i++ {
		r := <-results
		if r.err != nil {
			t.Fatal(r.err)
		}
		if first == nil {
			first = r.key
		}
		if !bytes.Equal(first, r.key) {
			t.Fatal("concurrent callers received different keys")
		}
	}
	stored, err := testServer.vaultKey()
	if err != nil || !bytes.Equal(first, stored) {
		t.Fatalf("stored key differs: %v", err)
	}
}

func TestKanbanSessionNeverReturnsTokenPrefix(t *testing.T) {
	withTempConfig(t)
	up := newTestKanbanUpstream(t)
	configureKanban(t, up)
	w := httptest.NewRecorder()
	testServer.handleKanbanSession(w, httptest.NewRequest(http.MethodPost, "/api/kanban/session", nil))
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "test-tok") {
		t.Fatalf("session status %d, body %q", w.Code, w.Body.String())
	}
}

func TestKanbanForwardKeepsResponseContextUntilBodyClosed(t *testing.T) {
	withTempConfig(t)
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/login" {
			io.WriteString(w, `{"token":"test-token"}`)
			return
		}
		w.Write([]byte("first"))
		w.(http.Flusher).Flush()
		time.Sleep(50 * time.Millisecond)
		w.Write([]byte("second"))
	}))
	defer up.Close()
	enc, err := testServer.encryptVault("secret")
	if err != nil {
		t.Fatal(err)
	}
	cfg := testServer.loadConfig()
	cfg.KanbanURL, cfg.KanbanUsername, cfg.KanbanPasswordEnc = up.URL, "tester", enc
	testServer.saveConfig(cfg)
	w := httptest.NewRecorder()
	testServer.handleKanbanAPI(w, httptest.NewRequest(http.MethodGet, "/api/kanban/v1/projects", nil))
	if w.Code != http.StatusOK || w.Body.String() != "firstsecond" {
		t.Fatalf("status %d, body %q", w.Code, w.Body.String())
	}
}

func TestKanbanCooldownSurvivesCredentialSave(t *testing.T) {
	withTempConfig(t)
	up := newTestKanbanUpstream(t)
	configureKanban(t, up)
	up.rateLimit.Store(true)
	w := httptest.NewRecorder()
	testServer.handleKanbanSession(w, httptest.NewRequest(http.MethodPost, "/api/kanban/session", nil))
	if w.Code != http.StatusTooManyRequests {
		t.Fatalf("initial status %d", w.Code)
	}
	w = httptest.NewRecorder()
	testServer.handleKanbanVault(w, httptest.NewRequest(http.MethodPost, "/api/config/kanban-vault", strings.NewReader(`{"password":"secret"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("save status %d", w.Code)
	}
	w = httptest.NewRecorder()
	testServer.handleKanbanSession(w, httptest.NewRequest(http.MethodPost, "/api/kanban/session", nil))
	if w.Code != http.StatusTooManyRequests || up.logins.Load() != 1 {
		t.Fatalf("status %d, upstream attempts %d", w.Code, up.logins.Load())
	}
}

func TestKanbanRejectsOversizedRequestBeforeUpstream(t *testing.T) {
	withTempConfig(t)
	up := newTestKanbanUpstream(t)
	configureKanban(t, up)
	body := strings.NewReader(strings.Repeat("x", kanbanMaxBodyBytes+1))
	w := httptest.NewRecorder()
	testServer.handleKanbanAPI(w, httptest.NewRequest(http.MethodPost, "/api/kanban/v1/projects", body))
	if w.Code != http.StatusRequestEntityTooLarge || up.logins.Load() != 0 {
		t.Fatalf("status %d, upstream logins %d", w.Code, up.logins.Load())
	}
}

func TestProxySyncPathRejectsTraversal(t *testing.T) {
	for _, path := range []string{"/api/sync/messages/../../admin", "/api/sync/messages/./admin", "/api/sync/messages//admin"} {
		if proxySyncPath(path) {
			t.Errorf("allowed %q", path)
		}
	}
	for _, path := range []string{"/api/sync/messages", "/api/sync/messages/", "/api/sync/messages/key", "/api/sync/pushes"} {
		if !proxySyncPath(path) {
			t.Errorf("rejected %q", path)
		}
	}
}

func TestKanbanLateUnauthorizedKeepsNewToken(t *testing.T) {
	withTempConfig(t)
	testServer.kanbanMu.Lock()
	testServer.kanbanToken = "new-token"
	testServer.kanbanTokenExpiry = time.Now().Add(time.Minute)
	testServer.kanbanMu.Unlock()
	testServer.kanbanDropToken("old-token")
	testServer.kanbanMu.Lock()
	got := testServer.kanbanToken
	testServer.kanbanMu.Unlock()
	if got != "new-token" {
		t.Fatalf("new token discarded: %q", got)
	}
}

func TestKanbanLoginDoesNotFollowRedirect(t *testing.T) {
	withTempConfig(t)
	var hits atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer destination.Close()
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL, http.StatusTemporaryRedirect)
	}))
	defer peer.Close()
	enc, err := testServer.encryptVault("secret")
	if err != nil {
		t.Fatal(err)
	}
	cfg := testServer.loadConfig()
	cfg.KanbanURL, cfg.KanbanUsername, cfg.KanbanPasswordEnc = peer.URL, "tester", enc
	testServer.saveConfig(cfg)
	w := httptest.NewRecorder()
	testServer.handleKanbanSession(w, httptest.NewRequest(http.MethodPost, "/api/kanban/session", nil))
	if w.Code == http.StatusOK || hits.Load() != 0 {
		t.Fatalf("status %d, redirected requests %d", w.Code, hits.Load())
	}
}

func TestKanbanCredentialChangeDiscardsInFlightLogin(t *testing.T) {
	withTempConfig(t)
	started, release := make(chan struct{}), make(chan struct{})
	var attempts atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Password string `json:"password"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		attempts.Add(1)
		if body.Password == "old" {
			close(started)
			<-release
		}
		json.NewEncoder(w).Encode(map[string]string{"token": body.Password + "-token"})
	}))
	defer up.Close()
	enc, err := testServer.encryptVault("old")
	if err != nil {
		t.Fatal(err)
	}
	cfg := testServer.loadConfig()
	cfg.KanbanURL, cfg.KanbanUsername, cfg.KanbanPasswordEnc = up.URL, "tester", enc
	testServer.saveConfig(cfg)
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		w := httptest.NewRecorder()
		testServer.handleKanbanSession(w, httptest.NewRequest(http.MethodPost, "/api/kanban/session", nil))
		done <- w
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("login did not start")
	}
	w := httptest.NewRecorder()
	testServer.handleKanbanVault(w, httptest.NewRequest(http.MethodPost, "/api/config/kanban-vault", strings.NewReader(`{"password":"new"}`)))
	close(release)
	if w.Code != http.StatusOK {
		t.Fatalf("save status %d", w.Code)
	}
	select {
	case response := <-done:
		if response.Code != http.StatusOK {
			t.Fatalf("session status %d: %s", response.Code, response.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("login did not finish")
	}
	testServer.kanbanMu.Lock()
	token := testServer.kanbanToken
	testServer.kanbanMu.Unlock()
	if token != "new-token" || attempts.Load() != 2 {
		t.Fatalf("cached token %q, attempts %d", token, attempts.Load())
	}
}

func TestHandleProxyDoesNotFollowRedirectToUnconfiguredHost(t *testing.T) {
	withTempConfig(t)
	var hits atomic.Int32
	forbidden := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer forbidden.Close()
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, forbidden.URL, http.StatusFound) }))
	defer peer.Close()
	cfg := testServer.loadConfig()
	cfg.KanbanURL = peer.URL
	testServer.saveConfig(cfg)
	w := httptest.NewRecorder()
	testServer.handleProxy(w, httptest.NewRequest(http.MethodGet, "/api/proxy?url="+url.QueryEscape(peer.URL), nil))
	if w.Code != http.StatusFound || hits.Load() != 0 {
		t.Fatalf("status %d, forbidden hits %d", w.Code, hits.Load())
	}
}
