package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/config"
)

func TestSyncTopicRevokedPeerKeepsCohortSlotAtCapacity(t *testing.T) {
	withTempConfig(t)
	coordinator := testServer
	registry := coordinator.peerRegistry()
	const peerID, newPeerID, instance = "f1", "f2", "instance"
	secret, newSecret := strings.Repeat("a", 64), strings.Repeat("b", 64)
	setAllowed := func(allowOriginal bool) {
		t.Helper()
		if _, err := testStore.Update(func(cfg *config.Config) error {
			cfg.SyncTopicsAllowedPeers = map[string]string{newPeerID: newSecret}
			if allowOriginal {
				cfg.SyncTopicsAllowedPeers[peerID] = secret
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	setAllowed(true)
	// Leave exactly one slot using the production limit. These fixtures have
	// no sockets or work, so the test needs no adjustable production limit.
	for i := 1; i < syncTopicsPeerLimit; i++ {
		id := fmt.Sprintf("fixture-%02d", i)
		conn := &syncTopicPeerConn{app: coordinator, peerID: id, secret: secret}
		cohort, err := registry.bind(coordinator, id, instance, "", conn)
		if err != nil {
			t.Fatal(err)
		}
		conn.cohort = cohort
		registry.closeConn(coordinator, conn)
	}
	original := &syncTopicPeerConn{app: coordinator, peerID: peerID, secret: secret, writer: pausedSyncTopicWriter()}
	cohort, err := registry.bind(coordinator, peerID, instance, "", original)
	if err != nil {
		t.Fatal(err)
	}
	original.cohort = cohort
	fence := cohort.fence
	owner := &syncTopicWireOwn{Pane: "pane", Process: "proc", Generation: 1}
	registry.control(coordinator, original, &syncTopicPeerFrame{
		Type: "control", Epoch: coordinator.syncTopics.epoch, Fence: fence, Stream: cohort.stream,
		Control: "1", Action: "register", Owner: owner, Topic: "alerts",
	})
	original.writer = nil // There is no transport to close in this setup.
	if queued, err := coordinator.syncTopics.admitPostLocked("alerts", "retained", time.Now()); err != nil || !queued {
		t.Fatal("original peer did not reserve work")
	}
	setAllowed(false)
	registry.sweep(coordinator)
	if !cohort.retired || cohort.conn != nil || coordinator.syncTopics.totalSubs != 0 || coordinator.syncTopics.totalBatches != 0 {
		t.Fatal("revocation did not retire the cohort's work")
	}
	candidate := httptest.NewRequest(http.MethodGet, syncTopicsPeerPath, nil)
	candidate.Header.Set(syncTopicsPeerHeader, newPeerID)
	candidate.Header.Set(syncTopicsSecretHeader, newSecret)
	refusal := httptest.NewRecorder()
	coordinator.handleSyncTopicPeer(refusal, candidate)
	if refusal.Code != http.StatusServiceUnavailable || refusal.Body.String() != "Peer registration capacity\n" || registry.byPeer[newPeerID] != nil {
		t.Fatal("new authorized identity did not receive a capacity refusal before allocation")
	}

	setAllowed(true)
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		coordinator.handleSyncTopicPeer(w, r)
	}))
	defer srv.Close()
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+syncTopicsPeerPath, http.Header{
		syncTopicsPeerHeader: {peerID}, syncTopicsSecretHeader: {secret},
	})
	if err != nil {
		t.Fatal("prior identity could not reauthenticate at capacity")
	}
	defer func() {
		_ = ws.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("reauthenticated peer handler did not stop")
		}
	}()
	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	offer, err := readPeerFrame(ws)
	if err != nil || offer.Type != "offer" || offer.Fence != fence || offer.State != "offline" {
		t.Fatal("reauthentication did not see the original offline fence")
	}
	if err := ws.WriteJSON(syncTopicPeerFrame{
		Type: "bind", Version: syncTopicsPeerVersion, Epoch: offer.Epoch, Prior: fence, Instance: instance,
	}); err != nil {
		t.Fatal(err)
	}
	bound, err := readPeerFrame(ws)
	if err != nil || bound.Type != "bound" || bound.Fence != fence || !bound.Retired {
		t.Fatal("reauthentication did not preserve the fence and retirement marker")
	}
	registry.mu.Lock()
	reused := registry.byPeer[peerID] == cohort && len(registry.byKey) == syncTopicsPeerLimit && len(registry.byPeer) == syncTopicsPeerLimit
	registry.mu.Unlock()
	coordinator.syncMu.RLock()
	owners, subs, batches := coordinator.syncTopics.statsLocked()
	coordinator.syncMu.RUnlock()
	if !reused || owners != 0 || subs != 0 || batches != 0 {
		t.Fatal("reauthentication allocated another record or restored canceled work")
	}
}
