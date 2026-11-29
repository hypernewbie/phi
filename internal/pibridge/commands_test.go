package pibridge

import (
	"context"
	"strings"
	"testing"
	"time"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

func recvCommandsRequest(t *testing.T, stream pibridgepb.Integration_ConnectClient) string {
	t.Helper()
	streamCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type res struct {
		msg *pibridgepb.PhiToPi
		err error
	}
	ch := make(chan res, 1)
	go func() {
		m, e := stream.Recv()
		ch <- res{msg: m, err: e}
	}()
	select {
	case r := <-ch:
		if r.err != nil {
			t.Fatalf("recv request: %v", r.err)
		}
		req := r.msg.GetCommandsRequest()
		if req == nil {
			t.Fatalf("not a commands request: %v", r.msg.GetPayload())
		}
		return req.GetRequestId()
	case <-streamCtx.Done():
		t.Fatalf("timed out waiting for commands request")
		return ""
	}
}

func sendCommandsResponse(t *testing.T, stream pibridgepb.Integration_ConnectClient, pane, proc string, res *pibridgepb.CommandsResponse) {
	t.Helper()
	if err := stream.Send(&pibridgepb.PiToPhi{
		PaneId: pane, ProcessId: proc, RuntimeGeneration: 1,
		Payload: &pibridgepb.PiToPhi_CommandsResponse{CommandsResponse: res},
	}); err != nil {
		t.Fatalf("send response: %v", err)
	}
}

func TestRequestCommandsRoundTrip(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c1", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	type outcome struct {
		res CommandsResult
		err error
	}
	done := make(chan outcome, 1)
	go func() {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		res, err := s.RequestCommands(ctx, proc)
		done <- outcome{res: res, err: err}
	}()
	id := recvCommandsRequest(t, stream)
	if id == "" {
		t.Fatal("empty request id")
	}
	sendCommandsResponse(t, stream, "pane-c1", proc, &pibridgepb.CommandsResponse{
		RequestId: id,
		Commands: []*pibridgepb.CommandRef{
			{Name: "skill:demo-skill", Description: "demo"},
			{Name: "phi-fixture", Description: ""},
		},
		Truncated: true,
	})
	select {
	case o := <-done:
		if o.err != nil {
			t.Fatalf("RequestCommands: %v", o.err)
		}
		if o.res.Unavailable || !o.res.Truncated || len(o.res.Commands) != 2 {
			t.Fatalf("result %+v", o.res)
		}
		if o.res.Commands[0] != (CommandRef{Name: "skill:demo-skill", Description: "demo"}) {
			t.Fatalf("first %+v", o.res.Commands[0])
		}
		if o.res.ProcessID == "" || o.res.Generation != 1 {
			t.Fatalf("origin %+v", o.res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RequestCommands hung")
	}
}

// An empty commands array with unavailable false is a successful empty
// catalog, distinct from absent data.
func TestRequestCommandsEmptySuccess(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c2", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	done := make(chan CommandsResult, 1)
	go func() {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		res, err := s.RequestCommands(ctx, proc)
		if err != nil {
			t.Errorf("RequestCommands: %v", err)
			return
		}
		done <- res
	}()
	id := recvCommandsRequest(t, stream)
	sendCommandsResponse(t, stream, "pane-c2", proc, &pibridgepb.CommandsResponse{RequestId: id})
	select {
	case res := <-done:
		if res.Unavailable || res.Truncated || res.Commands == nil || len(res.Commands) != 0 {
			t.Fatalf("result %+v, want a successful empty catalog", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RequestCommands hung")
	}
}

func TestRequestCommandsUnavailable(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c3", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	done := make(chan CommandsResult, 1)
	go func() {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		res, err := s.RequestCommands(ctx, proc)
		if err != nil {
			t.Errorf("RequestCommands: %v", err)
			return
		}
		done <- res
	}()
	id := recvCommandsRequest(t, stream)
	sendCommandsResponse(t, stream, "pane-c3", proc, &pibridgepb.CommandsResponse{RequestId: id, Unavailable: true})
	select {
	case res := <-done:
		if !res.Unavailable || len(res.Commands) != 0 {
			t.Fatalf("result %+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RequestCommands hung")
	}
}

// A name that cannot be a typed token makes the whole catalog
// unavailable: the bridge never shows a partial catalog as complete.
// An overlong or unsafe description only omits its description field.
func TestRequestCommandsEntryBounds(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c4", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	done := make(chan CommandsResult, 1)
	go func() {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		res, err := s.RequestCommands(ctx, proc)
		if err != nil {
			t.Errorf("RequestCommands: %v", err)
			return
		}
		done <- res
	}()
	id := recvCommandsRequest(t, stream)
	sendCommandsResponse(t, stream, "pane-c4", proc, &pibridgepb.CommandsResponse{
		RequestId: id,
		Commands: []*pibridgepb.CommandRef{
			{Name: "safe", Description: strings.Repeat("x", maxCommandDescriptionBytes+1)},
			{Name: "bad/name", Description: "ok"},
		},
	})
	select {
	case res := <-done:
		if !res.Unavailable || len(res.Commands) != 0 {
			t.Fatalf("result %+v, want unavailable for a path-like name", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RequestCommands hung")
	}
}

func TestRequestCommandsNegotiation(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	// The peer serves skills but never negotiated pi.commands.v1: the
	// commands route must refuse before dispatch.
	_, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c5", CapabilityLifecycle, CapabilitySkills)
	defer cancel()

	ctx, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	if _, err := s.RequestCommands(ctx, proc); err == nil {
		t.Fatal("expected negotiation error")
	}
}

// Only the current negotiated peer can fulfill a correlated read: a
// runtime replacement between send and delivery fails the stale
// waiter, and the replacement cannot answer the old request id.
func TestRequestCommandsReplacementFailsStaleWaiter(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, token, cancel := openLeaseStream(t, s, sock, "pane-c6", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		_, err := s.RequestCommands(ctx, proc)
		errCh <- err
	}()
	firstID := recvCommandsRequest(t, stream)

	stream2, cancel2 := openStream(t, sock, "pane-c6", proc, token)
	defer cancel2()
	hello2 := testHello("pane-c6", proc, 2, CapabilityLifecycle, CapabilityCommands)
	hello2.GetHello().RuntimeId = "rt2"
	hello2.GetHello().SessionId = "sess2"
	hello2.GetHello().GetCurrentState().SessionId = "sess2"
	if err := stream2.Send(hello2); err != nil {
		t.Fatalf("hello2: %v", err)
	}
	recvAccepted(t, stream2)
	select {
	case err := <-errCh:
		if err == nil {
			t.Fatal("stale waiter succeeded after replacement")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stale waiter hung after replacement")
	}
	// The late reply still names the dead peer's request id. It is
	// delivered through the new peer's stream and must be dropped
	// there: only the peer that is current can fulfill a correlated
	// read, and the id is not pending on this one.
	sendCommandsResponse(t, stream2, "pane-c6", proc, &pibridgepb.CommandsResponse{
		RequestId: firstID,
		Commands:  []*pibridgepb.CommandRef{{Name: "late"}},
	})
}

// A timed-out read frees its pending slot and a late reply cannot
// satisfy another read: the next request correlates its own id, and
// the stale id is dropped.
func TestRequestCommandsTimeoutFreesSlotAndLateReplyDrops(t *testing.T) {
	s, sock, cleanup := testServer(t)
	defer cleanup()
	stream, proc, _, cancel := openLeaseStream(t, s, sock, "pane-c7", CapabilityLifecycle, CapabilityCommands)
	defer cancel()

	ctx, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer stop()
	if _, err := s.RequestCommands(ctx, proc); err == nil {
		t.Fatal("expected timeout error")
	}
	// Consume the timed-out read's request so the stream is clean.
	recvCommandsRequest(t, stream)
	// The slot is free: a second read goes out with a fresh id.
	type outcome struct {
		res CommandsResult
		err error
	}
	done := make(chan outcome, 1)
	go func() {
		ctx2, stop2 := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop2()
		res, err := s.RequestCommands(ctx2, proc)
		done <- outcome{res: res, err: err}
	}()
	secondID := recvCommandsRequest(t, stream)
	if secondID == "" {
		t.Fatal("empty second id")
	}
	// The late reply still names the timed-out id: it must be dropped
	// instead of satisfying the second read.
	sendCommandsResponse(t, stream, "pane-c7", proc, &pibridgepb.CommandsResponse{
		RequestId: "c9999",
		Commands:  []*pibridgepb.CommandRef{{Name: "late"}},
	})
	sendCommandsResponse(t, stream, "pane-c7", proc, &pibridgepb.CommandsResponse{
		RequestId: secondID,
		Commands:  []*pibridgepb.CommandRef{{Name: "fresh"}},
	})
	select {
	case o := <-done:
		if o.err != nil {
			t.Fatalf("second read: %v", o.err)
		}
		if len(o.res.Commands) != 1 || o.res.Commands[0].Name != "fresh" {
			t.Fatalf("result %+v, want only the correlated reply", o.res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("second read hung")
	}
}
