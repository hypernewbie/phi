package server

import (
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hypernewbie/phi/internal/config"
)

func TestSyncTopicTerminalSequenceReservedAndResultRecovers(t *testing.T) {
	withTempConfig(t)
	coordinator := testServer
	const peer, instance = "f1", "instance"
	secret := strings.Repeat("a", 64)
	if _, err := testStore.Update(func(cfg *config.Config) error {
		cfg.SyncTopicsAllowedPeers = map[string]string{peer: secret}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{}, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { done <- struct{}{} }()
		coordinator.handleSyncTopicPeer(w, r)
	}))
	defer srv.Close()
	var ws *websocket.Conn
	closeFeed := func() {
		t.Helper()
		if ws == nil {
			return
		}
		_ = ws.Close()
		ws = nil
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("peer feed handler did not stop")
		}
	}
	defer closeFeed()
	read := func(want string) *syncTopicPeerFrame {
		t.Helper()
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		frame, err := readPeerFrame(ws)
		if err != nil || frame.Type != want {
			t.Fatalf("expected %s on peer feed: %v", want, err)
		}
		return frame
	}
	write := func(frame syncTopicPeerFrame) {
		t.Helper()
		if err := ws.WriteJSON(frame); err != nil {
			t.Fatal(err)
		}
	}
	open := func() *syncTopicPeerFrame {
		t.Helper()
		var err error
		ws, _, err = websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+syncTopicsPeerPath, http.Header{
			syncTopicsPeerHeader: {peer}, syncTopicsSecretHeader: {secret},
		})
		if err != nil {
			t.Fatal("peer dial failed")
		}
		offer := read("offer")
		write(syncTopicPeerFrame{
			Type: "bind", Version: syncTopicsPeerVersion, Epoch: offer.Epoch, Instance: instance, Prior: offer.Fence,
		})
		return read("bound")
	}
	bound := open()
	registry := coordinator.peerRegistry()
	registry.mu.Lock()
	cohort := registry.byPeer[peer]
	cohort.lastControl = math.MaxUint64 - 2
	registry.mu.Unlock()
	pending := &syncTopicWireOwn{Pane: "pane", Process: "proc", Generation: 1}
	control := func(seq uint64, action, topic string, owner *syncTopicWireOwn) {
		t.Helper()
		write(syncTopicPeerFrame{
			Type: "control", Epoch: bound.Epoch, Fence: bound.Fence, Stream: bound.Stream,
			Control: canonicalCounter(seq), Action: action, Owner: owner, Topic: topic,
		})
	}
	control(math.MaxUint64-1, "register", "alerts", pending)
	if read("result").Result != "ok" {
		t.Fatal("last ordinary registration failed")
	}
	coordinator.syncMu.Lock()
	queued, err := coordinator.syncTopics.admitPostLocked("alerts", "retained", time.Now())
	coordinator.syncMu.Unlock()
	if err != nil || !queued {
		t.Fatal("failed to reserve a batch before terminal retirement")
	}
	control(math.MaxUint64, "register", "must-not-bind", pending)
	if read("result").Result != "refused" {
		t.Fatal("registration consumed the reserved terminal sequence")
	}
	control(math.MaxUint64, "retire_owner", "", pending)
	if read("result").Result != "refused" {
		t.Fatal("owner retirement consumed the reserved terminal sequence")
	}
	control(math.MaxUint64, "retire_cohort", "", nil)
	// Wait for the terminal commit without reading its result.
	deadline := time.Now().Add(2 * time.Second)
	for {
		registry.mu.Lock()
		committed := cohort.terminal && cohort.lastControl == math.MaxUint64 && cohort.lastResult == "ok"
		registry.mu.Unlock()
		if committed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("terminal retirement did not commit")
		}
		time.Sleep(time.Millisecond)
	}
	first := bound
	closeFeed()
	bound = open()
	if bound.State != "terminal" || bound.Fence != first.Fence || bound.Stream == first.Stream {
		t.Fatal("reconnect did not recover the same terminal cohort")
	}
	control(math.MaxUint64, "retire_cohort", "", nil)
	if result := read("result"); result.Result != "ok" || result.Stream != bound.Stream || result.Control != canonicalCounter(math.MaxUint64) {
		t.Fatal("terminal retry did not recover the retained result")
	}
	write(syncTopicPeerFrame{
		Type: "ready", Epoch: bound.Epoch, Fence: bound.Fence, Stream: bound.Stream, Last: canonicalCounter(math.MaxUint64),
	})
	control(1, "register", "alerts", pending)
	if result := read("result"); result.Result != "refused" || result.Reason != "terminal" {
		t.Fatal("terminal stream accepted ordinary registration or ready")
	}
	coordinator.syncMu.RLock()
	owners, subs, batches := coordinator.syncTopics.statsLocked()
	coordinator.syncMu.RUnlock()
	if owners != 0 || subs != 0 || batches != 0 {
		t.Fatal("terminal recovery restored canceled work")
	}
}
