package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestSyncTopicRecoveryRetriesRetainedControlsAcrossHeartbeatDeadlines(t *testing.T) {
	oldControl, oldPing, oldRead := syncTopicsPeerControlTimeout, syncTopicsPeerPingInterval, syncTopicsPeerReadTimeout
	syncTopicsPeerControlTimeout = 400 * time.Millisecond
	syncTopicsPeerPingInterval = 25 * time.Millisecond
	syncTopicsPeerReadTimeout = 250 * time.Millisecond
	defer func() {
		syncTopicsPeerControlTimeout, syncTopicsPeerPingInterval, syncTopicsPeerReadTimeout = oldControl, oldPing, oldRead
	}()
	const epoch, fence, stream = "epoch", "fence", "new-stream"
	first := syncTopicWireOwn{Pane: "first", Process: "proc", Generation: 1}
	second := syncTopicWireOwn{Pane: "second", Process: "proc", Generation: 1}
	result := make(chan error, 1)
	release := make(chan struct{})
	handlerDone := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(handlerDone)
		ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			result <- err
			return
		}
		defer ws.Close()
		result <- exerciseSyncTopicHeartbeatRecovery(ws, epoch, fence, stream, []syncTopicWireOwn{first, second})
		<-release
	}))
	defer srv.Close()
	target, err := url.Parse("ws" + strings.TrimPrefix(srv.URL, "http"))
	if err != nil {
		t.Fatal(err)
	}
	secret := strings.Repeat("a", 64)
	client := newSyncTopicPeerClient(&Server{}, *target, srv.URL, "f1", secret)
	client.epoch, client.expectedPrior = epoch, fence
	// The old stream disconnected long enough for its retry worker to exit.
	pending := &syncTopicPeerPending{seq: 1, action: "retire_owner", owner: first, done: make(chan struct{})}
	client.pending = pending
	key := second.Pane + "\x00" + second.Process
	client.dirtyRetire[key] = syncTopicPeerRetire{owner: second, key: key}
	connectDone := make(chan struct{})
	go func() { defer close(connectDone); _ = client.connect(secret) }()
	defer func() {
		close(release)
		client.mu.Lock()
		ws := client.ws
		client.mu.Unlock()
		if ws != nil {
			_ = ws.Close()
		}
		select {
		case <-connectDone:
		case <-time.After(6 * time.Second):
			t.Error("follower reader did not stop")
		}
		select {
		case <-handlerDone:
		case <-time.After(time.Second):
			t.Error("coordinator fixture did not stop")
		}
	}()
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("coordinator fixture did not finish recovery")
	}
	deadline := time.Now().Add(time.Second)
	for {
		client.mu.Lock()
		ready := client.ready
		drained := client.control == 2 && client.pending == nil && len(client.dirtyRetire) == 0 && client.stream == stream
		client.mu.Unlock()
		if ready {
			if !drained {
				t.Fatal("follower became ready before confirming both retirements")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("follower did not accept the ready acknowledgement")
		}
		time.Sleep(time.Millisecond)
	}
}

func exerciseSyncTopicHeartbeatRecovery(ws *websocket.Conn, epoch, fence, stream string, owners []syncTopicWireOwn) error {
	_ = ws.SetReadDeadline(time.Now().Add(3 * time.Second))
	_ = ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
	if err := ws.WriteJSON(syncTopicPeerFrame{Type: "offer", Version: syncTopicsPeerVersion, Epoch: epoch, State: "offline", Fence: fence}); err != nil {
		return err
	}
	bind, err := readPeerFrame(ws)
	if err != nil || bind.Type != "bind" || bind.Prior != fence {
		return fmt.Errorf("expected bind with frozen prior: %v", err)
	}
	if err := ws.WriteJSON(syncTopicPeerFrame{Type: "bound", Epoch: epoch, Fence: fence, Stream: stream, State: "online"}); err != nil {
		return err
	}
	pings := 0
	pong := ws.PingHandler()
	ws.SetPingHandler(func(data string) error {
		pings++
		return pong(data)
	})
	for i, owner := range owners {
		seq := canonicalCounter(uint64(i + 1))
		before := pings
		// Ignore the initial result. Do not reply until the exact retry arrives.
		for attempt := 1; attempt <= 2; attempt++ {
			frame, err := readPeerFrame(ws)
			if err != nil || frame.Type != "control" || frame.Action != "retire_owner" || frame.Control != seq ||
				frame.Owner == nil || *frame.Owner != owner || frame.Epoch != epoch || frame.Fence != fence || frame.Stream != stream {
				return fmt.Errorf("expected retirement %s attempt %d on current stream: %v", seq, attempt, err)
			}
		}
		if pings < before+2 {
			return fmt.Errorf("retirement %s retried without ongoing heartbeat traffic", seq)
		}
		if err := ws.WriteJSON(syncTopicPeerFrame{
			Type: "result", Epoch: epoch, Fence: fence, Stream: stream, Control: seq, Result: "ok",
		}); err != nil {
			return err
		}
	}
	ready, err := readPeerFrame(ws)
	if err != nil || ready.Type != "ready" || ready.Last != canonicalCounter(uint64(len(owners))) ||
		ready.Epoch != epoch || ready.Fence != fence || ready.Stream != stream {
		return fmt.Errorf("expected ready after both retirements: %v", err)
	}
	return ws.WriteJSON(syncTopicPeerFrame{Type: "ready_ack", Epoch: epoch, Fence: fence, Stream: stream, Last: ready.Last})
}
