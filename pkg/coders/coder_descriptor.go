package coders

import (
	"path"
	"strings"
)

// CoderDescriptor is the allowlisted browser DTO served by /api/coders.
// It contains ONLY the fields the UI needs to render a tab, name it,
// decide whether to show transcript/review/rename/model buttons, and
// format attachments — never the private execution data:
//
//   - command / args / resume_args     (process invocation)
//   - env                              (per-child env overrides; secrets)
//   - default_cwd                      (workspace structure)
//   - session_source                   (internal adapter routing key)
//
// See R2 / R5: env fields with API keys must never appear in any
// browser-visible response or log line.
type CoderDescriptor struct {
	ID string `json:"id"`
	// Order preserves Manager.List's order through the ID-keyed JSON object.
	Order               int          `json:"order"`
	Name                string       `json:"name"`
	ShortLabel          string       `json:"short_label"`
	Logo                string       `json:"logo,omitempty"`
	SidebarVisible      bool         `json:"sidebar_visible"`
	IsShell             bool         `json:"is_shell"`
	InputMode           string       `json:"input_mode"`
	Presets             []Preset     `json:"presets,omitempty"`
	Capabilities        Capabilities `json:"capabilities"`
	ModelSwitchDisabled bool         `json:"model_switch_disabled"`
	// ModelSwitch carries the declarative model-switch recipe to
	// the browser. No command, args, env, or session routing ever
	// leaves the server (R5); the recipe is an operator-authored
	// send template at the same trust level as preset values.
	ModelSwitch         []ModelSwitchStep `json:"model_switch,omitempty"`
	OpenCodeMode        string            `json:"opencode_mode,omitempty"`
	OpenCodeMiniPresets []Preset          `json:"opencode_mini_presets,omitempty"`
	PiMode              string            `json:"pi_mode,omitempty"`
	AutoEnterEligible   bool              `json:"auto_enter_eligible,omitempty"`
}

// isAgyAutoEnterEligible reports whether a coder represents Antigravity (Agy),
// covering both the built-in "agy" profile and custom backends wrapping agy.
func isAgyAutoEnterEligible(c Coder) bool {
	if c.ID == "agy" || c.SessionSource == "agy_files" {
		return true
	}
	cmd := strings.TrimSpace(c.Command)
	if cmd == "" {
		return false
	}
	// Normalise Windows backslashes so filepath/path basename works on every OS.
	base := strings.ToLower(path.Base(strings.ReplaceAll(cmd, "\\", "/")))
	for _, ext := range []string{".exe", ".cmd", ".bat", ".ps1"} {
		base = strings.TrimSuffix(base, ext)
	}
	return base == "agy"
}

// Descriptor converts a resolved Coder into its public DTO. The
// returned value shares no memory with the source Coder (Presets is
// a fresh slice).
func (c Coder) Descriptor() CoderDescriptor {
	out := CoderDescriptor{
		ID:                  c.ID,
		Name:                c.Name,
		ShortLabel:          shortLabel(c),
		Logo:                c.Logo,
		SidebarVisible:      c.SidebarVisible,
		IsShell:             c.IsShell,
		InputMode:           c.InputMode,
		Capabilities:        c.Capabilities,
		ModelSwitchDisabled: c.ModelSwitchDisabled,
		ModelSwitch:         append([]ModelSwitchStep(nil), c.ModelSwitch...),
		OpenCodeMode:        c.OpenCodeMode,
		PiMode:              c.PiMode,
		AutoEnterEligible:   isAgyAutoEnterEligible(c),
	}
	if c.Presets != nil {
		out.Presets = append([]Preset(nil), c.Presets...)
	}
	if c.ID == "opencode" && c.SessionSource == "opencode_v2" {
		out.OpenCodeMiniPresets = OpenCodeMiniPresets()
	}
	return out
}

// shortLabel returns the short label for the coder. Explicit
// ShortLabel wins; otherwise the first whitespace-delimited word of
// Name. The button shows the short label while the title attribute
// shows the full Name (R9).
func shortLabel(c Coder) string {
	if c.ShortLabel != "" {
		return c.ShortLabel
	}
	for i, r := range c.Name {
		if r == ' ' || r == '\t' {
			return c.Name[:i]
		}
	}
	return c.Name
}

// DescriptorsFor returns the public DTOs keyed by ID, with their input
// order encoded explicitly (JSON object keys are sorted by encoding/json).
func DescriptorsFor(cs []Coder) map[string]CoderDescriptor {
	out := make(map[string]CoderDescriptor, len(cs))
	for i, c := range cs {
		d := c.Descriptor()
		d.Order = i
		out[c.ID] = d
	}
	return out
}
