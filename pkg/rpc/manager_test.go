package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hypernewbie/phi/pkg/session"
)

// fakeProc implements Cmd with pipe-backed stdio.
type fakeProc struct {
	stdoutR  io.ReadCloser
	stdoutW  io.WriteCloser
	stdinR   io.ReadCloser
	stdinW   io.WriteCloser
	commands chan map[string]any
}

func newFakeProc() *fakeProc {
	sr, sw := io.Pipe()
	ir, iw := io.Pipe()
	commands := make(chan map[string]any, 8)
	go func() {
		defer close(commands)
		decoder := json.NewDecoder(ir)
		for {
			var command map[string]any
			if err := decoder.Decode(&command); err != nil {
				return
			}
			commands <- command
		}
	}()
	return &fakeProc{stdoutR: sr, stdoutW: sw, stdinR: ir, stdinW: iw, commands: commands}
}

// Kill: no-op; the rpcExited broadcast is what tests assert.
func (f *fakeProc) Kill() error { return nil }

// Tests that need a separate process-exit boundary use heldProcess.
func (f *fakeProc) Wait() error { return nil }

type failingStdin struct{}

func (failingStdin) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }
func (failingStdin) Close() error              { return nil }

type trackingCmd struct {
	killed bool
}

func (c *trackingCmd) Wait() error { return nil }
func (c *trackingCmd) Kill() error {
	c.killed = true
	return nil
}

func TestManagerSpawnReadLoopAndKill(t *testing.T) {
	fp := newFakeProc()
	m := NewManager()
	m.spawnFn = func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	}
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/demo"})
	if err != nil {
		t.Fatal(err)
	}
	sub := inst.Subscribe()
	go func() {
		_, _ = fp.stdoutW.Write([]byte(
			`{"type":"message_end","message":{"role":"assistant","content":"hello"}}` + "\n"))
	}()
	e := <-sub.Channel()
	if e.Evt != EvtMessageEnd || e.Seq != 1 {
		t.Fatalf("bad event %+v", e)
	}
	if len(inst.SnapshotCopy().Messages) != 1 {
		t.Fatal("message not appended to snapshot")
	}
	if err := m.Kill(inst.ID); err != nil {
		t.Fatal(err)
	}
	e2 := <-sub.Channel()
	if e2.Evt != EvtRpcExited {
		t.Fatalf("want rpcExited, got %+v", e2)
	}
	if inst.IsAlive() {
		t.Fatal("instance should be dead")
	}
}

func TestManagerSpawnSeedsDeepCopiedSnapshot(t *testing.T) {
	fp := newFakeProc()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	initial := []Message{{Role: "user", Content: []byte(`"saved"`)}}
	inst, err := m.Spawn(SpawnOptions{
		Cwd:             "/w/resume",
		SessionPath:     "/sessions/resume.jsonl",
		InitialMessages: initial,
	})
	if err != nil {
		t.Fatal(err)
	}
	initial[0].Role = "changed"
	initial[0].Content[1] = 'x'
	snap := inst.SnapshotCopy()
	if snap.LastSeq != 0 || len(snap.Messages) != 1 {
		t.Fatalf("unexpected seeded snapshot: %+v", snap)
	}
	if snap.Messages[0].Role != "user" || string(snap.Messages[0].Content) != `"saved"` {
		t.Fatalf("seeded snapshot was not copied: %+v", snap.Messages[0])
	}
	snap.Messages[0].Content[1] = 'x'
	if got := string(inst.SnapshotCopy().Messages[0].Content); got != `"saved"` {
		t.Fatalf("SnapshotCopy returned aliased content: %q", got)
	}
	if inst.SessionPathCopy() != "/sessions/resume.jsonl" {
		t.Fatalf("unexpected session path: %q", inst.SessionPathCopy())
	}
}

func TestManagerSpawnReusesLiveSessionPathConcurrently(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	const workers = 16
	instances := make(chan *Instance, workers)
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			inst, err := m.Spawn(SpawnOptions{Cwd: "/w/resume", SessionPath: "/sessions/resume.jsonl"})
			if err != nil {
				errs <- err
				return
			}
			instances <- inst
		}()
	}
	wg.Wait()
	close(instances)
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	var first *Instance
	for inst := range instances {
		if first == nil {
			first = inst
		} else if inst != first {
			t.Fatalf("same session path spawned distinct instances")
		}
	}
	if first == nil || calls.Load() != 1 {
		t.Fatalf("want one live child, got instance=%v calls=%d", first != nil, calls.Load())
	}
}

func TestManagerSpawnDeadSessionPathAllowsNewChild(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	first, err := m.Spawn(SpawnOptions{Cwd: "/w/resume", SessionPath: "/sessions/resume.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	first.OnExit("dead")
	second, err := m.Spawn(SpawnOptions{Cwd: "/w/resume", SessionPath: "/sessions/resume.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	if first == second || calls.Load() != 2 {
		t.Fatalf("dead session path was reused: first=%p second=%p calls=%d", first, second, calls.Load())
	}
	if got := len(m.List()); got != 1 || m.List()[0] != second {
		t.Fatalf("dead child was not evicted from manager: list=%v", m.List())
	}
}

func TestManagerSpawnIDIsIdempotent(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	first, err := m.Spawn(SpawnOptions{Cwd: "/w/spawn-id", SpawnID: "spawn-1"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := m.Spawn(SpawnOptions{Cwd: "/w/spawn-id", SpawnID: "spawn-1"})
	if err != nil {
		t.Fatal(err)
	}
	if first != second || calls.Load() != 1 {
		t.Fatalf("spawn ID was not idempotent: first=%p second=%p calls=%d", first, second, calls.Load())
	}
	if _, err := m.Spawn(SpawnOptions{Cwd: "/w/other", SpawnID: "spawn-1"}); !errors.Is(err, ErrSpawnIDConflict) {
		t.Fatalf("mismatched spawn ID error = %v", err)
	}
}

func TestManagerSpawnIDConcurrentCallsShareReservation(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	const workers = 16
	instances := make(chan *Instance, workers)
	errs := make(chan error, workers)
	var group sync.WaitGroup
	for index := 0; index < workers; index++ {
		group.Add(1)
		go func() {
			defer group.Done()
			inst, err := m.Spawn(SpawnOptions{Cwd: "/w/spawn-id-concurrent", SpawnID: "spawn-concurrent"})
			if err != nil {
				errs <- err
				return
			}
			instances <- inst
		}()
	}
	group.Wait()
	close(instances)
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	var first *Instance
	for inst := range instances {
		if first == nil {
			first = inst
		} else if inst != first {
			t.Fatalf("concurrent spawn ID returned distinct instances: %p and %p", first, inst)
		}
	}
	if first == nil || calls.Load() != 1 {
		t.Fatalf("concurrent spawn ID created %d children", calls.Load())
	}
}

func TestManagerSpawnIDFailureRemovesKey(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	first, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/spawn-id-failure", SpawnID: "spawn-failure"})
	if err != nil || !first.Created() {
		t.Fatalf("first spawn lease = %#v err=%v", first, err)
	}
	bootstrapErr := errors.New("bootstrap failed")
	if err := m.FinishSpawn(first, bootstrapErr); err != bootstrapErr {
		t.Fatalf("FinishSpawn error = %v, want %v", err, bootstrapErr)
	}
	second, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/spawn-id-failure", SpawnID: "spawn-failure"})
	if err != nil || !second.Created() {
		t.Fatalf("failed spawn ID was not released: lease=%#v err=%v", second, err)
	}
	if calls.Load() != 2 {
		t.Fatalf("spawn ID retry created %d children, want 2", calls.Load())
	}
	if err := m.FinishSpawn(second, nil); err != nil {
		t.Fatal(err)
	}
	second.Instance().Kill()
}

type heldProcess struct {
	*fakeProc
	exited chan struct{}
}

func (p heldProcess) Wait() error { <-p.exited; return nil }

func TestRPCClaimOutlivesEviction(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "one.jsonl")
	data, _ := json.Marshal(session.PiSessionHeader{Type: "session", ID: "one", Cwd: dir, Version: 3})
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	key, err := session.PiFileIdentity(dir, "one", path)
	if err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		p := heldProcess{newFakeProc(), make(chan struct{})}
		defer p.stdoutW.Close()
		started, resume := make(chan struct{}), make(chan struct{})
		m := NewManagerWithSpawner(func(o SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
			if o.SessionPath == "" {
				return nil, nil, nil, io.EOF
			}
			close(started)
			<-resume
			return p, p.stdinW, p.stdoutR, nil
		})
		m.Claims = &session.PiClaims{}
		opts := SpawnOptions{Cwd: dir, SessionPath: path, SpawnID: "resume"}
		done := make(chan *Instance)
		go func() {
			inst, err := m.Spawn(opts)
			if err != nil {
				t.Error(err)
			}
			done <- inst
		}()
		<-started
		checkConflict := func() {
			t.Helper()
			if _, err := m.Claims.Acquire(key); !errors.Is(err, session.ErrPiInUse) {
				t.Fatalf("writer claim lost: %v", err)
			}
		}
		checkConflict()
		if _, err := m.Spawn(SpawnOptions{Cwd: dir}); !errors.Is(err, io.EOF) {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		waited := make(chan error)
		go func() { _, err := m.BeginSpawn(ctx, opts); waited <- err }()
		synctest.Wait()
		cancel()
		if !errors.Is(<-waited, context.Canceled) {
			t.Fatal("waiter not canceled")
		}
		close(resume)
		inst := <-done
		sub := m.Subscribe(inst)
		sub.CloseThis()
		checkConflict()
		if err := m.Kill(inst.ID); err != nil {
			t.Fatal(err)
		}
		checkConflict()
		if _, err := m.Spawn(opts); !errors.Is(err, ErrNotAlive) {
			t.Fatalf("eviction retired spawn id before Wait: %v", err)
		}
		close(p.exited)
		synctest.Wait()
		owner, err := m.Claims.Acquire(key)
		if err != nil {
			t.Fatal(err)
		}
		defer owner.Release()
		inst.claim.Release()
		checkConflict()
	})
}

func TestReapedRPCDrainsReplyWithoutAllowingReuse(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		p := heldProcess{newFakeProc(), make(chan struct{})}
		defer p.stdoutW.Close()
		defer p.stdinW.Close()
		m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
			return p, p.stdinW, p.stdoutR, nil
		})
		m.Claims = &session.PiClaims{}
		inst, err := m.Spawn(SpawnOptions{Cwd: dir, SpawnID: "first"})
		if err != nil {
			t.Fatal(err)
		}
		reply := make(chan error, 1)
		go func() { _, err := inst.Request(t.Context(), "abort", nil); reply <- err }()
		cmd := <-p.commands
		close(p.exited)
		synctest.Wait()
		if inst.IsAlive() {
			t.Error("reaped child is still available for reuse")
		}
		if err := json.NewEncoder(p.stdoutW).Encode(map[string]any{
			"type": "response", "id": cmd["id"], "command": "abort", "success": true,
		}); err != nil {
			t.Fatal(err)
		}
		if err := <-reply; err != nil {
			t.Fatalf("reaping discarded the final reply: %v", err)
		}
	})
}

func TestFinishSpawnNeverPublishesExitedChild(t *testing.T) {
	p := newFakeProc()
	defer p.stdoutW.Close()
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) { return p, p.stdinW, p.stdoutR, nil })
	lease, err := m.BeginSpawn(t.Context(), SpawnOptions{Cwd: t.TempDir(), SpawnID: "early"})
	if err != nil {
		t.Fatal(err)
	}
	lease.Instance().OnExit("exit")
	if err := m.FinishSpawn(lease, nil); !errors.Is(err, ErrNotAlive) || len(m.List()) != 0 {
		t.Fatalf("dead instance published: %v", err)
	}
}

func TestSpawnIdentityAcrossBootstrapAndReset(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	opts := SpawnOptions{Cwd: "/w", SessionPath: "/saved", SpawnID: "resume"}
	lease, err := m.BeginSpawn(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Instance().Kill()
	conflict := func(other SpawnOptions) {
		t.Helper()
		if _, err := m.Spawn(other); !errors.Is(err, ErrSpawnIDConflict) {
			t.Fatalf("unexpected reuse: %v", err)
		}
	}
	other := SpawnOptions{Agent: "psi", Cwd: opts.Cwd, SessionPath: opts.SessionPath}
	conflict(other)
	if err := m.FinishSpawn(lease, nil); err != nil {
		t.Fatal(err)
	}
	conflict(other)
	other.SpawnID = opts.SpawnID
	conflict(other)
	m.UpdateSessionPath(lease.Instance(), "/reset")
	conflict(opts)
	fresh := SpawnOptions{Cwd: opts.Cwd, SpawnID: "fresh"}
	inst, err := m.Spawn(fresh)
	if err != nil {
		t.Fatal(err)
	}
	defer inst.Kill()
	m.UpdateSessionPath(inst, "/promoted")
	if got, err := m.Spawn(fresh); err != nil || got != inst {
		t.Fatalf("fresh retry: %p %v", got, err)
	}
}

func TestManagerSpawnEmptyPathAlwaysCreatesChild(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	first, err := m.Spawn(SpawnOptions{Cwd: "/w/new"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := m.Spawn(SpawnOptions{Cwd: "/w/new"})
	if err != nil {
		t.Fatal(err)
	}
	if first == second || calls.Load() != 2 {
		t.Fatalf("empty session paths were reused: first=%p second=%p calls=%d", first, second, calls.Load())
	}
}

func TestManagerSpawnBootstrapFailureKillsAndRemovesReservation(t *testing.T) {
	cmd := &trackingCmd{}
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		stdoutR, stdoutW := io.Pipe()
		_ = stdoutW
		return cmd, failingStdin{}, stdoutR, nil
	})
	lease, err := m.BeginSpawn(context.Background(), SpawnOptions{
		Cwd:         "/w/fail",
		SessionPath: "/sessions/fail.jsonl",
	})
	if err != nil {
		t.Fatal(err)
	}
	bootstrapErr := errors.New("bootstrap failed")
	if err := m.FinishSpawn(lease, bootstrapErr); err != bootstrapErr {
		t.Fatalf("want bootstrap error, got %v", err)
	}
	if !cmd.killed {
		t.Fatal("bootstrap failure did not kill child")
	}
	if got := len(m.List()); got != 0 {
		t.Fatalf("failed bootstrap left %d instances", got)
	}
	if _, err := m.BeginSpawn(context.Background(), SpawnOptions{
		Cwd:         "/w/fail",
		SessionPath: "/sessions/fail.jsonl",
	}); err != nil {
		t.Fatalf("failed reservation was not released: %v", err)
	}
}

func TestManagerSpawnRequiresCwd(t *testing.T) {
	if _, err := NewManager().Spawn(SpawnOptions{}); err != ErrEmptyCwd {
		t.Fatalf("want ErrEmptyCwd got %v", err)
	}
}

func TestManagerLookupUnknown(t *testing.T) {
	if _, err := NewManager().Lookup("nope"); err == nil {
		t.Fatal("expected error")
	}
}

func TestManagerListCreationOrdered(t *testing.T) {
	m := NewManager()
	for _, dir := range []string{"/w/a", "/w/b"} {
		fp := newFakeProc()
		m.spawnFn = func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
			return fp, fp.stdinW, fp.stdoutR, nil
		}
		if _, err := m.Spawn(SpawnOptions{Cwd: dir}); err != nil {
			t.Fatal(err)
		}
	}
	got := m.List()
	if len(got) != 2 || got[0].CreatedAt.After(got[1].CreatedAt) {
		t.Fatalf("want creation order, got %+v", got)
	}
}

func TestBeginSpawnWaitsForCreatorBeforeReusingSessionPath(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	const path = "/sessions/pending.jsonl"
	creator, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/pending", SessionPath: path})
	if err != nil || !creator.Created() {
		t.Fatalf("creator lease = %#v err=%v", creator, err)
	}
	defer creator.Instance().Kill()
	waiterDone := make(chan struct {
		lease *SpawnLease
		err   error
	}, 1)
	go func() {
		lease, waitErr := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/pending", SessionPath: path})
		waiterDone <- struct {
			lease *SpawnLease
			err   error
		}{lease, waitErr}
	}()
	select {
	case result := <-waiterDone:
		t.Fatalf("reservation was returned before bootstrap finished: %#v", result)
	case <-time.After(30 * time.Millisecond):
	}
	if calls.Load() != 1 {
		t.Fatalf("same-path waiter spawned another child: %d", calls.Load())
	}
	if err := m.FinishSpawn(creator, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-waiterDone:
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.lease == nil || result.lease.Created() || result.lease.Instance() != creator.Instance() {
			t.Fatalf("waiter did not receive reused published instance: %#v", result.lease)
		}
	case <-time.After(time.Second):
		t.Fatal("same-path waiter did not receive creator outcome")
	}
}

func TestBeginSpawnWaiterReceivesCreatorFailureWithoutSecondChild(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	const path = "/sessions/failure.jsonl"
	creator, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/failure", SessionPath: path})
	if err != nil {
		t.Fatal(err)
	}
	waiterDone := make(chan error, 1)
	go func() {
		_, waitErr := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/failure", SessionPath: path})
		waiterDone <- waitErr
	}()
	// Let the waiter enter the reservation before publishing the failure;
	// otherwise a scheduler could start it after the reservation is removed.
	time.Sleep(30 * time.Millisecond)
	bootstrapErr := errors.New("bootstrap unavailable")
	if err := m.FinishSpawn(creator, bootstrapErr); err != bootstrapErr {
		t.Fatalf("FinishSpawn error = %v, want %v", err, bootstrapErr)
	}
	select {
	case waitErr := <-waiterDone:
		if waitErr != bootstrapErr {
			t.Fatalf("waiter error = %v, want creator error %v", waitErr, bootstrapErr)
		}
	case <-time.After(time.Second):
		t.Fatal("failure waiter did not receive creator outcome")
	}
	if calls.Load() != 1 || len(m.List()) != 0 {
		t.Fatalf("failure spawned/published extra child: calls=%d list=%d", calls.Load(), len(m.List()))
	}
}

func TestManagerSessionPathUpdateChangesDedupOwnership(t *testing.T) {
	var calls atomic.Int32
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		calls.Add(1)
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	first, err := m.Spawn(SpawnOptions{Cwd: "/w/path", SessionPath: "/sessions/old.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	defer first.Kill()
	m.UpdateSessionPath(first, "/sessions/new.jsonl")
	oldLease, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/path", SessionPath: "/sessions/old.jsonl"})
	if err != nil || !oldLease.Created() {
		t.Fatalf("old path unexpectedly reused after update: lease=%#v err=%v", oldLease, err)
	}
	defer oldLease.Instance().Kill()
	if err := m.FinishSpawn(oldLease, nil); err != nil {
		t.Fatal(err)
	}
	newLease, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/path", SessionPath: "/sessions/new.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	if newLease.Created() || newLease.Instance() != first {
		t.Fatalf("new path did not reuse synchronized owner: created=%v instance=%p first=%p", newLease.Created(), newLease.Instance(), first)
	}
	if calls.Load() != 2 {
		t.Fatalf("unexpected child count after path ownership update: %d", calls.Load())
	}
}

func TestManagerDetachGraceCancelsAndExpires(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	m.detachGrace = 20 * time.Millisecond
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/grace"})
	if err != nil {
		t.Fatal(err)
	}
	first := m.Subscribe(inst)
	if first == nil {
		t.Fatal("first subscription was not created")
	}
	first.CloseThis()
	second := m.Subscribe(inst)
	if second == nil {
		t.Fatal("reconnection was not created")
	}
	time.Sleep(40 * time.Millisecond)
	if _, err := m.Lookup(inst.ID); err != nil {
		t.Fatalf("reconnection did not cancel detach timer: %v", err)
	}
	second.CloseThis()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, err := m.Lookup(inst.ID); err != nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("detach grace did not evict the instance")
}

func TestManagerRetiresDisconnectedChild(t *testing.T) {
	for name, readErr := range map[string]error{"eof": nil, "broken stream": io.ErrUnexpectedEOF} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				stdout, writer := io.Pipe()
				cmd := &trackingCmd{}
				m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
					return cmd, nil, stdout, nil
				})
				inst, err := m.Spawn(SpawnOptions{Cwd: "/w/exit"})
				if err != nil {
					t.Fatal(err)
				}
				_ = writer.CloseWithError(readErr)
				synctest.Wait()
				if readErr != nil && !cmd.killed {
					t.Error("unreadable child left alive holding its session")
				}
				if _, err := m.Lookup(inst.ID); err == nil || inst.IsAlive() || len(m.detachTimers) != 0 || len(m.detachGenerations) != 0 {
					t.Fatalf("manager retained disconnected child after %v", readErr)
				}
			})
		})
	}
}

func TestManagerPublishesAfterCreatorSubscriptionClosesAndArmsGrace(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	m.detachGrace = 20 * time.Millisecond
	lease, err := m.BeginSpawn(context.Background(), SpawnOptions{Cwd: "/w/creator-close"})
	if err != nil {
		t.Fatal(err)
	}
	sub := m.Subscribe(lease.Instance())
	if sub == nil {
		t.Fatal("creator subscription was not created")
	}
	sub.CloseThis()
	if err := m.FinishSpawn(lease, nil); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, err := m.Lookup(lease.Instance().ID); err != nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("published creator child did not enter detach grace")
}

func TestManagerKillEvictsPendingDetachTimer(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	m.detachGrace = 200 * time.Millisecond
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/kill-detach"})
	if err != nil {
		t.Fatal(err)
	}
	sub := m.Subscribe(inst)
	if sub == nil {
		t.Fatal("subscription was not created")
	}
	sub.CloseThis()
	if err := m.Kill(inst.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Lookup(inst.ID); err == nil {
		t.Fatal("killed instance remained discoverable")
	}
	time.Sleep(250 * time.Millisecond)
	if _, err := m.Lookup(inst.ID); err == nil {
		t.Fatal("stopped detach timer later revived or retained killed instance")
	}
}

func TestManagerStaleDetachExpiryAfterReplacementIsHarmless(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	m.detachGrace = 100 * time.Millisecond
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/stale-detach"})
	if err != nil {
		t.Fatal(err)
	}
	first := m.Subscribe(inst)
	if first == nil {
		t.Fatal("first subscription was not created")
	}
	first.CloseThis()
	m.subMu.Lock()
	oldGeneration := m.detachGenerations[inst]
	m.subMu.Unlock()
	second := m.Subscribe(inst)
	if second == nil {
		t.Fatal("replacement subscription was not created")
	}
	second.CloseThis()
	m.expireDetach(inst, oldGeneration)
	if _, err := m.Lookup(inst.ID); err != nil {
		t.Fatalf("stale detach expiry evicted current instance: %v", err)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, err := m.Lookup(inst.ID); err != nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("current replacement detach timer did not eventually evict instance")
}

func TestManagerDetachOverflowArmsGrace(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	m.detachGrace = 20 * time.Millisecond
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/overflow"})
	if err != nil {
		t.Fatal(err)
	}
	sub := m.Subscribe(inst)
	if sub == nil {
		t.Fatal("subscription was not created")
	}
	for i := 0; i < 257; i++ {
		inst.Emit(EvtStateChanged, nil, nil)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, err := m.Lookup(inst.ID); err != nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("overflow did not start detach grace")
}

func TestStateTransactionOverflowDetachCallback(t *testing.T) {
	m := NewManagerWithSpawner(func(SpawnOptions) (Cmd, WriteCloser, ReadCloser, error) {
		fp := newFakeProc()
		return fp, fp.stdinW, fp.stdoutR, nil
	})
	inst, err := m.Spawn(SpawnOptions{Cwd: "/w/overflow"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(inst.Kill)
	sub := m.Subscribe(inst)
	if sub == nil {
		t.Fatal("control subscription was not created")
	}
	if got := m.SubscriptionCount(inst); got != 1 {
		t.Fatalf("subscription count = %d, want 1", got)
	}

	// Overflow the 256-slot channel through the real publication path: the
	// set drops the subscriber and runs the manager's detach callback
	// synchronously inside Broadcast's return path.
	published := make(chan struct{})
	go func() {
		defer close(published)
		for range 400 {
			inst.updateState(func(state *State) bool {
				state.QueueDepth++
				return true
			})
		}
	}()
	select {
	case <-published:
	case <-time.After(5 * time.Second):
		t.Fatal("state publication blocked on the subscriber callback")
	}

	deadline := time.Now().Add(5 * time.Second)
	for m.SubscriptionCount(inst) != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("overflow did not detach the subscriber: count=%d", m.SubscriptionCount(inst))
		}
		time.Sleep(5 * time.Millisecond)
	}
	for {
		m.subMu.Lock()
		_, armed := m.detachTimers[inst]
		m.subMu.Unlock()
		if armed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the detach callback did not arm the manager timer")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if state := inst.StateCopy(); state.QueueDepth != 400 {
		t.Fatalf("state publications were lost: %+v", state)
	}
}
