package session

import (
	"bufio"
	"encoding/json"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/hypernewbie/phi/pkg/coders"
	"github.com/hypernewbie/phi/pkg/system"
)

var (
	agyBackslashRun = regexp.MustCompile(`\\+`)
	agyCwdPathRe    = regexp.MustCompile(`(?:[A-Za-z]:)?/[^"]*`)
)

// extractAgyCwdFromBrain recovers the workspace directory for a conversation
// from agy's own transcript log, which records a "Cwd" field per step. This is
// the authoritative source — history.jsonl / last_conversations.json only cover
// a handful of conversations. The path is double-escaped in the log
// (e.g. "Cwd":"\"C:\\\\code\\\\github\\\\vrhi\""), so collapse backslash runs to
// a single forward slash and pull out the path. Returns "" if the
// transcript is absent or has no Cwd.
func extractAgyCwdFromBrain(uuid string) string {
	p := expandHome("~/.gemini/antigravity-cli/brain/" + uuid + "/.system_generated/logs/transcript.jsonl")
	f, err := os.Open(p)
	if err != nil {
		return ""
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		idx := strings.Index(line, `"Cwd":`)
		if idx < 0 {
			continue
		}
		seg := agyBackslashRun.ReplaceAllString(line[idx:], "/")
		if m := agyCwdPathRe.FindString(seg); m != "" {
			return strings.TrimRight(filepath.ToSlash(m), "/")
		}
	}
	return ""
}

type SessionMeta struct {
	Name   string `json:"name"`
	SeenAt string `json:"seen_at"`
	Cwd    string `json:"cwd"`
}

type AgyMeta = SessionMeta

var agyMu sync.Mutex

func getMetaFilePath() string {
	return filepath.Join(system.PhiDataDir(), "sessions.json")
}

func LoadSessionMetaMap() (map[string]SessionMeta, error) {
	metaPath := getMetaFilePath()
	if err := os.MkdirAll(filepath.Dir(metaPath), 0755); err != nil {
		return nil, err
	}

	file, err := os.Open(metaPath)
	if os.IsNotExist(err) {
		return make(map[string]SessionMeta), nil
	} else if err != nil {
		return nil, err
	}
	defer file.Close()

	var m map[string]SessionMeta
	b, err := io.ReadAll(file)
	if err != nil {
		return nil, err
	}

	if len(b) == 0 {
		return make(map[string]SessionMeta), nil
	}

	if err := json.Unmarshal(b, &m); err != nil {
		// Return both the error AND an empty map: callers see the
		// corruption (so they can surface a "your sessions file is
		// unreadable" toast) but the loader still produces something
		// safe for the rest of the server to consume.
		return make(map[string]SessionMeta), err
	}

	return m, nil
}

func LoadAgyMetaMap() (map[string]AgyMeta, error) {
	return LoadSessionMetaMap()
}

func SaveSessionMetaMap(m map[string]SessionMeta) error {
	metaPath := getMetaFilePath()
	if err := os.MkdirAll(filepath.Dir(metaPath), 0755); err != nil {
		return err
	}

	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}

	return system.WriteFileAtomic(metaPath, b, 0644)
}

func SaveAgyMetaMap(m map[string]AgyMeta) error {
	return SaveSessionMetaMap(m)
}

func SaveSessionName(id string, name string) error {
	agyMu.Lock()
	defer agyMu.Unlock()

	m, err := LoadSessionMetaMap()
	if err != nil {
		return err
	}

	meta := m[id]
	meta.Name = name
	meta.SeenAt = time.Now().Format(time.RFC3339)
	m[id] = meta

	return SaveSessionMetaMap(m)
}

func SaveAgySessionName(id string, name string) error {
	return SaveSessionName(id, name)
}

func SaveSessionCwd(id string, cwd string) error {
	agyMu.Lock()
	defer agyMu.Unlock()

	m, err := LoadSessionMetaMap()
	if err != nil {
		return err
	}

	meta := m[id]
	meta.Cwd = cwd
	meta.SeenAt = time.Now().Format(time.RFC3339)
	m[id] = meta

	return SaveSessionMetaMap(m)
}

func SaveAgySessionCwd(id string, cwd string) error {
	return SaveSessionCwd(id, cwd)
}

// AfterSpawn lets providers record per-spawn side effects (agy's
// CWD sidecar, future per-coder hooks). Currently a no-op except
// for the agy case: agy's CLI doesn't reliably record the cwd at
// resume time, so we persist it in our sidecar so the next list
// scan can group the session correctly. Centralising this hook in
// the session package keeps the spawn handler free of provider-
// specific branches (R5).
func AfterSpawn(c coders.Coder, sessionID, cwd string) {
	if c.ID == "agy" && sessionID != "" && cwd != "" {
		_ = SaveAgySessionCwd(sessionID, cwd)
	}
}

type agyConversationMetadataFile struct {
	Conversations map[string]agyConversationMetadataEntry `json:"conversations"`
}

type agyConversationMetadataEntry struct {
	Summary *struct {
		Title         string   `json:"Title"`
		Preview       string   `json:"Preview"`
		WorkspaceURIs []string `json:"WorkspaceURIs"`
		Internal      bool     `json:"Internal"`
	} `json:"summary"`
	IsInternal bool `json:"is_internal"`
}

func loadAgyConversationMetadata() map[string]agyConversationMetadataEntry {
	metaPath := expandHome("~/.gemini/antigravity-cli/cache/conversation_metadata.json")
	b, err := os.ReadFile(metaPath)
	if err != nil || len(b) == 0 {
		return nil
	}
	var parsed agyConversationMetadataFile
	if err := json.Unmarshal(b, &parsed); err != nil {
		return nil
	}
	return parsed.Conversations
}

func agyFileURIToPath(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "file" {
		return ""
	}
	p := u.Path
	if u.Host != "" && !strings.EqualFold(u.Host, "localhost") {
		p = "//" + u.Host + p
	}
	// file:///C:/foo -> /C:/foo -> C:/foo
	if len(p) >= 3 && p[0] == '/' && ((p[1] >= 'A' && p[1] <= 'Z') || (p[1] >= 'a' && p[1] <= 'z')) && p[2] == ':' {
		p = p[1:]
	}
	p = filepath.ToSlash(p)
	if len(p) > 1 {
		p = strings.TrimRight(p, "/")
	}
	return p
}

func agyPlaceholderPrefix(id string) string {
	return "Gemini session " + id[:min(8, len(id))] + " "
}

func isDefaultAgyPlaceholderTitle(title, id string) bool {
	date, ok := strings.CutPrefix(title, agyPlaceholderPrefix(id))
	if !ok {
		return false
	}
	_, err := time.Parse("02 Jan 2006", date)
	return err == nil
}

// AgyRestoreTitle upgrades only generated tab labels on a verified resume.
func AgyRestoreTitle(saved string, item Session) string {
	if saved == "" || saved == "+ Agy" || saved == "+ Antigravity" || isDefaultAgyPlaceholderTitle(saved, item.ID) {
		return item.Title
	}
	return saved
}

// Only a Phi rename should pin the name. Recompute defaults on every list:
// agy can publish a preview first, then a title, then a native rename.
func agySessionTitle(id, name string, cm agyConversationMetadataEntry, prompt string, modified time.Time) string {
	if name != "" && !isDefaultAgyPlaceholderTitle(name, id) {
		return name
	}
	if cm.Summary != nil {
		if title := strings.TrimSpace(cm.Summary.Title); title != "" {
			return title
		}
		if preview := strings.TrimSpace(cm.Summary.Preview); preview != "" {
			return preview
		}
	}
	if prompt != "" {
		return prompt
	}
	if name != "" {
		return name
	}
	return agyPlaceholderPrefix(id) + modified.Format("02 Jan 2006")
}

func syncSessionCwdMappings(m map[string]SessionMeta) {
	syncSessionCwdMappingsWithMeta(m, loadAgyConversationMetadata())
}

// Collect first prompts during the existing history scan. Keep them out of
// sessions.json and match by conversation ID, never by workspace or recency.
func syncSessionCwdMappingsWithMeta(m map[string]SessionMeta, convMeta map[string]agyConversationMetadataEntry) map[string]string {
	prompts := make(map[string]string)
	// 1. Sync from last_conversations.json
	cachePath := expandHome("~/.gemini/antigravity-cli/cache/last_conversations.json")
	if b, err := os.ReadFile(cachePath); err == nil {
		var cacheMap map[string]string
		if err := json.Unmarshal(b, &cacheMap); err == nil {
			for dir, uuid := range cacheMap {
				if uuid == "" || dir == "" {
					continue
				}
				dir = filepath.ToSlash(dir)
				if meta, exists := m[uuid]; exists {
					if meta.Cwd == "" {
						meta.Cwd = dir
						m[uuid] = meta
					}
				} else {
					m[uuid] = SessionMeta{
						Cwd:    dir,
						SeenAt: time.Now().Format(time.RFC3339),
					}
				}
			}
		}
	}

	// 2. Sync from history.jsonl
	historyPath := expandHome("~/.gemini/antigravity-cli/history.jsonl")
	if file, err := os.Open(historyPath); err == nil {
		defer file.Close()
		readLines(file, func(line string) bool {
			var entry struct {
				Workspace      string `json:"workspace"`
				ConversationID string `json:"conversationId"`
				Type           string `json:"type"`
				Display        string `json:"display"`
			}
			if err := json.Unmarshal([]byte(line), &entry); err != nil || entry.ConversationID == "" {
				return true
			}
			id := entry.ConversationID
			if meta, exists := m[id]; meta.Cwd == "" && entry.Workspace != "" {
				meta.Cwd = filepath.ToSlash(entry.Workspace)
				if !exists {
					meta.SeenAt = time.Now().Format(time.RFC3339)
				}
				m[id] = meta
			}
			// agy 1.6 records regular prompts without a type and marks
			// slash commands separately. Older commands can be untyped.
			if prompts[id] == "" && entry.Type == "" {
				text := strings.TrimSpace(entry.Display)
				if text != "" && !strings.HasPrefix(text, "/") {
					prompts[id] = shortPromptTitle(text)
				}
			}
			return true
		})
	}

	// 3. Sync from cache/conversation_metadata.json (agy 1.5+ authoritative workspace URIs)
	for uuid, cm := range convMeta {
		if uuid == "" || cm.IsInternal || cm.Summary == nil || cm.Summary.Internal {
			continue
		}
		var ws string
		for _, uri := range cm.Summary.WorkspaceURIs {
			if p := agyFileURIToPath(uri); p != "" {
				ws = p
				break
			}
		}
		if ws == "" {
			continue
		}
		if meta, exists := m[uuid]; exists {
			if meta.Cwd == "" {
				meta.Cwd = ws
				m[uuid] = meta
			}
		} else {
			m[uuid] = SessionMeta{
				Cwd:    ws,
				SeenAt: time.Now().Format(time.RFC3339),
			}
		}
	}
	return prompts
}

func ListAgySessions(cwd string) ([]Session, error) {
	agyMu.Lock()
	defer agyMu.Unlock()

	convsDir := expandHome("~/.gemini/antigravity-cli/conversations")
	fi, err := os.Stat(convsDir)
	if os.IsNotExist(err) || (err == nil && !fi.IsDir()) {
		return []Session{}, nil
	}

	files, err := os.ReadDir(convsDir)
	if err != nil {
		return nil, err
	}

	m, err := LoadSessionMetaMap()
	if err != nil {
		m = make(map[string]SessionMeta)
	}

	convMeta := loadAgyConversationMetadata()

	prompts := syncSessionCwdMappingsWithMeta(m, convMeta)

	sessions := []Session{}
	activeUUIDs := make(map[string]bool)

	for _, f := range files {
		if f.IsDir() {
			continue
		}
		var uuid string
		if strings.HasSuffix(f.Name(), ".pb") {
			uuid = strings.TrimSuffix(f.Name(), ".pb")
		} else if strings.HasSuffix(f.Name(), ".db") {
			uuid = strings.TrimSuffix(f.Name(), ".db")
		} else {
			continue
		}

		activeUUIDs[uuid] = true

		// Skip internal subagent / swarm worker conversations recorded by agy.
		cm, hasCM := convMeta[uuid]
		if hasCM && (cm.IsInternal || (cm.Summary != nil && cm.Summary.Internal)) {
			continue
		}

		info, err := f.Info()
		if err != nil {
			continue
		}

		// Look up in sidecar metadata
		meta := m[uuid]

		// Recover the real workspace from agy's transcript log if we don't
		// already have one cached. This covers the bulk of conversations that
		// history.jsonl / last_conversations.json never recorded.
		if meta.Cwd == "" {
			if bc := extractAgyCwdFromBrain(uuid); bc != "" {
				meta.Cwd = bc
				m[uuid] = meta
			}
		}

		// Fallback for newly spawned sessions (created in the last 60 seconds)
		if meta.Cwd == "" && time.Since(info.ModTime()) < 60*time.Second {
			meta.Cwd = cwd
			m[uuid] = meta
		}

		// Filter by workspace. Normalize separators — git returns forward slashes
		// on Windows but agy may record backslashes.
		// Special sentinel "--no-workspace--": return only sessions with no cwd.
		// Otherwise: return sessions matching the given cwd (strict — no global
		// fallback for empty-cwd sessions so they don't pollute every worktree).
		if cwd == "--no-workspace--" {
			if meta.Cwd != "" {
				continue
			}
		} else if cwd != "" {
			if meta.Cwd == "" || NormalisePath(meta.Cwd) != NormalisePath(cwd) {
				continue
			}
		}

		sessions = append(sessions, Session{
			ID:          uuid,
			Title:       agySessionTitle(uuid, meta.Name, cm, prompts[uuid], info.ModTime()),
			Cwd:         meta.Cwd,
			Coder:       "agy",
			TimeUpdated: info.ModTime(),
		})
	}

	// Prune orphans from map if it exceeds 50,000 entries
	if len(m) > 50000 {
		pruned := make(map[string]SessionMeta)
		for k, v := range m {
			if activeUUIDs[k] {
				pruned[k] = v
			}
		}
		_ = SaveSessionMetaMap(pruned)
	} else if len(files) > 0 {
		// Persist workspace mappings, not derived titles.
		_ = SaveSessionMetaMap(m)
	}

	return sessions, nil
}
