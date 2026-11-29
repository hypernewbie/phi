package server

import (
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

func TestSyncTopicFollowerExhaustionFencesNativeBinding(t *testing.T) {
	withTempConfig(t)
	coordinator := testServer
	const peer = "f1"
	secret := strings.Repeat("a", 64)
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncTopicsAllowedPeers = map[string]string{peer: secret}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	served := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(served)
		coordinator.handleSyncTopicPeer(w, r)
	}))
	t.Cleanup(srv.Close)
	withTempConfig(t)
	follower := testServer
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncCoordinator, cfg.SyncTopicsPeerID, cfg.SyncTopicsPeerSecret = srv.URL, peer, secret
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	target, err := url.Parse("ws" + strings.TrimPrefix(srv.URL, "http") + syncTopicsPeerPath)
	if err != nil {
		t.Fatal(err)
	}
	native := startSyncTopicNative(t, follower)
	client := newSyncTopicPeerClient(follower, *target, srv.URL, peer, secret)
	follower.syncTopicPeer = client
	follower.bridge.SetSyncboardTopicSubscriber(client.Register)
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = client.connect(secret)
	}()
	t.Cleanup(func() {
		client.mu.Lock()
		conn := client.ws
		client.mu.Unlock()
		if conn != nil {
			_ = conn.Close()
		}
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("follower reader did not stop")
		}
		select {
		case <-served:
		case <-time.After(2 * time.Second):
			t.Error("coordinator reader did not stop")
		}
	})
	waitForSyncTopicState(t, "initial ready", func() bool {
		client.mu.Lock()
		defer client.mu.Unlock()
		return client.ready
	})
	binding := native.subscribe(t, "1")
	if binding.GetHttpStatus() != 200 || binding.GetTopicBindingSeq() == 0 {
		t.Fatal("native owner did not bind")
	}

	coordinator.syncMu.Lock()
	queued, err := coordinator.syncTopics.admitPostLocked("alerts", "retained", time.Now())
	coordinator.syncMu.Unlock()
	if err != nil || !queued {
		t.Fatal("coordinator did not reserve a batch")
	}
	registry := coordinator.peerRegistry()
	registry.mu.Lock()
	cohort := registry.byPeer[peer]
	cohort.lastControl = math.MaxUint64 - 1
	registry.mu.Unlock()
	client.mu.Lock()
	client.control = math.MaxUint64 - 1
	client.mu.Unlock()
	if err := client.Register(native.owner, "another-topic"); err == nil {
		t.Fatal("follower accepted an ordinary control at exhaustion")
	}
	native.assertFencedFor(t, follower, binding, "peer-control-exhausted")
	waitForSyncTopicState(t, "confirmed terminal retirement", func() bool {
		client.mu.Lock()
		defer client.mu.Unlock()
		return client.terminal && !client.ready && client.pending == nil && len(client.intents) == 0
	})
	registry.mu.Lock()
	retired := cohort.terminal && !cohort.ready && cohort.lastControl == math.MaxUint64 && cohort.lastResult == "ok"
	registry.mu.Unlock()
	coordinator.syncMu.RLock()
	_, subs, batches := coordinator.syncTopics.statsLocked()
	coordinator.syncMu.RUnlock()
	if !retired || subs != 0 || batches != 0 {
		t.Fatal("confirmed terminal control did not retire coordinator work")
	}
	if response := native.subscribe(t, "2"); response.GetOutcome() != pibridgepb.SyncboardOutcome_SYNCBOARD_OUTCOME_NOT_SENT ||
		response.GetReason() != pibridge.SyncboardReasonUnavailable || response.GetTopicBindingSeq() != 0 {
		t.Fatal("native generation remained eligible after exhaustion")
	}
}

func waitForSyncTopicState(t *testing.T, want string, check func() bool) {
	t.Helper()
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for !check() {
		select {
		case <-ticker.C:
		case <-deadline.C:
			t.Fatalf("timed out waiting for %s", want)
		}
	}
}
