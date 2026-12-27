package server

import (
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"google.golang.org/protobuf/proto"
)

func TestSyncTopicLiveNativeRetry(t *testing.T) {
	for _, full := range []bool{false, true} {
		t.Run(map[bool]string{false: "lost-ack", true: "full-follower"}[full], func(t *testing.T) {
			f := newSyncTopicLoopback(t)
			f.connect(t)
			binding := f.native.subscribe(t, "1")
			if binding.GetHttpStatus() != 200 {
				t.Fatal("native subscription failed")
			}
			now := time.Unix(100, 0)
			f.coordinator.syncMu.Lock()
			queued, err := f.coordinator.syncTopics.admitPostLocked("alerts", "retained", now)
			f.coordinator.syncMu.Unlock()
			if err != nil || !queued {
				t.Fatal("missing coordinator reservation")
			}
			receive := func(at time.Time) *pibridgepb.SyncboardNotification {
				t.Helper()
				f.coordinator.syncMu.Lock()
				heads := f.coordinator.syncTopics.pumpLocked(at)
				if len(heads) != 1 || f.coordinator.syncTopics.totalBatches != 1 {
					f.coordinator.syncMu.Unlock()
					t.Fatal("expected one charged head")
				}
				head := heads[0]
				f.coordinator.syncTopics.markSentLocked(head.owner, head.batch.id, at)
				f.coordinator.syncMu.Unlock()
				if err := head.owner.remoteSend(head.batch); err != nil {
					t.Fatal("coordinator could not offer the batch")
				}
				frame, err := f.native.stream.Recv()
				if err != nil || frame.GetSyncboardNotification() == nil {
					t.Fatal("native stream did not receive the offered batch")
				}
				return frame.GetSyncboardNotification()
			}
			sealed := now.Add(syncTopicBatchWindow)
			first := receive(sealed)
			// Withhold the ACK. A later response on the same serialized writer
			// proves that the first send completed before the retry.
			again := f.native.subscribe(t, "2")
			if again.GetHttpStatus() != 200 || again.GetTopicBindingSeq() != binding.GetTopicBindingSeq() {
				t.Fatal("duplicate subscribe changed the binding")
			}
			if full {
				f.client.mu.Lock()
				for i := 1; i < maxSyncTopicPeerBatches; i++ {
					f.client.batches["other-"+strconv.Itoa(i)] = syncTopicWireOwn{Pane: "other"}
				}
				f.client.mu.Unlock()
			}
			retry := receive(sealed.Add(500 * time.Millisecond))
			if !proto.Equal(first, retry) {
				t.Fatal("native retry changed the retained notification")
			}
			f.native.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_SyncboardPushAck{SyncboardPushAck: &pibridgepb.SyncboardPushAck{
				Seq: retry.GetSeq(), MessageId: retry.GetMessageId(), CoordinatorEpoch: retry.GetCoordinatorEpoch(),
			}}})
			waitForSyncTopicState(t, "retry ACK to release the coordinator head", func() bool {
				f.coordinator.syncMu.RLock()
				defer f.coordinator.syncMu.RUnlock()
				return f.coordinator.syncTopics.totalBatches == 0
			})
		})
	}
}

func TestSyncTopicRetirementReleasesOnlyMatchingFollowerCopies(t *testing.T) {
	c := newSyncTopicPeerClient(&Server{}, url.URL{}, "", "f1", "")
	c.epoch = "e1"
	owner := pibridge.SyncboardOwner{PaneID: "pane", ProcessID: "proc", Generation: 1}
	old := *wireOwnerFromPibridge(owner)
	next := old
	next.Generation++
	c.batches["old"], c.batches["new"] = old, next
	c.RetireOwner(owner, "former")
	if len(c.batches) != 2 {
		t.Fatal("stale epoch released a current copy")
	}
	c.RetireOwner(owner, "e1")
	if len(c.batches) != 1 || c.batches["new"] != next {
		t.Fatal("retirement must drop only the retired generation's copy")
	}
}
