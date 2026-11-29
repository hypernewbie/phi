package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/config"
	"github.com/hypernewbie/phi/internal/pibridge"
)

func TestSyncTopicRetirementSurvivesLostRegistrationResultAndFullWriter(t *testing.T) {
	for _, scenario := range []string{"result-lost-until-reconnect", "late-result-while-full"} {
		t.Run(scenario, func(t *testing.T) {
			testSyncTopicRetirementRecovery(t, scenario == "late-result-while-full")
		})
	}
}

func testSyncTopicRetirementRecovery(t *testing.T, lateResult bool) {
	t.Helper()
	withTempConfig(t)
	coordinator := testServer
	const peerID = "f1"
	secret := strings.Repeat("a", 64)
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncTopicsAllowedPeers = map[string]string{peerID: secret}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	handlerDone := make(chan struct{}, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { handlerDone <- struct{}{} }()
		coordinator.handleSyncTopicPeer(w, r)
	}))
	defer srv.Close()
	awaitHandler := func() {
		t.Helper()
		select {
		case <-handlerDone:
		case <-time.After(2 * time.Second):
			t.Error("coordinator stream handler did not stop")
		}
	}
	target, err := url.Parse("ws" + strings.TrimPrefix(srv.URL, "http") + syncTopicsPeerPath)
	if err != nil {
		t.Fatal(err)
	}
	client := newSyncTopicPeerClient(&Server{}, *target, srv.URL, peerID, secret)
	ws, _, err := websocket.DefaultDialer.Dial(target.String(), http.Header{
		syncTopicsPeerHeader: {peerID}, syncTopicsSecretHeader: {secret},
	})
	if err != nil {
		t.Fatal("initial peer dial failed")
	}
	firstJoined := false
	defer func() {
		_ = ws.Close()
		if !firstJoined {
			awaitHandler()
		}
	}()
	read := func(want string) *syncTopicPeerFrame {
		t.Helper()
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		frame, err := readPeerFrame(ws)
		if err != nil || frame.Type != want {
			t.Fatalf("initial stream did not receive %s: %v", want, err)
		}
		return frame
	}
	offer := read("offer")
	if err := ws.WriteJSON(syncTopicPeerFrame{
		Type: "bind", Version: syncTopicsPeerVersion, Epoch: offer.Epoch,
		Instance: client.instance, Prior: offer.Fence,
	}); err != nil {
		t.Fatal("initial peer bind failed")
	}
	bound := read("bound")
	if err := ws.WriteJSON(syncTopicPeerFrame{
		Type: "ready", Epoch: bound.Epoch, Fence: bound.Fence, Stream: bound.Stream, Last: "0",
	}); err != nil {
		t.Fatal("initial peer ready failed")
	}
	// Step the real writer queue manually on the first stream so pressure does
	// not depend on kernel buffer sizes or where a goroutine gets scheduled.
	writer := pausedSyncTopicWriter()
	client.ws, client.writer = ws, writer
	client.active, client.epoch, client.expectedPrior = true, bound.Epoch, offer.Fence
	client.fence, client.stream = bound.Fence, bound.Stream
	client.handleReadyAck(read("ready_ack"))
	owner := pibridge.SyncboardOwner{PaneID: "pane", ProcessID: "proc", Generation: 1, RuntimeID: "rt", SessionID: "session"}
	other := owner
	other.PaneID = "other-pane"
	register := func(owner pibridge.SyncboardOwner, topic string) (*syncTopicPeerFrame, <-chan error) {
		t.Helper()
		settled := make(chan error, 1)
		go func() { settled <- client.Register(owner, topic) }()
		select {
		case <-writer.wake:
		case <-time.After(2 * time.Second):
			t.Fatal("registration was not queued")
		}
		writer.mu.Lock()
		if len(writer.queue) != 1 || writer.queue[0].kind != "control" {
			writer.mu.Unlock()
			t.Fatal("expected exactly one control at a time")
		}
		data := writer.queue[0].data
		writer.queue, writer.bytes = nil, 0
		writer.mu.Unlock()
		if err := ws.WriteMessage(websocket.TextMessage, data); err != nil {
			t.Fatal("registration did not reach the coordinator")
		}
		result := read("result")
		if result.Result != "ok" {
			t.Fatalf("registration result = %q, want ok", result.Result)
		}
		return result, settled
	}
	awaitRegister := func(settled <-chan error) error {
		t.Helper()
		select {
		case err := <-settled:
			return err
		case <-time.After(2 * time.Second):
			t.Fatal("registration did not settle")
			return nil
		}
	}
	for _, topic := range []string{"keep", "first", "second"} {
		subscriber := owner
		if topic == "keep" {
			subscriber = other
		}
		result, settled := register(subscriber, topic)
		client.handleResult(result)
		if err := awaitRegister(settled); err != nil {
			t.Fatal(err)
		}
	}
	lost, settled := register(owner, "third") // C committed; F has not seen the result.
	coordinator.syncMu.Lock()
	for _, topic := range []string{"keep", "first", "second", "third"} {
		if queued, err := coordinator.syncTopics.admitPostLocked(topic, topic, time.Now()); err != nil || !queued {
			coordinator.syncMu.Unlock()
			t.Fatalf("no reservation for %s", topic)
		}
	}
	otherWire := *wireOwnerFromPibridge(other)
	otherKey := syncTopicOwnerKey(syncTopicOwnerFromWire(peerID, otherWire))
	retiredKey := syncTopicOwnerKey(syncTopicOwnerFromWire(peerID, *wireOwnerFromPibridge(owner)))
	unrelated, retiring := coordinator.syncTopics.owners[otherKey], coordinator.syncTopics.owners[retiredKey]
	if unrelated == nil || len(unrelated.batches) != 1 || retiring == nil || len(retiring.batches) != 3 {
		coordinator.syncMu.Unlock()
		t.Fatal("coordinator did not retain three retiring batches and one unrelated batch")
	}
	keep := unrelated.batches[0]
	coordinator.syncMu.Unlock()
	for i := uint64(1); i <= syncTopicsPeerQueueFrames; i++ {
		if err := writer.enqueue(syncTopicPeerFrame{Type: "ack", Seq: canonicalCounter(i)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.enqueue(syncTopicPeerFrame{Type: "ack", Seq: "99"}); !errors.Is(err, errSyncTopicCapacity) {
		t.Fatal("initial follower writer is not full")
	}
	client.RetireOwner(owner, bound.Epoch)
	client.mu.Lock()
	pending := client.pending
	ordered := pending != nil && pending.retired && pending.seq == 4 && client.control == 3 && len(client.dirtyRetire) == 1 && len(client.intents) == 1
	client.mu.Unlock()
	if !ordered {
		t.Fatal("retirement did not preserve the unknown control and one owner-level cancellation")
	}
	if lateResult {
		client.handleResult(lost) // Retirement enqueue fails and closes the full stream.
		client.mu.Lock()
		retained := client.pending == nil && client.control == 4 && len(client.dirtyRetire) == 1 && len(client.intents) == 1
		client.mu.Unlock()
		if !retained {
			t.Fatal("failed enqueue did not retain one retirement")
		}
	} else {
		_ = ws.Close()
	}
	awaitHandler()
	firstJoined = true
	client.mu.Lock()
	client.active, client.ready, client.ws, client.writer = false, false, nil, nil
	client.mu.Unlock()
	workerDone := make(chan struct{})
	go func() { defer close(workerDone); _ = client.connect(secret) }()
	defer func() {
		client.mu.Lock()
		conn := client.ws
		client.mu.Unlock()
		if conn != nil {
			_ = conn.Close()
		}
		select {
		case <-workerDone:
		case <-time.After(6 * time.Second):
			t.Error("recovering follower did not stop")
		}
		awaitHandler()
	}()
	if err := awaitRegister(settled); !errors.Is(err, errSyncTopicPeerNotReady) {
		t.Fatalf("retired registration settled as %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		client.mu.Lock()
		ready := client.ready
		intent := client.intents[other.PaneID+"\x00"+other.ProcessID+"\x00keep"]
		clean := client.control == 5 && client.pending == nil && len(client.dirtyRetire) == 0 &&
			len(client.intents) == 1 && intent.owner == otherWire && client.fence == bound.Fence && client.stream != bound.Stream
		client.mu.Unlock()
		if ready {
			if !clean {
				t.Fatal("recovery became ready before one ordered retirement was confirmed")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("reconnected follower did not reach ready")
		}
		time.Sleep(time.Millisecond)
	}
	registry := coordinator.peerRegistry()
	registry.mu.Lock()
	cohort := registry.byPeer[peerID]
	retirement := peerControlFingerprint(&syncTopicPeerFrame{Action: "retire_owner", Owner: wireOwnerFromPibridge(owner)})
	confirmed := cohort != nil && cohort.ready && cohort.lastControl == 5 && cohort.lastFingerprint == retirement && cohort.lastResult == "ok"
	registry.mu.Unlock()
	if !confirmed {
		t.Fatal("coordinator did not finish with exactly one successful owner retirement")
	}
	coordinator.syncMu.RLock()
	owners, subs, batches := coordinator.syncTopics.statsLocked()
	remaining := coordinator.syncTopics.owners[otherKey]
	unchanged := remaining != nil && len(remaining.batches) == 1 && remaining.batches[0] == keep
	coordinator.syncMu.RUnlock()
	if owners != 1 || subs != 1 || batches != 1 || !unchanged {
		t.Fatal("retirement did not cancel all three topics and preserve the other owner's batch")
	}
}
