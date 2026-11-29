package server

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func FuzzSyncTopicPeerTakeover(f *testing.F) {
	f.Add([]byte{})
	f.Add([]byte{1, 7, 0, 17, 3, 13, 2, 4, 0, 4, 5})
	f.Add([]byte{0, 0, 0, 4, 19, 13, 7, 1, 5})
	f.Add([]byte{6, 2, 7, 6, 0, 4, 7})
	f.Fuzz(func(t *testing.T, events []byte) {
		if len(events) > 64 {
			return
		}
		const peerID, epoch = "f1", "epoch"
		now := time.Unix(800, 0)
		app := &Server{syncTopics: newSyncTopicEngine(epoch), syncTopicPeers: newSyncTopicPeerRegistry()}
		registry := app.peerRegistry()
		secret := strings.Repeat("a", 64)
		type binding struct {
			conn          *syncTopicPeerConn
			fence, stream string
		}
		bind := func(instance, prior string) binding {
			t.Helper()
			conn := &syncTopicPeerConn{app: app, peerID: peerID, secret: secret}
			cohort, err := registry.bind(app, peerID, instance, prior, conn)
			if err != nil {
				t.Fatalf("bind %s: %v", instance, err)
			}
			conn.cohort = cohort
			if cohort.fence == "" || cohort.stream == "" {
				t.Fatal("bind did not issue both tokens")
			}
			return binding{conn, cohort.fence, cohort.stream}
		}
		owner := syncTopicWireOwn{Pane: "pane", Process: "proc", Generation: 1, RuntimeID: "rt", SessionID: "session"}
		reserve := func(b binding, value string) *syncTopicBatch {
			t.Helper()
			b.conn.writer = pausedSyncTopicWriter()
			defer func() { b.conn.writer = nil }()
			registry.control(app, b.conn, &syncTopicPeerFrame{
				Type: "control", Epoch: epoch, Fence: b.fence, Stream: b.stream,
				Control: "1", Action: "register", Owner: &owner, Topic: "topic",
			})
			queued, err := app.syncTopics.admitPostLocked("topic", value, now)
			o := app.syncTopics.owners[syncTopicOwnerKey(syncTopicOwnerFromWire(peerID, owner))]
			if err != nil || !queued || o == nil || len(o.batches) != 1 {
				t.Fatal("peer did not reserve one batch")
			}
			return o.batches[0]
		}
		ready := func(b binding) {
			b.conn.writer = pausedSyncTopicWriter()
			defer func() { b.conn.writer = nil }()
			registry.ready(app, b.conn, &syncTopicPeerFrame{
				Type: "ready", Epoch: epoch, Fence: b.fence, Stream: b.stream, Last: "1",
			})
		}

		original := bind("original", "")
		oldBatch := reserve(original, "old")
		registry.closeConn(app, original.conn)
		committed := bind("replacement", original.fence)
		if _, subs, batches := app.syncTopics.statsLocked(); subs != 0 || batches != 0 || committed.fence == original.fence {
			t.Fatal("takeover did not replace the old fence and reservations")
		}
		// Lose bound. Retry before the coordinator processes the first close.
		current := bind("replacement", original.fence)
		if current.fence != committed.fence || current.stream == committed.stream {
			t.Fatal("retry did not resume takeover with a fresh stream")
		}
		head := reserve(current, "new")
		if head.id == oldBatch.id {
			t.Fatal("takeover reused the retired batch ID")
		}
		ready(current)
		wantOnline, wantReady := true, true
		stale := []binding{original, committed}

		check := func(step int) {
			t.Helper()
			wantState := "offline"
			var wantConn *syncTopicPeerConn
			if wantOnline {
				wantState, wantConn = "online", current.conn
			}
			fence, state := registry.offer(peerID)
			cohort := registry.byPeer[peerID]
			if cohort != committed.conn.cohort || len(registry.byKey) != 1 || len(registry.byPeer) != 1 ||
				fence != committed.fence || state != wantState || cohort.conn != wantConn ||
				cohort.stream != current.stream || cohort.ready != wantReady || app.syncTopics.remoteReady[peerID] != wantReady {
				t.Fatalf("step %d: want one replacement cohort, %s, ready=%t, on the latest stream", step, wantState, wantReady)
			}
			owners, subs, batches := app.syncTopics.statsLocked()
			o := app.syncTopics.owners[syncTopicOwnerKey(syncTopicOwnerFromWire(peerID, owner))]
			if owners != 1 || subs != 1 || batches != 1 || o == nil || len(o.batches) != 1 || o.batches[0] != head {
				t.Fatalf("step %d: reconnect or stale callback changed reservations", step)
			}
			deliveries := app.syncTopics.pumpLocked(now.Add(syncTopicBatchWindow))
			if wantReady && (len(deliveries) != 1 || deliveries[0].batch != head) || !wantReady && len(deliveries) != 0 {
				t.Fatalf("step %d: delivery did not follow the current stream's ready state", step)
			}
		}
		check(-1)
		for i, event := range events {
			old := stale[int(event/8)%len(stale)]
			switch event % 8 {
			case 0: // Bound can be lost again, before or after close is processed.
				stale = append(stale, current)
				next := bind("replacement", original.fence)
				if next.stream == current.stream {
					t.Fatalf("step %d: rebind reused the stream token", i)
				}
				current = next
				wantOnline, wantReady = true, false
			case 1: // Delayed or duplicate close on a superseded stream.
				registry.closeConn(app, old.conn)
			case 2:
				registry.closeConn(app, current.conn)
				wantOnline, wantReady = false, false
			case 3:
				ready(old)
			case 4:
				ready(current)
				wantReady = wantOnline
			case 5: // A competing instance has a stale frozen prior.
				candidate := &syncTopicPeerConn{app: app, peerID: peerID, secret: secret}
				if _, err := registry.bind(app, peerID, "competitor", original.fence, candidate); !errors.Is(err, errSyncTopicPeerConflict) {
					t.Fatalf("step %d: stale takeover got %v, want conflict", i, err)
				}
			case 6, 7: // An otherwise eligible candidate expired before commit.
				instance := "replacement"
				if event%8 == 7 {
					instance = "competitor"
				}
				candidate := &syncTopicPeerConn{app: app, peerID: peerID, secret: secret, bindBy: now}
				if _, err := registry.bind(app, peerID, instance, current.fence, candidate); !errors.Is(err, errSyncTopicPeerNotReady) {
					t.Fatalf("step %d: expired candidate got %v, want not ready", i, err)
				}
			}
			check(i)
		}
	})
}
