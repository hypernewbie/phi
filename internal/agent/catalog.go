package agent

import (
	"errors"
	"fmt"
	"strings"
)

// Effort represents reasoning effort for models that support it.
type Effort string

const (
	EffortLow    Effort = "low"
	EffortMedium Effort = "medium"
	EffortHigh   Effort = "high"
	EffortXHigh  Effort = "xhigh"
)

// Model describes an Antigravity (agy) model in the catalog.
type Model struct {
	Slug        string `json:"slug"`
	DisplayName string `json:"display_name"`
	Vendor      string `json:"vendor,omitempty"`
	Family      string `json:"family,omitempty"`
	Effort      Effort `json:"effort,omitempty"`
	Description string `json:"description,omitempty"`
}

// ErrHaikuNotSupported indicates that Claude Haiku was requested but is not
// available in the Antigravity (agy) catalog.
var ErrHaikuNotSupported = errors.New("claude haiku is not supported by antigravity; available Claude models: claude-opus-5-5-*, claude-sonnet-5-5-*")

// ErrModelNotFound indicates that the requested model slug is not recognized.
var ErrModelNotFound = errors.New("model not recognized")

// verifiedCatalog contains the verified Antigravity (agy) models in the exact
// canonical order reported by `agy models`.
var verifiedCatalog = []Model{
	{
		Slug:        "gemini-4-neon-high",
		DisplayName: "Gemini Neon (High)",
		Vendor:      "Google",
		Family:      "gemini-4-neon",
		Effort:      EffortHigh,
		Description: "Gemini Neon with high reasoning effort (default)",
	},
	{
		Slug:        "gemini-4-neon-xhigh",
		DisplayName: "Gemini Neon (XHigh)",
		Vendor:      "Google",
		Family:      "gemini-4-neon",
		Effort:      EffortXHigh,
		Description: "Gemini Neon with extra-high reasoning effort",
	},
	{
		Slug:        "gemini-4-neon-medium",
		DisplayName: "Gemini Neon (Medium)",
		Vendor:      "Google",
		Family:      "gemini-4-neon",
		Effort:      EffortMedium,
		Description: "Gemini Neon with medium reasoning effort",
	},
	{
		Slug:        "gemini-4-neon-low",
		DisplayName: "Gemini Neon (Low)",
		Vendor:      "Google",
		Family:      "gemini-4-neon",
		Effort:      EffortLow,
		Description: "Gemini Neon with low reasoning effort",
	},
	{
		Slug:        "gemini-4-carbon-medium",
		DisplayName: "Gemini Carbon (Medium)",
		Vendor:      "Google",
		Family:      "gemini-4-carbon",
		Effort:      EffortMedium,
		Description: "Gemini Carbon with medium reasoning effort (default)",
	},
	{
		Slug:        "gemini-4-carbon-high",
		DisplayName: "Gemini Carbon (High)",
		Vendor:      "Google",
		Family:      "gemini-4-carbon",
		Effort:      EffortHigh,
		Description: "Gemini Carbon with high reasoning effort",
	},
	{
		Slug:        "gemini-4-carbon-low",
		DisplayName: "Gemini Carbon (Low)",
		Vendor:      "Google",
		Family:      "gemini-4-carbon",
		Effort:      EffortLow,
		Description: "Gemini Carbon with low reasoning effort",
	},
	{
		Slug:        "gemini-helium-high",
		DisplayName: "Gemini Helium (High)",
		Vendor:      "Google",
		Family:      "gemini-helium",
		Effort:      EffortHigh,
		Description: "Gemini Helium with high reasoning effort (default)",
	},
	{
		Slug:        "gemini-helium-xhigh",
		DisplayName: "Gemini Helium (XHigh)",
		Vendor:      "Google",
		Family:      "gemini-helium",
		Effort:      EffortXHigh,
		Description: "Gemini Helium with extra-high reasoning effort",
	},
	{
		Slug:        "gemini-helium-medium",
		DisplayName: "Gemini Helium (Medium)",
		Vendor:      "Google",
		Family:      "gemini-helium",
		Effort:      EffortMedium,
		Description: "Gemini Helium with medium reasoning effort",
	},
	{
		Slug:        "gemini-helium-low",
		DisplayName: "Gemini Helium (Low)",
		Vendor:      "Google",
		Family:      "gemini-helium",
		Effort:      EffortLow,
		Description: "Gemini Helium with low reasoning effort",
	},
	{
		Slug:        "gemini-4-hydrogen-high",
		DisplayName: "Gemini Hydrogen (High)",
		Vendor:      "Google",
		Family:      "gemini-4-hydrogen",
		Effort:      EffortHigh,
		Description: "Gemini Hydrogen with high reasoning effort (default)",
	},
	{
		Slug:        "gemini-4-hydrogen-xhigh",
		DisplayName: "Gemini Hydrogen (XHigh)",
		Vendor:      "Google",
		Family:      "gemini-4-hydrogen",
		Effort:      EffortXHigh,
		Description: "Gemini Hydrogen with extra-high reasoning effort",
	},
	{
		Slug:        "gemini-4-hydrogen-medium",
		DisplayName: "Gemini Hydrogen (Medium)",
		Vendor:      "Google",
		Family:      "gemini-4-hydrogen",
		Effort:      EffortMedium,
		Description: "Gemini Hydrogen with medium reasoning effort",
	},
	{
		Slug:        "gemini-4-hydrogen-low",
		DisplayName: "Gemini Hydrogen (Low)",
		Vendor:      "Google",
		Family:      "gemini-4-hydrogen",
		Effort:      EffortLow,
		Description: "Gemini Hydrogen with low reasoning effort",
	},
	{
		Slug:        "gemini-pro-orchestrator-neon",
		DisplayName: "Orchestrator (Neon)",
		Vendor:      "Google",
		Family:      "gemini-pro-orchestrator",
		Description: "Orchestrator model (Neon planner)",
	},
	{
		Slug:        "gemini-pro-orchestrator",
		DisplayName: "Orchestrator (Carbon)",
		Vendor:      "Google",
		Family:      "gemini-pro-orchestrator",
		Description: "Orchestrator model (Carbon planner)",
	},
	{
		Slug:        "claude-opus-5-5-low",
		DisplayName: "Claude Opus 5.5 (Low)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-opus",
		Effort:      EffortLow,
		Description: "Claude Opus 5.5 with low reasoning effort",
	},
	{
		Slug:        "claude-opus-5-5-medium",
		DisplayName: "Claude Opus 5.5 (Medium)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-opus",
		Effort:      EffortMedium,
		Description: "Claude Opus 5.5 with medium reasoning effort (default)",
	},
	{
		Slug:        "claude-opus-5-5-high",
		DisplayName: "Claude Opus 5.5 (High)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-opus",
		Effort:      EffortHigh,
		Description: "Claude Opus 5.5 with high reasoning effort",
	},
	{
		Slug:        "claude-sonnet-5-5-low",
		DisplayName: "Claude Sonnet 5.5 (Low)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-sonnet",
		Effort:      EffortLow,
		Description: "Claude Sonnet 5.5 with low reasoning effort",
	},
	{
		Slug:        "claude-sonnet-5-5-medium",
		DisplayName: "Claude Sonnet 5.5 (Medium)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-sonnet",
		Effort:      EffortMedium,
		Description: "Claude Sonnet 5.5 with medium reasoning effort (default)",
	},
	{
		Slug:        "claude-sonnet-5-5-high",
		DisplayName: "Claude Sonnet 5.5 (High)",
		Vendor:      "Anthropic",
		Family:      "claude-5.5-sonnet",
		Effort:      EffortHigh,
		Description: "Claude Sonnet 5.5 with high reasoning effort",
	},
}

// aliasMap normalizes common variants and base model names to exact verified slugs.
var aliasMap = map[string]string{
	// Gemini Neon (defaults to high)
	"gemini-4-neon":       "gemini-4-neon-high",
	"gemini-4-neon-med":   "gemini-4-neon-medium",
	"gemini-4-neon-extra": "gemini-4-neon-xhigh",
	"gemini-neon":         "gemini-4-neon-high",
	"gemini-neon-high":    "gemini-4-neon-high",
	"gemini-neon-xhigh":   "gemini-4-neon-xhigh",
	"gemini-neon-medium":  "gemini-4-neon-medium",
	"gemini-neon-med":     "gemini-4-neon-medium",
	"gemini-neon-low":     "gemini-4-neon-low",

	// Gemini Carbon (defaults to medium)
	"gemini-4-carbon":      "gemini-4-carbon-medium",
	"gemini-4-carbon-med":  "gemini-4-carbon-medium",
	"gemini-carbon":        "gemini-4-carbon-medium",
	"gemini-carbon-medium": "gemini-4-carbon-medium",
	"gemini-carbon-med":    "gemini-4-carbon-medium",
	"gemini-carbon-high":   "gemini-4-carbon-high",
	"gemini-carbon-low":    "gemini-4-carbon-low",

	// Gemini Helium (defaults to high)
	"gemini-helium":       "gemini-helium-high",
	"gemini-helium-med":   "gemini-helium-medium",
	"gemini-helium-extra": "gemini-helium-xhigh",

	// Gemini Hydrogen (defaults to high)
	"gemini-4-hydrogen":       "gemini-4-hydrogen-high",
	"gemini-4-hydrogen-med":   "gemini-4-hydrogen-medium",
	"gemini-4-hydrogen-extra": "gemini-4-hydrogen-xhigh",
	"gemini-hydrogen":         "gemini-4-hydrogen-high",
	"gemini-hydrogen-high":    "gemini-4-hydrogen-high",
	"gemini-hydrogen-xhigh":   "gemini-4-hydrogen-xhigh",
	"gemini-hydrogen-medium":  "gemini-4-hydrogen-medium",
	"gemini-hydrogen-med":     "gemini-4-hydrogen-medium",
	"gemini-hydrogen-low":     "gemini-4-hydrogen-low",

	// Orchestrator variants
	"orchestrator":        "gemini-pro-orchestrator-neon",
	"orchestrator-neon":   "gemini-pro-orchestrator-neon",
	"orchestrator-carbon": "gemini-pro-orchestrator",

	// Claude Sonnet variants
	"claude-5.5-sonnet":        "claude-sonnet-5-5-medium",
	"claude-5.5-sonnet-high":   "claude-sonnet-5-5-high",
	"claude-5.5-sonnet-medium": "claude-sonnet-5-5-medium",
	"claude-5.5-sonnet-med":    "claude-sonnet-5-5-medium",
	"claude-5.5-sonnet-low":    "claude-sonnet-5-5-low",
	"claude-sonnet-5-5":        "claude-sonnet-5-5-medium",
	"claude-sonnet-5-5-med":    "claude-sonnet-5-5-medium",

	// Claude Opus variants
	"claude-5.5-opus":        "claude-opus-5-5-medium",
	"claude-5.5-opus-high":   "claude-opus-5-5-high",
	"claude-5.5-opus-medium": "claude-opus-5-5-medium",
	"claude-5.5-opus-med":    "claude-opus-5-5-medium",
	"claude-5.5-opus-low":    "claude-opus-5-5-low",
	"claude-opus-5-5":        "claude-opus-5-5-medium",
	"claude-opus-5-5-med":    "claude-opus-5-5-medium",
}

var catalogBySlug map[string]Model

func init() {
	catalogBySlug = make(map[string]Model, len(verifiedCatalog))
	for _, m := range verifiedCatalog {
		catalogBySlug[m.Slug] = m
	}
}

// Catalog returns a copy of all verified models in canonical order.
func Catalog() []Model {
	out := make([]Model, len(verifiedCatalog))
	copy(out, verifiedCatalog)
	return out
}

// Slugs returns the list of exact canonical model slug strings.
func Slugs() []string {
	out := make([]string, len(verifiedCatalog))
	for i, m := range verifiedCatalog {
		out[i] = m.Slug
	}
	return out
}

// Lookup returns the model definition for the given slug or alias, and whether it was found.
func Lookup(slugOrAlias string) (Model, bool) {
	norm, err := NormalizeSlug(slugOrAlias)
	if err != nil {
		return Model{}, false
	}
	m, ok := catalogBySlug[norm]
	return m, ok
}

// DisplayName returns the human-readable display name for a model slug,
// or the original slug if not recognized.
func DisplayName(slug string) string {
	if m, ok := Lookup(slug); ok {
		return m.DisplayName
	}
	return slug
}

// IsKnownSlug reports whether slug is an exact canonical verified slug.
func IsKnownSlug(slug string) bool {
	_, ok := catalogBySlug[strings.TrimSpace(strings.ToLower(slug))]
	return ok
}

// NormalizeSlug trims whitespace, normalizes casing, maps known aliases to their
// canonical slug, and validates against the catalog.
func NormalizeSlug(input string) (string, error) {
	s := strings.TrimSpace(strings.ToLower(input))
	if s == "" {
		return "", fmt.Errorf("%w: empty model slug", ErrModelNotFound)
	}

	// Specific check for Claude Haiku variants to provide a clear, helpful error message.
	if strings.Contains(s, "haiku") {
		return "", ErrHaikuNotSupported
	}

	// Direct match in catalog
	if _, ok := catalogBySlug[s]; ok {
		return s, nil
	}

	// Check alias map
	if target, ok := aliasMap[s]; ok {
		return target, nil
	}

	return "", fmt.Errorf("%w: %q (available models: %s)", ErrModelNotFound, input, strings.Join(Slugs(), ", "))
}

// ValidateModel checks if the input is a valid slug or alias and returns its Model.
func ValidateModel(slugOrAlias string) (Model, error) {
	canonical, err := NormalizeSlug(slugOrAlias)
	if err != nil {
		return Model{}, err
	}
	m, ok := catalogBySlug[canonical]
	if !ok {
		return Model{}, fmt.Errorf("%w: %q", ErrModelNotFound, canonical)
	}
	return m, nil
}

// ValidateSlug checks if the input is a valid model slug.
func ValidateSlug(slug string) error {
	_, err := NormalizeSlug(slug)
	return err
}
