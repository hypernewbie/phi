package ws

import (
	"bytes"
	"errors"
	"testing"
	"time"
)

// A refusal names the floor the pane can still serve. That floor is a
// promise: the bytes from it stay servable while the client comes back
// for them. Without the promise a client that attaches to a producing
// pane is one round trip behind the floor, never catches up, and gives
// up on the history.
func TestCertifiedFloorStaysServable(t *testing.T) {
	const capacity = 64 << 10
	hub := NewHub(capacity)
	if err := hub.InitPaneJournal("p", 80, 24); err != nil {
		t.Fatal(err)
	}
	first := bytes.Repeat([]byte("x"), 2*capacity)
	if err := hub.Ingest("p", first); err != nil {
		t.Fatal(err)
	}
	ph, _ := hub.LookupPane("p")
	epoch := ph.EpochOf()

	// The client asks for an evicted prefix. The refusal certifies the
	// floor the pane can still serve.
	_, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: 0, Latest: true})
	if !errors.Is(err, ErrReplayExpired) {
		t.Fatalf("replay from an evicted prefix = %v, want expired", err)
	}
	ph.mu.Lock()
	floor := ph.replayWindowLocked().Oldest
	ph.mu.Unlock()
	if floor == 0 {
		t.Fatal("the refusal certified no floor")
	}

	// The pane keeps producing while the client is on its way back.
	later := bytes.Repeat([]byte("y"), 8<<10)
	if err := hub.Ingest("p", later); err != nil {
		t.Fatal(err)
	}

	// The client comes back for the certified floor: it must be served,
	// with the certified bytes and the output produced since.
	page, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: floor, Latest: true})
	if err != nil {
		t.Fatalf("the certified floor was not served: %v", err)
	}
	if page.Start != floor {
		t.Fatalf("page starts at %d, want the certified floor %d", page.Start, floor)
	}
	want := append(bytes.Repeat([]byte("x"), capacity), later...)
	if !bytes.Equal(page.Data, want) {
		t.Fatalf("certified page = %d bytes, want %d", len(page.Data), len(want))
	}
}

// A promise that nobody claims must not pin the pane's window forever.
func TestCertifiedFloorExpires(t *testing.T) {
	restore := leaseDuration
	leaseDuration = 50 * time.Millisecond
	defer func() { leaseDuration = restore }()

	const capacity = 64 << 10
	hub := NewHub(capacity)
	if err := hub.InitPaneJournal("p", 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := hub.Ingest("p", bytes.Repeat([]byte("x"), 2*capacity)); err != nil {
		t.Fatal(err)
	}
	ph, _ := hub.LookupPane("p")
	epoch := ph.EpochOf()
	if _, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: 0, Latest: true}); !errors.Is(err, ErrReplayExpired) {
		t.Fatalf("replay from an evicted prefix = %v, want expired", err)
	}
	ph.mu.Lock()
	floor := ph.replayWindowLocked().Oldest
	ph.mu.Unlock()

	// The pane keeps producing past the promise.
	if err := hub.Ingest("p", bytes.Repeat([]byte("y"), 8<<10)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * leaseDuration)

	// The promise is over: the next output moves the floor on and the
	// old prefix is refused again.
	if err := hub.Ingest("p", bytes.Repeat([]byte("z"), 8<<10)); err != nil {
		t.Fatal(err)
	}
	ph.mu.Lock()
	moved := ph.replayWindowLocked().Oldest
	ph.mu.Unlock()
	if moved <= floor {
		t.Fatalf("the floor did not move past the expired promise: %d", moved)
	}
	if _, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: floor, Latest: true}); !errors.Is(err, ErrReplayExpired) {
		t.Fatalf("replay from an expired promise = %v, want expired", err)
	}
}

// The waiting bytes are bounded: a promise cannot grow a pane's window
// without limit.
func TestCertifiedFloorMemoryIsBounded(t *testing.T) {
	const capacity = 64 << 10
	hub := NewHub(capacity)
	if err := hub.InitPaneJournal("p", 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := hub.Ingest("p", bytes.Repeat([]byte("x"), 2*capacity)); err != nil {
		t.Fatal(err)
	}
	ph, _ := hub.LookupPane("p")
	epoch := ph.EpochOf()
	if _, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: 0, Latest: true}); !errors.Is(err, ErrReplayExpired) {
		t.Fatalf("replay from an evicted prefix = %v, want expired", err)
	}

	// Far more output than the window can hold arrives while the promise
	// stands.
	if err := hub.Ingest("p", bytes.Repeat([]byte("y"), 8*capacity)); err != nil {
		t.Fatal(err)
	}
	ph.mu.Lock()
	used, ringCapacity := ph.win.ring.Stats()
	tail := len(ph.win.leaseTail)
	leaseCapacity := ph.win.leaseCapacity()
	ph.mu.Unlock()
	if used > ringCapacity {
		t.Fatalf("the ring holds %d bytes of a %d byte window", used, ringCapacity)
	}
	if tail > leaseCapacity {
		t.Fatalf("the promise waits for %d bytes of a %d byte bound", tail, leaseCapacity)
	}
	// The window still serves its newest bytes.
	ph.mu.Lock()
	newest := ph.replayWindowLocked().Oldest
	ph.mu.Unlock()
	page, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: newest, Latest: true})
	if err != nil {
		t.Fatalf("the newest page was not served: %v", err)
	}
	if len(page.Data) == 0 || !bytes.HasSuffix(page.Data, []byte("y")) {
		t.Fatalf("the newest page does not carry the newest bytes: %q", page.Data)
	}
}

// A promise that a flood outruns releases itself: the window keeps
// serving the newest bytes and the waiting payload does not accumulate.
func TestCertifiedFloorReleasesAtItsBound(t *testing.T) {
	const capacity = 64 << 10
	hub := NewHub(capacity)
	if err := hub.InitPaneJournal("p", 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := hub.Ingest("p", bytes.Repeat([]byte("x"), 2*capacity)); err != nil {
		t.Fatal(err)
	}
	ph, _ := hub.LookupPane("p")
	epoch := ph.EpochOf()
	if _, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: 0, Latest: true}); !errors.Is(err, ErrReplayExpired) {
		t.Fatalf("replay from an evicted prefix = %v, want expired", err)
	}
	ph.mu.Lock()
	bound := ph.win.leaseCapacity()
	ph.mu.Unlock()

	// A flood past the bound: the promise cannot hold it, so it lets go.
	if err := hub.Ingest("p", bytes.Repeat([]byte("y"), bound+capacity)); err != nil {
		t.Fatal(err)
	}
	ph.mu.Lock()
	tail := len(ph.win.leaseTail)
	oldest := ph.win.floor()
	head := ph.win.head
	ph.mu.Unlock()
	if tail > bound {
		t.Fatalf("the promise holds %d bytes past its %d byte bound", tail, bound)
	}
	// The newest bytes are still served, from a floor the window names.
	page, err := hub.Replay("p", ReplayRequest{Epoch: epoch, From: oldest, Latest: true})
	if err != nil {
		t.Fatalf("the newest page was not served: %v", err)
	}
	if page.Start != oldest || page.Start+uint64(len(page.Data)) != head {
		t.Fatalf("page covers [%d, %d), want [%d, %d)", page.Start, page.Start+uint64(len(page.Data)), oldest, head)
	}
	if !bytes.HasSuffix(page.Data, []byte("y")) {
		t.Fatalf("the newest page does not carry the newest bytes")
	}
}
