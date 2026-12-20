package phic

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/charmbracelet/x/ansi"
)

// A click must land on the chip that was painted under it. The rail is a
// brand followed by adjacent server chips; the hit test used to count the
// brand by hand (" Φ ", 3 cells) while the brand has been " Φ" + " Phi "
// (7 cells) since the CPU-tier logo landed, so every target sat 4 cells
// left of its chip: the last cells of a server hit the next one.
func TestRailHitsFollowThePaintedChips(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	m := newModelWithServer(t, srv)
	t.Cleanup(m.closeAll)
	m.servers = append(m.servers,
		&serverState{profile: desktopProfile{Name: "hammond:7070"}, health: "up"},
		&serverState{profile: desktopProfile{Name: "pi:7070"}, health: "up"},
	)
	m.active = 1

	for _, prefix := range []bool{false, true} {
		m.prefix = prefix
		plain := ansi.Strip(m.renderRail())
		glyphs := serverGlyphs(m.servers)
		// Walk the painted line chip by chip; the positions come from the
		// rendered text, never from the hit test's own arithmetic.
		cursor := 0
		for i, s := range m.servers {
			glyph := glyphs[i]
			if prefix {
				glyph = string(rune('1' + i))
			}
			chip := " " + glyph + " " + m.railLabel(s) + " "
			at := strings.Index(plain[cursor:], chip)
			if at < 0 {
				t.Fatalf("prefix=%v: chip %d %q is not painted: %q", prefix, i, chip, plain)
			}
			start := ansi.StringWidth(plain[:cursor+at])
			end := start + ansi.StringWidth(chip)
			cursor += at + len(chip)
			for _, x := range []int{start, (start + end) / 2, end - 1} {
				if got, ok := m.railHit(x); !ok || got != i {
					t.Fatalf("prefix=%v: click at %d on chip %d hit %d,%v; rail %q", prefix, x, i, got, ok, plain)
				}
			}
			// The first cell past the chip belongs to whatever follows
			// (the next chip or the gap), never to this chip.
			if got, ok := m.railHit(end); ok && got == i {
				t.Fatalf("prefix=%v: click at %d past chip %d still hit it; rail %q", prefix, end, i, plain)
			}
		}
		// The brand is not a server.
		for x := 0; x < ansi.StringWidth(railLogoText+railNameText); x++ {
			if _, ok := m.railHit(x); ok {
				t.Fatalf("prefix=%v: brand cell %d hit a server; rail %q", prefix, x, plain)
			}
		}
	}
}
