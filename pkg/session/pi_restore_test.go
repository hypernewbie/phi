package session

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
)

func TestReadPiRestoreHeaderStopsAtFirstRecord(t *testing.T) {
	line := piSessionHeader("wanted-id", "/work") + "\n"
	reader := io.MultiReader(strings.NewReader(line), iotest.ErrReader(errors.New("transcript body unavailable")))
	header, err := decodePiRestoreHeader(reader)
	if err != nil || header.ID != "wanted-id" {
		t.Fatalf("read header: got %+v, %v; want wanted-id without reading the body", header, err)
	}
}

// TestResolvePiRestoreBoundsAndIdentity covers the restore resolver's single
// bounded walk: exact header identity, duplicate detection, budget limits,
// and the canonical probe that must not enumerate the directory.
func TestResolvePiRestoreBoundsAndIdentity(t *testing.T) {
	ctx := context.Background()

	t.Run("valid hint wins before the walk budget", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		path := writePiFixture(t, sessionsDir, "hint.jsonl", piSessionHeader("hint-id", cwd))

		got, err := resolvePiRestoreSession(ctx, cwd, "hint-id", path, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "hint-id" || got.SessionPath != path {
			t.Fatalf("resolved %+v, want %s", got, path)
		}
	})

	t.Run("mismatched hint falls through instead of changing the id", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		other := writePiFixture(t, sessionsDir, "other.jsonl", piSessionHeader("other-id", cwd))

		if _, err := resolvePiRestoreSession(ctx, cwd, "wanted-id", other, 0, 0); err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("mismatched hint resolved as %v, want an inconclusive error", err)
		}
	})

	t.Run("legacy path takes precedence over a hint", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		legacy := writePiFixture(t, sessionsDir, "legacy.jsonl", piSessionHeader("legacy-id", cwd))
		hint := writePiFixture(t, sessionsDir, "hint.jsonl", piSessionHeader("hint-id", cwd))

		got, err := resolvePiRestoreSession(ctx, cwd, legacy, hint, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "legacy-id" || got.SessionPath != legacy {
			t.Fatalf("resolved %+v, want the legacy path %s", got, legacy)
		}
	})

	t.Run("cancelled context is inconclusive", func(t *testing.T) {
		cwd, _ := setupPiTestSessions(t)
		cancelled, cancel := context.WithCancel(context.Background())
		cancel()

		if _, err := ResolvePiRestoreSession(cancelled, cwd, "wanted-id", ""); !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled lookup returned %v, want context.Canceled", err)
		}
	})

	t.Run("similar id decoy does not hide the exact noncanonical match", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "older-copy.jsonl", piSessionHeader("wanted-id-old", cwd))
		want := writePiFixture(t, sessionsDir, "current-name.jsonl", piSessionHeader("wanted-id", cwd))

		got, err := ResolvePiRestoreSession(ctx, cwd, "wanted-id", "")
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "wanted-id" || got.SessionPath != want {
			t.Fatalf("resolved %+v, want id wanted-id at %s", got, want)
		}
	})

	t.Run("reference identity is complete", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "match.jsonl", piSessionHeader("wanted-id", cwd))

		if _, err := ResolvePiRestoreSession(ctx, cwd, " wanted-id ", ""); !errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("padded reference resolved as %v, want absence", err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "wanted-id", ""); err != nil {
			t.Fatalf("exact reference did not resolve: %v", err)
		}
	})

	t.Run("exact match survives unreadable and wrong-cwd decoys", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		want := writePiFixture(t, sessionsDir, "exact.jsonl", piSessionHeader("survivor-id", cwd))
		writePiFixture(t, sessionsDir, "other-cwd.jsonl", piSessionHeader("survivor-id", filepath.Join(cwd, "elsewhere")))
		writePiFixture(t, sessionsDir, "broken.jsonl", `{"type":"session","id":`)

		got, err := ResolvePiRestoreSession(ctx, cwd, "survivor-id", "")
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "survivor-id" || got.SessionPath != want {
			t.Fatalf("resolved %+v, want %s", got, want)
		}
	})

	t.Run("canonical decoy does not hide a noncanonical exact match", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "wanted-id.jsonl", piSessionHeader("different-id", cwd))
		want := writePiFixture(t, sessionsDir, "actual.jsonl", piSessionHeader("wanted-id", cwd))

		got, err := ResolvePiRestoreSession(ctx, cwd, "wanted-id", "")
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "wanted-id" || got.SessionPath != want {
			t.Fatalf("resolved %+v, want %s", got, want)
		}
	})

	t.Run("oversized header is inconclusive, not absent", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		record := fmt.Sprintf(`{"type":"session","id":"big-id","cwd":%q,"pad":%q}`, cwd, strings.Repeat("x", piRestoreHeaderLimit))
		writePiFixture(t, sessionsDir, "big.jsonl", record)

		_, err := ResolvePiRestoreSession(ctx, cwd, "big-id", "")
		if err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("oversized header resolved as %v, want an inconclusive error", err)
		}
	})

	t.Run("duplicate exact ids are inconclusive", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "first.jsonl", piSessionHeader("dup-id", cwd))
		writePiFixture(t, sessionsDir, "second.jsonl", piSessionHeader("dup-id", cwd))

		_, err := ResolvePiRestoreSession(ctx, cwd, "dup-id", "")
		if err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("duplicate ids resolved as %v, want an inconclusive error", err)
		}
	})

	t.Run("budget exhaustion is inconclusive but a clean miss is absent", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		if err := os.MkdirAll(sessionsDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "absent-id", ""); !errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("empty readable store returned %v, want absence", err)
		}

		writePiFixture(t, sessionsDir, "one.jsonl", piSessionHeader("other-one", cwd))
		writePiFixture(t, sessionsDir, "two.jsonl", piSessionHeader("other-two", cwd))
		if _, err := resolvePiRestoreSession(ctx, cwd, "absent-id", "", 1, 10); err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("entry cap resolved as %v, want an inconclusive error", err)
		}
		if _, err := resolvePiRestoreSession(ctx, cwd, "absent-id", "", 10, 1); err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("candidate cap resolved as %v, want an inconclusive error", err)
		}
	})

	t.Run("canonical candidate does not need the walk budget", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		path := writePiFixture(t, sessionsDir, "canonical-id.jsonl", piSessionHeader("canonical-id", cwd))

		got, err := resolvePiRestoreSession(ctx, cwd, "canonical-id", "", 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != "canonical-id" || got.SessionPath != path {
			t.Fatalf("resolved %+v, want %s", got, path)
		}
	})

	t.Run("unavailable cwd rejects even a valid canonical session", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "wanted-id.jsonl", piSessionHeader("wanted-id", cwd))
		if err := os.Remove(cwd); err != nil {
			t.Fatal(err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "wanted-id", ""); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("missing CWD returned %v, want a filesystem error", err)
		}
		if err := os.WriteFile(cwd, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "wanted-id", ""); err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("non-directory CWD returned %v, want an inconclusive error", err)
		}
	})

	t.Run("missing project directory is absent but a non-directory is not", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		if err := os.MkdirAll(filepath.Dir(sessionsDir), 0o755); err != nil {
			t.Fatal(err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "missing-id", ""); !errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("missing project directory returned %v, want absence", err)
		}
		if err := os.WriteFile(sessionsDir, []byte("not a directory"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := ResolvePiRestoreSession(ctx, cwd, "missing-id", ""); err == nil || errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("non-directory project path returned %v, want an inconclusive error", err)
		}
	})

	t.Run("unsafe id never adds a path element", func(t *testing.T) {
		cwd, sessionsDir := setupPiTestSessions(t)
		writePiFixture(t, sessionsDir, "outside.jsonl", piSessionHeader("outside-id", cwd))

		if _, err := ResolvePiRestoreSession(ctx, cwd, "../outside-id", ""); !errors.Is(err, ErrPiRestoreSessionAbsent) {
			t.Fatalf("unsafe id returned %v, want absence", err)
		}
	})
}
