package phic

import (
	"context"
	"errors"
	"fmt"
)

type lineTerminal interface {
	ReadContext(context.Context, []byte) (int, error)
	Write([]byte) (int, error)
}

func (c *client) menuClaims() map[[2]int]bool {
	if c.keys.claimed == nil {
		c.keys.claimed = make(map[[2]int]bool)
	}
	return c.keys.claimed
}

// Help/error views use the selection key decoder and consumed-key ownership.
func (c *client) acknowledgeView(ctx context.Context) (string, error) {
	if err := writeAll(c.tty, []byte("\x1b[?2004h")); err != nil {
		return "", err
	}
	defer func() { _ = writeAll(c.tty, []byte("\x1b[?2004l")) }()
	reader := menuReader{claimed: c.menuClaims()}
	for {
		key, err := reader.read(ctx, c.tty, len(c.servers))
		if err != nil {
			return "", err
		}
		switch key {
		case "enter":
			return "", nil
		case "back", "q":
			return "", errDetach
		}
	}
}

func (c *client) choose(ctx context.Context, title string, items []string) (int, error) {
	return c.chooseStyled(ctx, title, items, nil)
}

func (c *client) chooseStyled(ctx context.Context, title string, items []string, paint func(int, string, bool) string) (int, error) {
	return c.chooseView(ctx, title, items, paint, menuOptions{})
}
func (c *client) chooseView(ctx context.Context, title string, items []string, paint func(int, string, bool) string, options menuOptions) (int, error) {
	if c.tty == nil {
		return 0, fmt.Errorf("phic: selection requires a terminal")
	}
	if err := c.tty.EnterRaw(); err != nil {
		return 0, err
	}
	// Own paste reporting while the client owns this view. The relay's
	// preparation/replay restores backend modes after this scope ends.
	if err := writeAll(c.tty, []byte("\x1b[?2004h")); err != nil {
		return 0, err
	}
	defer func() { _ = writeAll(c.tty, []byte("\x1b[?2004l")) }()
	return c.selectionViewWith(ctx, c.tty, c.tty.Size, title, items, paint, options)
}

func (c *client) chooseSpawn(ctx context.Context, dir, coder string) (SelectResult, error) {
	registry, err := c.api.ListCoders(ctx)
	if err != nil {
		return SelectResult{}, err
	}
	for _, d := range registry {
		if d.ID == coder {
			req := &SpawnRequest{Coder: coder, Dir: dir}
			applyPiAgentSpawn(req, c.cfg.Psi)
			return SelectResult{NewSpawn: req}, nil
		}
	}
	return SelectResult{}, fmt.Errorf("phic: backend %s is not advertised by Phi", QuotedID(coder))
}

func (c *client) chooseStartup(ctx context.Context, dir string, panes []TerminalView) (SelectResult, error) {
	registry, err := c.api.ListCoders(ctx)
	if err != nil {
		return SelectResult{}, err
	}
	var choices []SelectResult
	var labels []string
	for _, p := range panes {
		if !MatchDir(p.Dir, dir) || (c.cfg.Coder != "" && p.Coder != c.cfg.Coder) {
			continue
		}
		copy := p
		choices = append(choices, SelectResult{PaneID: p.ID, Existing: &copy})
		name := p.Coder
		for _, d := range registry {
			if d.ID == p.Coder {
				name = d.Name
				break
			}
		}
		if displayCoder(p) != p.Coder {
			name = "Psi"
		}
		labels = append(labels, fmt.Sprintf("● %s · %s", menuLabel(name), menuLabel(p.Title)))
	}
	for _, d := range registry {
		if c.cfg.Coder != "" && d.ID != c.cfg.Coder {
			continue
		}
		choices = append(choices, SelectResult{NewSpawn: &SpawnRequest{Coder: d.ID, Dir: dir}})
		action := "New Session"
		if d.Capabilities.List {
			action = "Sessions / New Session"
		}
		labels = append(labels, fmt.Sprintf("+ %s · %s", menuLabel(d.Name), action))
	}
	if len(choices) == 0 {
		return SelectResult{}, fmt.Errorf("phic: no selectable backend or pane")
	}
	i, err := c.chooseView(ctx, "Sessions", labels, nil, menuOptions{actions: []string{"m", "right"}})
	var action menuAction
	if err != nil && !errors.As(err, &action) {
		return SelectResult{}, err
	}
	if i < 0 || i >= len(choices) {
		return SelectResult{}, errDetach
	}
	choice := choices[i]
	if errors.As(err, &action) {
		if choice.NewSpawn != nil && choice.NewSpawn.Coder == "opencode" {
			variant, e := c.choose(ctx, "OpenCode", []string{"Open", "Open Mini"})
			if e != nil {
				return SelectResult{}, e
			}
			if variant == 1 {
				choice.NewSpawn.OpenCodeMini = true
				return choice, nil
			}
		}
	}
	if choice.NewSpawn != nil && choice.NewSpawn.Coder == "pi" {
		if c.cfg.Psi {
			applyPiAgentSpawn(choice.NewSpawn, true)
		} else if errors.As(err, &action) {
			variant, e := c.choose(ctx, "Pi agent", []string{"Open with Pi", "Open with Psi"})
			if e != nil {
				return SelectResult{}, e
			}
			applyPiAgentSpawn(choice.NewSpawn, variant == 1)
		}
	}
	if choice.NewSpawn == nil {
		return choice, nil
	}
	var descriptor CoderDescriptor
	for _, d := range registry {
		if d.ID == choice.NewSpawn.Coder {
			descriptor = d
			break
		}
	}
	if !descriptor.Capabilities.List {
		return choice, nil
	}
	saved, err := c.api.ListSessions(ctx, descriptor.ID, dir)
	if err != nil {
		return SelectResult{}, err
	}
	labels = []string{"+ New Session"}
	for _, s := range saved {
		labels = append(labels, fmt.Sprintf("↩ %s  ·  %s", menuLabel(s.Title), s.TimeUpdated.Format("2006-01-02")))
	}
	i, err = c.chooseView(ctx, descriptor.Name+" sessions", labels, nil, menuOptions{actions: []string{"m", "right"}})
	if err != nil && !errors.As(err, &action) {
		return SelectResult{}, err
	}
	if errors.As(err, &action) && descriptor.ID == "opencode" {
		variant, e := c.choose(ctx, "OpenCode", []string{"Open", "Open Mini"})
		if e != nil {
			return SelectResult{}, e
		}
		choice.NewSpawn.OpenCodeMini = variant == 1
	}
	if descriptor.ID == "pi" {
		if c.cfg.Psi {
			applyPiAgentSpawn(choice.NewSpawn, true)
		} else if errors.As(err, &action) {
			variant, e := c.choose(ctx, "Pi agent", []string{"Open with Pi", "Open with Psi"})
			if e != nil {
				return SelectResult{}, e
			}
			applyPiAgentSpawn(choice.NewSpawn, variant == 1)
		}
	}
	if i > 0 {
		selected := saved[i-1]
		choice.NewSpawn.SessionID = selected.ID
		choice.NewSpawn.Title = selected.Title
		if selected.SessionPath != "" {
			choice.NewSpawn.SessionID = selected.SessionPath
		}
	}
	return choice, nil
}
