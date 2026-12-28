package session

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func setupMockHome(t *testing.T) string {
	t.Helper()
	tempDir := t.TempDir()

	// Backup existing env variables.
	origHome := os.Getenv("HOME")
	origUserProfile := os.Getenv("USERPROFILE")
	origConfigDir := os.Getenv("CLAUDE_CONFIG_DIR")

	// Set env variables to our temporary directory to mock the user home directory.
	os.Setenv("HOME", tempDir)
	os.Setenv("USERPROFILE", tempDir)
	os.Setenv("CLAUDE_CONFIG_DIR", "") // force the ~/.claude fallback under mock HOME

	t.Cleanup(func() {
		os.Setenv("HOME", origHome)
		os.Setenv("USERPROFILE", origUserProfile)
		os.Setenv("CLAUDE_CONFIG_DIR", origConfigDir)
	})

	return tempDir
}

func setupPiTestSessions(t *testing.T) (string, string) {
	t.Helper()
	home := setupMockHome(t)
	cwd, err := filepath.Abs(filepath.Clean(filepath.Join(t.TempDir(), "worktree")))
	if err != nil {
		t.Fatalf("canonicalize Pi test CWD: %v", err)
	}
	if err := os.Mkdir(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	normalized := filepath.ToSlash(cwd)
	normalized = strings.ReplaceAll(strings.Trim(normalized, "/"), ":", "-")
	projectDirName := "--" + strings.ReplaceAll(normalized, "/", "-") + "--"
	return cwd, filepath.Join(home, ".pi", "agent", "sessions", projectDirName)
}

func piSessionHeader(id, cwd string) string {
	return fmt.Sprintf(`{"type":"session","version":3,"id":%q,"cwd":%q}`, id, cwd)
}

func writePiFixture(t *testing.T, sessionsDir, name string, records ...string) string {
	t.Helper()
	if err := os.MkdirAll(sessionsDir, 0755); err != nil {
		t.Fatalf("mkdir Pi sessions directory: %v", err)
	}
	path := filepath.Join(sessionsDir, name)
	if err := os.WriteFile(path, []byte(strings.Join(records, "\n")+"\n"), 0644); err != nil {
		t.Fatalf("write Pi fixture: %v", err)
	}
	return path
}

func TestListAgySessions_AuthoritativeParsing(t *testing.T) {
	mockHome := setupMockHome(t)

	// Set up the required folder structure for agy sessions.
	conversationsDir := filepath.Join(mockHome, ".gemini", "antigravity-cli", "conversations")
	if err := os.MkdirAll(conversationsDir, 0755); err != nil {
		t.Fatalf("Failed to create mock conversations directory: %v", err)
	}

	brainDir := filepath.Join(mockHome, ".gemini", "antigravity-cli", "brain", "test-uuid-999", ".system_generated", "logs")
	if err := os.MkdirAll(brainDir, 0755); err != nil {
		t.Fatalf("Failed to create mock brain logs directory: %v", err)
	}

	cacheDir := filepath.Join(mockHome, ".gemini", "antigravity-cli", "cache")
	if err := os.MkdirAll(cacheDir, 0755); err != nil {
		t.Fatalf("Failed to create mock cache directory: %v", err)
	}

	// 1. Authoritative brain transcript log session.
	pbFile999 := filepath.Join(conversationsDir, "test-uuid-999.pb")
	if err := os.WriteFile(pbFile999, []byte(""), 0644); err != nil {
		t.Fatalf("Failed to write mock pb file: %v", err)
	}

	transcriptPath := filepath.Join(brainDir, "transcript.jsonl")
	// Double escaped Windows-style paths should get correctly parsed.
	transcriptContent := `{"Cwd": "\"C:\\\\mock\\\\cwd\""}` + "\n"
	if err := os.WriteFile(transcriptPath, []byte(transcriptContent), 0644); err != nil {
		t.Fatalf("Failed to write mock transcript log: %v", err)
	}

	// 2. Cached session from last_conversations.json.
	pbFile888 := filepath.Join(conversationsDir, "test-uuid-888.pb")
	if err := os.WriteFile(pbFile888, []byte(""), 0644); err != nil {
		t.Fatalf("Failed to write mock pb file: %v", err)
	}

	cachePath := filepath.Join(cacheDir, "last_conversations.json")
	cacheContent := `{"/mock/cwd/cached": "test-uuid-888"}`
	if err := os.WriteFile(cachePath, []byte(cacheContent), 0644); err != nil {
		t.Fatalf("Failed to write mock cache file: %v", err)
	}

	// List and verify the brain-logged session.
	sessionsBrain, err := ListAgySessions("C:/mock/cwd")
	if err != nil {
		t.Fatalf("ListAgySessions failed: %v", err)
	}

	if len(sessionsBrain) != 1 || sessionsBrain[0].ID != "test-uuid-999" {
		t.Errorf("Expected 1 session with ID 'test-uuid-999', got: %v", sessionsBrain)
	}

	// List and verify the cached session.
	sessionsCached, err := ListAgySessions("/mock/cwd/cached")
	if err != nil {
		t.Fatalf("ListAgySessions failed: %v", err)
	}

	if len(sessionsCached) != 1 || sessionsCached[0].ID != "test-uuid-888" {
		t.Errorf("Expected 1 session with ID 'test-uuid-888', got: %v", sessionsCached)
	}
}

func TestListAgySessions_ConversationMetadataFilteringTitlesAndWorkspaces(t *testing.T) {
	mockHome := setupMockHome(t)
	conversationsDir := filepath.Join(mockHome, ".gemini", "antigravity-cli", "conversations")
	cacheDir := filepath.Join(mockHome, ".gemini", "antigravity-cli", "cache")
	if err := os.MkdirAll(conversationsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		t.Fatal(err)
	}

	for _, name := range []string{
		"internal-subagent-1.db",
		"user-session-11111111.db",
		"renamed-session-22222222.db",
		"windows-session-33333333.db",
	} {
		if err := os.WriteFile(filepath.Join(conversationsDir, name), []byte(""), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	// Pre-populate sessions.json with an auto-generated placeholder for
	// user-session-11111111 (which should upgrade to metadata Preview) and
	// an explicit user rename for renamed-session-22222222 (which must stay).
	if err := SaveSessionMetaMap(map[string]SessionMeta{
		"user-session-11111111": {
			Name: "Gemini session user-ses 01 Dec 2026",
		},
		"renamed-session-22222222": {
			Name: "My Custom Session Name",
		},
	}); err != nil {
		t.Fatal(err)
	}

	metaJSON := `{
  "conversations": {
    "internal-subagent-1": {
      "is_internal": true
    },
    "user-session-11111111": {
      "summary": {
        "Title": "",
        "Preview": "Desktop Phi State Persistence Plan",
        "WorkspaceURIs": ["file:///mock/my%20repo"]
      },
      "is_internal": false
    },
    "renamed-session-22222222": {
      "summary": {
        "Title": "Agy Generated Title",
        "Preview": "Some Preview",
        "WorkspaceURIs": ["file:///mock/my%20repo"]
      },
      "is_internal": false
    },
    "windows-session-33333333": {
      "summary": {
        "Title": "Windows Fix",
        "Preview": "Fallback",
        "WorkspaceURIs": ["file:///C:/code/phi"]
      },
      "is_internal": false
    }
  }
}`
	if err := os.WriteFile(filepath.Join(cacheDir, "conversation_metadata.json"), []byte(metaJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	// All sessions (cwd=""): internal subagent must be excluded.
	all, err := ListAgySessions("")
	if err != nil {
		t.Fatalf("ListAgySessions all: %v", err)
	}
	if len(all) != 3 {
		t.Fatalf("expected 3 non-internal sessions, got %d: %+v", len(all), all)
	}
	for _, s := range all {
		if s.ID == "internal-subagent-1" {
			t.Fatalf("internal subagent session leaked into ListAgySessions: %+v", s)
		}
	}

	// Workspace URI decoding (with %20 space) + title upgrade + custom rename preservation.
	repoSessions, err := ListAgySessions("/mock/my repo")
	if err != nil {
		t.Fatalf("ListAgySessions repo: %v", err)
	}
	if len(repoSessions) != 2 {
		t.Fatalf("expected 2 sessions for /mock/my repo, got %+v", repoSessions)
	}
	byID := map[string]Session{}
	for _, s := range repoSessions {
		byID[s.ID] = s
	}
	if got := byID["user-session-11111111"].Title; got != "Desktop Phi State Persistence Plan" {
		t.Errorf("placeholder title should upgrade to Preview, got %q", got)
	}
	if got := byID["renamed-session-22222222"].Title; got != "My Custom Session Name" {
		t.Errorf("custom rename must be preserved, got %q", got)
	}

	// Windows file:///C:/... WorkspaceURI decoding + Title precedence over Preview.
	winSessions, err := ListAgySessions("C:/code/phi")
	if err != nil {
		t.Fatalf("ListAgySessions windows: %v", err)
	}
	if len(winSessions) != 1 || winSessions[0].ID != "windows-session-33333333" || winSessions[0].Title != "Windows Fix" {
		t.Errorf("unexpected windows session result: %+v", winSessions)
	}
}

func TestAgyDefaultNameFollowsConversationUntilRenamed(t *testing.T) {
	root := filepath.Join(setupMockHome(t), ".gemini", "antigravity-cli")
	write := func(name, data string) {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("conversations/first.db", "opaque")
	write("history.jsonl", `{"workspace":"/repo","conversationId":"other","display":"Not this conversation"}
{"workspace":"/repo","conversationId":"first","type":"slash_command","display":"Switch model"}
{"conversationId":"first","display":"/resume"}
not json
{"conversationId":"first","display":"  Fix\n the  toolbar  "}
{"conversationId":"first","display":"Later message"}`)
	check := func(want string) {
		t.Helper()
		got, err := ListAgySessions("/repo")
		if err != nil || len(got) != 1 || got[0].Title != want {
			t.Fatalf("want title %q, got %+v, err %v", want, got, err)
		}
	}
	check("Fix the toolbar")
	metadata := func(title string) {
		write("cache/conversation_metadata.json", fmt.Sprintf(`{"conversations":{"first":{"summary":{"Preview":"Native preview","Title":%q}}}}`, title))
	}
	metadata("")
	check("Native preview")
	metadata("Toolbar fixes")
	check("Toolbar fixes")
	metadata("Toolbar alignment")
	check("Toolbar alignment")
	stored, err := LoadSessionMetaMap()
	if err != nil || stored["first"].Name != "" {
		t.Fatalf("derived title stored as a rename: %+v, %v", stored["first"], err)
	}
	if err := SaveAgySessionName("first", "My toolbar"); err != nil {
		t.Fatal(err)
	}
	metadata("Updated title")
	check("My toolbar")
}

func TestAgyRestoreTitle(t *testing.T) {
	item := Session{ID: "12345678-abcd", Title: "Toolbar alignment"}
	for _, saved := range []string{"", "+ Agy", "+ Antigravity", "Gemini session 12345678 01 Dec 2026"} {
		if got := AgyRestoreTitle(saved, item); got != item.Title {
			t.Errorf("restored %q as %q, want %q", saved, got, item.Title)
		}
	}
	for _, saved := range []string{"Custom", "Gemini session 12345678 notes", "Gemini session 87654321 01 Dec 2026"} {
		if got := AgyRestoreTitle(saved, item); got != saved {
			t.Errorf("changed saved name %q to %q", saved, got)
		}
	}
}

func TestListPiSessions_TitleParsing(t *testing.T) {
	cwd, sessionsDir := setupPiTestSessions(t)

	// Set up folder structure for pi sessions.
	if err := os.MkdirAll(sessionsDir, 0755); err != nil {
		t.Fatalf("Failed to create mock pi sessions directory: %v", err)
	}

	// Write session 1 with custom session_info name.
	sess1Path := filepath.Join(sessionsDir, "sess1.jsonl")
	sess1Content := piSessionHeader("sess1", cwd) + "\n" +
		`{"type":"session_info","name":"A premium Pi Session"}` + "\n"
	if err := os.WriteFile(sess1Path, []byte(sess1Content), 0644); err != nil {
		t.Fatalf("Failed to write mock session 1: %v", err)
	}

	// Write session 2 with user prompt fallback.
	sess2Path := filepath.Join(sessionsDir, "sess2.jsonl")
	sess2Content := piSessionHeader("sess2", cwd) + "\n" +
		`{"type":"msg","message":{"role":"user","content":[{"type":"text","text":"Show me antigravity code preset"}]}}` + "\n"
	if err := os.WriteFile(sess2Path, []byte(sess2Content), 0644); err != nil {
		t.Fatalf("Failed to write mock session 2: %v", err)
	}

	sessions, err := ListPiSessions(cwd)
	if err != nil {
		t.Fatalf("ListPiSessions failed: %v", err)
	}

	if len(sessions) != 2 {
		t.Fatalf("Expected 2 sessions, got %d", len(sessions))
	}

	var foundSess1, foundSess2 bool
	for _, s := range sessions {
		if s.ID == "sess1" {
			foundSess1 = true
			if s.Title != "A premium Pi Session" {
				t.Errorf("Expected title 'A premium Pi Session', got %q", s.Title)
			}
		} else if s.ID == "sess2" {
			foundSess2 = true
			if s.Title != "Show me antigravity code preset" {
				t.Errorf("Expected title 'Show me antigravity code preset', got %q", s.Title)
			}
		}
	}

	if !foundSess1 || !foundSess2 {
		t.Error("Did not find both expected sessions in results")
	}
}

func TestExtractPiSessionTitleUsesLatestNameWithoutFinalNewline(t *testing.T) {
	cwd, sessionsDir := setupPiTestSessions(t)
	path := filepath.Join(sessionsDir, "latest-name.jsonl")
	content := piSessionHeader("latest-name", cwd) + "\n" +
		`{"type":"session_info","name":"First name"}` + "\n" +
		`{"type":"session_info","name":"Latest name"}`
	if err := os.MkdirAll(sessionsDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
	if got := extractPiSessionTitle(path); got != "Latest name" {
		t.Fatalf("extractPiSessionTitle() = %q, want latest name", got)
	}
}

func TestExtractPiSessionTitlePreservesSessionAndTranscriptBytes(t *testing.T) {
	cwd, sessionsDir := setupPiTestSessions(t)
	path := filepath.Join(sessionsDir, "fallback.jsonl")
	content := piSessionHeader("fallback-id", cwd) + "\n" +
		`{"type":"session_info","name":"Old native name"}` + "\n" +
		`{"type":"message","id":"root","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"Useful fallback prompt"}]}}` + "\n" +
		`{"type":"session_info","name":null}`
	if err := os.MkdirAll(sessionsDir, 0755); err != nil {
		t.Fatal(err)
	}
	original := []byte(content)
	if err := os.WriteFile(path, original, 0644); err != nil {
		t.Fatal(err)
	}

	beforeTranscript, err := GetPiSessionTranscript(cwd, "fallback-id")
	if err != nil {
		t.Fatalf("GetPiSessionTranscript before extraction: %v", err)
	}
	if got := extractPiSessionTitle(path); got != "Useful fallback prompt" {
		t.Fatalf("extractPiSessionTitle() after native clear = %q", got)
	}
	afterTranscript, err := GetPiSessionTranscript(cwd, "fallback-id")
	if err != nil {
		t.Fatalf("GetPiSessionTranscript after extraction: %v", err)
	}
	if !reflect.DeepEqual(afterTranscript, beforeTranscript) {
		t.Fatalf("title extraction changed transcript output: before=%+v after=%+v", beforeTranscript, afterTranscript)
	}
	stored, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(stored, original) {
		t.Fatal("title extraction changed session-file bytes")
	}
}

func TestExtractPiSessionTitleRecoversAfterOversizedRecord(t *testing.T) {
	cwd, sessionsDir := setupPiTestSessions(t)
	path := writePiFixture(t, sessionsDir, "oversized.jsonl",
		piSessionHeader("oversized", cwd),
		strings.Repeat("x", maxPiTitleRecordBytes+1),
		`{"type":"session_info","name":"Recovered native name"}`,
	)
	if got := extractPiSessionTitle(path); got != "Recovered native name" {
		t.Fatalf("extractPiSessionTitle() after oversized record = %q", got)
	}
}

func TestListPiSessions_ValidatesCandidates(t *testing.T) {
	cwd, sessionsDir := setupPiTestSessions(t)
	otherCwd, err := filepath.Abs(filepath.Clean(filepath.Join(t.TempDir(), "other-worktree")))
	if err != nil {
		t.Fatal(err)
	}

	validPath := writePiFixture(t, sessionsDir, "valid.jsonl",
		piSessionHeader("valid-id", cwd),
		`{"type":"message","id":"root","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"valid"}]}}`,
	)
	if err := os.WriteFile(filepath.Join(sessionsDir, "empty.jsonl"), nil, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sessionsDir, "malformed.jsonl"), []byte("not json\n"), 0644); err != nil {
		t.Fatal(err)
	}
	writePiFixture(t, sessionsDir, "wrong-cwd.jsonl", piSessionHeader("wrong-cwd", otherCwd))
	writePiFixture(t, sessionsDir, "another-worktree.jsonl", piSessionHeader("another-worktree", otherCwd))
	if runtime.GOOS != "windows" {
		writePiFixture(t, sessionsDir, "case.jsonl", piSessionHeader("case", strings.ToUpper(cwd)))
	}
	if err := os.Mkdir(filepath.Join(sessionsDir, "directory.jsonl"), 0755); err != nil {
		t.Fatal(err)
	}

	symlinkTarget := filepath.Join(sessionsDir, "symlink-target.txt")
	if err := os.WriteFile(symlinkTarget, []byte(piSessionHeader("symlink", cwd)+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	symlinkPath := filepath.Join(sessionsDir, "symlink.jsonl")
	if err := os.Symlink(symlinkTarget, symlinkPath); err != nil {
		t.Logf("skipping symlink candidate: %v", err)
	}

	sessions, err := ListPiSessions(cwd)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 1 {
		t.Fatalf("expected only valid session, got %+v", sessions)
	}
	if sessions[0].ID != "valid-id" || sessions[0].SessionPath != validPath {
		t.Fatalf("unexpected validated session: %+v", sessions[0])
	}
	if !filepath.IsAbs(sessions[0].SessionPath) || sessions[0].Cwd != cwd {
		t.Fatalf("session path/CWD were not canonical: %+v", sessions[0])
	}

	for _, invalidCwd := range []string{"", "relative/worktree"} {
		if _, err := ListPiSessions(invalidCwd); err == nil {
			t.Fatalf("ListPiSessions(%q) should reject a non-absolute CWD", invalidCwd)
		}
	}
}

func TestListOpenCodeSessions_DBQuery(t *testing.T) {
	mockHome := setupMockHome(t)

	// Set up SQLite DB location folder.
	dbDir := filepath.Join(mockHome, ".local", "share", "opencode")
	if err := os.MkdirAll(dbDir, 0755); err != nil {
		t.Fatalf("Failed to create mock opencode database folder: %v", err)
	}

	dbPath := filepath.Join(dbDir, "opencode.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("Failed to open temporary sqlite db: %v", err)
	}
	defer db.Close()

	// Create tables matching opencode structure.
	_, err = db.Exec(`
		CREATE TABLE project (
			id TEXT PRIMARY KEY,
			worktree TEXT
		);
		CREATE TABLE session (
			id TEXT PRIMARY KEY,
			title TEXT,
			directory TEXT,
			project_id TEXT,
			parent_id TEXT,
			time_archived INTEGER,
			time_updated TEXT
		);
	`)
	if err != nil {
		t.Fatalf("Failed to initialise database tables: %v", err)
	}

	// Insert mock projects and sessions.
	_, err = db.Exec(`
		INSERT INTO project (id, worktree) VALUES ('proj1', '/mock/cwd');
		INSERT INTO project (id, worktree) VALUES ('proj2', '/mock/cwd');

		INSERT INTO session (id, title, directory, project_id, parent_id, time_archived, time_updated) 
		VALUES ('sess-db-1', 'Mock OpenCode Session 1', '', 'proj1', NULL, 0, '2026-05-31T07:57:06Z');

		INSERT INTO session (id, title, directory, project_id, parent_id, time_archived, time_updated) 
		VALUES ('sess-db-2', 'Mock OpenCode Session 2', '/mock/cwd', 'proj2', NULL, 0, '2026-06-01T12:00:00Z');

		INSERT INTO session (id, title, directory, project_id, parent_id, time_archived, time_updated) 
		VALUES ('sess-db-child', 'Child Session', '/mock/cwd', 'proj2', 'sess-db-2', 0, '2026-06-01T12:05:00Z');

		INSERT INTO session (id, title, directory, project_id, parent_id, time_archived, time_updated) 
		VALUES ('sess-db-archived', 'Archived Session', '/mock/cwd', 'proj2', NULL, 123456789, '2026-06-01T12:10:00Z');
	`)
	if err != nil {
		t.Fatalf("Failed to insert mock data: %v", err)
	}

	// Close database to flush writes.
	db.Close()

	sessions, err := ListOpenCodeSessions(context.Background(), "/mock/cwd")
	if err != nil {
		t.Fatalf("ListOpenCodeSessions failed: %v", err)
	}

	// Child sessions (where parent_id is not empty) must be excluded from results.
	if len(sessions) != 2 {
		t.Fatalf("Expected exactly 2 sessions, got %d: %v", len(sessions), sessions)
	}

	var foundSess1, foundSess2 bool
	for _, s := range sessions {
		if s.ID == "sess-db-1" {
			foundSess1 = true
			if s.Title != "Mock OpenCode Session 1" {
				t.Errorf("Expected title 'Mock OpenCode Session 1', got %q", s.Title)
			}
		} else if s.ID == "sess-db-2" {
			foundSess2 = true
			if s.Title != "Mock OpenCode Session 2" {
				t.Errorf("Expected title 'Mock OpenCode Session 2', got %q", s.Title)
			}
		}
	}

	if !foundSess1 || !foundSess2 {
		t.Error("Did not find both expected database sessions in results")
	}
}

// TestListOpenCodeSessions_CancelledContext (L6): a cancelled ctx must
// surface as context.Canceled from the QueryContext call — proof the M5a
// ctx-threading actually reaches db.QueryContext, not a lazily-ignored
// context.TODO() that would still satisfy L5's parent-span assertion.
func TestListOpenCodeSessions_CancelledContext(t *testing.T) {
	mockHome := setupMockHome(t)

	dbDir := filepath.Join(mockHome, ".local", "share", "opencode")
	if err := os.MkdirAll(dbDir, 0755); err != nil {
		t.Fatalf("Failed to create mock opencode database folder: %v", err)
	}
	dbPath := filepath.Join(dbDir, "opencode.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("Failed to open temporary sqlite db: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE session (id TEXT, title TEXT, directory TEXT, project_id TEXT, parent_id TEXT, time_archived INTEGER, time_updated TEXT); CREATE TABLE project (id TEXT, worktree TEXT);`); err != nil {
		t.Fatalf("Failed to initialise database tables: %v", err)
	}
	db.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err = ListOpenCodeSessions(ctx, "/mock/cwd")
	if err == nil {
		t.Fatal("expected an error from ListOpenCodeSessions with a pre-cancelled ctx")
	}
	if !errors.Is(err, context.Canceled) {
		t.Errorf("expected err to wrap context.Canceled, got: %v", err)
	}
}

func TestGetOpenCodeSessionTranscript_DBQuery(t *testing.T) {
	mockHome := setupMockHome(t)

	dbDir := filepath.Join(mockHome, ".local", "share", "opencode")
	if err := os.MkdirAll(dbDir, 0755); err != nil {
		t.Fatalf("Failed to create mock opencode database folder: %v", err)
	}

	dbPath := filepath.Join(dbDir, "opencode.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("Failed to open temporary sqlite db: %v", err)
	}
	defer db.Close()

	// Create tables matching opencode structure.
	_, err = db.Exec(`
		CREATE TABLE message (
			id TEXT PRIMARY KEY,
			data TEXT,
			session_id TEXT,
			time_created TEXT
		);
		CREATE TABLE part (
			id TEXT PRIMARY KEY,
			message_id TEXT,
			data TEXT,
			time_created TEXT
		);
	`)
	if err != nil {
		t.Fatalf("Failed to initialise database tables: %v", err)
	}

	// Insert mock message and parts
	_, err = db.Exec(`
		INSERT INTO message (id, data, session_id, time_created)
		VALUES ('msg1', '{"role":"user"}', 'sess-123', '2026-06-01T12:00:00Z');

		INSERT INTO message (id, data, session_id, time_created)
		VALUES ('msg2', '{"role":"assistant"}', 'sess-123', '2026-06-01T12:01:00Z');

		INSERT INTO part (id, message_id, data, time_created)
		VALUES ('part1', 'msg1', '{"type":"text","text":"hello from user"}', '2026-06-01T12:00:01Z');

		INSERT INTO part (id, message_id, data, time_created)
		VALUES ('part2', 'msg2', '{"type":"text","text":"hello from assistant"}', '2026-06-01T12:01:01Z');
	`)
	if err != nil {
		t.Fatalf("Failed to insert mock messages/parts: %v", err)
	}

	db.Close()

	messages, err := GetOpenCodeSessionTranscript(context.Background(), "sess-123")
	if err != nil {
		t.Fatalf("GetOpenCodeSessionTranscript failed: %v", err)
	}

	if len(messages) != 2 {
		t.Fatalf("Expected 2 messages, got %d", len(messages))
	}

	if messages[0].Role != "user" || messages[0].Text != "hello from user" {
		t.Errorf("Unexpected first message: %+v", messages[0])
	}

	if messages[1].Role != "assistant" || messages[1].Text != "hello from assistant" {
		t.Errorf("Unexpected second message: %+v", messages[1])
	}
}
