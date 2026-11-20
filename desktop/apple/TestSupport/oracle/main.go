//go:build cgo && (darwin || linux) && (amd64 || arm64)

// Command oracle decodes a raw ANSI span into a frame an independent adapter
// can be compared against (§9.2).
//
// It replays the raw bytes into a fresh Go Ghostty terminal under boundary
// policy: parser replies are suppressed for the whole span and, if the span
// ends inside a sequence, until the parser reaches ground. This deliberately
// shares the pinned terminal engine with the Swift client; it is an independent
// adapter and restore path, not an independent engine.
//
// Usage:
//
//	oracle --ansi-raw <ansi.bin> --cols 80 --rows 24 --frame-json <out.json>
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/hypernewbie/phi/internal/termemu"
)

const (
	scrollbackBytes = 64 << 20
	scrollbackLines = 10000
)

type color struct {
	Kind  string `json:"kind"`
	Value uint32 `json:"value"`
}

type cell struct {
	Text           string `json:"text"`
	Width          int    `json:"width"`
	Bold           bool   `json:"bold"`
	Faint          bool   `json:"faint"`
	Italic         bool   `json:"italic"`
	Strikethrough  bool   `json:"strikethrough"`
	Inverse        bool   `json:"inverse"`
	Blink          bool   `json:"blink"`
	Underline      int    `json:"underline"`
	Invisible      bool   `json:"invisible"`
	Overline       bool   `json:"overline"`
	UnderlineColor color  `json:"underlineColor"`
	Fg             color  `json:"fg"`
	Bg             color  `json:"bg"`
}

type frame struct {
	Cols         int      `json:"cols"`
	Rows         int      `json:"rows"`
	CursorX      int      `json:"cursorX"`
	CursorY      int      `json:"cursorY"`
	PendingWrap  bool     `json:"pendingWrap"`
	CursorHidden bool     `json:"cursorHidden"`
	Alt          bool     `json:"alt"`
	History      int      `json:"history"`
	Text         string   `json:"text"`
	Cells        [][]cell `json:"cells"`
}

func main() {
	raw := flag.String("ansi-raw", "", "raw ANSI span")
	cols := flag.Int("cols", 0, "terminal columns")
	rows := flag.Int("rows", 0, "terminal rows")
	out := flag.String("frame-json", "", "where to write the decoded frame")
	flag.Parse()

	if err := run(*raw, *cols, *rows, *out); err != nil {
		fmt.Fprintf(os.Stderr, "oracle: %v\n", err)
		os.Exit(1)
	}
}

func run(rawPath string, cols, rows int, outPath string) error {
	if outPath == "" {
		return errors.New("--frame-json is required")
	}
	if rawPath == "" {
		return errors.New("--ansi-raw is required")
	}
	if cols <= 0 || rows <= 0 {
		return errors.New("--cols and --rows must be positive")
	}
	span, err := os.ReadFile(rawPath)
	if err != nil {
		return err
	}

	decoded, err := decode(span, cols, rows)
	if err != nil {
		return err
	}
	data, err := json.Marshal(decoded)
	if err != nil {
		return err
	}
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		return err
	}
	fmt.Printf("oracle: geometry %dx%d cells %d text %d bytes\n",
		decoded.Cols, decoded.Rows, countCells(decoded.Cells), len(decoded.Text))
	return nil
}

func decode(span []byte, cols, rows int) (frame, error) {
	terminal, err := termemu.NewGhostty(termemu.Options{
		Cols: cols, Rows: rows,
		ScrollbackBytes: scrollbackBytes, ScrollbackLines: scrollbackLines,
	})
	if err != nil {
		return frame{}, err
	}
	defer func() { _ = terminal.Close() }()

	if err := terminal.Feed(span, termemu.SourceBoundary); err != nil {
		return frame{}, fmt.Errorf("replay: %w", err)
	}
	snapshot, err := terminal.Snapshot()
	if err != nil {
		return frame{}, fmt.Errorf("snapshot: %w", err)
	}

	decoded := frame{
		Cols:         snapshot.Cols,
		Rows:         snapshot.Rows,
		CursorX:      snapshot.Cursor.X,
		CursorY:      snapshot.Cursor.Y,
		PendingWrap:  snapshot.Cursor.PendingWrap,
		CursorHidden: snapshot.Cursor.Hidden,
		Alt:          snapshot.Alt,
		History:      snapshot.History,
	}
	decoded.Cells = make([][]cell, len(snapshot.Cells))
	for row, source := range snapshot.Cells {
		cells := make([]cell, len(source))
		for column, source := range source {
			cells[column] = cell{
				Text:           source.Text,
				Width:          source.Width,
				Bold:           source.Bold,
				Faint:          source.Faint,
				Italic:         source.Italic,
				Strikethrough:  source.Strikethrough,
				Inverse:        source.Inverse,
				Blink:          source.Blink,
				Underline:      int(source.Underline),
				Invisible:      source.Invisible,
				Overline:       source.Overline,
				UnderlineColor: color{Kind: colorKind(source.UnderlineColor), Value: source.UnderlineColor.Value},
				Fg:             color{Kind: colorKind(source.Fg), Value: source.Fg.Value},
				Bg:             color{Kind: colorKind(source.Bg), Value: source.Bg.Value},
			}
		}
		decoded.Cells[row] = cells
	}
	decoded.Text = canonicalText(decoded.Cells, decoded.Cols)
	return decoded, nil
}

func colorKind(c termemu.Color) string {
	switch c.Kind {
	case termemu.ColorPalette:
		return "palette"
	case termemu.ColorRGB:
		return "rgb"
	default:
		return "default"
	}
}

// canonicalText matches the Swift side byte for byte: every visible cell,
// U+0020 for an empty narrow cell, nothing extra for a wide continuation, and a
// LF after every row including the last.
func canonicalText(cells [][]cell, cols int) string {
	out := make([]byte, 0, (cols+1)*len(cells))
	for _, row := range cells {
		for index := 0; index < cols; index++ {
			var current cell
			if index < len(row) {
				current = row[index]
			} else {
				current = cell{Width: 1}
			}
			if current.Width == 0 {
				continue
			}
			if current.Text == "" {
				out = append(out, ' ')
				continue
			}
			out = append(out, current.Text...)
		}
		out = append(out, '\n')
	}
	return string(out)
}

func countCells(cells [][]cell) int {
	total := 0
	for _, row := range cells {
		total += len(row)
	}
	return total
}
