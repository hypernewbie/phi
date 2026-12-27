package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/hypernewbie/phi/internal/config"
)

func TestSyncTopicHeadersStayOnPeerFeed(t *testing.T) {
	for _, route := range []string{"proxy", "board"} {
		t.Run(route, func(t *testing.T) {
			withTempConfig(t)
			const peer = "fixture-private-peer"
			secret := strings.Repeat("ef", 32)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Values(syncTopicsSecretHeader) != nil || r.Header.Values(syncTopicsPeerHeader) != nil ||
					strings.Contains(r.RequestURI, secret) || strings.Contains(r.RequestURI, peer) {
					t.Error("private topic settings reached a non-peer upstream")
				}
				if route == "board" && (r.Header.Get("X-Phi-Sync-Forwarded") != "1" || r.Header.Get("Idempotency-Key") != "") {
					t.Error("board relay did not enforce its header allowlist")
				}
				if r.Header.Get("Content-Type") != "application/json" {
					t.Error("ordinary content type was lost")
				}
				w.Header().Set(syncTopicsSecretHeader, secret)
				w.Header().Set(syncTopicsPeerHeader, peer)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte("[]"))
			}))
			defer upstream.Close()
			path := "/api/proxy?url=" + url.QueryEscape(upstream.URL)
			if route == "board" {
				path = "/api/sync/messages"
				if _, err := testStore.Update(func(cfg *config.Config) error {
					cfg.SyncCoordinator, cfg.SyncTopicsPeerID, cfg.SyncTopicsPeerSecret = upstream.URL, peer, secret
					return nil
				}); err != nil {
					t.Fatal("cannot configure fixture follower")
				}
			}
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", "not-for-coordinator")
			req.Header.Set(syncTopicsPeerHeader, peer)
			req.Header.Set(syncTopicsSecretHeader, secret)
			rec := httptest.NewRecorder()
			// The proxy requires browser auth. Test its header policy directly,
			// as in TestHandleProxy_Success; use the full public board route.
			if route == "proxy" {
				handleProxy(rec, req)
			} else {
				testServer.Handler().ServeHTTP(rec, req)
			}
			if rec.Code != http.StatusOK || rec.Body.String() != "[]" || rec.Header().Get("Content-Type") != "application/json" {
				t.Fatalf("ordinary response changed: status %d", rec.Code)
			}
			if rec.Header().Values(syncTopicsSecretHeader) != nil || rec.Header().Values(syncTopicsPeerHeader) != nil {
				t.Fatal("private topic headers reached the browser response")
			}
		})
	}
}
