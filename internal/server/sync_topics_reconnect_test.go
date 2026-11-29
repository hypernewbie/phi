package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

func TestSyncTopicFollowerFreezesEmptyPriorUntilEpochChanges(t *testing.T) {
	offers := make(chan syncTopicPeerFrame, 1)
	binds := make(chan syncTopicPeerFrame, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		offer := <-offers
		var bind syncTopicPeerFrame
		defer func() { binds <- bind }()
		ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		deadline := time.Now().Add(2 * time.Second)
		_ = ws.SetWriteDeadline(deadline)
		_ = ws.SetReadDeadline(deadline)
		if err := ws.WriteJSON(offer); err != nil {
			return
		}
		// Drop the connection after bind without sending bound.
		_ = ws.ReadJSON(&bind)
	}))
	defer srv.Close()
	target, err := url.Parse("ws" + strings.TrimPrefix(srv.URL, "http"))
	if err != nil {
		t.Fatal(err)
	}
	secret := strings.Repeat("a", 64)
	client := newSyncTopicPeerClient(&Server{}, *target, srv.URL, "f1", secret)
	for _, step := range []struct{ epoch, offered, wantPrior string }{
		{"epoch-1", "", ""},
		{"epoch-1", "winner-fence", ""},
		{"epoch-2", "new-epoch-fence", "new-epoch-fence"},
	} {
		offers <- syncTopicPeerFrame{
			Type: "offer", Version: syncTopicsPeerVersion, Epoch: step.epoch,
			State: "offline", Fence: step.offered,
		}
		if err := client.connect(secret); err == nil {
			t.Fatal("connection without bound succeeded")
		}
		select {
		case bind := <-binds:
			if bind.Type != "bind" || bind.Epoch != step.epoch || bind.Instance != client.instance || bind.Prior != step.wantPrior {
				t.Fatalf("bind for %s with offer %q used prior %q, want %q", step.epoch, step.offered, bind.Prior, step.wantPrior)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("peer did not receive bind")
		}
	}
}

func TestSyncTopicFollowerAutomaticallyRebindsAfterReadExpiry(t *testing.T) {
	withTempConfig(t)
	coordinator := testServer
	secret := strings.Repeat("a", 64)
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncTopicsAllowedPeers = map[string]string{"f1": secret}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var handlers sync.WaitGroup
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handlers.Add(1)
		defer handlers.Done()
		coordinator.handleSyncTopicPeer(w, r)
	}))
	defer func() {
		srv.Close()
		// Close waits for HTTP connections, not upgraded feeds.
		joined := make(chan struct{})
		go func() { defer close(joined); handlers.Wait() }()
		select {
		case <-joined:
		case <-time.After(2 * time.Second):
			t.Error("coordinator handlers did not stop")
		}
	}()

	withTempConfig(t)
	follower := testServer
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncCoordinator, cfg.SyncTopicsPeerID, cfg.SyncTopicsPeerSecret = srv.URL, "f1", secret
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	target, err := url.Parse("ws" + strings.TrimPrefix(srv.URL, "http") + syncTopicsPeerPath)
	if err != nil {
		t.Fatal(err)
	}
	client := newSyncTopicPeerClient(follower, *target, srv.URL, "f1", secret)
	follower.syncTopicPeer = client
	native := startSyncTopicNative(t, follower)
	follower.bridge.SetSyncboardTopicSubscriber(client.Register)
	var dropNextACK atomic.Bool
	dropNextACK.Store(true)
	dropped := make(chan struct{})
	follower.bridge.SetSyncboardTopicAckHandler(func(owner pibridge.SyncboardOwner, epoch string, seq uint64, id string) {
		if dropNextACK.Swap(false) {
			close(dropped)
			return
		}
		client.Ack(owner, epoch, seq, id)
	})
	done := make(chan struct{})
	go func() { defer close(done); client.run() }()
	defer func() {
		follower.shuttingDown.Store(true)
		client.mu.Lock()
		ws := client.ws
		client.mu.Unlock()
		if ws != nil {
			_ = ws.Close()
		}
		select {
		case <-done:
		case <-time.After(7 * time.Second):
			t.Error("follower did not stop")
		}
	}()
	waitFor := func(what string, check func() bool) {
		t.Helper()
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		timeout := time.NewTimer(3 * time.Second)
		defer timeout.Stop()
		for !check() {
			select {
			case <-ticker.C:
			case <-timeout.C:
				t.Fatal(what)
			}
		}
	}
	var initialFence, initialStream string
	waitFor("initial connection did not become ready", func() bool {
		client.mu.Lock()
		defer client.mu.Unlock()
		initialFence, initialStream = client.fence, client.stream
		return client.ready
	})
	binding := native.subscribe(t, "1")
	if binding.GetHttpStatus() != 200 || binding.GetCoordinatorEpoch() != coordinator.syncTopics.epoch || binding.GetTopicBindingSeq() == 0 {
		t.Fatal("native owner did not bind to the coordinator")
	}
	now := time.Now()
	coordinator.syncMu.Lock()
	queued, err := coordinator.syncTopics.admitPostLocked("alerts", "retained", now)
	coordinator.syncMu.Unlock()
	if err != nil || !queued {
		t.Fatal("coordinator did not reserve the batch")
	}
	push := func(at time.Time) *pibridgepb.SyncboardNotification {
		t.Helper()
		coordinator.syncMu.Lock()
		deliveries := coordinator.syncTopics.pumpLocked(at)
		if len(deliveries) != 1 {
			coordinator.syncMu.Unlock()
			t.Fatalf("deliverable batches = %d, want 1", len(deliveries))
		}
		first := deliveries[0]
		coordinator.syncTopics.markSentLocked(first.owner, first.batch.id, at)
		coordinator.syncMu.Unlock()
		if err := first.owner.remoteSend(first.batch); err != nil {
			t.Fatal("coordinator could not send the retained batch")
		}
		for {
			frame, err := native.stream.Recv()
			if err != nil {
				t.Fatal("native stream did not receive the batch")
			}
			if frame.GetSyncboardTopicRetired() != nil {
				t.Fatal("same-instance reconnect retired the native binding")
			}
			if notification := frame.GetSyncboardNotification(); notification != nil {
				return notification
			}
		}
	}
	ack := func(push *pibridgepb.SyncboardNotification) {
		t.Helper()
		native.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_SyncboardPushAck{SyncboardPushAck: &pibridgepb.SyncboardPushAck{
			MessageId: push.GetMessageId(), Seq: push.GetSeq(), CoordinatorEpoch: push.GetCoordinatorEpoch(),
		}}})
	}
	sealedAt := now.Add(syncTopicBatchWindow)
	first := push(sealedAt)
	ack(first)
	// Let the native bridge consume the first ACK but drop it before the peer feed.
	select {
	case <-dropped:
	case <-time.After(2 * time.Second):
		t.Fatal("native bridge did not consume the first ACK")
	}
	// Expire the coordinator's current read deadline without advancing wall time.
	registry := coordinator.peerRegistry()
	registry.mu.Lock()
	cohort := registry.byPeer["f1"]
	if cohort == nil || cohort.conn == nil {
		registry.mu.Unlock()
		t.Fatal("coordinator stream closed before the injected expiry")
	}
	err = cohort.conn.ws.UnderlyingConn().SetReadDeadline(time.Now())
	registry.mu.Unlock()
	if err != nil {
		t.Fatal("could not expire the coordinator stream")
	}
	waitFor("follower did not automatically recover on a new stream", func() bool {
		client.mu.Lock()
		defer client.mu.Unlock()
		return client.ready && client.stream != initialStream
	})
	client.mu.Lock()
	sameFence := client.fence == initialFence
	client.mu.Unlock()
	if !sameFence {
		t.Fatal("same instance changed its cohort fence")
	}
	second := push(sealedAt.Add(time.Second))
	if first.GetMessageId() != second.GetMessageId() || first.GetSeq() != second.GetSeq() ||
		first.GetCoordinatorEpoch() != second.GetCoordinatorEpoch() || string(first.GetValue()) != string(second.GetValue()) {
		t.Fatal("reconnect changed the unacknowledged batch")
	}
	ack(second)
	waitFor("matching ACK on the new stream did not release the batch", func() bool {
		coordinator.syncMu.RLock()
		defer coordinator.syncMu.RUnlock()
		_, subs, batches := coordinator.syncTopics.statsLocked()
		return subs == 1 && batches == 0
	})
}
