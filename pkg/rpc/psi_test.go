package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hypernewbie/phi/pkg/session"
)

func TestPsiAdmissionRequiresStartedReply(t *testing.T) {
	p := newFakeProc()
	defer p.stdoutW.Close()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) { return p, p.stdinW, p.stdoutR, nil })
	inst, err := m.Spawn(SpawnOptions{Agent: "psi", Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer inst.Kill()
	ctx := t.Context()
	if ok, err := inst.PsiPrompt(ctx, strings.Repeat("\x01", 2<<20)); ok || err != nil {
		t.Fatal(ok, err)
	}
	out := make(chan error, 1)
	go func() {
		ok, err := inst.PsiPrompt(ctx, "first")
		if !ok && err == nil {
			err = errors.New("unexpected refusal")
		}
		out <- err
	}()
	first := <-p.commands
	if first["message"] != "first" || first["streamingBehavior"] != nil {
		t.Fatal("unexpected command")
	}
	if ok, err := inst.PsiPrompt(ctx, "second"); ok || err != nil {
		t.Fatal(ok, err)
	}
	if _, err := inst.TryControl(ctx, func(ctx context.Context) (any, error) { return nil, inst.CheckPsiIdle(ctx) }); !errors.Is(err, ErrPsiRefused) {
		t.Fatal(err)
	}
	abort := make(chan error, 1)
	go func() { _, err := inst.Request(ctx, "abort", nil); abort <- err }()
	cmd := <-p.commands
	if cmd["type"] != "abort" {
		t.Fatal(cmd["type"])
	}
	enc := json.NewEncoder(p.stdoutW)
	reply := func(id any, command string, success any, disposition string) {
		t.Helper()
		if err := enc.Encode(map[string]any{"type": "response", "id": id, "command": command, "success": success, "data": map[string]any{"disposition": disposition}}); err != nil {
			t.Fatal(err)
		}
	}
	reply(cmd["id"], "abort", true, "")
	if err := <-abort; err != nil {
		t.Fatal(err)
	}
	select {
	case <-out:
		t.Fatal("accepted before reply")
	default:
	}
	reply(first["id"], "prompt", true, "started")
	if err := <-out; err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		command     string
		success     any
		disposition string
		uncertain   bool
	}{{"get_state", true, "started", true}, {"prompt", nil, "started", true}, {"prompt", true, "queued", true}, {"prompt", false, "", false}} {
		go func() {
			ok, err := inst.PsiPrompt(ctx, "again")
			if ok {
				t.Error("false acceptance")
			}
			out <- err
		}()
		cmd = <-p.commands
		reply(first["id"], "prompt", true, "started")
		reply(cmd["id"], tc.command, tc.success, tc.disposition)
		if err := <-out; (err != nil) != tc.uncertain {
			t.Fatalf("wrong delivery status %v: %v", tc, err)
		}
	}
	inst.pendingMu.Lock()
	defer inst.pendingMu.Unlock()
	if len(inst.pending) != 0 {
		t.Fatal("leaked waiter")
	}
}

func TestPsiCompactionOnlyResetsCommittedHistory(t *testing.T) {
	m := NewManager()
	inst, err := m.newInstance(SpawnOptions{Agent: "psi", InitialMessages: []Message{{Role: "user"}}}, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		line string
		want int
	}{
		{`{"type":"compaction_end","aborted":true}`, 1},
		{`{"type":"compaction_end","errorMessage":"provider failed"}`, 1},
		{`{"type":"compaction_end","aborted":false,"result":{}}`, 0},
	} {
		m.handlePiEvent(inst, []byte(tc.line), piEvent{Type: "compaction_end"})
		if got := len(inst.SnapshotCopy().Messages); got != tc.want {
			t.Fatalf("%s: got %d messages, want %d", tc.line, got, tc.want)
		}
	}
}

func TestPsiIdleCheckCannotReviveSettledTurn(t *testing.T) {
	p := newFakeProc()
	defer p.stdoutW.Close()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) { return p, p.stdinW, p.stdoutR, nil })
	inst, err := m.Spawn(SpawnOptions{Agent: "psi", Cwd: t.TempDir(), Identity: session.PiIdentity{ID: "one", Path: "/saved"}})
	if err != nil {
		t.Fatal(err)
	}
	defer inst.Kill()
	result := make(chan error, 1)
	go func() { result <- inst.CheckPsiIdle(t.Context()) }()
	cmd := <-p.commands
	enc := json.NewEncoder(p.stdoutW)
	// Psi emits agent_settled before releasing its worker reservation.
	for _, event := range []string{"compaction_start", "agent_settled"} {
		if err := enc.Encode(map[string]string{"type": event}); err != nil {
			t.Fatal(err)
		}
	}
	if err := enc.Encode(map[string]any{
		"type": "response", "command": "get_state", "id": cmd["id"], "success": true,
		"data": map[string]any{"sessionId": "one", "sessionFile": "/saved", "isCompacting": true, "isStreaming": false, "pendingMessageCount": 0},
	}); err != nil {
		t.Fatal(err)
	}
	if err := <-result; !errors.Is(err, ErrPsiRefused) || inst.StateCopy().Busy {
		t.Fatalf("stale check must refuse compact without blocking future sends: err=%v busy=%v", err, inst.StateCopy().Busy)
	}
}

func TestPsiStalledWriteRetiresStream(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, w := io.Pipe()
		defer r.Close()
		i := &Instance{agent: "psi", alive: true, stdin: w, subs: newSubscriberSet()}
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if ok, err := i.PsiPrompt(ctx, "never read"); ok || err == nil || i.IsAlive() {
			t.Fatalf("stalled stream: accepted=%v err=%v alive=%v", ok, err, i.IsAlive())
		}
		if _, err := i.TryControl(context.Background(), func(context.Context) (any, error) { return nil, nil }); err != nil {
			t.Fatal(err)
		}
	})
}
