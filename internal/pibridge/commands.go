package pibridge

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

// CommandRef is one host command the session knows. Name is the
// invocation form without the leading slash; Description is the host's
// own short text. Both are display fields bounded by the composer
// limits, not by Pi.
type CommandRef struct {
	Name        string
	Description string
}

// CommandsResult is one fulfilled on-demand command-catalog read.
// Truncated means the list hit the entry cap and is partial;
// Unavailable means the answer cannot be represented on the wire.
// ProcessID and Generation identify the peer that answered.
type CommandsResult struct {
	Commands    []CommandRef
	Truncated   bool
	Unavailable bool
	ProcessID   string
	Generation  uint64
}

// isAddressableCommandName reports whether one command name is a
// usable composer suggestion: nonempty, no whitespace, no control
// characters, no path separators. The user types "/" + name verbatim.
func isAddressableCommandName(name string) bool {
	if name == "" || strings.IndexFunc(name, unicode.IsSpace) >= 0 {
		return false
	}
	if strings.ContainsAny(name, "/\\") {
		return false
	}
	return strings.IndexFunc(name, func(r rune) bool {
		return r < 0x20 || r == 0x7f
	}) < 0
}

// IsCommandName reports whether one command name can be carried on the
// wire and suggested in the composer.
func IsCommandName(name string) bool {
	return len(name) <= maxCommandNameBytes && isAddressableCommandName(name)
}

// representableCommand reports whether one command entry fits the
// wire bounds. The bounds are UTF-8 byte limits, and Go string length
// is the UTF-8 byte count. An overlong or unsafe description only
// omits the description; the name must be fully representable.
func representableCommand(name, description string) (CommandRef, bool) {
	if !IsCommandName(name) {
		return CommandRef{}, false
	}
	desc := description
	if len(desc) > maxCommandDescriptionBytes ||
		strings.IndexFunc(desc, func(r rune) bool {
			return r < 0x20 || r == 0x7f
		}) >= 0 {
		desc = ""
	}
	return CommandRef{Name: name, Description: desc}, true
}

// RequestCommands asks the live peer for the session's host command
// catalog and waits for the correlated response. Failure semantics
// mirror RequestSkills: fail fast without a live peer, a negotiated
// commands capability, pending room, or queue admission; fail on
// context expiry or peer loss while waiting; reject a replaced peer's
// answer.
func (s *Server) RequestCommands(ctx context.Context, processID string) (CommandsResult, error) {
	if err := ctx.Err(); err != nil {
		return CommandsResult{}, err
	}
	l, ok := s.reg.lookupByProcess(processID)
	if !ok {
		return CommandsResult{}, fmt.Errorf("pibridge: unknown process")
	}
	id := "c" + strconv.FormatUint(s.commandsSeq.Add(1), 10)
	l.mu.Lock()
	p := l.peer
	if p == nil || l.state == leaseRevoked {
		l.mu.Unlock()
		return CommandsResult{}, fmt.Errorf("pibridge: no live peer")
	}
	if !slices.Contains(l.caps, CapabilityCommands) {
		l.mu.Unlock()
		return CommandsResult{}, fmt.Errorf("pibridge: commands capability not negotiated")
	}
	p.skillsMu.Lock()
	if len(p.commandsPending) >= maxCommandsPending {
		p.skillsMu.Unlock()
		l.mu.Unlock()
		return CommandsResult{}, fmt.Errorf("pibridge: too many pending commands requests")
	}
	ch := make(chan CommandsResult, 1)
	p.commandsPending[id] = ch
	p.skillsMu.Unlock()
	pane, proc, gen := l.paneID, l.processID, p.generation
	l.mu.Unlock()

	req := &pibridgepb.PhiToPi{
		PaneId:            pane,
		ProcessId:         proc,
		RuntimeGeneration: gen,
		Payload: &pibridgepb.PhiToPi_CommandsRequest{
			CommandsRequest: &pibridgepb.CommandsRequest{RequestId: id},
		},
	}
	if !p.sendNonfatal(req) {
		p.skillsMu.Lock()
		delete(p.commandsPending, id)
		p.skillsMu.Unlock()
		return CommandsResult{}, fmt.Errorf("pibridge: commands request not admitted")
	}
	select {
	case res := <-ch:
		if err := ctx.Err(); err != nil {
			return CommandsResult{}, err
		}
		// Fence delayed answers: a replacement between send and
		// delivery must not fulfill this caller.
		l.mu.Lock()
		current := l.peer == p && p.generation == l.maxGen && l.state != leaseRevoked
		l.mu.Unlock()
		if !current {
			return CommandsResult{}, fmt.Errorf("pibridge: commands peer replaced")
		}
		return res, nil
	case <-ctx.Done():
		p.skillsMu.Lock()
		delete(p.commandsPending, id)
		p.skillsMu.Unlock()
		return CommandsResult{}, fmt.Errorf("pibridge: commands request: %w", ctx.Err())
	case <-p.done:
		p.skillsMu.Lock()
		delete(p.commandsPending, id)
		p.skillsMu.Unlock()
		if err := p.closeErr(); err != nil {
			return CommandsResult{}, err
		}
		return CommandsResult{}, fmt.Errorf("pibridge: commands peer gone")
	}
}

// deliverCommands routes one CommandsResponse to its waiter. Responses
// are replies to our requests, not authoritative state, so anything
// unexpected is dropped, never a protocol error. A name that breaks
// the wire bounds makes the whole catalog unavailable: a partial list
// must never look like the session's complete command set. Overlong or
// unsafe descriptions only drop their description field.
func (s *Server) deliverCommands(l *lease, p *peer, res *pibridgepb.CommandsResponse) {
	if res.GetRequestId() == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.peer != p || l.state == leaseRevoked || p.generation != l.maxGen {
		return
	}
	p.skillsMu.Lock()
	ch, ok := p.commandsPending[res.GetRequestId()]
	if ok {
		delete(p.commandsPending, res.GetRequestId())
	}
	p.skillsMu.Unlock()
	if !ok {
		return
	}
	result := CommandsResult{
		Truncated: res.GetTruncated(), Unavailable: res.GetUnavailable(),
		ProcessID: l.processID, Generation: p.generation,
	}
	if !result.Unavailable {
		entries := res.GetCommands()
		if len(entries) > maxCommandEntries {
			entries = entries[:maxCommandEntries]
			result.Truncated = true
		}
		commands := make([]CommandRef, 0, len(entries))
		for _, c := range entries {
			command, ok := representableCommand(c.GetName(), c.GetDescription())
			if !ok {
				result.Unavailable = true
				result.Commands = nil
				break
			}
			commands = append(commands, command)
		}
		if !result.Unavailable {
			result.Commands = commands
		}
	}
	select {
	case ch <- result:
	default:
	}
}
