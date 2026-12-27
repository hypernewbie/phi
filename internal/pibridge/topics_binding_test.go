package pibridge

import (
	"errors"
	"math"
	"testing"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

func TestSyncTopicMarkerOnlyOwnerKeepsItsSlot(t *testing.T) {
	s := &Server{reg: newRegistry(), syncboardTopicEpoch: "e1"}
	addLease := func(id string) *lease {
		l := &lease{paneID: id, processID: id, state: leaseLive, maxGen: 1, peer: &peer{}, caps: []string{CapabilitySyncboardTopics}}
		s.reg.byProcess[id], s.reg.byPane[id] = l, l
		return l
	}
	// Leave one slot. Epoch changes must not return it to the registry.
	s.reg.topicOwners = maxTopicOwners - 1
	first := addLease("first")
	if _, seq, err := s.BindSyncboardTopic(first.processID, "e1"); err != nil || seq != 1 {
		t.Fatalf("first bind = %d, %v", seq, err)
	}
	first.peer = nil
	s.SetSyncboardTopicEpoch("e2")
	if first.topicBinding != 0 || first.topicRetired.GetThroughBindingSeq() != 1 {
		t.Fatal("first lease did not retain just its retirement marker")
	}
	other := addLease("other")
	if _, _, err := s.BindSyncboardTopic(other.processID, "e2"); !errors.Is(err, ErrTopicBacklogFull) || other.topicNextBinding != 0 {
		t.Fatal("marker-only owners did not block a new binding at capacity")
	}
	first.peer = newPeer(1, "session", nil)
	if _, seq, err := s.BindSyncboardTopic(first.processID, "e2"); err != nil || seq != 2 {
		t.Fatalf("owner could not reuse its own slot: %d, %v", seq, err)
	}
	s.Revoke(first.processID)
	if _, seq, err := s.BindSyncboardTopic(other.processID, "e2"); err != nil || seq != 1 {
		t.Fatalf("revocation did not release its slot: %d, %v", seq, err)
	}
}

func TestSyncTopicFullWriterDefersBindingUntilMarkerQueued(t *testing.T) {
	s, l, owner := topicAdmissionFixture()
	p := newPeer(1, owner.SessionID, nil)
	l.peer = p
	for p.sendSyncboardNonfatal(acceptedMsg(1)) {
	}
	s.SetSyncboardTopicEpoch("e2")
	if l.topicRetiredSentTo != nil {
		t.Fatal("full writer marked the retirement as queued")
	}
	if _, _, err := s.BindSyncboardTopic(owner.ProcessID, "e2"); !errors.Is(err, ErrTopicUnavailable) || l.topicNextBinding != 1 {
		t.Fatal("new binding bypassed the unsent marker")
	}
	// A new stream has room. Its first topic message must be the marker.
	l.peer = newPeer(1, owner.SessionID, nil)
	if _, seq, err := s.BindSyncboardTopic(owner.ProcessID, "e2"); err != nil || seq != 2 {
		t.Fatalf("second binding = %d, %v", seq, err)
	}
	select {
	case msg := <-l.peer.sendCh:
		if msg.GetSyncboardTopicRetired().GetThroughBindingSeq() != 1 {
			t.Fatal("wrong retirement watermark")
		}
	default:
		t.Fatal("new binding issued before marker enqueue")
	}
}

func TestSyncTopicBindingExhaustionAllowsExistingAckAndRetirement(t *testing.T) {
	s, l, owner := topicAdmissionFixture()
	l.peer = newPeer(1, owner.SessionID, nil)
	l.topicNextBinding, l.topicBinding = math.MaxUint64, math.MaxUint64
	if _, seq, err := s.BindSyncboardTopic(owner.ProcessID, "epoch"); err != nil || seq != math.MaxUint64 {
		t.Fatal("duplicate subscribe did not reuse the final binding")
	}
	if err := s.SendSyncboardTopic(SyncboardTopicPush{Owner: owner, Epoch: "epoch", Topic: "alerts", Seq: 1, BatchID: "batch"}); err != nil {
		t.Fatal(err)
	}
	s.deliverSyncboardTopicAck(l, l.peer, &pibridgepb.SyncboardPushAck{CoordinatorEpoch: "epoch", Seq: 1, MessageId: "batch"})
	if l.pendingTopicCount() != 0 {
		t.Fatal("exhaustion blocked ACK of the final binding")
	}
	s.SetSyncboardTopicEpoch("e2")
	if l.topicRetired.GetThroughBindingSeq() != math.MaxUint64 {
		t.Fatal("final binding did not retire")
	}
	if _, _, err := s.BindSyncboardTopic(owner.ProcessID, "e2"); !errors.Is(err, ErrTopicBacklogFull) || l.topicNextBinding != math.MaxUint64 {
		t.Fatal("exhausted binding counter wrapped")
	}
}
