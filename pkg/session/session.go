package session

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/hypernewbie/phi/pkg/coders"
)

type Session struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Cwd         string    `json:"cwd"`
	Coder       string    `json:"coder"`
	SessionPath string    `json:"session_path,omitempty"`
	TimeUpdated time.Time `json:"time_updated"`
}

type Message struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

// shortPromptTitle keeps a one-line excerpt of up to 36 Unicode code points.
func shortPromptTitle(request string) string {
	request = strings.Join(strings.Fields(request), " ")
	codePoints := 0
	for index := range request {
		if codePoints == 36 {
			return request[:index] + "..."
		}
		codePoints++
	}
	return request
}

// readLines calls fn for each newline-terminated line until fn returns
// false, EOF, or a read error. Unlike bufio.Scanner it imposes no
// line-length cap: CLI transcripts routinely contain single lines over
// the 64KB scanner default (one large tool result), and a capped scan
// aborts there — silently dropping every title/meta line after it, so
// sessions flip to fallback names depending on their content.
func readLines(file *os.File, fn func(line string) bool) {
	r := bufio.NewReader(file)
	for {
		line, err := r.ReadString('\n')
		if line != "" {
			if !fn(line) {
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// Adapter is the contract every session-history backend implements
// (R5). List returns the conversations visible to the supplied CWD.
// Transcript returns the messages for one session ID, or
// ErrTranscriptUnsupported when the source has no transcript. Both
// honour ctx cancellation.
type Adapter interface {
	List(ctx context.Context, cwd string) ([]Session, error)
	Transcript(ctx context.Context, cwd, id string) ([]Message, error)
}

// ErrTranscriptUnsupported signals a session source that lists
// conversations but does not store a transcript the UI can render
// (e.g. claude_files today: history.jsonl is a session metadata log,
// not a transcript). Callers map this to a 400 with "unsupported".
var ErrTranscriptUnsupported = errors.New("session source has no transcript")

// ErrAdapterUnknown is returned by ListSessions/GetTranscript when
// the resolved coder declares an unknown session_source.
var ErrAdapterUnknown = errors.New("unknown session_source")

// AdapterFactory builds an Adapter from a resolved Coder, picking
// up typed sidecar options (ClaudeConfigDir, PiRoot, etc.) without
// touching global environment (R5).
type AdapterFactory func(c coders.Coder) Adapter

// adapterFactories is the closed set of named adapters. Adding a
// new adapter requires a code change here; the CoderPatch side only
// references the name.
var adapterFactories = map[string]AdapterFactory{
	"":                noneAdapter,
	"none":            noneAdapter,
	"opencode_sqlite": opencodeAdapter,
	"opencode_v2":     opencodeV2Adapter,
	"claude_files":    claudeAdapter,
	"pi_files":        piAdapter,
	"agy_files":       agyAdapter,
	"codex_sqlite":    codexAdapter,
}

func noneAdapter(c coders.Coder) Adapter { return noneAdapterImpl{c: c} }

type noneAdapterImpl struct{ c coders.Coder }

func (noneAdapterImpl) List(ctx context.Context, cwd string) ([]Session, error) {
	return []Session{}, nil
}
func (noneAdapterImpl) Transcript(ctx context.Context, cwd, id string) ([]Message, error) {
	return nil, ErrTranscriptUnsupported
}

func opencodeAdapter(c coders.Coder) Adapter { return opencodeAdapterImpl{} }

type opencodeAdapterImpl struct{}

func (opencodeAdapterImpl) List(ctx context.Context, cwd string) ([]Session, error) {
	return ListOpenCodeSessions(ctx, cwd)
}
func (opencodeAdapterImpl) Transcript(ctx context.Context, cwd, id string) ([]Message, error) {
	return GetOpenCodeSessionTranscript(ctx, id)
}

func claudeAdapter(c coders.Coder) Adapter {
	return claudeAdapterImpl{c: c}
}

type claudeAdapterImpl struct{ c coders.Coder }

// List threads a per-profile CLAUDE_CONFIG_DIR through to the
// internal listClaudeSessions helper. The public ListClaudeSessions
// (empty configDir) reads $CLAUDE_CONFIG_DIR at call time; we do
// NOT mutate os.Setenv — concurrent requests for two different
// profiles would race on the global env, and a panic in the
// adapter would leak the override. configDir is plumbed through
// the call chain instead. R5.
func (a claudeAdapterImpl) List(ctx context.Context, cwd string) ([]Session, error) {
	return listClaudeSessions(cwd, a.configDir())
}

// ListPage scans only the requested window instead of every transcript.
func (a claudeAdapterImpl) ListPage(ctx context.Context, cwd string, offset, limit int) ([]Session, error) {
	return listClaudeSessionsPage(cwd, a.configDir(), offset, limit)
}

func (a claudeAdapterImpl) configDir() string {
	if a.c.SidecarClaude != nil {
		return a.c.SidecarClaude.ConfigDir
	}
	return ""
}

func (claudeAdapterImpl) Transcript(ctx context.Context, cwd, id string) ([]Message, error) {
	return nil, ErrTranscriptUnsupported
}

func piAdapter(c coders.Coder) Adapter { return piAdapterImpl{c: c} }

type piAdapterImpl struct{ c coders.Coder }

func (a piAdapterImpl) List(ctx context.Context, cwd string) ([]Session, error) {
	return ListPiSessions(cwd)
}

// ListPage scans only the requested window instead of every session file.
func (a piAdapterImpl) ListPage(ctx context.Context, cwd string, offset, limit int) ([]Session, error) {
	return listPiSessionsPage(cwd, offset, limit)
}

func (a piAdapterImpl) Transcript(ctx context.Context, cwd, id string) ([]Message, error) {
	if id == "" {
		return nil, ErrTranscriptUnsupported
	}
	return GetPiSessionTranscript(cwd, id)
}

func agyAdapter(c coders.Coder) Adapter { return agyAdapterImpl{} }

type agyAdapterImpl struct{}

func (agyAdapterImpl) List(ctx context.Context, cwd string) ([]Session, error) {
	return ListAgySessions(cwd)
}
func (agyAdapterImpl) Transcript(ctx context.Context, cwd, id string) ([]Message, error) {
	return nil, ErrTranscriptUnsupported
}

// AdapterFor returns the registered adapter for a coder's
// SessionSource. Empty / "none" returns the no-op adapter.
func AdapterFor(c coders.Coder) (Adapter, error) {
	factory, ok := adapterFactories[c.SessionSource]
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrAdapterUnknown, c.SessionSource)
	}
	return factory(c), nil
}

// ListSessions routes a request through the adapter registry (R5).
// The caller must pass the resolved coder (Manager.Get result), not
// a coder ID — list semantics depend on the coder's typed options.
func ListSessions(ctx context.Context, c coders.Coder, cwd string) ([]Session, error) {
	a, err := AdapterFor(c)
	if err != nil {
		return nil, err
	}
	return a.List(ctx, cwd)
}

// ListSessionsPage returns one page of sessions, most recently updated
// first. limit <= 0 returns every session. Adapters that can scan only the
// requested window implement pagedLister; the rest are sliced after a full
// list.
func ListSessionsPage(ctx context.Context, c coders.Coder, cwd string, offset, limit int) ([]Session, error) {
	a, err := AdapterFor(c)
	if err != nil {
		return nil, err
	}
	if limit > 0 {
		if paged, ok := a.(pagedLister); ok {
			if offset < 0 {
				offset = 0
			}
			return paged.ListPage(ctx, cwd, offset, limit)
		}
	}
	sessions, err := a.List(ctx, cwd)
	if err != nil {
		return nil, err
	}
	SortSessions(sessions)
	return sliceSessions(sessions, offset, limit), nil
}

// pagedLister is implemented by adapters that can bound title parsing to the
// requested page instead of reading every session file.
type pagedLister interface {
	ListPage(ctx context.Context, cwd string, offset, limit int) ([]Session, error)
}

// SortSessions orders sessions most recently updated first.
func SortSessions(sessions []Session) {
	sort.SliceStable(sessions, func(i, j int) bool {
		return sessions[i].TimeUpdated.After(sessions[j].TimeUpdated)
	})
}

// sliceSessions applies offset/limit to an already sorted slice. limit <= 0
// returns the whole input regardless of offset.
func sliceSessions(sessions []Session, offset, limit int) []Session {
	if limit <= 0 {
		return sessions
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= len(sessions) {
		return sessions[:0]
	}
	end := offset + min(limit, len(sessions)-offset)
	return sessions[offset:end]
}

// GetTranscript routes through the adapter registry and converts
// ErrTranscriptUnsupported into a 400-mappable error.
func GetTranscript(ctx context.Context, c coders.Coder, cwd, id string) ([]Message, error) {
	a, err := AdapterFor(c)
	if err != nil {
		return nil, err
	}
	msgs, err := a.Transcript(ctx, cwd, id)
	if errors.Is(err, ErrTranscriptUnsupported) {
		return nil, err
	}
	return msgs, err
}

func expandHome(path string) string {
	if len(path) > 0 && path[0] == '~' {
		home, err := os.UserHomeDir()
		if err == nil {
			return filepath.Clean(filepath.Join(home, filepath.FromSlash(path[1:])))
		}
	}
	return filepath.Clean(path)
}

func parseRawTime(val interface{}) time.Time {
	if val == nil {
		return time.Now()
	}
	switch v := val.(type) {
	case int64:
		if v > 2000000000 { // milliseconds
			return time.Unix(v/1000, (v%1000)*1000000)
		}
		return time.Unix(v, 0)
	case int:
		v64 := int64(v)
		if v64 > 2000000000 {
			return time.Unix(v64/1000, 0)
		}
		return time.Unix(v64, 0)
	case float64:
		return time.Unix(int64(v), 0)
	case string:
		for _, layout := range []string{
			time.RFC3339,
			"2006-01-02 15:04:05",
			"2006-01-02T15:04:05Z",
		} {
			if t, err := time.Parse(layout, v); err == nil {
				return t
			}
		}
	}
	return time.Now()
}

// PlainPath removes the Windows extended-length ("verbatim") prefix from
// a path: `\\?\C:\work` -> `C:\work`, `\\?\UNC\srv\share` -> `\\srv\share`.
// Windows tools record this form when they path-resolve through the OS
// (Codex writes thread cwds via GetFinalPathNameByHandle) while the rest
// of phi works in ordinary paths. Strip it at the boundary so values
// that leave an adapter — session cwd, resume cwd — are the path a user
// would type. Both separators are accepted; non-verbatim inputs pass
// through untouched.
func PlainPath(p string) string {
	if len(p) < 4 || p[1] != p[0] || (p[0] != '\\' && p[0] != '/') || p[2] != '?' || p[3] != p[0] {
		return p
	}
	sep := string(p[0])
	rest := p[4:]
	if len(rest) >= 4 && strings.EqualFold(rest[:4], "UNC"+sep) {
		return sep + sep + rest[4:]
	}
	return rest
}

// NormalisePath cleans and standardises a workspace path for OS-agnostic comparisons.
func NormalisePath(p string) string {
	p = PlainPath(p)
	p = strings.ReplaceAll(p, "\\", "/")
	p = filepath.ToSlash(filepath.Clean(p))
	p = strings.TrimSuffix(p, "/")
	return strings.ToLower(p)
}
