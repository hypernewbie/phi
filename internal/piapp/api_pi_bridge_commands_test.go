package piapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

// answerCommandsOnce serves one CommandsRequest on a test stream,
// echoing the request id verbatim.
func answerCommandsOnce(t *testing.T, stream pibridgepb.Integration_ConnectClient, commands []*pibridgepb.CommandRef, truncated, unavailable bool) {
	t.Helper()
	for {
		msg, err := stream.Recv()
		if err != nil {
			t.Errorf("recv: %v", err)
			return
		}
		req := msg.GetCommandsRequest()
		if req == nil {
			continue
		}
		res := &pibridgepb.PiToPhi{
			PaneId: msg.GetPaneId(), ProcessId: msg.GetProcessId(), RuntimeGeneration: msg.GetRuntimeGeneration(),
			Payload: &pibridgepb.PiToPhi_CommandsResponse{CommandsResponse: &pibridgepb.CommandsResponse{
				RequestId: req.GetRequestId(), Commands: commands, Truncated: truncated, Unavailable: unavailable,
			}},
		}
		if err := stream.Send(res); err != nil {
			t.Errorf("send response: %v", err)
		}
		return
	}
}

// The commands route mirrors the skills route: GET only, no-store, a
// managed pane, a bounded one-second server budget, sanitized 503s,
// and an answer carrying only bounded display fields plus the peer
// origin. An unmanaged pane never reaches any catalog.
func TestHandlePiBridgeCommands(t *testing.T) {
	b := startTestBridge(t)
	if b == nil {
		t.Fatal("bridge did not start")
	}
	defer b.Stop()
	prev := testBridge
	testBridge = b
	t.Cleanup(func() { testBridge = prev })

	serve := func(method, target string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, target, nil)
		rec := httptest.NewRecorder()
		testAPI().HandlePiBridgeCommands(rec, req)
		return rec
	}

	if rec := serve(http.MethodPost, "/api/pi-bridge/commands?pane=x"); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST code %d, want 405", rec.Code)
	}
	if rec := serve(http.MethodGet, "/api/pi-bridge/commands"); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing pane code %d, want 400", rec.Code)
	}
	if rec := serve(http.MethodGet, "/api/pi-bridge/commands?pane=unknown"); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unknown pane code %d, want 503", rec.Code)
	}

	stream, cancel := dialBridgePane(t, b, "pane-cmds", "pi.lifecycle.v1", "pi.commands.v1")
	defer cancel()
	go answerCommandsOnce(t, stream, []*pibridgepb.CommandRef{
		{Name: "skill:demo-skill", Description: "demo"},
		{Name: "phi-fixture", Description: ""},
	}, false, false)
	rec := serve(http.MethodGet, "/api/pi-bridge/commands?pane=pane-cmds")
	if rec.Code != http.StatusOK {
		t.Fatalf("happy code %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control %q, want no-store", got)
	}
	// The body carries only bounded display fields and origin: decode
	// into a key set and require exactly the contract fields, so no
	// source info, path, body, or argument can leak through.
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &fields); err != nil {
		t.Fatalf("body decode: %v", err)
	}
	want := map[string]bool{
		"commands": true, "truncated": true, "unavailable": true,
		"process_id": true, "generation": true,
	}
	if len(fields) != len(want) {
		t.Fatalf("body keys %v, want exactly %v", fields, want)
	}
	for key := range want {
		if _, ok := fields[key]; !ok {
			t.Fatalf("body key %q missing", key)
		}
	}
	var body struct {
		Commands []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"commands"`
		Truncated   bool   `json:"truncated"`
		Unavailable bool   `json:"unavailable"`
		ProcessID   string `json:"process_id"`
		Generation  string `json:"generation"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body decode: %v", err)
	}
	if body.Unavailable || len(body.Commands) != 2 || body.Commands[0].Name != "skill:demo-skill" {
		t.Fatalf("body %+v, want two command rows", body)
	}
	if body.ProcessID == "" || body.Generation != "1" {
		t.Fatalf("body %+v, want the answering origin", body)
	}

	// A withheld reply cannot hold the HTTP handler beyond its budget.
	timedOut := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		r := httptest.NewRecorder()
		testAPI().HandlePiBridgeCommands(r, httptest.NewRequest(http.MethodGet, "/api/pi-bridge/commands?pane=pane-cmds", nil))
		timedOut <- r
	}()
	if _, err := stream.Recv(); err != nil {
		t.Fatalf("withheld request: %v", err)
	}
	select {
	case r := <-timedOut:
		if r.Code != http.StatusServiceUnavailable {
			t.Fatalf("timeout code %d, want 503", r.Code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("commands handler exceeded its timeout")
	}

	// Peer loss is also a sanitized 503.
	cancel()
	rec = serve(http.MethodGet, "/api/pi-bridge/commands?pane=pane-cmds")
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("dead peer code %d, want 503", rec.Code)
	}
}
