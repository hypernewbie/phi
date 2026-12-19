//go:build !windows

package pty

import (
	"fmt"
	"time"

	gopty "github.com/aymanbagabas/go-pty"
	"golang.org/x/sys/unix"
)

// An equal-size resize is Phi's explicit redraw request on reattach/wake:
// every client sends one after each attach so the foreground application
// repaints a screen that a bounded replay could not hold in full.
// TIOCSWINSZ only signals when the size changes, and a diff-rendering TUI
// (psi, Ink, ratatui) writes nothing for a frame that did not change, so a
// same-size SIGWINCH alone never repaints. The request is honoured with a
// one-row nudge the application must repaint for, undone as soon as it
// answers with output.
const (
	// refreshNudgePoll is how often a nudged PTY is checked for the
	// application's answer.
	refreshNudgePoll = 5 * time.Millisecond
	// refreshNudgeMinDwell is the shortest time the nudged grid is kept
	// before output counts as the answer: bytes buffered before the nudge
	// are not a repaint, and an application reads the nudged size in its
	// SIGWINCH handler, within a scheduler turn of the ioctl.
	refreshNudgeMinDwell = 20 * time.Millisecond
	// refreshNudgeMaxDelay bounds the nudge for an application that never
	// repaints on resize; its grid must not stay nudged.
	refreshNudgeMaxDelay = 250 * time.Millisecond
)

// resizeAndRefresh applies one resize. An equal-size request is a redraw
// request: it nudges, unless the caller dispatches the repaint itself
// (repaintDispatched, the Pi bridge), in which case only the foreground
// job is signalled. The caller holds resizeMu.
func (p *Pty) resizeAndRefresh(cols, rows uint16, repaintDispatched bool) error {
	same, group := p.sameSizeForeground(cols, rows)
	if !same {
		return p.pt.Resize(int(cols), int(rows))
	}
	if repaintDispatched || (rows <= 1 && cols <= 1) {
		return p.resizeSignalling(cols, rows, group)
	}
	return p.nudgeForeground(cols, rows)
}

// sameSizeForeground reports whether the PTY already has this grid and,
// when it does, the foreground process group a redraw request must reach.
func (p *Pty) sameSizeForeground(cols, rows uint16) (same bool, group int) {
	if pt, ok := p.pt.(gopty.UnixPty); ok {
		_ = pt.Control(func(fd uintptr) {
			size, err := unix.IoctlGetWinsize(int(fd), unix.TIOCGWINSZ)
			same = err == nil && size.Col == cols && size.Row == rows
			if same {
				group, _ = unix.IoctlGetInt(int(fd), unix.TIOCGPGRP)
			}
		})
	}
	return same, group
}

// resizeSignalling is the redraw request for a caller that repaints the
// application by other means: the size is applied unchanged and the
// foreground job is signalled. Never signal group zero: that would target
// the Phi server's own process group.
func (p *Pty) resizeSignalling(cols, rows uint16, group int) error {
	if err := p.pt.Resize(int(cols), int(rows)); err != nil {
		return err
	}
	if group > 0 {
		return unix.Kill(-group, unix.SIGWINCH)
	}
	if p.cmd != nil && p.cmd.Process != nil {
		return p.cmd.Process.Signal(unix.SIGWINCH)
	}
	return fmt.Errorf("PTY refresh: foreground process unavailable")
}

// nudgeForeground repaints a diff-rendering application for a redraw
// request. The grid shrinks by one row (one column when only one row
// exists) so the kernel signals and the frame must change. The caller
// holds resizeMu, so the nudge stays ordered against the journal marker
// it is staged under and against any later resize.
func (p *Pty) nudgeForeground(cols, rows uint16) error {
	nCols, nRows := cols, rows
	if rows > 1 {
		nRows--
	} else {
		nCols--
	}
	if err := p.pt.Resize(int(nCols), int(nRows)); err != nil {
		return err
	}
	output := p.outputSeq.Load()
	go p.restoreAfterNudge(cols, rows, nCols, nRows, output, time.Now())
	return nil
}

// restoreAfterNudge returns the real grid once the application has
// answered the nudge with output: that repaint is in flight, so the grid
// can go back at once and the repaint the restoration provokes lands at
// the viewer's geometry. A silent application is waited out by
// refreshNudgeMaxDelay. The grid is restored only while it is still
// exactly the nudged one: a newer resize owns it from then on.
func (p *Pty) restoreAfterNudge(cols, rows, nCols, nRows uint16, output uint64, nudged time.Time) {
	ticker := time.NewTicker(refreshNudgePoll)
	defer ticker.Stop()
	deadline := nudged.Add(refreshNudgeMaxDelay)
	for {
		<-ticker.C
		p.resizeMu.Lock()
		stillNudged, _ := p.sameSizeForeground(nCols, nRows)
		answered := time.Since(nudged) >= refreshNudgeMinDwell &&
			p.outputSeq.Load() > output
		if stillNudged && (answered || !time.Now().Before(deadline)) {
			// A closing PTY keeps whatever grid it has.
			_ = p.pt.Resize(int(cols), int(rows))
			stillNudged = false
		}
		p.resizeMu.Unlock()
		if !stillNudged {
			return
		}
	}
}
