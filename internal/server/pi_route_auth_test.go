package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCommandsCatalogRouteUsesAccessAuthGate(t *testing.T) {
	withTempConfig(t)
	auth := useTestAccessAuth(t)
	if err := setTestAccessRecord(auth, testAccessHash()); err != nil {
		t.Fatal(err)
	}
	const path = "/api/pi-bridge/commands"
	protected := testServer.Handler()
	req := httptest.NewRequest(http.MethodGet, path+"?pane=unknown", nil)
	if _, pattern := testServer.mux.Handler(req); pattern != path {
		t.Fatalf("commands matched %q, want %q", pattern, path)
	}
	rec := httptest.NewRecorder()
	protected.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status %d, want 401", rec.Code)
	}
}

func TestTranscriptSearchRouteUsesAccessAuthGate(t *testing.T) {
	withTempConfig(t)
	auth := useTestAccessAuth(t)
	// auth.db is authoritative after migration; configure() leaves the gate
	// disabled, so commit the verifier through the password transaction.
	if err := setTestAccessRecord(auth, testAccessHash()); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/pi-bridge/transcript-search", testServer.pi.HandlePiBridgeTranscriptSearch)
	protected := testServer.accessManager.Middleware(mux)
	req := httptest.NewRequest(http.MethodPost, "/api/pi-bridge/transcript-search", strings.NewReader(
		`{"pane":"unknown","query":"needle","generation":"1","initial":true}`,
	))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	protected.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status %d, want 401", rec.Code)
	}
}
