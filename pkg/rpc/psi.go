package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"
)

var (
	ErrPsiRefused = errors.New("Psi refused the request")
	errPsiReply   = errors.New("invalid Psi response")
)

// TryControl refuses rather than parking a new prompt behind another turn.
func (i *Instance) TryControl(ctx context.Context, fn func(context.Context) (any, error)) (any, error) {
	i.initControl()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case <-i.controlGate:
		defer func() { i.controlGate <- struct{}{} }()
		return fn(ctx)
	default:
		return nil, ErrPsiRefused
	}
}

// A context cannot interrupt a pipe Write. If the child stops reading,
// retire the stream under writeMu. Never append to a partial JSON line.
func (i *Instance) writePsiLocked(ctx context.Context, b []byte, prompt bool) error {
	if len(b) >= 10<<20 || ctx.Err() != nil {
		return ErrPsiRefused
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(30 * time.Second)
	}
	timer := time.AfterFunc(time.Until(deadline), func() {
		if i.cmd != nil {
			_ = i.cmd.Kill()
		}
		if i.stdin != nil {
			_ = i.stdin.Close()
		}
	})
	err := i.writeBytesLocked(b, prompt)
	if !timer.Stop() {
		err = context.DeadlineExceeded
	}
	if err != nil {
		i.Kill()
	}
	return err
}

func (i *Instance) PsiPrompt(ctx context.Context, text string) (bool, error) {
	_, err := i.TryControl(ctx, func(ctx context.Context) (any, error) {
		if i.StateCopy().Busy {
			return nil, ErrPsiRefused
		}
		data, err := i.Request(ctx, "prompt", map[string]any{"message": text})
		if err != nil {
			return nil, err
		}
		var result struct {
			Disposition string `json:"disposition"`
		}
		if json.Unmarshal(data, &result) != nil || result.Disposition != "started" {
			return nil, errPsiReply
		}
		return nil, nil
	})
	if errors.Is(err, ErrPsiRefused) {
		return false, nil
	}
	if err != nil {
		return false, errors.New("Psi delivery uncertain; check the conversation before sending again")
	}
	return true, nil
}

// Psi compact interrupts the active worker. Check the child, not the
// published (possibly lagging) state, while holding the admission gate.
func (i *Instance) CheckPsiIdle(ctx context.Context) error {
	data, err := i.Request(ctx, "get_state", nil)
	if err != nil {
		return err
	}
	var s struct {
		IsStreaming, IsCompacting *bool
		PendingMessageCount       *int
	}
	if json.Unmarshal(data, &s) != nil || s.IsStreaming == nil || *s.IsStreaming || s.IsCompacting == nil || *s.IsCompacting || s.PendingMessageCount == nil || *s.PendingMessageCount != 0 {
		return ErrPsiRefused
	}
	return nil
}

func (i *Instance) checkPsiReply(line []byte, resp piResponse, command string) error {
	var envelope struct {
		Success *bool `json:"success"`
	}
	if resp.Command != command || json.Unmarshal(line, &envelope) != nil || envelope.Success == nil {
		return errPsiReply
	}
	if !resp.Success {
		return ErrPsiRefused
	}
	switch command {
	case "get_state":
		var data struct{ SessionFile, SessionID string }
		if json.Unmarshal(resp.Data, &data) != nil || data.SessionFile == "" || data.SessionFile != i.identity.Path || data.SessionID == "" || data.SessionID != i.identity.ID {
			return errPsiReply
		}
		if _, ok := parseGetState(resp.Data, i.StateCopy()); !ok {
			return errPsiReply
		}
	case "get_session_stats":
		if !bytes.HasPrefix(bytes.TrimSpace(resp.Data), []byte("{")) || !mergeStatsMetadata(i, resp) {
			return errPsiReply
		}
	}
	return nil
}
