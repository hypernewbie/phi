//go:build !windows

package pty

import (
	"bytes"
	"context"
	"io"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// diffRenderer is a foreground application that paints like a diff-rendering
// TUI: it reports its grid only when that grid changed, so an equal-size
// SIGWINCH produces nothing and only a real geometry change repaints.
const diffRenderer = `p() { s=$(stty size); if [ "$s" != "$last" ]; then last=$s; printf 'PAINT %s\n' "$s"; fi; }; trap p WINCH; printf 'READY\n'; while :; do read x || :; done`

type ptyOutput struct {
	messages chan string
}

func readPTYLines(t *testing.T, p *Pty) ptyOutput {
	t.Helper()
	out := ptyOutput{messages: make(chan string, 32)}
	go func() {
		buf := make([]byte, 4096)
		var pending []byte
		for {
			n, err := p.Read(buf)
			pending = append(pending, buf[:n]...)
			for {
				at := bytes.IndexByte(pending, '\n')
				if at < 0 {
					break
				}
				out.messages <- string(bytes.TrimSpace(pending[:at]))
				pending = pending[at+1:]
			}
			if err != nil {
				if err != io.EOF {
					out.messages <- err.Error()
				}
				close(out.messages)
				return
			}
		}
	}()
	return out
}

// await reads the application's next line. The deadline only bounds a
// missing acknowledgement; completion is the application's explicit line.
func (o ptyOutput) await(t *testing.T, want string) {
	t.Helper()
	select {
	case got := <-o.messages:
		if got != want {
			t.Fatalf("got %q want %q", got, want)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("application never reported %q", want)
	}
}

// awaitQuiet fails when the application reports anything within the bound.
// It is the failure bound for an event that must not happen, never a
// completion signal: the positive expectations around it are.
func (o ptyOutput) awaitQuiet(t *testing.T, bound time.Duration) {
	t.Helper()
	select {
	case got := <-o.messages:
		t.Fatalf("unexpected application output %q", got)
	case <-time.After(bound):
	}
}

func gridOf(t *testing.T, p *Pty) (cols, rows uint16) {
	t.Helper()
	size, err := unix.IoctlGetWinsize(int(p.pt.Fd()), unix.TIOCGWINSZ)
	if err != nil {
		t.Fatalf("read PTY grid: %v", err)
	}
	return size.Col, size.Row
}

func startDiffRenderer(t *testing.T) *Pty {
	t.Helper()
	p, err := startWithSize(context.Background(), t.TempDir(), "/bin/sh", []string{"-c", diffRenderer}, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Kill() })
	return p
}

func TestEqualSizeResizeRepaintsDiffRendererByNudgeAndRestoresGrid(t *testing.T) {
	p := startDiffRenderer(t)
	out := readPTYLines(t, p)
	out.await(t, "READY")
	for i := 0; i < 2; i++ {
		if err := p.Resize(80, 24); err != nil {
			t.Fatal(err)
		}
		// The nudge is a real geometry change the application must paint,
		// and its paint is the answer that restores the requested grid.
		out.await(t, "PAINT 23 80")
		out.await(t, "PAINT 24 80")
		if cols, rows := gridOf(t, p); cols != 80 || rows != 24 {
			t.Fatalf("redraw request changed authoritative geometry: %dx%d", cols, rows)
		}
	}
}

func TestEqualSizeResizeNudgeRestoresForSilentApplication(t *testing.T) {
	p, err := startWithSize(context.Background(), t.TempDir(), "/bin/sh", []string{"-c", `trap '' WINCH; printf 'READY\n'; while :; do read x || :; done`}, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Kill() })
	out := readPTYLines(t, p)
	out.await(t, "READY")
	if err := p.Resize(80, 24); err != nil {
		t.Fatal(err)
	}
	// An application that ignores resizes never answers; the grid must
	// still return on its own. Completion is the observed geometry.
	deadline := time.After(10 * time.Second)
	tick := time.NewTicker(refreshNudgePoll)
	defer tick.Stop()
	for {
		if cols, rows := gridOf(t, p); cols == 80 && rows == 24 {
			return
		}
		select {
		case <-tick.C:
		case <-deadline:
			t.Fatal("nudged grid was never restored for a silent application")
		}
	}
}

func TestNewerResizeDuringNudgeOwnsTheGrid(t *testing.T) {
	p := startDiffRenderer(t)
	out := readPTYLines(t, p)
	out.await(t, "READY")
	if err := p.Resize(80, 24); err != nil {
		t.Fatal(err)
	}
	out.await(t, "PAINT 23 80")
	// A real resize lands while the nudge is still out. It owns the grid;
	// the pending restore must dissolve instead of reverting to 80x24.
	if err := p.Resize(100, 30); err != nil {
		t.Fatal(err)
	}
	out.await(t, "PAINT 30 100")
	// A redraw request at the new size behaves like any other.
	if err := p.Resize(100, 30); err != nil {
		t.Fatal(err)
	}
	out.await(t, "PAINT 29 100")
	out.await(t, "PAINT 30 100")
	out.awaitQuiet(t, refreshNudgeMaxDelay+refreshNudgePoll)
	if cols, rows := gridOf(t, p); cols != 100 || rows != 30 {
		t.Fatalf("stale restore reverted the grid: %dx%d", cols, rows)
	}
}
