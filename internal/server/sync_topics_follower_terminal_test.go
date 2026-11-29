package server

import (
	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"math"
	"testing"
	"time"
)

func TestSyncTopicFollowerExhaustionFencesNativeBinding(t *testing.T) {
	f := newSyncTopicLoopback(t)
	f.connect(t)
	coordinator, follower, client, native := f.coordinator, f.follower, f.client, f.native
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
	cohort := registry.byPeer[client.peerID]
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
