package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"

	"github.com/hypernewbie/phi/pkg/session"
)

// piEvent is the shape of every pi stdout line (subset).
type piEvent struct {
	Type    string          `json:"type"`
	Message json.RawMessage `json:"message"`
}

type piResponse struct {
	ID      string          `json:"id"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   string          `json:"error"`
}

type getStateMetadata struct {
	state          State
	sessionFile    string
	sessionFileSet bool
	// nativeName is Pi's current session name, trimmed. An empty value covers a
	// missing, null, or blank field.
	nativeName string
}

func parseGetState(data json.RawMessage, current State) (getStateMetadata, bool) {
	// A JSON null or any non-object unmarshals into a zero struct without an
	// error, so reject it here: only a real object may seed the native name.
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return getStateMetadata{}, false
	}
	var value struct {
		Model *struct {
			Name string `json:"name"`
			ID   string `json:"id"`
		} `json:"model"`
		ThinkingLevel       *string `json:"thinkingLevel"`
		IsStreaming         *bool   `json:"isStreaming"`
		IsCompacting        *bool   `json:"isCompacting"`
		PendingMessageCount *int    `json:"pendingMessageCount"`
		SessionFile         *string `json:"sessionFile"`
		SessionID           *string `json:"sessionId"`
		SessionName         *string `json:"sessionName"`
	}
	if err := json.Unmarshal(data, &value); err != nil {
		return getStateMetadata{}, false
	}
	st := current
	var nativeName string
	if value.SessionName != nil {
		nativeName = strings.TrimSpace(*value.SessionName)
	}
	if value.Model != nil {
		if value.Model.Name != "" {
			st.Model = value.Model.Name
		} else if value.Model.ID != "" {
			st.Model = value.Model.ID
		}
	}
	if value.ThinkingLevel != nil {
		st.Thinking = *value.ThinkingLevel
	}
	// Psi emits agent_settled before releasing its worker. A get_state
	// reply can still report that worker, with no further idle event.
	// Use its flags for admission only; lifecycle events own Busy.
	if st.Agent != "psi" && (value.IsStreaming != nil || value.IsCompacting != nil) {
		streaming := st.Busy
		compacting := false
		if value.IsStreaming != nil {
			streaming = *value.IsStreaming
		}
		if value.IsCompacting != nil {
			compacting = *value.IsCompacting
		}
		st.Busy = st.Busy || streaming || compacting
	}
	if value.PendingMessageCount != nil {
		st.QueueDepth = *value.PendingMessageCount
		if st.QueueDepth < 0 {
			st.QueueDepth = 0
		}
	}
	if value.SessionFile != nil {
		return getStateMetadata{
			state:          st,
			sessionFile:    *value.SessionFile,
			sessionFileSet: true,
			nativeName:     nativeName,
		}, true
	}
	return getStateMetadata{state: st, nativeName: nativeName}, true
}

func mergeStatsMetadata(inst *Instance, resp piResponse) bool {
	var data struct {
		Tokens struct {
			Input      *int64 `json:"input"`
			Output     *int64 `json:"output"`
			CacheRead  *int64 `json:"cacheRead"`
			CacheWrite *int64 `json:"cacheWrite"`
		} `json:"tokens"`
		ContextUsage *struct {
			Tokens        *int64 `json:"tokens"`
			ContextWindow *int64 `json:"contextWindow"`
		} `json:"contextUsage"`
		Cost *float64 `json:"cost"`
	}
	if err := json.Unmarshal(resp.Data, &data); err != nil {
		return false
	}
	inst.updateState(func(state *State) bool {
		state.InputTokens = data.Tokens.Input
		state.OutputTokens = data.Tokens.Output
		state.CacheReadTokens = data.Tokens.CacheRead
		state.CacheWriteTokens = data.Tokens.CacheWrite
		state.Cost = data.Cost
		state.ContextUsedTokens = nil
		state.ContextWindowTokens = nil
		if data.ContextUsage != nil {
			state.ContextUsedTokens = data.ContextUsage.Tokens
			state.ContextWindowTokens = data.ContextUsage.ContextWindow
		}
		return true
	})
	return true
}

// CommandCatalogLimits mirror the composer limits in
// internal/pibridge and bonus/pi-phi/src/protocol.ts: 200 entries,
// 128-byte names, 256-byte descriptions, all UTF-8. Only the new
// catalog is bounded; the derived skill names follow the old
// unbounded projection.
const (
	maxCommandCatalogEntries = 200
	maxCommandNameBytes      = 128
	maxCommandDescBytes      = 256
)

// DecodeCommandsCatalog decodes one get_commands answer. A real
// commands array is required: missing, null, or malformed data leaves
// ok false, and a real commands: [] is a successful empty catalog.
// Names must be typed tokens (no whitespace, controls, or path
// separators); an overlong or unsafe description only omits its
// description field. The deduplicated skill-name projection follows
// the old rule and stays intact for the skills picker.
func DecodeCommandsCatalog(data json.RawMessage) (catalog []CommandInfo, skills []string, ok bool) {
	var parsed struct {
		Commands *[]struct {
			Source      string `json:"source"`
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"commands"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil || parsed.Commands == nil {
		return nil, nil, false
	}
	catalog = make([]CommandInfo, 0, min(len(*parsed.Commands), maxCommandCatalogEntries))
	skills = make([]string, 0)
	seen := make(map[string]struct{})
	catalogSeen := make(map[string]struct{})
	for _, command := range *parsed.Commands {
		if command.Source == "skill" && command.Name != "" {
			if _, dup := seen[command.Name]; !dup {
				seen[command.Name] = struct{}{}
				skills = append(skills, command.Name)
			}
		}
		// Stop growing the catalog at the cap; the answer stays
		// successful and the truncation is silent, because a menu row
		// is best-effort display data.
		if len(catalog) >= maxCommandCatalogEntries {
			continue
		}
		switch command.Source {
		case "extension", "prompt", "skill":
		default:
			continue
		}
		name := command.Name
		if _, dup := catalogSeen[name]; dup {
			// The first valid row of a duplicate name wins.
			continue
		}
		if name == "" ||
			strings.IndexFunc(name, unicode.IsSpace) >= 0 ||
			strings.ContainsAny(name, "/\\") ||
			strings.IndexFunc(name, func(r rune) bool {
				return r < 0x20 || r == 0x7f
			}) >= 0 ||
			len(name) > maxCommandNameBytes {
			continue
		}
		description := command.Description
		if len(description) > maxCommandDescBytes ||
			strings.IndexFunc(description, func(r rune) bool {
				return r < 0x20 || r == 0x7f
			}) >= 0 {
			description = ""
		}
		catalogSeen[name] = struct{}{}
		catalog = append(catalog, CommandInfo{
			Name: name, Description: description, Source: command.Source,
		})
	}
	return catalog, skills, true
}

func applyPiMetadata(inst *Instance, resp piResponse) getStateMetadata {
	if resp.Command == "get_state" {
		var metadata getStateMetadata
		inst.updateState(func(state *State) bool {
			parsed, ok := parseGetState(resp.Data, *state)
			if !ok {
				return false
			}
			*state = parsed.state
			metadata = parsed
			// Initialization-only hydration: the first valid snapshot seeds the
			// native name. Later snapshots update ordinary metadata only, so a
			// stale one cannot restore a name Pi already cleared, and a stale
			// seed persists until the next native event.
			//
			// shortcut: a name changed outside Phi's control gate can land after
			// a newer native event; upgrade when upstream serializes JSONL
			// commands in rpc-mode.js handleInputLine.
			inst.applyTitleLocked(state, func(src *titleSources) {
				if src.seeded {
					return
				}
				src.nativeName = parsed.nativeName
				src.seeded = true
			})
			return true
		})
		return metadata
	}
	switch resp.Command {
	case "get_session_stats":
		mergeStatsMetadata(inst, resp)
	}
	return getStateMetadata{}
}

// DecodeNewSessionResult is the single new_session decode rule shared by the
// read loop and the control caller: malformed or type-incompatible data and an
// explicit cancellation keep the old boundary; valid data with a false or
// missing flag (including {} or null) accepts.
func DecodeNewSessionResult(data json.RawMessage) (bool, error) {
	var result struct {
		Cancelled bool `json:"cancelled"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return false, err
	}
	return result.Cancelled, nil
}

func (m *Manager) applyPiResponse(inst *Instance, resp piResponse, origin string) {
	// A claimed reset invalidates once here, before its waiter resumes and
	// before the read loop accepts the next line. The originating command and
	// the response command must both be new_session.
	if origin == "new_session" && resp.Command == "new_session" {
		if cancelled, err := DecodeNewSessionResult(resp.Data); err == nil && !cancelled {
			m.UpdateSessionPath(inst, "")
			inst.commitReset()
			return
		}
	}
	metadata := applyPiMetadata(inst, resp)
	if resp.Command == "get_state" && metadata.sessionFileSet {
		m.UpdateSessionPath(inst, metadata.sessionFile)
		// An existing (resumed) session publishes its path immediately; a
		// fresh session's future file publishes nothing until Pi writes it.
		m.promoteSessionPath(inst)
	}
}

func publishPiRejection(inst *Instance, resp piResponse) {
	msg := "pi rejected " + resp.Command
	if resp.Error != "" {
		msg = "pi: " + resp.Error
	}
	inst.Emit(EvtStateChanged, nil, map[string]any{"error": msg})
}

// readLoop parses the child's JSONL stdout into sequenced events until EOF.
func (m *Manager) readLoop(inst *Instance) {
	defer inst.stdout.Close()
	for {
		line, ok, err := inst.sc.Next()
		if err != nil {
			// The child may still be running (e.g. an oversized line).
			// Stop it so Wait can eventually release its writer claim.
			inst.terminate("readError")
			return
		}
		if !ok {
			inst.OnExit("exit")
			return
		}
		if len(line) == 0 {
			continue
		}
		var ev piEvent
		if err := json.Unmarshal(line, &ev); err != nil {
			continue // non-JSON noise on stdout: skip, never crash the loop
		}
		m.handlePiEvent(inst, line, ev)
	}
}

var piEvtToPhi = map[string]string{
	"message_start":                 EvtMessageStart,
	"message_update":                EvtMessageUpdate,
	"message_end":                   EvtMessageEnd,
	"tool_execution_update":         EvtToolExecutionUpdate,
	"auto_retry_start":              EvtAutoRetryStart,
	"auto_retry_end":                EvtAutoRetryEnd,
	"compaction_end":                EvtCompactionEnd,
	"extension_error":               EvtExtensionError,
	"summarization_retry_scheduled": EvtSummarizationRetryScheduled,
	"summarization_retry_finished":  EvtSummarizationRetryFinished,
}

func (m *Manager) handlePiEvent(inst *Instance, line []byte, ev piEvent) {
	switch ev.Type {
	case "message_start", "message_update", "tool_execution_update":
		// Raw passthrough: message_update's assistantMessageEvent deltas and
		// tool execution updates are not captured by piEvent; the raw line IS
		// the payload. Copy because line aliases LineScanner's reusable buffer
		// and is overwritten by the next Scan; json.Unmarshal would copy
		// elsewhere but we don't unmarshal here.
		payload := append([]byte(nil), line...)
		inst.Emit(piEvtToPhi[ev.Type], nil, json.RawMessage(payload))
	case "message_end":
		var probe struct {
			Role         string          `json:"role"`
			Content      json.RawMessage `json:"content"`
			Details      json.RawMessage `json:"details"`
			ToolCallId   string          `json:"toolCallId"`
			ToolName     string          `json:"toolName"`
			IsError      *bool           `json:"isError"`
			StopReason   string          `json:"stopReason"`
			ErrorMessage string          `json:"errorMessage"`
		}
		_ = json.Unmarshal(ev.Message, &probe)
		msg := Message{
			Role:         probe.Role,
			Content:      probe.Content,
			Details:      probe.Details,
			ToolCallId:   probe.ToolCallId,
			ToolName:     probe.ToolName,
			IsError:      probe.IsError,
			StopReason:   probe.StopReason,
			ErrorMessage: probe.ErrorMessage,
		}
		// Data carries the authoritative message (rpc.md: message_end.message).
		inst.Emit(EvtMessageEnd, &msg, map[string]any{"message": ev.Message})
		// A user turn can fill an empty fallback once, after the authoritative
		// message publication. Later turns cannot replace a useful fallback.
		if probe.Role == "user" {
			if title := session.PiPromptTitle(probe.Content); title != "" {
				inst.updateState(func(state *State) bool {
					return inst.applyTitleLocked(state, func(src *titleSources) {
						if src.promptTitle == "" {
							src.promptTitle = title
						}
					})
				})
			}
		}
	case "session_info_changed":
		// Pi emits the native name before the matching command response. A
		// missing or null name is Pi's explicit clear; a malformed one changes
		// neither the name nor the seeded flag.
		var info struct {
			Name *string `json:"name"`
		}
		if err := json.Unmarshal(line, &info); err != nil {
			return
		}
		if info.Name == nil {
			inst.SetNativeName("")
			return
		}
		inst.SetNativeName(strings.TrimSpace(*info.Name))
	case "response":
		var resp piResponse
		if err := json.Unmarshal(line, &resp); err != nil || resp.ID == "" {
			return
		}
		waiter := inst.claimWaiter(resp.ID)
		if waiter == nil {
			return
		}
		if inst.Agent() == "psi" {
			if err := inst.checkPsiReply(line, resp, waiter.command); err != nil {
				waiter.result <- pendingResult{err: err}
				return
			}
			if resp.Command == "get_session_stats" {
				waiter.result <- pendingResult{response: resp}
				return
			}
		}
		if waiter.optional {
			// An optional waiter owns its metadata: the correlated
			// response is delivered verbatim, with no read-loop merge
			// and no published rejection event. The caller publishes
			// behind its own fence or stays silent.
			if resp.Command != waiter.command {
				waiter.result <- pendingResult{err: errors.New("unexpected optional Pi response command")}
			} else {
				waiter.result <- pendingResult{response: resp}
			}
			return
		}
		if resp.Success {
			// Correlated callers only complete after metadata and session ownership
			// have been made visible to StateCopy/SnapshotCopy subscribers.
			m.applyPiResponse(inst, resp, waiter.command)
		} else {
			publishPiRejection(inst, resp)
		}
		waiter.result <- pendingResult{response: resp}
	case "agent_start":
		inst.updateState(func(state *State) bool {
			if state.Busy {
				return false
			}
			state.Busy = true
			return true
		})
	case "agent_end":
		// Pi's settled event, not agent_end, owns the end of the active turn.
	case "agent_settled":
		// Pi has appended the finalized messages to its session file by the
		// time it settles, so the raw path (when present) is now file-backed.
		// Publish it before the idle-state update so subscribers that act on
		// the busy=false boundary already see the resume path.
		m.promoteSessionPath(inst)
		inst.settleAcceptedQueueItems()
		// agent_settled is the lifecycle boundary even when Busy was already
		// false; the stateChanged signal retires stale authoritative queue rows
		// in clients that never observed an agent_start edge.
		inst.updateState(func(state *State) bool {
			state.Busy = false
			return true
		})
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, _ = inst.Request(ctx, "get_session_stats", nil)
		}()
	case "compaction_start":
		inst.updateState(func(state *State) bool {
			if state.Busy {
				return false
			}
			state.Busy = true
			return true
		})
	case "compaction_end":
		// Compaction is still part of the active turn until Pi settles.
		// Order matters: the chat-pi client uses the EvtCompactionEnd
		// payload to surface error/aborted UIs (status bar text,
		// ephemeral red row); emitting it BEFORE ResetTranscript lets
		// the client render against the pre-reset state and avoids the
		// post-reset-hydrate double-application race. EvtCompactionEnd
		// is raw passthrough — msg=nil, snapshot untouched — and the
		// snapshot is only cleared by ResetTranscript immediately
		// after.
		payload := append([]byte(nil), line...)
		inst.Emit(EvtCompactionEnd, nil, json.RawMessage(payload))
		if inst.Agent() == "psi" {
			// Only a committed Psi compaction carries a result. An abort or
			// provider failure leaves the original transcript authoritative.
			var end struct {
				Result *struct{} `json:"result"`
			}
			if json.Unmarshal(line, &end) != nil || end.Result == nil {
				return
			}
		}
		inst.ResetTranscript()
	case "auto_retry_start", "auto_retry_end", "extension_error",
		"summarization_retry_scheduled", "summarization_retry_finished":
		// Raw passthrough: the chat-pi client owns all rendering for
		// these error/control surfaces (retry indicator, status bar
		// text, ephemeral row). We only forward the original JSONL
		// line so the client can read whichever fields pi sends
		// (attempt/maxAttempts, success/finalError, error, etc.).
		// Copy the buffer because line aliases LineScanner's reusable
		// slice and is overwritten by the next Scan.
		payload := append([]byte(nil), line...)
		inst.Emit(piEvtToPhi[ev.Type], nil, json.RawMessage(payload))
	case "extension_ui_request":
		m.handleExtensionUIRequest(inst, line)
	default:
		// Unknown pi events are ignored.
	}
}

func (m *Manager) handleExtensionUIRequest(inst *Instance, line []byte) {
	// pi-subagents drives its TUI fleet strip through setWidget on the
	// extension UI channel. The four blocking dialog methods are retained;
	// other supported fire-and-forget methods remain intentionally ignored.
	var req struct {
		ID          string   `json:"id"`
		Method      string   `json:"method"`
		Title       string   `json:"title"`
		Options     []string `json:"options"`
		Message     string   `json:"message"`
		Placeholder string   `json:"placeholder"`
		Prefill     string   `json:"prefill"`
		Timeout     int      `json:"timeout"`
		WidgetKey   string   `json:"widgetKey"`
		WidgetLines []string `json:"widgetLines"`
	}
	if err := json.Unmarshal(line, &req); err != nil {
		return
	}
	if isBlockingExtensionUIMethod(req.Method) {
		dialog := ExtensionUIDialog{
			ID:      req.ID,
			Method:  req.Method,
			Title:   req.Title,
			Timeout: req.Timeout,
		}
		switch req.Method {
		case "select":
			dialog.Options = req.Options
		case "confirm":
			dialog.Message = req.Message
		case "input":
			dialog.Placeholder = req.Placeholder
		case "editor":
			dialog.Prefill = req.Prefill
		}
		if !inst.retainExtensionUIDialog(dialog) {
			return
		}
		payload := append([]byte(nil), line...)
		inst.Emit(EvtExtensionUIRequest, nil, json.RawMessage(payload))
		return
	}
	if req.Method == "setWidget" && req.WidgetKey == "subagent-async" {
		// pi's rpc-mode serializes setWidget(key, undefined) with widgetLines
		// dropped by JSON.stringify, so a missing, empty, or [""] widgetLines
		// all mean "widget cleared" and emit nil data. The payload is
		// re-derived from the decoded WidgetLines string, never sliced from
		// line — the scanner reuses that buffer.
		if len(req.WidgetLines) == 0 || req.WidgetLines[0] == "" {
			inst.Emit(EvtSubagentFleet, nil, nil)
			return
		}
		const prefix = "PI_SUBAGENT_ASYNC_JSON:"
		if !strings.HasPrefix(req.WidgetLines[0], prefix) {
			return
		}
		remainder := json.RawMessage(req.WidgetLines[0][len(prefix):])
		if json.Valid(remainder) {
			inst.Emit(EvtSubagentFleet, nil, remainder)
		}
		return
	}
	if isKnownFireAndForgetExtensionUIMethod(req.Method) {
		return
	}
	// An unknown extension method may be blocking. Cancel it immediately so
	// Pi cannot remain stuck, while keeping the normal browser dialog path for
	// methods whose wire contract Phi understands.
	inst.cancelUnsupportedExtensionUI(req.ID)
}
