package agent

import (
	"errors"
	"strings"
	"testing"
)

func TestCatalogModelsCountAndProperties(t *testing.T) {
	cat := Catalog()
	if len(cat) != 23 {
		t.Fatalf("expected 23 models in verified catalog, got %d", len(cat))
	}

	expectedSlugs := []string{
		"gemini-4-neon-high",
		"gemini-4-neon-xhigh",
		"gemini-4-neon-medium",
		"gemini-4-neon-low",
		"gemini-4-carbon-medium",
		"gemini-4-carbon-high",
		"gemini-4-carbon-low",
		"gemini-helium-high",
		"gemini-helium-xhigh",
		"gemini-helium-medium",
		"gemini-helium-low",
		"gemini-4-hydrogen-high",
		"gemini-4-hydrogen-xhigh",
		"gemini-4-hydrogen-medium",
		"gemini-4-hydrogen-low",
		"gemini-pro-orchestrator-neon",
		"gemini-pro-orchestrator",
		"claude-opus-5-5-low",
		"claude-opus-5-5-medium",
		"claude-opus-5-5-high",
		"claude-sonnet-5-5-low",
		"claude-sonnet-5-5-medium",
		"claude-sonnet-5-5-high",
	}

	slugs := Slugs()
	if len(slugs) != len(expectedSlugs) {
		t.Fatalf("Slugs() count mismatch: got %d, want %d", len(slugs), len(expectedSlugs))
	}

	for i, want := range expectedSlugs {
		if slugs[i] != want {
			t.Errorf("Slugs()[%d] = %q, want %q", i, slugs[i], want)
		}
		if cat[i].Slug != want {
			t.Errorf("Catalog()[%d].Slug = %q, want %q", i, cat[i].Slug, want)
		}
		if cat[i].DisplayName == "" {
			t.Errorf("Catalog()[%d] has empty DisplayName", i)
		}
		if cat[i].Vendor == "" {
			t.Errorf("Catalog()[%d] has empty Vendor", i)
		}
	}
}

func TestDisplayNamesMatchVerified(t *testing.T) {
	tests := []struct {
		slug            string
		wantDisplayName string
	}{
		{"gemini-4-neon-high", "Gemini Neon (High)"},
		{"gemini-4-neon-xhigh", "Gemini Neon (XHigh)"},
		{"gemini-4-neon-medium", "Gemini Neon (Medium)"},
		{"gemini-4-neon-low", "Gemini Neon (Low)"},
		{"gemini-4-carbon-medium", "Gemini Carbon (Medium)"},
		{"gemini-4-carbon-high", "Gemini Carbon (High)"},
		{"gemini-4-carbon-low", "Gemini Carbon (Low)"},
		{"gemini-helium-high", "Gemini Helium (High)"},
		{"gemini-helium-xhigh", "Gemini Helium (XHigh)"},
		{"gemini-helium-medium", "Gemini Helium (Medium)"},
		{"gemini-helium-low", "Gemini Helium (Low)"},
		{"gemini-4-hydrogen-high", "Gemini Hydrogen (High)"},
		{"gemini-4-hydrogen-xhigh", "Gemini Hydrogen (XHigh)"},
		{"gemini-4-hydrogen-medium", "Gemini Hydrogen (Medium)"},
		{"gemini-4-hydrogen-low", "Gemini Hydrogen (Low)"},
		{"gemini-pro-orchestrator-neon", "Orchestrator (Neon)"},
		{"gemini-pro-orchestrator", "Orchestrator (Carbon)"},
		{"claude-opus-5-5-low", "Claude Opus 5.5 (Low)"},
		{"claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"},
		{"claude-opus-5-5-high", "Claude Opus 5.5 (High)"},
		{"claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"},
		{"claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"},
		{"claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"},
	}

	for _, tc := range tests {
		t.Run(tc.slug, func(t *testing.T) {
			got := DisplayName(tc.slug)
			if got != tc.wantDisplayName {
				t.Errorf("DisplayName(%q) = %q, want %q", tc.slug, got, tc.wantDisplayName)
			}
		})
	}
}

func TestLookupAndIsKnownSlug(t *testing.T) {
	for _, slug := range Slugs() {
		m, ok := Lookup(slug)
		if !ok {
			t.Errorf("Lookup(%q) returned false, want true", slug)
		}
		if m.Slug != slug {
			t.Errorf("Lookup(%q).Slug = %q", slug, m.Slug)
		}
		if !IsKnownSlug(slug) {
			t.Errorf("IsKnownSlug(%q) = false, want true", slug)
		}
	}

	if IsKnownSlug("non-existent-model") {
		t.Error("IsKnownSlug(non-existent-model) = true, want false")
	}
	if _, ok := Lookup("non-existent-model"); ok {
		t.Error("Lookup(non-existent-model) returned true, want false")
	}
}

func TestAliasNormalization(t *testing.T) {
	aliases := []struct {
		input          string
		wantNormalized string
	}{
		// Gemini base names map to each model family's default effort
		{"gemini-4-neon", "gemini-4-neon-high"},
		{"gemini-4-neon-med", "gemini-4-neon-medium"},
		{"gemini-4-neon-extra", "gemini-4-neon-xhigh"},
		{"gemini-neon", "gemini-4-neon-high"},
		{"gemini-4-carbon", "gemini-4-carbon-medium"},
		{"gemini-4-carbon-med", "gemini-4-carbon-medium"},
		{"gemini-carbon-high", "gemini-4-carbon-high"},
		{"gemini-helium", "gemini-helium-high"},
		{"gemini-helium-med", "gemini-helium-medium"},
		{"gemini-helium-extra", "gemini-helium-xhigh"},
		{"gemini-4-hydrogen", "gemini-4-hydrogen-high"},
		{"gemini-4-hydrogen-med", "gemini-4-hydrogen-medium"},
		{"gemini-4-hydrogen-extra", "gemini-4-hydrogen-xhigh"},
		{"gemini-hydrogen-low", "gemini-4-hydrogen-low"},

		// Orchestrator variants
		{"orchestrator", "gemini-pro-orchestrator-neon"},
		{"orchestrator-neon", "gemini-pro-orchestrator-neon"},
		{"orchestrator-carbon", "gemini-pro-orchestrator"},

		// Claude Sonnet variants
		{"claude-5.5-sonnet", "claude-sonnet-5-5-medium"},
		{"claude-5.5-sonnet-high", "claude-sonnet-5-5-high"},
		{"claude-5.5-sonnet-medium", "claude-sonnet-5-5-medium"},
		{"claude-5.5-sonnet-low", "claude-sonnet-5-5-low"},
		{"claude-sonnet-5-5", "claude-sonnet-5-5-medium"},

		// Claude Opus variants
		{"claude-5.5-opus", "claude-opus-5-5-medium"},
		{"claude-5.5-opus-high", "claude-opus-5-5-high"},
		{"claude-5.5-opus-medium", "claude-opus-5-5-medium"},
		{"claude-5.5-opus-low", "claude-opus-5-5-low"},
		{"claude-opus-5-5", "claude-opus-5-5-medium"},

		// Case & whitespace
		{"  GEMINI-4-NEON-HIGH  ", "gemini-4-neon-high"},
		{"Claude-5.5-Sonnet", "claude-sonnet-5-5-medium"},
	}

	for _, tc := range aliases {
		t.Run(tc.input, func(t *testing.T) {
			got, err := NormalizeSlug(tc.input)
			if err != nil {
				t.Fatalf("NormalizeSlug(%q) unexpected error: %v", tc.input, err)
			}
			if got != tc.wantNormalized {
				t.Errorf("NormalizeSlug(%q) = %q, want %q", tc.input, got, tc.wantNormalized)
			}

			// ValidateModel also resolves aliases
			m, err := ValidateModel(tc.input)
			if err != nil {
				t.Fatalf("ValidateModel(%q) unexpected error: %v", tc.input, err)
			}
			if m.Slug != tc.wantNormalized {
				t.Errorf("ValidateModel(%q).Slug = %q, want %q", tc.input, m.Slug, tc.wantNormalized)
			}

			// Lookup also resolves aliases
			mLookup, ok := Lookup(tc.input)
			if !ok || mLookup.Slug != tc.wantNormalized {
				t.Errorf("Lookup(%q) = (%v, %v), want slug %q", tc.input, mLookup.Slug, ok, tc.wantNormalized)
			}
		})
	}
}

func TestClaudeHaikuExplicitlyRejected(t *testing.T) {
	haikuInputs := []string{
		"claude-5.5-haiku",
		"claude-haiku",
		"claude-haiku-5-5",
		"haiku",
		"Claude-5.5-Haiku-High",
	}

	for _, input := range haikuInputs {
		t.Run(input, func(t *testing.T) {
			_, err := NormalizeSlug(input)
			if !errors.Is(err, ErrHaikuNotSupported) {
				t.Errorf("NormalizeSlug(%q) err = %v, want ErrHaikuNotSupported", input, err)
			}

			err = ValidateSlug(input)
			if !errors.Is(err, ErrHaikuNotSupported) {
				t.Errorf("ValidateSlug(%q) err = %v, want ErrHaikuNotSupported", input, err)
			}

			_, err = ValidateModel(input)
			if !errors.Is(err, ErrHaikuNotSupported) {
				t.Errorf("ValidateModel(%q) err = %v, want ErrHaikuNotSupported", input, err)
			}
		})
	}
}

func TestInvalidAndRetiredSlugs(t *testing.T) {
	invalidInputs := []string{
		"",
		"   ",
		"non-existent-slug",
		"gemini-1.5-pro",
		"gemini-4-argon-high",
		"gemini-3.8-flash-medium",
		"gemini-pro-orchestrator-g1-pro",
		"gpt-oss-120b-medium",
		"gpt-4o",
	}

	for _, input := range invalidInputs {
		t.Run(input, func(t *testing.T) {
			_, err := NormalizeSlug(input)
			if err == nil {
				t.Errorf("NormalizeSlug(%q) expected error, got nil", input)
			}
			if !errors.Is(err, ErrModelNotFound) {
				t.Errorf("NormalizeSlug(%q) err = %v, want ErrModelNotFound", input, err)
			}
			if input != "" && input != "   " {
				if !strings.Contains(err.Error(), "available models:") {
					t.Errorf("NormalizeSlug(%q) error should list available models, got %q", input, err.Error())
				}
			}
		})
	}
}
