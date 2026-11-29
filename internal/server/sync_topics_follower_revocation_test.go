package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

type syncTopicLoopback struct {
	coordinator *Server
	store       *config.Store
	follower    *Server
	client      *syncTopicPeerClient
	native      syncTopicNativeFixture
	served      chan struct{}
}

func newSyncTopicLoopback(t *testing.T) syncTopicLoopback {
	t.Helper()
	withTempConfig(t)
	f := syncTopicLoopback{coordinator: testServer, store: testStore, served: make(chan struct{}, 1)}
	const peer = "f1"
	secret := strings.Repeat("a", 64)
	if _, err := f.store.Update(func(cfg *config.Config) error {
		cfg.SyncTopicsAllowedPeers = map[string]string{peer: secret}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { f.served <- struct{}{} }()
		f.coordinator.handleSyncTopicPeer(w, r)
	}))
	t.Cleanup(srv.Close)
	withTempConfig(t)
	f.follower = testServer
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
	f.native = startSyncTopicNative(t, f.follower)
	f.client = newSyncTopicPeerClient(f.follower, *target, srv.URL, peer, secret)
	f.follower.syncTopicPeer = f.client
	f.follower.bridge.SetSyncboardTopicSubscriber(f.client.Register)
	return f
}

func (f syncTopicLoopback) connect(t *testing.T) func() {
	t.Helper()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = f.client.connect(f.client.secret)
	}()
	stopped := false
	stop := func() {
		t.Helper()
		if stopped {
			return
		}
		stopped = true
		f.client.mu.Lock()
		conn := f.client.ws
		f.client.mu.Unlock()
		if conn != nil {
			_ = conn.Close()
		}
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("follower reader did not stop")
		}
		f.joinHandler(t)
	}
	t.Cleanup(stop)
	waitForSyncTopicState(t, "follower ready", func() bool {
		f.client.mu.Lock()
		defer f.client.mu.Unlock()
		return f.client.ready
	})
	return stop
}

func (f syncTopicLoopback) joinHandler(t *testing.T) {
	t.Helper()
	select {
	case <-f.served:
	case <-time.After(2 * time.Second):
		t.Error("coordinator handler did not stop")
	}
}

func TestSyncTopicOfflineRevocationSurvivesLostBound(t *testing.T) {
	f := newSyncTopicLoopback(t)
	stop := f.connect(t)
	binding := f.native.subscribe(t, "1")
	if binding.GetHttpStatus() != 200 || binding.GetTopicBindingSeq() == 0 {
		t.Fatal("native subscription failed before revocation")
	}
	f.coordinator.syncMu.Lock()
	queued, err := f.coordinator.syncTopics.admitPostLocked("alerts", "retained", time.Now())
	f.coordinator.syncMu.Unlock()
	if !queued || err != nil {
		t.Fatal("coordinator did not reserve work before disconnection")
	}
	stop()
	peer, secret := f.client.peerID, f.client.secret
	setAllowed := func(allowed bool) {
		t.Helper()
		if _, err := f.store.Update(func(cfg *config.Config) error {
			cfg.SyncTopicsAllowedPeers = nil
			if allowed {
				cfg.SyncTopicsAllowedPeers = map[string]string{peer: secret}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	setAllowed(false)
	registry := f.coordinator.peerRegistry()
	registry.sweep(f.coordinator)
	setAllowed(true)
	registry.mu.Lock()
	cohort := registry.byPeer[peer]
	oldStream := cohort.stream
	retired := cohort.retired && cohort.conn == nil
	registry.mu.Unlock()
	if !retired {
		t.Fatal("offline revocation did not leave a retirement marker")
	}
	// The follower was disconnected throughout the revoke and restore. Lose
	// one committed bound before the follower receives any frame on reconnect.
	func() {
		ws, _, err := websocket.DefaultDialer.Dial(f.client.url.String(), http.Header{
			syncTopicsPeerHeader: {peer}, syncTopicsSecretHeader: {secret},
		})
		if err != nil {
			t.Fatal("could not open replacement stream")
		}
		defer func() { _ = ws.Close(); f.joinHandler(t) }()
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		_ = ws.SetWriteDeadline(time.Now().Add(2 * time.Second))
		offer, err := readPeerFrame(ws)
		if err != nil || offer.Type != "offer" {
			t.Fatal("replacement stream did not receive an offer")
		}
		if err := ws.WriteJSON(syncTopicPeerFrame{
			Type: "bind", Version: syncTopicsPeerVersion, Epoch: offer.Epoch,
			Instance: f.client.instance, Prior: f.client.expectedPrior,
		}); err != nil {
			t.Fatal(err)
		}
		waitForSyncTopicState(t, "committed replacement bound", func() bool {
			registry.mu.Lock()
			defer registry.mu.Unlock()
			return cohort.stream != oldStream && cohort.conn != nil && cohort.retired && !cohort.ready
		})
	}()
	stop = f.connect(t)
	f.native.assertFencedFor(t, f.follower, binding, "peer-retired")
	response := f.native.subscribe(t, "2")
	if response.GetOutcome() != pibridgepb.SyncboardOutcome_SYNCBOARD_OUTCOME_NOT_SENT ||
		response.GetReason() != pibridge.SyncboardReasonUnavailable || response.GetTopicBindingSeq() != 0 {
		t.Fatal("restoration revived the retired native generation")
	}
	registry.mu.Lock()
	cleared := registry.byPeer[peer] == cohort && cohort.ready && !cohort.retired
	registry.mu.Unlock()
	f.coordinator.syncMu.RLock()
	owners, subs, batches := f.coordinator.syncTopics.statsLocked()
	f.coordinator.syncMu.RUnlock()
	if !cleared || owners != 0 || subs != 0 || batches != 0 {
		t.Fatal("recovery did not clear the marker or discard canceled work")
	}
	fresh := provisionSyncTopicNative(t, f.follower, "fresh-pane")
	freshBinding := fresh.subscribe(t, "1")
	if freshBinding.GetHttpStatus() != 200 || freshBinding.GetTopicBindingSeq() == 0 {
		t.Fatal("fresh native binding was refused after retirement recovery")
	}
	stop()
	f.connect(t)
	retained := fresh.subscribe(t, "2")
	if retained.GetHttpStatus() != 200 || retained.GetTopicBindingSeq() != freshBinding.GetTopicBindingSeq() {
		t.Fatal("ordinary reconnect retired the fresh binding")
	}
}
