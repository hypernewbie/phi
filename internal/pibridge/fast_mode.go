package pibridge

import (
	"context"
	"fmt"
	"slices"
	"strconv"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	pibridgepb "github.com/hypernewbie/phi/internal/pibridge/pb"
)

// ServiceTierFast is the session-local OpenAI Fast mode tier value.
const ServiceTierFast = "fast"

// FastModeState is a validated copy of one snapshot's Fast mode state.
// A nil *FastModeState means the snapshot carried neither a tier nor an
// applicability signal (capability absent or not reported).
type FastModeState struct {
	ServiceTier string
	Applies     *bool
}

// copyFastMode copies Fast mode fields out of a snapshot. Nil stays nil
// when the snapshot carried no Fast mode state.
func copyFastMode(snap *pibridgepb.StateSnapshot) *FastModeState {
	if snap == nil {
		return nil
	}
	tier := snap.GetServiceTier()
	if tier == "" && snap.ServiceTierApplies == nil {
		return nil
	}
	out := &FastModeState{ServiceTier: tier}
	if snap.ServiceTierApplies != nil {
		v := *snap.ServiceTierApplies
		out.Applies = &v
	}
	return out
}

// SetFastModeResult is one correlated Fast mode setter acknowledgement.
type SetFastModeResult struct {
	OK      bool
	Enabled bool
	Applies bool
}

// RequestSetFastMode toggles session-local OpenAI Fast mode only on the peer
// whose process and generation the caller observed. Unlike session mutations,
// Fast mode requires no state revision or model identity check: it takes
// effect on the next provider request, including while a run streams.
func (s *Server) RequestSetFastMode(ctx context.Context, processID string, generation uint64, on bool) (SetFastModeResult, error) {
	if err := ctx.Err(); err != nil {
		return SetFastModeResult{}, err
	}
	if processID == "" || generation == 0 || len(processID) > maxThinkingField {
		return SetFastModeResult{}, fmt.Errorf("pibridge: invalid fast-mode request")
	}
	l, ok := s.reg.lookupByProcess(processID)
	if !ok {
		return SetFastModeResult{}, fmt.Errorf("pibridge: unknown process")
	}
	id := "f" + strconv.FormatUint(s.setFastModeSeq.Add(1), 10)
	l.mu.Lock()
	p := l.peer
	if p == nil || l.state == leaseRevoked {
		l.mu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: no live peer")
	}
	if l.processID != processID || p.generation != generation || l.maxGen != generation {
		l.mu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode peer identity changed")
	}
	if !slices.Contains(l.caps, CapabilityFastMode) {
		l.mu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode capability not negotiated")
	}
	p.modelsMu.Lock()
	if len(p.setFastModePending) >= maxFastModePending {
		p.modelsMu.Unlock()
		l.mu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: too many pending fast-mode requests")
	}
	ch := make(chan SetFastModeResult, 1)
	p.setFastModePending[id] = ch
	p.modelsMu.Unlock()
	pane, proc, gen := l.paneID, l.processID, p.generation
	l.mu.Unlock()

	req := &pibridgepb.PhiToPi{
		PaneId: pane, ProcessId: proc, RuntimeGeneration: gen,
		Payload: &pibridgepb.PhiToPi_SetFastModeRequest{
			SetFastModeRequest: &pibridgepb.SetFastModeRequest{RequestId: id, On: on},
		},
	}
	if !p.sendNonfatal(req) {
		p.modelsMu.Lock()
		delete(p.setFastModePending, id)
		p.modelsMu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode request not admitted")
	}
	select {
	case res := <-ch:
		if err := ctx.Err(); err != nil {
			return SetFastModeResult{}, err
		}
		l.mu.Lock()
		current := l.peer == p && p.generation == l.maxGen && l.state != leaseRevoked
		l.mu.Unlock()
		if !current {
			return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode peer replaced")
		}
		return res, nil
	case <-ctx.Done():
		p.modelsMu.Lock()
		delete(p.setFastModePending, id)
		p.modelsMu.Unlock()
		return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode request: %w", ctx.Err())
	case <-p.done:
		p.modelsMu.Lock()
		delete(p.setFastModePending, id)
		p.modelsMu.Unlock()
		if err := p.closeErr(); err != nil {
			return SetFastModeResult{}, err
		}
		return SetFastModeResult{}, fmt.Errorf("pibridge: fast-mode peer gone")
	}
}

func (s *Server) deliverSetFastMode(l *lease, p *peer, ack *pibridgepb.SetFastModeAck) {
	if ack.GetRequestId() == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.peer != p || l.state == leaseRevoked || p.generation != l.maxGen {
		return
	}
	p.modelsMu.Lock()
	ch, ok := p.setFastModePending[ack.GetRequestId()]
	if ok {
		delete(p.setFastModePending, ack.GetRequestId())
	}
	p.modelsMu.Unlock()
	if !ok {
		return
	}
	select {
	case ch <- SetFastModeResult{
		OK:      ack.GetOk(),
		Enabled: ack.GetEnabled(),
		Applies: ack.GetApplies(),
	}:
	default:
	}
}

func (s *Server) deliverFastModeDowngraded(l *lease, p *peer, ev *pibridgepb.FastModeDowngraded) error {
	seq := ev.GetSequence()
	if seq == 0 {
		return status.Error(codes.InvalidArgument, "fast-mode downgrade sequence required")
	}
	l.mu.Lock()
	if l.peer != p || l.state == leaseRevoked || p.generation != l.maxGen {
		l.mu.Unlock()
		return nil
	}
	if !slices.Contains(l.caps, CapabilityFastMode) || seq <= l.fastDowngradeSeq {
		l.mu.Unlock()
		return nil
	}
	l.fastDowngradeSeq = seq
	pane, proc, gen, runID := l.paneID, l.processID, p.generation, ev.GetRunId()
	l.mu.Unlock()
	if s.onFastModeDowngraded != nil {
		s.onFastModeDowngraded(pane, proc, gen, seq, runID)
	}
	return nil
}
