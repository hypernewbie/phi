package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCompactionClearsTranscript(t *testing.T) {
	fp := newFakeProc()
	m := NewManager()
	m.spawnFn = func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	}
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/d"})
	if err != nil {
		t.Fatal(err)
	}
	sub := inst.Subscribe()
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"user","content":"a"}}` + "\n" +
				`{"type":"compaction_end"}` + "\n"))
	}()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case e := <-sub.Channel():
			if e.Evt == EvtTranscriptReset {
				if len(inst.SnapshotCopy().Messages) != 0 {
					t.Fatal("transcript not cleared")
				}
				return
			}
		case <-deadline:
			t.Fatal("no transcriptReset observed")
		}
	}
}

// TestMessageUpdateDataNotAliasedToScannerBuffer is a regression for the
// bufio.Scanner buffer aliasing bug: readLoop previously wrapped LineScanner's
// reusable buffer in json.RawMessage without copying, so subsequent Scan calls
// overwrote the bytes that message_start/message_update events had queued for
// downstream subscribers. This test fails on the unfixed wire.go and passes
// after the copy is introduced.
//
// Strategy:
//   - Write a message_update line with a unique marker payload.
//   - Then write >256 subsequent valid lines so the 256-cap subscriber channel
//     overflows (subscriber is dropped and channel closed) and the scanner
//     buffer is rotated past the first line's positions (>64KiB total).
//   - Drain the subscriber's channel.
//   - Assert: (a) every non-nil Data round-trips through json.Marshal/Unmarshal,
//     and (b) the FIRST message_update event's data still equals the original
//     raw line — i.e. the payload was not aliased.
func wireFixture(t *testing.T) (*fakeProc, *Instance, *Subscriber) {
	t.Helper()
	fp := newFakeProc()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/d"})
	if err != nil {
		t.Fatal(err)
	}
	return fp, inst, inst.Subscribe()
}

func wireManagerFixture(t *testing.T) (*Manager, *fakeProc, *Instance, *Subscriber) {
	t.Helper()
	fp := newFakeProc()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/wire"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(inst.Kill)
	return m, fp, inst, inst.Subscribe()
}

func wireResponse(t *testing.T, fp *fakeProc, inst *Instance, command string, data string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := inst.Request(ctx, command, nil)
		result <- err
	}()
	var request map[string]any
	select {
	case request = <-fp.commands:
	case <-ctx.Done():
		t.Fatal("timed out waiting for correlated request")
	}
	id, ok := request["id"].(string)
	if !ok || id == "" {
		t.Fatalf("request missing id: %#v", request)
	}
	line := fmt.Sprintf(`{"type":"response","id":%q,"command":%q,"success":true,"data":%s}`+"\n", id, command, data)
	if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func nextWireEvent(t *testing.T, sub *Subscriber) Event {
	t.Helper()
	select {
	case event := <-sub.Channel():
		return event
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for wire event")
		return Event{}
	}
}

func TestMatchedResponseOnlyResolvesItsWaiterAndDuplicateIsHarmless(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type result struct {
		command string
		data    json.RawMessage
		err     error
	}
	results := make(chan result, 2)
	for _, command := range []string{"get_state", "get_session_stats"} {
		go func(command string) {
			data, err := inst.Request(ctx, command, nil)
			results <- result{command: command, data: data, err: err}
		}(command)
	}
	requests := make(map[string]string)
	ids := make(map[string]string)
	for len(requests) < 2 {
		request := <-fp.commands
		id, ok := request["id"].(string)
		if !ok || id == "" {
			t.Fatalf("request missing correlation id: %#v", request)
		}
		command, ok := request["type"].(string)
		if !ok {
			t.Fatalf("request missing command: %#v", request)
		}
		requests[id] = command
		ids[command] = id
	}
	writeResponse := func(id, command, data string) {
		t.Helper()
		line := fmt.Sprintf(`{"type":"response","id":%q,"command":%q,"success":true,"data":%s}`+"\n", id, command, data)
		if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	writeResponse("unknown-late-id", "get_state", `{}`)
	writeResponse(ids["get_session_stats"], "get_session_stats", `{"tokens":{"input":2}}`)
	first := <-results
	if first.command != "get_session_stats" || first.err != nil || string(first.data) != `{"tokens":{"input":2}}` {
		t.Fatalf("first correlated result = %+v", first)
	}
	// A duplicate response after atomic waiter claim must not resolve another
	// request or publish another metadata event.
	writeResponse(ids["get_session_stats"], "get_session_stats", `{"tokens":{"input":99}}`)
	writeResponse(ids["get_state"], "get_state", `{"model":{"name":"matched"}}`)
	second := <-results
	if second.command != "get_state" || second.err != nil || string(second.data) != `{"model":{"name":"matched"}}` {
		t.Fatalf("second correlated result = %+v", second)
	}
	for i := 0; i < 2; i++ {
		if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
			t.Fatalf("unexpected correlated metadata event: %+v", event)
		}
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("unknown/duplicate response published event: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestGetStateMetadataUpdatesBusyQueueAndManagerSessionPath(t *testing.T) {
	m, fp, inst, sub := wireManagerFixture(t)
	wireResponse(t, fp, inst, "get_state", `{"model":{"id":"fallback"},"thinkingLevel":"high","isStreaming":true,"isCompacting":false,"pendingMessageCount":3,"sessionFile":"/sessions/fresh.jsonl","sessionId":"fresh-id"}`)
	event := nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("metadata did not publish stateChanged: %+v", event)
	}
	state := inst.StateCopy()
	if state.Model != "fallback" || state.Thinking != "high" || !state.Busy || state.QueueDepth != 3 {
		t.Fatalf("canonical state missing Pi metadata: %+v", state)
	}
	if inst.SessionPathCopy() != "/sessions/fresh.jsonl" {
		t.Fatalf("manager did not own session path update: %q", inst.SessionPathCopy())
	}
	// /sessions/fresh.jsonl does not exist: Pi's future path must stay raw
	// ownership only and must not be published as a resume path.
	if state.SessionPath != "" {
		t.Fatalf("nonexistent session file published as resume path: %q", state.SessionPath)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("nonexistent session file published an event: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	if _, err := m.Lookup(inst.ID); err != nil {
		t.Fatal(err)
	}
}

// TestGetStatePromotesPersistedSessionFile pins the resume-path contract
// for an existing session: a get_state response whose sessionFile names a
// regular file updates the raw manager path AND publishes State.SessionPath.
func TestGetStatePromotesPersistedSessionFile(t *testing.T) {
	_, fp, inst, sub := wireManagerFixture(t)
	sessionFile := filepath.Join(t.TempDir(), "pi-session.jsonl")
	if err := os.WriteFile(sessionFile, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	wireResponse(t, fp, inst, "get_state", fmt.Sprintf(`{"sessionFile":%q,"isStreaming":false,"isCompacting":false}`, sessionFile))
	// First stateChanged is the canonical metadata merge (no path yet);
	// the promotion follows as its own stateChanged. Instance state is
	// already final by observation time, so the split is asserted on the
	// event payloads, not on StateCopy.
	metadata := nextWireEvent(t, sub)
	if metadata.Evt != EvtStateChanged {
		t.Fatalf("metadata did not publish stateChanged: %+v", metadata)
	}
	if state, ok := metadata.Data.(State); !ok || state.SessionPath != "" {
		t.Fatalf("metadata merge published a resume path: %+v", metadata.Data)
	}
	event := nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("promotion did not publish stateChanged: %+v", event)
	}
	state := inst.StateCopy()
	if state.SessionPath != sessionFile {
		t.Fatalf("existing session file not published: %q", state.SessionPath)
	}
	if inst.SessionPathCopy() != sessionFile {
		t.Fatalf("manager did not own session path update: %q", inst.SessionPathCopy())
	}
}

// TestAgentSettledPromotesPersistedSessionPath covers the fresh-session
// resume flow: Pi reports a future sessionFile in get_state (nothing
// published), writes the file with its first finalized messages, and only
// then settles. agent_settled must publish the path before the busy=false
// stateChanged so subscribers see the resume identity at the idle boundary.
func TestAgentSettledPromotesPersistedSessionPath(t *testing.T) {
	_, fp, inst, sub := wireManagerFixture(t)
	sessionFile := filepath.Join(t.TempDir(), "fresh.jsonl")
	wireResponse(t, fp, inst, "get_state", fmt.Sprintf(`{"sessionFile":%q,"isStreaming":false,"isCompacting":false}`, sessionFile))
	nextWireEvent(t, sub) // metadata stateChanged
	if state := inst.StateCopy(); state.SessionPath != "" {
		t.Fatalf("future session file published before Pi wrote it: %q", state.SessionPath)
	}
	// Pi appends the finalized first reply, then settles.
	if err := os.WriteFile(sessionFile, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_start"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("agent_start did not publish stateChanged: %+v", event)
	}
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	promoted := nextWireEvent(t, sub)
	if promoted.Evt != EvtStateChanged {
		t.Fatalf("settled promotion did not publish stateChanged: %+v", promoted)
	}
	if state, ok := promoted.Data.(State); !ok || state.SessionPath != sessionFile || !state.Busy {
		t.Fatalf("settled promotion missing resume path or not pre-idle: %+v", promoted.Data)
	}
	idle := nextWireEvent(t, sub)
	if idle.Evt != EvtStateChanged {
		t.Fatalf("agent_settled did not clear busy state: %+v", idle)
	}
	state := inst.StateCopy()
	if state.Busy || state.SessionPath != sessionFile {
		t.Fatalf("settled state = %+v", state)
	}
	// Consume the settled stats refresh so the follow-up goroutine exits.
	select {
	case command := <-fp.commands:
		if command["type"] != "get_session_stats" {
			t.Fatalf("unexpected settled refresh: %#v", command)
		}
		id, _ := command["id"].(string)
		line := fmt.Sprintf(`{"type":"response","id":%q,"command":"get_session_stats","success":true,"data":{}}`+"\n", id)
		if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("agent_settled did not refresh stats")
	}
}

// TestAgentSettledMissingSessionFileClearsBusyWithoutResumePath pins the
// no-file interval: a session Pi has not written yet must clear Busy at the
// settle boundary without publishing a resume path or an extra event.
func TestAgentSettledMissingSessionFileClearsBusyWithoutResumePath(t *testing.T) {
	_, fp, inst, sub := wireManagerFixture(t)
	wireResponse(t, fp, inst, "get_state", `{"sessionFile":"/sessions/never-written.jsonl","isStreaming":true,"isCompacting":false}`)
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("metadata did not publish stateChanged: %+v", event)
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatal("streaming metadata must keep the session busy")
	}
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("agent_settled did not publish stateChanged: %+v", event)
	}
	state := inst.StateCopy()
	if state.Busy {
		t.Fatal("agent_settled did not clear Busy")
	}
	if state.SessionPath != "" {
		t.Fatalf("missing session file published a resume path: %q", state.SessionPath)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("missing session file published an extra event: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	select {
	case command := <-fp.commands:
		if command["type"] != "get_session_stats" {
			t.Fatalf("unexpected settled refresh: %#v", command)
		}
		id, _ := command["id"].(string)
		line := fmt.Sprintf(`{"type":"response","id":%q,"command":"get_session_stats","success":true,"data":{}}`+"\n", id)
		if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("agent_settled did not refresh stats")
	}
}

func TestConcurrentEventsAndResetKeepSnapshotSequenceMonotonic(t *testing.T) {
	inst := &Instance{ID: "sequence", subs: newSubscriberSet(), snap: &Snapshot{Messages: []Message{}}}
	sub := inst.Subscribe()
	const events = 120
	var group sync.WaitGroup
	for index := 0; index < events; index++ {
		group.Add(1)
		go func(index int) {
			defer group.Done()
			if index%3 == 0 {
				inst.ResetTranscript()
				return
			}
			inst.Emit(EvtStateChanged, nil, map[string]any{"index": index})
		}(index)
	}
	group.Wait()
	for want := uint64(1); want <= events; want++ {
		event := nextWireEvent(t, sub)
		if event.Seq != want {
			t.Fatalf("event sequence = %d, want %d", event.Seq, want)
		}
	}
	if snapshot := inst.SnapshotCopy(); snapshot.LastSeq != events {
		t.Fatalf("snapshot lastSeq = %d, want %d", snapshot.LastSeq, events)
	}
}

// TestBusyLifecycleAndAgentSettledClearing pins down the canonical
// owner of the active-turn boundary: only agent_settled clears Busy
// and emits the clearing stateChanged. agent_start opens the turn,
// agent_end and compaction_* events keep it open, and a get_state
// response with isStreaming:false isCompacting:false must not collapse
// Busy just because the canonical metadata fields read idle.
func TestBusyLifecycleAndAgentSettledClearing(t *testing.T) {
	fp, inst, sub := wireFixture(t)

	if state := inst.StateCopy(); state.Busy {
		t.Fatalf("initial state should not be busy: %+v", state)
	}

	// 1. agent_start opens the turn: Busy flips true with one stateChanged.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_start"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	event := nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("agent_start did not publish stateChanged: %+v", event)
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatalf("agent_start did not set Busy=true: %+v", state)
	}

	// 2. agent_end is a Pi-side hint, not the turn boundary. No event, Busy stays true.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_end"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("agent_end must not publish any event: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatalf("agent_end must not clear Busy: %+v", state)
	}

	// 3. get_state with isStreaming:false isCompacting:false between the open and the
	//    settled boundary must not clear Busy. The response itself emits a
	//    stateChanged (canonical metadata merge), but the OR-merge in
	//    parseGetState keeps Busy=true.
	wireResponse(t, fp, inst, "get_state", `{"isStreaming":false,"isCompacting":false}`)
	event = nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("get_state response did not publish stateChanged: %+v", event)
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatalf("get_state with isStreaming=false,isCompacting=false must not clear Busy: %+v", state)
	}

	// 4. compaction_start inside the active turn: Busy already true, no event.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"compaction_start"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("compaction_start must not publish event when already busy: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatalf("compaction_start must not clear Busy: %+v", state)
	}

	// 5. compaction_end emits EvtCompactionEnd first (raw passthrough
	//    so the chat-pi client can render its error/aborted UI against
	//    the pre-reset state), then EvtTranscriptReset to clear the
	//    stored messages. Both events take consecutive sequence numbers.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"compaction_end"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	event = nextWireEvent(t, sub)
	if event.Evt != EvtCompactionEnd {
		t.Fatalf("compaction_end did not publish compactionEnd: %+v", event)
	}
	// compactionEnd must not add or remove messages: it is a raw
	// passthrough (msg=nil). The snapshot is cleared by the immediately
	// following transcriptReset, which publishes seq N+1; the synchronous
	// broadcast pattern in publish() means snapshot.LastSeq is already
	// at N+1 by the time the subscriber reads compactionEnd, so the
	// seq-relationship must be checked across both events instead of
	// against snapshot state at compactionEnd observation time.
	if event.Seq == 0 {
		t.Fatalf("compactionEnd seq must be non-zero: %+v", event)
	}
	event = nextWireEvent(t, sub)
	if event.Evt != EvtTranscriptReset {
		t.Fatalf("compaction_end did not publish transcriptReset: %+v", event)
	}
	if event.Seq != inst.SnapshotCopy().LastSeq {
		t.Fatalf("transcriptReset seq %d does not match snapshot lastSeq %d", event.Seq, inst.SnapshotCopy().LastSeq)
	}
	if len(inst.SnapshotCopy().Messages) != 0 {
		t.Fatalf("transcriptReset did not clear snapshot messages")
	}
	if state := inst.StateCopy(); !state.Busy {
		t.Fatalf("compaction_end must not clear Busy: %+v", state)
	}

	// 6. agent_settled is the only event that clears Busy and emits the
	//    clearing stateChanged.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	event = nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("agent_settled did not publish stateChanged: %+v", event)
	}
	if state := inst.StateCopy(); state.Busy {
		t.Fatalf("agent_settled did not clear Busy: %+v", state)
	}

	// agent_settled also schedules a get_session_stats refresh; consume
	// the request and answer it so the follow-up goroutine completes
	// deterministically.
	select {
	case command := <-fp.commands:
		if command["type"] != "get_session_stats" {
			t.Fatalf("unexpected settled refresh: %#v", command)
		}
		id, ok := command["id"].(string)
		if !ok || id == "" {
			t.Fatalf("settled refresh missing id: %#v", command)
		}
		line := fmt.Sprintf(`{"type":"response","id":%q,"command":"get_session_stats","success":true,"data":{}}`+"\n", id)
		if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("agent_settled did not refresh stats")
	}
}

func TestIdleAgentSettledPublishesStateChanged(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	t.Cleanup(inst.Kill)

	if state := inst.StateCopy(); state.Busy {
		t.Fatalf("fixture unexpectedly busy: %+v", state)
	}
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	event := nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("idle agent_settled did not publish stateChanged: %+v", event)
	}
	state, ok := event.Data.(State)
	if !ok || state.Busy {
		t.Fatalf("idle settled stateChanged data = %#v", event.Data)
	}
	if state := inst.StateCopy(); state.Busy {
		t.Fatalf("idle agent_settled changed Busy unexpectedly: %+v", state)
	}

	// The lifecycle event also refreshes session stats; answer that request so
	// the fixture has no pending waiter when the test exits.
	select {
	case command := <-fp.commands:
		if command["type"] != "get_session_stats" {
			t.Fatalf("unexpected idle settled refresh: %#v", command)
		}
		id, ok := command["id"].(string)
		if !ok || id == "" {
			t.Fatalf("idle settled refresh missing id: %#v", command)
		}
		line := fmt.Sprintf(`{"type":"response","id":%q,"command":"get_session_stats","success":true,"data":{}}`+"\n", id)
		if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("idle agent_settled did not refresh stats")
	}
	event = nextWireEvent(t, sub)
	if event.Evt != EvtStateChanged {
		t.Fatalf("idle settled stats response event = %+v", event)
	}
}

func TestPiRejectionUnblocksRequestAndRemovesWaiter(t *testing.T) {
	fp, inst, _ := wireFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := inst.Request(ctx, "set_model", map[string]any{"provider": "p", "modelId": "m"})
		result <- err
	}()
	request := <-fp.commands
	id, ok := request["id"].(string)
	if !ok || id == "" {
		t.Fatalf("request missing id: %#v", request)
	}
	line := fmt.Sprintf(`{"type":"response","id":%q,"command":"set_model","success":false,"error":"model unavailable","data":null}`+"\n", id)
	if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err == nil || !strings.Contains(err.Error(), "model unavailable") {
			t.Fatalf("Pi rejection error = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("Pi rejection did not unblock request")
	}
	inst.pendingMu.Lock()
	pending := len(inst.pending)
	inst.pendingMu.Unlock()
	if pending != 0 {
		t.Fatalf("Pi rejection left %d pending waiters", pending)
	}
}

func TestOptionalRequestRejectsWrongCommandAndStaysSilent(t *testing.T) {
	fp, inst, _ := wireFixture(t)
	result := make(chan error, 1)
	go func() {
		_, err := inst.RequestOptional("get_commands", time.Now().Add(time.Second))
		result <- err
	}()
	request := <-fp.commands
	id, _ := request["id"].(string)
	line := fmt.Sprintf(`{"type":"response","id":%q,"command":"get_state","success":true,"data":{"model":{"name":"wrong"},"commands":[]}}`+"\n", id)
	if _, err := fp.stdoutW.Write([]byte(line)); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("optional command accepted a response for a different command")
		}
	case <-time.After(time.Second):
		t.Fatal("optional command did not complete")
	}
	if state := inst.StateCopy(); state.Model == "wrong" || state.HasCommands || !inst.IsAlive() {
		t.Fatalf("optional response changed state: %+v", state)
	}
}

func TestMetadataResponsesMergeState(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	wireResponse(t, fp, inst, "get_state", `{"model":{"name":"pi-4"},"thinkingLevel":"high"}`)
	event := nextWireEvent(t, sub)
	state := inst.StateCopy()
	if event.Evt != EvtStateChanged || state.Model != "pi-4" || state.Thinking != "high" {
		t.Fatalf("state metadata not merged: event=%+v state=%+v", event, state)
	}
	wireResponse(t, fp, inst, "get_state", `{"model":{"id":"fallback-id"}}`)
	nextWireEvent(t, sub)
	if state = inst.StateCopy(); state.Model != "fallback-id" {
		t.Fatalf("model id fallback not merged: %+v", state)
	}
	wireResponse(t, fp, inst, "get_session_stats", `{"tokens":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0},"cost":0.45,"contextUsage":{"tokens":42000,"contextWindow":200000}}`)
	nextWireEvent(t, sub)
	state = inst.StateCopy()
	if state.InputTokens == nil || *state.InputTokens != 0 ||
		state.OutputTokens == nil || *state.OutputTokens != 0 ||
		state.CacheReadTokens == nil || *state.CacheReadTokens != 0 ||
		state.CacheWriteTokens == nil || *state.CacheWriteTokens != 0 ||
		state.ContextUsedTokens == nil || *state.ContextUsedTokens != 42000 ||
		state.ContextWindowTokens == nil || *state.ContextWindowTokens != 200000 ||
		state.Cost == nil || *state.Cost != 0.45 {
		t.Fatalf("stats metadata not merged: %+v", state)
	}
	wireResponse(t, fp, inst, "get_session_stats", `{"cost":0}`)
	nextWireEvent(t, sub)
	state = inst.StateCopy()
	if state.Cost == nil || *state.Cost != 0 {
		t.Fatalf("zero cost was not preserved: %+v", state)
	}
	wireResponse(t, fp, inst, "get_session_stats", `{}`)
	nextWireEvent(t, sub)
	state = inst.StateCopy()
	if state.Cost != nil {
		t.Fatalf("omitted cost should clear cached cost: %+v", state)
	}
	// A regular get_commands waiter owns no metadata: the read loop
	// delivers the response verbatim and publishes nothing.
	wireResponse(t, fp, inst, "get_commands", `{"commands":[{"source":"skill","name":"one"}]}`)
	if state = inst.StateCopy(); len(state.Skills) != 0 || state.HasCommands {
		t.Fatalf("regular get_commands merged metadata: %+v", state)
	}
}

func TestMetadataStatsUnknownContextAndResponses(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	wireResponse(t, fp, inst, "get_session_stats", `{"tokens":{"input":1,"output":2,"cacheRead":3,"cacheWrite":4},"contextUsage":{"tokens":42000,"contextWindow":200000}}`)
	nextWireEvent(t, sub)
	wireResponse(t, fp, inst, "get_session_stats", `{"tokens":{"input":11,"output":12,"cacheRead":13,"cacheWrite":14}}`)
	nextWireEvent(t, sub)
	state := inst.StateCopy()
	if state.ContextUsedTokens != nil || state.ContextWindowTokens != nil {
		t.Fatalf("omitted context usage should clear cached context: %+v", state)
	}
	if state.InputTokens == nil || *state.InputTokens != 11 ||
		state.OutputTokens == nil || *state.OutputTokens != 12 ||
		state.CacheReadTokens == nil || *state.CacheReadTokens != 13 ||
		state.CacheWriteTokens == nil || *state.CacheWriteTokens != 14 {
		t.Fatalf("independent token values were not preserved: %+v", state)
	}
	wireResponse(t, fp, inst, "get_session_stats", `{"tokens":{"input":11,"output":12,"cacheRead":13,"cacheWrite":14},"contextUsage":{"tokens":42000,"contextWindow":null}}`)
	nextWireEvent(t, sub)
	state = inst.StateCopy()
	if state.ContextUsedTokens == nil || *state.ContextUsedTokens != 42000 {
		t.Fatalf("known context usage should be merged: %+v", state)
	}
	if state.ContextWindowTokens != nil {
		t.Fatalf("null context window should remain unknown: %+v", state)
	}
}

func TestMetadataEmptySkillsAndSettledRefresh(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	// Publish a successful empty catalog through the real publication
	// function: absent stays distinct from an empty success.
	gen := inst.ResetGeneration()
	future := time.Now().Add(time.Hour)
	if !inst.PublishCommands([]CommandInfo{}, []string{}, gen, future) {
		t.Fatal("empty catalog publication refused")
	}
	nextWireEvent(t, sub)
	if state := inst.StateCopy(); !state.HasCommands || state.Commands == nil || len(state.Commands) != 0 {
		t.Fatalf("empty successful catalog should be present and []: %#v", state)
	}
	go func() { _, _ = fp.stdoutW.Write([]byte(`{"type":"agent_start"}` + "\n")) }()
	nextWireEvent(t, sub)
	go func() { _, _ = fp.stdoutW.Write([]byte(`{"type":"agent_end"}` + "\n")) }()
	select {
	case event := <-sub.Channel():
		t.Fatalf("agent_end must not emit a state event: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	select {
	case command := <-fp.commands:
		if command["type"] == "get_session_stats" {
			t.Fatal("agent_end must not refresh stats")
		}
	case <-time.After(100 * time.Millisecond):
	}
	go func() { _, _ = fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")) }()
	nextWireEvent(t, sub)
	select {
	case command := <-fp.commands:
		if command["type"] != "get_session_stats" {
			t.Fatalf("unexpected settled refresh: %#v", command)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("agent_settled did not refresh stats")
	}
}

func TestMessageUpdateDataNotAliasedToScannerBuffer(t *testing.T) {
	fp := newFakeProc()
	m := NewManager()
	m.spawnFn = func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	}
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/d"})
	if err != nil {
		t.Fatal(err)
	}
	sub := inst.Subscribe()

	// First line: unique marker so we can detect buffer aliasing.
	firstLine := []byte(`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"ORIGINAL_FIRST_LINE_MARKER_DO_NOT_OVERWRITE"}}`)

	// Build >256 events and >64KiB total of valid JSONL.
	var buf bytes.Buffer
	buf.Write(firstLine)
	buf.WriteByte('\n')
	const fillerCount = 1200
	for i := 0; i < fillerCount; i++ {
		line := fmt.Sprintf(
			`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"filler-%d"}}`,
			i)
		buf.WriteString(line)
		buf.WriteByte('\n')
	}
	if buf.Len() <= 64*1024 {
		t.Fatalf("test setup: payload only %d bytes, need >64KiB", buf.Len())
	}

	go func() {
		_, _ = fp.stdoutW.Write(buf.Bytes())
		_ = fp.stdoutW.Close()
	}()

	// Drain the subscriber. The channel is closed either by overflow (default
	// case in Broadcast when cap 256 is full) or by OnExit after EOF.
	deadline := time.After(5 * time.Second)
	var events []Event
drain:
	for {
		select {
		case e, ok := <-sub.Channel():
			if !ok {
				break drain
			}
			events = append(events, e)
		case <-deadline:
			t.Fatal("drain timed out")
		}
	}

	// Locate the FIRST message_update event in arrival order.
	var firstMU *Event
	for i := range events {
		if events[i].Evt == EvtMessageUpdate {
			firstMU = &events[i]
			break
		}
	}
	if firstMU == nil {
		t.Fatal("no message_update events observed")
	}

	// Probe: the FIRST message_update's Data must still equal the original
	// raw line. If wire.go aliased the scanner buffer, the bytes have been
	// overwritten by subsequent Scan calls and this comparison fails.
	raw, ok := firstMU.Data.(json.RawMessage)
	if !ok {
		t.Fatalf("first message_update Data is %T, want json.RawMessage", firstMU.Data)
	}
	if !bytes.Equal(raw, firstLine) {
		t.Fatalf("first message_update data aliased to scanner buffer:\n got: %s\nwant: %s", raw, firstLine)
	}

	// Probe the wire-format shape (assistantMessageEvent wrapper).
	var probe struct {
		AssistantMessageEvent json.RawMessage `json:"assistantMessageEvent"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		t.Fatalf("first message_update data did not unmarshal: %v", err)
	}

	// Every non-nil Data event must round-trip through json without error.
	// Aliasing would surface here as invalid JSON from the corrupted RawMessage.
	for i := range events {
		if events[i].Data == nil {
			continue
		}
		encoded, err := json.Marshal(events[i].Data)
		if err != nil {
			t.Fatalf("event[%d] (%s) data did not marshal: %v", i, events[i].Evt, err)
		}
		var v any
		if err := json.Unmarshal(encoded, &v); err != nil {
			t.Fatalf("event[%d] (%s) data round-trip failed: %v\nencoded: %s", i, events[i].Evt, err, encoded)
		}
	}
}

// TestMessageEndPreservesToolResultEnvelope is a regression for the
// chat-pi pairing bug: pi's ToolResultMessage carries toolCallId /
// toolName / isError at the envelope level (rpc.md), and the Message
// struct used to strip them — so the UI could never pair a result with
// its tool call and bash blocks stayed "running…" forever.
func TestMessageEndPreservesToolResultEnvelope(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	isErr := true
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"toolResult","toolCallId":"call_123","toolName":"bash","content":[{"type":"text","text":"total 48"}],"details":{"diff":"-1 old\n+1 new"},"isError":true,"extra":"not-snapshot-content"}}` + "\n"))
	}()
	e := <-sub.Channel()
	if e.Evt != EvtMessageEnd {
		t.Fatalf("want messageEnd, got %+v", e)
	}
	messages := inst.SnapshotCopy().Messages
	if len(messages) != 1 {
		t.Fatalf("want 1 message, got %d", len(messages))
	}
	msg := messages[0]
	if msg.Role != "toolResult" || msg.ToolCallId != "call_123" || msg.ToolName != "bash" {
		t.Fatalf("envelope pairing fields lost: %+v", msg)
	}
	if msg.IsError == nil || *msg.IsError != isErr {
		t.Fatalf("isError lost: %+v", msg.IsError)
	}
	if got, want := string(msg.Content), `[{"type":"text","text":"total 48"}]`; got != want {
		t.Fatalf("snapshot content = %s, want normalized content %s", got, want)
	}
	if got, want := string(msg.Details), `{"diff":"-1 old\n+1 new"}`; got != want {
		t.Fatalf("snapshot details = %s, want %s", got, want)
	}
	// The wire event data must also carry the full raw envelope.
	encoded, err := json.Marshal(e.Data)
	if err != nil {
		t.Fatalf("event data did not marshal: %v", err)
	}
	var data struct {
		Message json.RawMessage `json:"message"`
	}
	if err := json.Unmarshal(encoded, &data); err != nil {
		t.Fatalf("event data did not unmarshal: %v", err)
	}
	var envelope struct {
		ToolCallId string `json:"toolCallId"`
	}
	if err := json.Unmarshal(data.Message, &envelope); err != nil {
		t.Fatalf("event message envelope did not unmarshal: %v", err)
	}
	if envelope.ToolCallId != "call_123" {
		t.Fatalf("event envelope toolCallId lost: %q", envelope.ToolCallId)
	}
	if !strings.Contains(string(data.Message), `"extra":"not-snapshot-content"`) {
		t.Fatalf("event envelope lost unrelated raw fields: %s", data.Message)
	}
}

func TestMessageContentAndDetailsAreDeepCopiedAcrossPublishAndSnapshot(t *testing.T) {
	inst := &Instance{ID: "copy", subs: newSubscriberSet()}
	content := json.RawMessage(`[{"type":"text","text":"saved"}]`)
	details := json.RawMessage(`{"diff":"old"}`)
	inst.Emit(EvtMessageEnd, &Message{Role: "toolResult", Content: content, Details: details}, nil)

	content[0] = 'x'
	details[0] = 'x'
	got := inst.SnapshotCopy().Messages[0]
	if string(got.Content) != `[{"type":"text","text":"saved"}]` {
		t.Fatalf("published content was aliased: %s", got.Content)
	}
	if string(got.Details) != `{"diff":"old"}` {
		t.Fatalf("published details were aliased: %s", got.Details)
	}

	got.Content[0] = 'x'
	got.Details[0] = 'x'
	again := inst.SnapshotCopy().Messages[0]
	if string(again.Content) != `[{"type":"text","text":"saved"}]` {
		t.Fatalf("SnapshotCopy content was aliased: %s", again.Content)
	}
	if string(again.Details) != `{"diff":"old"}` {
		t.Fatalf("SnapshotCopy details were aliased: %s", again.Details)
	}
}

// TestMessageEndCapturesStopReasonAndErrorMessage covers the Milestone 1
// probe retention: the message_end probe struct now reads stopReason and
// errorMessage from pi's envelope and copies them into the snapshot
// Message so the chat-pi frontend can render the red row / per-tool
// error text without parsing pi's wire format itself.
func TestMessageEndCapturesStopReasonAndErrorMessage(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"partial"}],"stopReason":"error","errorMessage":"rate limit"}}` + "\n"))
	}()
	event := nextWireEvent(t, sub)
	if event.Evt != EvtMessageEnd {
		t.Fatalf("want messageEnd, got %+v", event)
	}
	messages := inst.SnapshotCopy().Messages
	if len(messages) != 1 {
		t.Fatalf("want 1 message, got %d", len(messages))
	}
	if messages[0].StopReason != "error" {
		t.Fatalf("StopReason lost: %q", messages[0].StopReason)
	}
	if messages[0].ErrorMessage != "rate limit" {
		t.Fatalf("ErrorMessage lost: %q", messages[0].ErrorMessage)
	}
	// Raw passthrough on the data side carries the full envelope so the
	// chat-pi client can also read stopReason / errorMessage from
	// ev.data.message without parsing the snapshot message itself.
	encoded, err := json.Marshal(event.Data)
	if err != nil {
		t.Fatalf("event data did not marshal: %v", err)
	}
	var data struct {
		Message struct {
			StopReason   string `json:"stopReason"`
			ErrorMessage string `json:"errorMessage"`
		} `json:"message"`
	}
	if err := json.Unmarshal(encoded, &data); err != nil {
		t.Fatalf("event data did not unmarshal: %v", err)
	}
	if data.Message.StopReason != "error" || data.Message.ErrorMessage != "rate limit" {
		t.Fatalf("event envelope lost stopReason/errorMessage: %+v", data.Message)
	}
}

// TestPassthroughEventsAdvanceSequenceWithoutMutatingSnapshot pins down
// the Milestone 1 contract for raw control events:
//   - each maps to its named sequenced Evt
//   - each is a raw passthrough (msg=nil): the snapshot messages list is
//     unchanged and only lastSeq advances
//   - tool_execution_start/end remain ignored
//   - compaction_end is its own case (handled above) and is NOT covered here
func TestPassthroughEventsAdvanceSequenceWithoutMutatingSnapshot(t *testing.T) {
	cases := []struct {
		piEvent string
		phiEvt  string
		line    string
	}{
		{
			piEvent: "auto_retry_start",
			phiEvt:  EvtAutoRetryStart,
			line:    `{"type":"auto_retry_start","attempt":1,"maxAttempts":3}`,
		},
		{
			piEvent: "auto_retry_end",
			phiEvt:  EvtAutoRetryEnd,
			line:    `{"type":"auto_retry_end","success":false,"finalError":"boom"}`,
		},
		{
			piEvent: "tool_execution_update",
			phiEvt:  EvtToolExecutionUpdate,
			line:    `{"type":"tool_execution_update","toolCallId":"call-1","partialResult":{"content":[{"type":"text","text":"out"}]}}`,
		},
		{
			piEvent: "extension_error",
			phiEvt:  EvtExtensionError,
			line:    `{"type":"extension_error","error":"x"}`,
		},
		{
			piEvent: "summarization_retry_scheduled",
			phiEvt:  EvtSummarizationRetryScheduled,
			line:    `{"type":"summarization_retry_scheduled","attempt":1}`,
		},
		{
			piEvent: "summarization_retry_finished",
			phiEvt:  EvtSummarizationRetryFinished,
			line:    `{"type":"summarization_retry_finished"}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.piEvent, func(t *testing.T) {
			fp, inst, sub := wireFixture(t)
			if _, err := fp.stdoutW.Write([]byte(tc.line + "\n")); err != nil {
				t.Fatal(err)
			}
			event := nextWireEvent(t, sub)
			if event.Evt != tc.phiEvt {
				t.Fatalf("%s did not publish %s: got %+v", tc.piEvent, tc.phiEvt, event)
			}
			if len(inst.SnapshotCopy().Messages) != 0 {
				t.Fatalf("%s must not mutate snapshot messages: %+v", tc.piEvent, inst.SnapshotCopy().Messages)
			}
			if event.Seq != inst.SnapshotCopy().LastSeq {
				t.Fatalf("%s seq %d does not match snapshot lastSeq %d", tc.piEvent, event.Seq, inst.SnapshotCopy().LastSeq)
			}
			// Raw passthrough: data is the copied full JSONL line.
			raw, ok := event.Data.(json.RawMessage)
			if !ok {
				t.Fatalf("%s data type = %T, want json.RawMessage", tc.piEvent, event.Data)
			}
			if string(raw) != tc.line {
				t.Fatalf("%s raw payload changed: got %s want %s", tc.piEvent, raw, tc.line)
			}
		})
	}
}

func TestToolAndQueuePassthroughEventsAdvanceConsecutiveSequence(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	lines := []string{
		`{"type":"tool_execution_update","toolCallId":"call-1","partialResult":{"content":[{"type":"text","text":"first"}]}}`,
		`{"type":"queue_update","steering":["one"],"followUp":["two"]}`,
	}
	if _, err := fp.stdoutW.Write([]byte(strings.Join(lines, "\n") + "\n")); err != nil {
		t.Fatal(err)
	}
	// queue_update carries no item identity the control protocol can carry, so
	// it is dropped server-side: emitting it would fail event conversion and
	// close the control socket. Only the tool update is published.
	wantEvents := []string{EvtToolExecutionUpdate}
	for index, want := range wantEvents {
		event := nextWireEvent(t, sub)
		if event.Evt != want || event.Seq != uint64(index+1) {
			t.Fatalf("event[%d] = %+v, want evt=%s seq=%d", index, event, want, index+1)
		}
		raw, ok := event.Data.(json.RawMessage)
		if !ok || string(raw) != lines[index] {
			t.Fatalf("event[%d] payload = %T %s, want %s", index, event.Data, raw, lines[index])
		}
	}
	if snapshot := inst.SnapshotCopy(); len(snapshot.Messages) != 0 || snapshot.LastSeq != 1 {
		t.Fatalf("tool/queue passthrough changed snapshot: %+v", snapshot)
	}
}

func TestExtensionUIRequestIsRetainedAndSequenced(t *testing.T) {
	cases := []struct {
		name   string
		line   string
		method string
		check  func(*testing.T, ExtensionUIDialog)
	}{
		{
			name:   "select",
			line:   `{"type":"extension_ui_request","id":"select-1","method":"select","title":"Pick","options":["a","b"],"message":"ignored","prefill":"ignored","timeout":10000}`,
			method: "select",
			check: func(t *testing.T, dialog ExtensionUIDialog) {
				if len(dialog.Options) != 2 || dialog.Options[1] != "b" || dialog.Timeout != 10000 || dialog.Message != "" || dialog.Prefill != "" {
					t.Fatalf("select dialog fields = %+v", dialog)
				}
			},
		},
		{
			name:   "confirm",
			line:   `{"type":"extension_ui_request","id":"confirm-1","method":"confirm","title":"Continue?","message":"Please confirm","timeout":5000}`,
			method: "confirm",
			check: func(t *testing.T, dialog ExtensionUIDialog) {
				if dialog.Message != "Please confirm" || dialog.Timeout != 5000 {
					t.Fatalf("confirm dialog fields = %+v", dialog)
				}
			},
		},
		{
			name:   "input",
			line:   `{"type":"extension_ui_request","id":"input-1","method":"input","title":"Value","placeholder":"type here"}`,
			method: "input",
			check: func(t *testing.T, dialog ExtensionUIDialog) {
				if dialog.Placeholder != "type here" {
					t.Fatalf("input dialog fields = %+v", dialog)
				}
			},
		},
		{
			name:   "editor",
			line:   `{"type":"extension_ui_request","id":"editor-1","method":"editor","title":"Edit","prefill":"line 1\nline 2"}`,
			method: "editor",
			check: func(t *testing.T, dialog ExtensionUIDialog) {
				if dialog.Prefill != "line 1\nline 2" {
					t.Fatalf("editor dialog fields = %+v", dialog)
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fp, inst, sub := wireFixture(t)
			if _, err := fp.stdoutW.Write([]byte(tc.line + "\n")); err != nil {
				t.Fatal(err)
			}
			event := nextWireEvent(t, sub)
			if event.Evt != EvtExtensionUIRequest || event.Seq != 1 {
				t.Fatalf("extension request event = %+v", event)
			}
			raw, ok := event.Data.(json.RawMessage)
			if !ok || string(raw) != tc.line {
				t.Fatalf("extension request payload = %T %s, want %s", event.Data, raw, tc.line)
			}
			if len(inst.SnapshotCopy().Messages) != 0 || inst.SnapshotCopy().LastSeq != 1 {
				t.Fatalf("extension request mutated snapshot: %+v", inst.SnapshotCopy())
			}
			dialogs := inst.ExtensionUIDialogsCopy()
			if len(dialogs) != 1 || dialogs[0].Method != tc.method || dialogs[0].CreatedAt <= 0 {
				t.Fatalf("retained dialogs = %+v", dialogs)
			}
			tc.check(t, dialogs[0])
		})
	}
}

func TestExtensionUIUnknownMethodDoesNotBlock(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	lines := []string{
		`{"type":"extension_ui_request","id":"unknown-1","method":"unknown_dialog","title":"Unsupported"}`,
		`{"type":"message_end","message":{"role":"assistant","content":"still parses"}}`,
	}
	go func() { _, _ = fp.stdoutW.Write([]byte(strings.Join(lines, "\n") + "\n")) }()
	var sawClose, sawMessage bool
	for !sawMessage {
		event := nextWireEvent(t, sub)
		switch event.Evt {
		case EvtExtensionUIClosed:
			sawClose = true
			data, _ := json.Marshal(event.Data)
			if string(data) != `{"id":"unknown-1","reason":"unsupported"}` {
				t.Fatalf("unknown close data = %s", data)
			}
		case EvtMessageEnd:
			sawMessage = true
		default:
			t.Fatalf("unexpected event after unknown dialog: %+v", event)
		}
	}
	if !sawClose {
		t.Fatal("unknown dialog did not emit extensionUiClosed")
	}
	select {
	case command := <-fp.commands:
		if command["type"] != "extension_ui_response" || command["id"] != "unknown-1" || command["cancelled"] != true {
			t.Fatalf("unknown dialog cancellation command = %#v", command)
		}
	case <-time.After(time.Second):
		t.Fatal("unknown dialog did not receive cancellation")
	}
	if len(inst.SnapshotCopy().Messages) != 1 {
		t.Fatalf("following message_end was not retained: %+v", inst.SnapshotCopy().Messages)
	}
}

// TestCompactionEndOrderingEmitsCompactionEndBeforeTranscriptReset is a
// tighter Milestone 1 ordering test: the chat-pi client renders
// compaction-end error/aborted UI off the EvtCompactionEnd payload
// before the snapshot is cleared, so the ordering invariant matters.
// Specifically: EvtCompactionEnd.seq + 1 == EvtTranscriptReset.seq, and
// after the pair snapshot.Messages is empty.
func TestCompactionEndOrderingEmitsCompactionEndBeforeTranscriptReset(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	if _, err := fp.stdoutW.Write([]byte(`{"type":"compaction_end","reason":"auto","errorMessage":"provider 500"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	first := nextWireEvent(t, sub)
	if first.Evt != EvtCompactionEnd {
		t.Fatalf("first event must be compactionEnd, got %+v", first)
	}
	second := nextWireEvent(t, sub)
	if second.Evt != EvtTranscriptReset {
		t.Fatalf("second event must be transcriptReset, got %+v", second)
	}
	if second.Seq != first.Seq+1 {
		t.Fatalf("transcriptReset seq %d must be compactionEnd seq %d + 1", second.Seq, first.Seq)
	}
	if len(inst.SnapshotCopy().Messages) != 0 {
		t.Fatalf("compaction_end must clear snapshot messages: %+v", inst.SnapshotCopy().Messages)
	}
	// compactionEnd carries the original JSONL line so the client can
	// read reason / errorMessage / aborted without re-parsing pi's
	// wire format.
	raw, ok := first.Data.(json.RawMessage)
	if !ok {
		t.Fatalf("compactionEnd data type = %T, want json.RawMessage", first.Data)
	}
	if !strings.Contains(string(raw), `"errorMessage":"provider 500"`) {
		t.Fatalf("compactionEnd raw payload lost errorMessage: %s", raw)
	}
}

// fleetLine marshals a subagent-async setWidget JSONL line wrapping
// payload, escaping it exactly as pi's rpc-mode would.
func fleetLine(t *testing.T, payload string) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{
		"type":        "extension_ui_request",
		"id":          "7f2c1e40-9f0e-4a5f-b1c3-2d8e6a0f5b21",
		"method":      "setWidget",
		"widgetKey":   "subagent-async",
		"widgetLines": []string{"PI_SUBAGENT_ASYNC_JSON:" + payload},
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// fleetSnapshot is the widget payload AFTER the PI_SUBAGENT_ASYNC_JSON:
// prefix (fleetLine adds it).
const fleetSnapshot = `{"runs":[{"id":"run-1","kind":"agent","label":"worker","state":"running","activity":{"currentTool":"read"}},{"id":"run-2","kind":"agent","label":"reviewer","state":"complete","activity":{}}]}`

func TestSubagentFleetForwardsSnapshot(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"user","content":"a"}}` + "\n" +
				fleetLine(t, fleetSnapshot) + "\n"))
	}()
	first := nextWireEvent(t, sub)
	if first.Evt != EvtMessageEnd {
		t.Fatalf("first event must be messageEnd, got %+v", first)
	}
	second := nextWireEvent(t, sub)
	if second.Evt != EvtStateChanged {
		t.Fatalf("second event must publish the user turn's request fallback, got %+v", second)
	}
	if state, ok := second.Data.(State); !ok || state.Title != "a" {
		t.Fatalf("fallback title = %+v, want \"a\"", second.Data)
	}
	third := nextWireEvent(t, sub)
	if third.Evt != EvtSubagentFleet {
		t.Fatalf("third event must be subagentFleet, got %+v", third)
	}
	raw, ok := third.Data.(json.RawMessage)
	if !ok {
		t.Fatalf("subagentFleet data type = %T, want json.RawMessage", second.Data)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("subagentFleet payload not valid JSON: %v", err)
	}
	runs, ok := parsed["runs"].([]any)
	if !ok || len(runs) != 2 {
		t.Fatalf("subagentFleet payload lost runs: %s", raw)
	}
	if len(inst.SnapshotCopy().Messages) != 1 {
		t.Fatalf("subagentFleet must not touch snapshot messages: %+v", inst.SnapshotCopy().Messages)
	}
}

func TestSubagentFleetIgnoresOtherWidgets(t *testing.T) {
	lines := []string{
		`{"type":"extension_ui_request","id":"a1","method":"setWidget","widgetKey":"other-widget","widgetLines":["x"]}`,
		`{"type":"extension_ui_request","id":"a2","method":"notify","message":"ignored"}`,
		fleetLine(t, `{not json`),
	}
	fp, inst, sub := wireFixture(t)
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			strings.Join(lines, "\n") + "\n" +
				`{"type":"message_end","message":{"role":"user","content":"still parses"}}` + "\n"))
	}()
	ev := nextWireEvent(t, sub)
	if ev.Evt != EvtMessageEnd {
		t.Fatalf("ignored fleet traffic must not emit; first event was %+v", ev)
	}
	if len(inst.SnapshotCopy().Messages) != 1 {
		t.Fatalf("message_end after noise must still land: %+v", inst.SnapshotCopy().Messages)
	}
}

func TestSubagentFleetClearEmitsEmpty(t *testing.T) {
	// pi's rpc-mode serializes setWidget(key, undefined) with widgetLines
	// dropped by JSON.stringify, so the clear arrives without the field.
	cases := map[string]string{
		"omitted key": `{"type":"extension_ui_request","id":"c1","method":"setWidget","widgetKey":"subagent-async"}`,
		"empty array": `{"type":"extension_ui_request","id":"c2","method":"setWidget","widgetKey":"subagent-async","widgetLines":[]}`,
		"empty line":  `{"type":"extension_ui_request","id":"c3","method":"setWidget","widgetKey":"subagent-async","widgetLines":[""]}`,
	}
	for name, line := range cases {
		t.Run(name, func(t *testing.T) {
			fp, _, sub := wireFixture(t)
			go func() { _, _ = fp.stdoutW.Write([]byte(line + "\n")) }()
			ev := nextWireEvent(t, sub)
			if ev.Evt != EvtSubagentFleet {
				t.Fatalf("clear must emit subagentFleet, got %+v", ev)
			}
			if ev.Data != nil {
				t.Fatalf("clear must emit nil data, got %#v", ev.Data)
			}
		})
	}
}

func TestSubagentFleetDoesNotDisturbSeqContinuity(t *testing.T) {
	fp, _, sub := wireFixture(t)
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"user","content":"a"}}` + "\n" +
				fleetLine(t, fleetSnapshot) + "\n" +
				`{"type":"message_end","message":{"role":"assistant","content":"b"}}` + "\n"))
	}()
	var prev uint64
	for i := 0; i < 3; i++ {
		ev := nextWireEvent(t, sub)
		if ev.Seq <= prev {
			t.Fatalf("seq must strictly increase: %d after %d (%s)", ev.Seq, prev, ev.Evt)
		}
		prev = ev.Seq
	}
}

func TestSubagentFleetNoAliasing(t *testing.T) {
	// Mirror TestMessageUpdateDataNotAliasedToScannerBuffer: the fleet
	// payload must survive the scanner reusing its backing buffer. Both
	// lines share a repeated tail so a sliced alias would be detectable.
	fp, _, sub := wireFixture(t)
	snapA := `{"marker":"ORIGINAL_FIRST_DO_NOT_OVERWRITE","tail":"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}`
	snapB := `{"marker":"SECOND_LINE_SHORT","tail":"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}`
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			fleetLine(t, snapA) + "\n" +
				fleetLine(t, snapB) + "\n" +
				`{"type":"agent_start"}` + "\n"))
	}()
	first := nextWireEvent(t, sub)
	if first.Evt != EvtSubagentFleet {
		t.Fatalf("first event must be subagentFleet, got %+v", first)
	}
	raw, ok := first.Data.(json.RawMessage)
	if !ok {
		t.Fatalf("subagentFleet data type = %T, want json.RawMessage", first.Data)
	}
	var parsed struct {
		Marker string `json:"marker"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("first fleet payload invalid after second line: %v", err)
	}
	if parsed.Marker != "ORIGINAL_FIRST_DO_NOT_OVERWRITE" {
		t.Fatalf("first fleet payload aliased the scanner buffer: %s", raw)
	}
}

// publishResumePath points raw ownership at an existing regular file and
// publishes it. The caller consumes the promotion event.
func publishResumePath(t *testing.T, m *Manager, inst *Instance) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "session.jsonl")
	if err := os.WriteFile(path, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.UpdateSessionPath(inst, path)
	m.promoteSessionPath(inst)
	return path
}

func TestStateTransactionResetBoundaryKeepsLaterMessage(t *testing.T) {
	m, fp, inst, sub := wireManagerFixture(t)
	path := publishResumePath(t, m, inst)
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("resume path was not published: %+v", event)
	}
	inst.Emit(EvtMessageEnd, &Message{Role: "user", Content: json.RawMessage(`"old"`)}, nil)
	nextWireEvent(t, sub)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := inst.Request(ctx, "new_session", nil)
		result <- err
	}()
	var request map[string]any
	select {
	case request = <-fp.commands:
	case <-ctx.Done():
		t.Fatal("reset request was not written")
	}
	id, _ := request["id"].(string)
	lines := fmt.Sprintf(`{"type":"response","id":%q,"command":"new_session","success":true,"data":{}}`, id) + "\n" +
		`{"type":"message_end","message":{"role":"user","content":"after-reset"}}` + "\n"
	if _, err := fp.stdoutW.Write([]byte(lines)); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err != nil {
			t.Fatalf("reset request failed: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("reset request did not complete")
	}

	cleared := nextWireEvent(t, sub)
	if cleared.Evt != EvtStateChanged {
		t.Fatalf("reset did not publish the path clear: %+v", cleared)
	}
	if state, ok := cleared.Data.(State); !ok || state.SessionPath != "" {
		t.Fatalf("path clear carried the wrong state: %+v", cleared.Data)
	}
	if event := nextWireEvent(t, sub); event.Evt != EvtTranscriptReset {
		t.Fatalf("reset did not clear the transcript after the path: %+v", event)
	}
	if event := nextWireEvent(t, sub); event.Evt != EvtMessageEnd {
		t.Fatalf("a message accepted after the boundary was not published: %+v", event)
	}
	// The reset cleared the sources, so the later user turn publishes its own
	// fallback title. Nothing else may follow it.
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("a user turn after reset must publish its fallback title: %+v", event)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("reset boundary published extra state: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}

	snapshot := inst.SnapshotCopy()
	if len(snapshot.Messages) != 1 || !strings.Contains(string(snapshot.Messages[0].Content), "after-reset") {
		t.Fatalf("reset boundary did not preserve the later message: %+v", snapshot)
	}
	if state := inst.StateCopy(); state.SessionPath != "" {
		t.Fatalf("reset kept a published resume path: %q", state.SessionPath)
	}
	if inst.SessionPathCopy() == path {
		t.Fatalf("reset kept raw session ownership: %q", path)
	}
}

func TestStateTransactionResetFailuresPreserveBoundary(t *testing.T) {
	cases := []struct {
		name    string
		origin  string
		command string
		success bool
		data    string
	}{
		{name: "cancelled", origin: "new_session", command: "new_session", success: true, data: `{"cancelled":true}`},
		{name: "malformed", origin: "new_session", command: "new_session", success: true, data: `"oops"`},
		{name: "type-invalid", origin: "new_session", command: "new_session", success: true, data: `{"cancelled":"yes"}`},
		{name: "rejected", origin: "new_session", command: "new_session", success: false},
		{name: "wrong-origin", origin: "get_state", command: "new_session", success: true, data: `{}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, fp, inst, sub := wireManagerFixture(t)
			path := publishResumePath(t, m, inst)
			nextWireEvent(t, sub)
			inst.Emit(EvtMessageEnd, &Message{Role: "user", Content: json.RawMessage(`"keep"`)}, nil)
			nextWireEvent(t, sub)

			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			result := make(chan error, 1)
			go func() {
				_, err := inst.Request(ctx, tc.origin, nil)
				result <- err
			}()
			var request map[string]any
			select {
			case request = <-fp.commands:
			case <-ctx.Done():
				t.Fatal("request was not written")
			}
			id, _ := request["id"].(string)
			reply := fmt.Sprintf(`{"type":"response","id":%q,"command":%q,"success":%t,"data":%s}`, id, tc.command, tc.success, tc.data)
			if !tc.success {
				reply = fmt.Sprintf(`{"type":"response","id":%q,"command":%q,"success":false,"error":"refused"}`, id, tc.command)
			}
			if _, err := fp.stdoutW.Write([]byte(reply + "\n")); err != nil {
				t.Fatal(err)
			}
			select {
			case <-result:
			case <-ctx.Done():
				t.Fatal("request did not complete")
			}

			timeout := time.After(100 * time.Millisecond)
			for draining := true; draining; {
				select {
				case event := <-sub.Channel():
					if event.Evt == EvtTranscriptReset {
						t.Fatalf("%s cleared the transcript: %+v", tc.name, event)
					}
				case <-timeout:
					draining = false
				}
			}
			if state := inst.StateCopy(); state.SessionPath != path {
				t.Fatalf("%s cleared the resume path: %q", tc.name, state.SessionPath)
			}
			if inst.SessionPathCopy() != path {
				t.Fatalf("%s cleared raw ownership: %q", tc.name, inst.SessionPathCopy())
			}
			if messages := inst.SnapshotCopy().Messages; len(messages) != 1 {
				t.Fatalf("%s changed the transcript: %+v", tc.name, messages)
			}
		})
	}
}

func TestStateTransactionUncorrelatedResetResponsesAreIgnored(t *testing.T) {
	m, fp, inst, sub := wireManagerFixture(t)
	path := publishResumePath(t, m, inst)
	nextWireEvent(t, sub)
	inst.Emit(EvtMessageEnd, &Message{Role: "user", Content: json.RawMessage(`"keep"`)}, nil)
	nextWireEvent(t, sub)

	// A success response with no claimed waiter invalidates nothing.
	if _, err := fp.stdoutW.Write([]byte(`{"type":"response","id":"ghost","command":"new_session","success":true,"data":{}}` + "\n")); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := inst.Request(ctx, "new_session", nil)
		result <- err
	}()
	var request map[string]any
	select {
	case request = <-fp.commands:
	case <-ctx.Done():
		t.Fatal("request was not written")
	}
	id, _ := request["id"].(string)
	reply := fmt.Sprintf(`{"type":"response","id":%q,"command":"new_session","success":true,"data":{"cancelled":true}}`, id) + "\n"
	if _, err := fp.stdoutW.Write([]byte(reply + reply)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-result:
	case <-ctx.Done():
		t.Fatal("request did not complete")
	}

	timeout := time.After(100 * time.Millisecond)
	for draining := true; draining; {
		select {
		case event := <-sub.Channel():
			if event.Evt == EvtTranscriptReset {
				t.Fatalf("uncorrelated or duplicate response cleared the transcript: %+v", event)
			}
		case <-timeout:
			draining = false
		}
	}
	if state := inst.StateCopy(); state.SessionPath != path {
		t.Fatalf("uncorrelated response cleared the resume path: %q", state.SessionPath)
	}
	if messages := inst.SnapshotCopy().Messages; len(messages) != 1 {
		t.Fatalf("uncorrelated response changed the transcript: %+v", messages)
	}
}

func TestStateTransactionPathIdentityRejectsStalePromotion(t *testing.T) {
	m, _, inst, sub := wireManagerFixture(t)
	dir := t.TempDir()
	oldPath := filepath.Join(dir, "old.jsonl")
	if err := os.WriteFile(oldPath, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.UpdateSessionPath(inst, oldPath)
	if !inst.promotePublicPath(oldPath) {
		t.Fatal("regular raw path did not publish")
	}
	if event := nextWireEvent(t, sub); event.Evt != EvtStateChanged {
		t.Fatalf("first promotion did not publish: %+v", event)
	}

	newPath := filepath.Join(dir, "new.jsonl")
	if err := os.WriteFile(newPath, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.UpdateSessionPath(inst, newPath)
	// A stat check that finished before the identity changed must not publish.
	if inst.promotePublicPath(oldPath) {
		t.Fatal("stale promotion published after the raw identity changed")
	}
	if !inst.promotePublicPath(newPath) {
		t.Fatal("the current identity did not publish")
	}
	promoted := nextWireEvent(t, sub)
	if state, ok := promoted.Data.(State); !ok || state.SessionPath != newPath {
		t.Fatalf("promotion carried the wrong path: %+v", promoted.Data)
	}

	// Missing, non-regular, and already-published paths publish nothing.
	m.UpdateSessionPath(inst, filepath.Join(dir, "missing.jsonl"))
	m.promoteSessionPath(inst)
	notAFile := filepath.Join(dir, "not-a-file")
	if err := os.Mkdir(notAFile, 0o755); err != nil {
		t.Fatal(err)
	}
	m.UpdateSessionPath(inst, notAFile)
	m.promoteSessionPath(inst)
	m.UpdateSessionPath(inst, newPath)
	m.promoteSessionPath(inst)
	select {
	case event := <-sub.Channel():
		t.Fatalf("a rejected promotion published: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}
	if state := inst.StateCopy(); state.SessionPath != newPath {
		t.Fatalf("rejected promotions changed the published path: %q", state.SessionPath)
	}
}

func TestStateTransactionLifecycleNoOpsAndSettleOrder(t *testing.T) {
	m, fp, inst, sub := wireManagerFixture(t)
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_start"}` + "\n" + `{"type":"agent_start"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	started := nextWireEvent(t, sub)
	if state, ok := started.Data.(State); !ok || !state.Busy {
		t.Fatalf("agent_start did not publish busy: %+v", started.Data)
	}
	select {
	case event := <-sub.Channel():
		t.Fatalf("a repeated start republished state: %+v", event)
	case <-time.After(100 * time.Millisecond):
	}

	// get_state keeps the existing OR semantics for the busy flag.
	wireResponse(t, fp, inst, "get_state", `{"isStreaming":false,"isCompacting":false}`)
	if state, ok := nextWireEvent(t, sub).Data.(State); !ok || !state.Busy {
		t.Fatalf("get_state cleared busy from an idle snapshot: %+v", state)
	}

	path := filepath.Join(t.TempDir(), "settle.jsonl")
	if err := os.WriteFile(path, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.UpdateSessionPath(inst, path)
	if _, err := fp.stdoutW.Write([]byte(`{"type":"agent_settled"}` + "\n")); err != nil {
		t.Fatal(err)
	}
	promotion := nextWireEvent(t, sub)
	promotionState, ok := promotion.Data.(State)
	if !ok || promotionState.SessionPath != path || !promotionState.Busy {
		t.Fatalf("settled did not publish the path before idle: %+v", promotion.Data)
	}
	idleEvent := nextWireEvent(t, sub)
	idleState, ok := idleEvent.Data.(State)
	if !ok || idleState.Busy || idleState.SessionPath != path {
		t.Fatalf("settled idle state is inconsistent: %+v", idleEvent.Data)
	}
}

// The commands catalog decode applies the composer bounds, strips
// display-unsafe fields, and keeps absent data distinct from a
// successful empty list. The skill-name projection stays intact.
func TestCommandsCatalogDecodeBounds(t *testing.T) {
	raw := `{"commands":[` +
		`{"source":"skill","name":"one","path":"/secret","description":"d"},` +
		`{"source":"extension","name":"nope"},` +
		`{"source":"model","name":"bad-source"},` +
		`{"source":"skill","name":"one"},` +
		`{"source":"skill","name":"two"},` +
		`{"source":"prompt","name":"has space"},` +
		`{"source":"prompt","name":"with/slash"},` +
		`{"source":"prompt","name":""},` +
		`{"source":"prompt","name":"long-desc","description":"` + strings.Repeat("x", maxCommandDescBytes+1) + `"},` +
		`{"source":"prompt","name":"ok-desc","description":"` + strings.Repeat("y", maxCommandDescBytes) + `"}` +
		`]}`
	catalog, skills, ok := DecodeCommandsCatalog([]byte(raw))
	if !ok {
		t.Fatal("valid catalog decode failed")
	}
	// The deduplicated skill-name projection follows the old rule.
	if len(skills) != 2 || skills[0] != "one" || skills[1] != "two" {
		t.Fatalf("skills projection = %v", skills)
	}
	// Rows carry name, description, and source only; the /secret path
	// and the unknown source are stripped, unsafe names are dropped,
	// and an overlong description is omitted rather than fatal.
	var names []string
	for _, command := range catalog {
		names = append(names, command.Name)
		if command.Name == "long-desc" && command.Description != "" {
			t.Fatalf("overlong description survived: %+v", command)
		}
	}
	// long-desc stays: its name is valid, only its description was
	// omitted.
	want := []string{"one", "nope", "two", "long-desc", "ok-desc"}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("catalog rows = %v, want %v", names, want)
	}
	// The catalog is bounded: a longer answer stops growing at the cap.
	many := `{"commands":[`
	for i := 0; i < maxCommandCatalogEntries+10; i++ {
		if i > 0 {
			many += ","
		}
		many += fmt.Sprintf(`{"source":"prompt","name":"cmd-%d"}`, i)
	}
	many += `]}`
	catalog, _, _ = DecodeCommandsCatalog([]byte(many))
	if len(catalog) != maxCommandCatalogEntries {
		t.Fatalf("catalog = %d rows, want the cap %d", len(catalog), maxCommandCatalogEntries)
	}

	// Absent and malformed answers are not ok; a real empty list is a
	// successful empty catalog.
	if _, _, ok := DecodeCommandsCatalog([]byte(`{}`)); ok {
		t.Fatal("absent commands decoded as ok")
	}
	if _, _, ok := DecodeCommandsCatalog([]byte(`{"commands":null}`)); ok {
		t.Fatal("null commands decoded as ok")
	}
	if _, _, ok := DecodeCommandsCatalog([]byte(`not json`)); ok {
		t.Fatal("malformed commands decoded as ok")
	}
	catalog, skills, ok = DecodeCommandsCatalog([]byte(`{"commands":[]}`))
	if !ok || catalog == nil || len(catalog) != 0 || skills == nil {
		t.Fatalf("empty success = %v %v %v", catalog, skills, ok)
	}
}

// The reset fence lives at the real publication function: a captured
// generation refuses a publication after an accepted reset, and a past
// deadline refuses at commit even with a valid reply. No timer races.
func TestCommandsCatalogPublishFence(t *testing.T) {
	fp, inst, sub := wireFixture(t)
	gen := inst.ResetGeneration()
	catalog := []CommandInfo{{Name: "review", Source: "skill"}}
	skills := []string{"review"}
	future := time.Now().Add(time.Hour)
	if !inst.PublishCommands(catalog, skills, gen, future) {
		t.Fatal("publication with a live fence refused")
	}
	event := nextWireEvent(t, sub)
	state := inst.StateCopy()
	if event.Evt != EvtStateChanged || !state.HasCommands ||
		len(state.Commands) != 1 || state.Commands[0].Name != "review" ||
		len(state.Skills) != 1 || state.Skills[0] != "review" {
		t.Fatalf("catalog publication = event %+v state %+v", event, state)
	}
	// An accepted reset clears the published catalog and moves the
	// generation.
	inst.commitReset()
	nextWireEvent(t, sub)
	if state = inst.StateCopy(); state.HasCommands || state.Commands != nil {
		t.Fatalf("reset did not clear the catalog: %+v", state)
	}
	// The old reply cannot restore the cleared catalog.
	if inst.PublishCommands(catalog, skills, gen, future) {
		t.Fatal("stale generation published")
	}
	if state = inst.StateCopy(); state.HasCommands {
		t.Fatalf("stale publication restored the catalog: %+v", state)
	}
	// A past deadline refuses at commit even with a valid fence.
	gen = inst.ResetGeneration()
	if inst.PublishCommands(catalog, skills, gen, time.Now().Add(-time.Second)) {
		t.Fatal("expired deadline published")
	}
	if state = inst.StateCopy(); state.HasCommands {
		t.Fatalf("expired publication landed: %+v", state)
	}
	// A detached read with an already-past deadline never touches the
	// pipe: the deadline is checked before registration and before
	// the write.
	if _, err := inst.RequestOptional("get_commands", time.Now().Add(-time.Second)); err == nil {
		t.Fatal("late deadline returned a result")
	}
	select {
	case command := <-fp.commands:
		t.Fatalf("expired read wrote to the pipe: %v", command)
	default:
	}
}
