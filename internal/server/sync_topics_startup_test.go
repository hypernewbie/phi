package server

import (
	"testing"
	"time"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

func TestSyncTopicFollowerFirstReadyUsesWiredBridge(t *testing.T) {
	f := newSyncTopicLoopback(t)
	// Complete the first handshake before running any later startup steps.
	f.connect(t)
	epoch := f.coordinator.syncTopics.epoch
	if epoch == f.follower.syncTopics.epoch {
		t.Fatal("fixture must distinguish the coordinator epoch from the local default")
	}
	binding := f.native.subscribe(t, "1")
	if binding.GetHttpStatus() != 200 || binding.GetCoordinatorEpoch() != epoch || binding.GetTopicBindingSeq() == 0 {
		t.Fatal("first native subscribe did not use the coordinator epoch")
	}
	now := time.Now()
	sealedAt := now.Add(syncTopicBatchWindow)
	f.coordinator.syncMu.Lock()
	queued, err := f.coordinator.syncTopics.admitPostLocked("alerts", "first", now)
	deliveries := f.coordinator.syncTopics.pumpLocked(sealedAt)
	if !queued || err != nil || len(deliveries) != 1 {
		f.coordinator.syncMu.Unlock()
		t.Fatal("first subscription did not reserve one batch on the coordinator")
	}
	delivery := deliveries[0]
	f.coordinator.syncTopics.markSentLocked(delivery.owner, delivery.batch.id, sealedAt)
	f.coordinator.syncMu.Unlock()
	if err := delivery.owner.remoteSend(delivery.batch); err != nil {
		t.Fatal("first batch could not be sent")
	}
	for {
		frame, err := f.native.stream.Recv()
		if err != nil {
			t.Fatal("native stream did not receive its first batch")
		}
		push := frame.GetSyncboardNotification()
		if push == nil {
			continue
		}
		if push.GetCoordinatorEpoch() != epoch || push.GetMessageId() != delivery.batch.id || string(push.GetValue()) != string(delivery.batch.text) {
			t.Fatal("native stream received the wrong first batch")
		}
		f.native.send(t, &pibridgepb.PiToPhi{Payload: &pibridgepb.PiToPhi_SyncboardPushAck{SyncboardPushAck: &pibridgepb.SyncboardPushAck{
			MessageId: push.GetMessageId(), Seq: push.GetSeq(), CoordinatorEpoch: push.GetCoordinatorEpoch(),
		}}})
		break
	}
	waitForSyncTopicState(t, "first native ACK to release the reservation", func() bool {
		f.coordinator.syncMu.RLock()
		defer f.coordinator.syncMu.RUnlock()
		_, subs, batches := f.coordinator.syncTopics.statsLocked()
		return subs == 1 && batches == 0
	})
}
