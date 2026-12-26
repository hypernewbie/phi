package pibridge

import (
	"context"
	"strings"
	"testing"
	"time"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"google.golang.org/protobuf/proto"
)

func recvSetFastModeRequest(t *testing.T, stream pibridgepb.Integration_ConnectClient) (string, *pibridgepb.SetFastModeRequest) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan struct {
		msg *pibridgepb.PhiToPi
		err error
	}, 1)
	go func() {
		msg, err := stream.Recv()
		result <- struct {
			msg *pibridgepb.PhiToPi
			err error
		}{msg, err}
	}()
	select {
	case got := <-result:
		if got.err != nil {
			t.Fatalf("recv set-fast-mode request: %v", got.err)
		}
		request := got.msg.GetSetFastModeRequest()
		if request == nil {
			t.Fatalf("not a set-fast-mode request: %v", got.msg.GetPayload())
		}
		return request.GetRequestId(), request
	case <-ctx.Done():
		t.Fatal("timed out waiting for set-fast-mode request")
		return "", nil
	}
}

func sendSetFastModeAck(t *testing.T, stream pibridgepb.Integration_ConnectClient, pane, process string, generation uint64, ack *pibridgepb.SetFastModeAck) {
	t.Helper()
	if err := stream.Send(&pibridgepb.PiToPhi{
		PaneId: pane, ProcessId: process, RuntimeGeneration: generation,
		Payload: &pibridgepb.PiToPhi_SetFastModeAck{SetFastModeAck: ack},
	}); err != nil {
		t.Fatalf("send set-fast-mode ack: %v", err)
	}
}

func TestRequestSetFastModeCapabilityGenerationAndRoundTrip(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()

	// Without psi.fast-mode.v1 negotiated (e.g. real Pi), request is refused locally.
	_, piProc, _, piCancel := openLeaseStream(t, s, sock, "pane-real-pi", CapabilityLifecycle, CapabilityThinking)
	defer piCancel()
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	if _, err := s.RequestSetFastMode(ctx, piProc, 1, true); err == nil || !strings.Contains(err.Error(), "fast-mode capability not negotiated") {
		t.Fatalf("unnegotiated fast mode error = %v, want capability error", err)
	}

	// With psi.fast-mode.v1 negotiated, generation fencing and round-trip work.
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-psi", CapabilityLifecycle, CapabilityFastMode)
	defer cancel()

	if _, err := s.RequestSetFastMode(ctx, proc, 2, true); err == nil || !strings.Contains(err.Error(), "peer identity changed") {
		t.Fatalf("stale generation error = %v, want peer identity changed", err)
	}

	type outcome struct {
		res SetFastModeResult
		err error
	}
	done := make(chan outcome, 1)
	go func() {
		res, err := s.RequestSetFastMode(ctx, proc, 1, true)
		done <- outcome{res, err}
	}()
	id, req := recvSetFastModeRequest(t, stream)
	if id == "" || !req.GetOn() {
		t.Fatalf("request id=%q on=%v, want non-empty/true", id, req.GetOn())
	}
	sendSetFastModeAck(t, stream, "pane-psi", proc, 1, &pibridgepb.SetFastModeAck{
		RequestId: id, Ok: true, Enabled: true, Applies: false,
	})
	select {
	case got := <-done:
		if got.err != nil {
			t.Fatalf("RequestSetFastMode: %v", got.err)
		}
		if !got.res.OK || !got.res.Enabled || got.res.Applies {
			t.Fatalf("result = %+v, want ok=true enabled=true applies=false", got.res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("fast-mode waiter hung")
	}
}

func TestFastModeSnapshotAndDowngradeDeduplication(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()

	states := make(chan *FastModeState, 8)
	s.SetOnState(func(_, _ string, _, _ uint64, _, _ bool, _, _ string, _ []string, _ *ContextUsage, _ *Readiness, _ *ReloadReadiness, fm *FastModeState) {
		states <- fm
	})
	type downEvent struct {
		pane, proc     string
		gen, seq, run  uint64
	}
	downgrades := make(chan downEvent, 8)
	s.SetOnFastModeDowngraded(func(paneID, processID string, generation, seq, runID uint64) {
		downgrades <- downEvent{pane: paneID, proc: processID, gen: generation, seq: seq, run: runID}
	})

	stream, proc, token, cancel := openLeaseStream(t, s, sock, "pane-fast-ev", CapabilityLifecycle, CapabilityFastMode)
	defer cancel()
	<-states // consume Hello state

	// StateSnapshot propagates service_tier and service_tier_applies cleanly.
	if err := stream.Send(&pibridgepb.PiToPhi{
		PaneId: "pane-fast-ev", ProcessId: proc, RuntimeGeneration: 1,
		Payload: &pibridgepb.PiToPhi_StateSnapshot{StateSnapshot: &pibridgepb.StateSnapshot{
			State:              pibridgepb.LogicalState_LOGICAL_STATE_IDLE,
			Model:              &pibridgepb.ModelSnapshot{Provider: "openai", Model: "gpt-5"},
			ServiceTier:        ServiceTierFast,
			ServiceTierApplies: proto.Bool(true),
		}},
	}); err != nil {
		t.Fatalf("send snapshot: %v", err)
	}
	select {
	case fm := <-states:
		if fm == nil || fm.ServiceTier != ServiceTierFast || fm.Applies == nil || !*fm.Applies {
			t.Fatalf("fastMode state = %+v, want fast/true", fm)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for fast-mode snapshot")
	}
	if view, ok := s.PaneState(proc); !ok || view.ServiceTier != ServiceTierFast || view.ServiceTierApplies == nil || !*view.ServiceTierApplies {
		t.Fatalf("PaneState = %+v, want fast/true", view)
	}

	// Downgrades are deduplicated by monotonic sequence per generation.
	sendDown := func(st pibridgepb.Integration_ConnectClient, gen, seq, run uint64) {
		t.Helper()
		if err := st.Send(&pibridgepb.PiToPhi{
			PaneId: "pane-fast-ev", ProcessId: proc, RuntimeGeneration: gen,
			Payload: &pibridgepb.PiToPhi_FastModeDowngraded{FastModeDowngraded: &pibridgepb.FastModeDowngraded{
				Sequence: seq, RunId: run,
			}},
		}); err != nil {
			t.Fatalf("send downgrade: %v", err)
		}
	}
	sendDown(stream, 1, 1, 7)
	sendDown(stream, 1, 1, 7) // duplicate, must be ignored
	sendDown(stream, 1, 2, 7)
	d1 := <-downgrades
	d2 := <-downgrades
	if d1.seq != 1 || d1.run != 7 || d2.seq != 2 || d2.run != 7 {
		t.Fatalf("downgrades = (%+v, %+v), want seq 1,2 run 7", d1, d2)
	}

	// New generation resets the downgrade high-water mark so seq=1 fires again.
	stream2, cancel2 := openStream(t, sock, "pane-fast-ev", proc, token)
	defer cancel2()
	hello2 := testHello("pane-fast-ev", proc, 2, CapabilityLifecycle, CapabilityFastMode)
	hello2.GetHello().RuntimeId = "rt-gen-2"
	if err := stream2.Send(hello2); err != nil {
		t.Fatalf("send gen-2 hello: %v", err)
	}
	recvAccepted(t, stream2)
	<-states
	sendDown(stream2, 2, 1, 1)
	select {
	case d3 := <-downgrades:
		if d3.gen != 2 || d3.seq != 1 {
			t.Fatalf("gen-2 downgrade = %+v, want gen=2 seq=1", d3)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for gen-2 downgrade")
	}
}
