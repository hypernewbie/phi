package piapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hypernewbie/phi/internal/pibridge"
	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
	"github.com/hypernewbie/phi/pkg/ws/wireproto"
	"google.golang.org/protobuf/proto"
)

func answerSetFastModeOnce(t *testing.T, stream pibridgepb.Integration_ConnectClient, ok, applies bool) {
	t.Helper()
	for {
		msg, err := stream.Recv()
		if err != nil {
			t.Errorf("recv: %v", err)
			return
		}
		req := msg.GetSetFastModeRequest()
		if req == nil {
			continue
		}
		res := &pibridgepb.PiToPhi{
			PaneId: msg.GetPaneId(), ProcessId: msg.GetProcessId(), RuntimeGeneration: msg.GetRuntimeGeneration(),
			Payload: &pibridgepb.PiToPhi_SetFastModeAck{SetFastModeAck: &pibridgepb.SetFastModeAck{
				RequestId: req.GetRequestId(),
				Ok:        ok,
				Enabled:   req.GetOn(),
				Applies:   applies,
			}},
		}
		if err := stream.Send(res); err != nil {
			t.Errorf("send ack: %v", err)
		}
		return
	}
}

func TestHandlePiBridgeSetFastModeAndStateProjection(t *testing.T) {
	b := startTestBridge(t)
	if b == nil {
		t.Fatal("bridge did not start")
	}
	defer b.Stop()
	prev := testBridge
	testBridge = b
	t.Cleanup(func() { testBridge = prev })

	post := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/pi-bridge/fast-mode", strings.NewReader(body))
		rec := httptest.NewRecorder()
		testAPI().HandlePiBridgeSetFastMode(rec, req)
		return rec
	}

	// Method and input validation.
	getRec := httptest.NewRecorder()
	testAPI().HandlePiBridgeSetFastMode(getRec, httptest.NewRequest(http.MethodGet, "/api/pi-bridge/fast-mode", nil))
	if getRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET code %d, want 405", getRec.Code)
	}
	if rec := post(`{"pane":"p1","process_id":"proc","generation":"1"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing on code %d, want 400", rec.Code)
	}
	if rec := post(`{"pane":"p1","on":true,"process_id":"proc","generation":"0"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("zero generation code %d, want 400", rec.Code)
	}
	if rec := post(`{"pane":"p1","on":true,"process_id":"proc","generation":"1","extra":1}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field code %d, want 400", rec.Code)
	}

	stream, cancel := dialBridgePane(t, b, "pane-fast", pibridge.CapabilityLifecycle, pibridge.CapabilityFastMode)
	defer cancel()
	snap := b.PaneSnapshot("pane-fast")
	if snap.ProcessID == "" || snap.Generation != "1" {
		t.Fatalf("initial snapshot = %+v", snap)
	}

	// Happy path: toggle on -> ack echoes ok/enabled/applies.
	go answerSetFastModeOnce(t, stream, true, true)
	rec := post(`{"pane":"pane-fast","on":true,"process_id":"` + snap.ProcessID + `","generation":"1"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("toggle on code %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control %q, want no-store", got)
	}
	var res struct {
		OK      bool `json:"ok"`
		Enabled bool `json:"enabled"`
		Applies bool `json:"applies"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !res.OK || !res.Enabled || !res.Applies {
		t.Fatalf("res = %+v, want all true", res)
	}

	// Stale process_id is refused with 503.
	if stale := post(`{"pane":"pane-fast","on":false,"process_id":"wrong-proc","generation":"1"}`); stale.Code != http.StatusServiceUnavailable {
		t.Fatalf("stale process code %d, want 503", stale.Code)
	}

	// StateSnapshot carries service_tier and service_tier_applies into PaneSnapshot and WS wire encoding.
	// Follow with a SetFastMode round-trip on the same stream as a causal barrier
	// so PaneSnapshot is guaranteed updated with zero polling or sleeps.
	if err := stream.Send(&pibridgepb.PiToPhi{
		PaneId: "pane-fast", ProcessId: snap.ProcessID, RuntimeGeneration: 1,
		Payload: &pibridgepb.PiToPhi_StateSnapshot{StateSnapshot: &pibridgepb.StateSnapshot{
			State:              pibridgepb.LogicalState_LOGICAL_STATE_IDLE,
			Model:              &pibridgepb.ModelSnapshot{Provider: "openai", Model: "gpt-5"},
			ServiceTier:        pibridge.ServiceTierFast,
			ServiceTierApplies: proto.Bool(false),
		}},
	}); err != nil {
		t.Fatalf("send snapshot: %v", err)
	}
	go answerSetFastModeOnce(t, stream, true, false)
	if barrier := post(`{"pane":"pane-fast","on":true,"process_id":"` + snap.ProcessID + `","generation":"1"}`); barrier.Code != http.StatusOK {
		t.Fatalf("barrier code %d: %s", barrier.Code, barrier.Body.String())
	}
	cur := b.PaneSnapshot("pane-fast")
	if cur.ServiceTier != pibridge.ServiceTierFast || cur.ServiceTierApplies == nil || *cur.ServiceTierApplies {
		t.Fatalf("PaneSnapshot = %+v, want service_tier=fast applies=false", cur)
	}

	// Wire encode/decode round-trip for TerminalFastModeDowngraded.
	raw, err := wireproto.EncodeFastModeDowngradedFrame("pane-fast", 1, 3, 9)
	if err != nil {
		t.Fatalf("encode downgrade: %v", err)
	}
	frame, err := wireproto.DecodeServerFrame(raw)
	if err != nil {
		t.Fatalf("decode downgrade: %v", err)
	}
	ev := frame.GetFastModeDowngraded()
	if ev == nil || ev.GetPaneId() != "pane-fast" || ev.GetGeneration() != 1 || ev.GetSequence() != 3 || ev.GetRunId() != 9 {
		t.Fatalf("decoded downgrade = %+v", ev)
	}
}
