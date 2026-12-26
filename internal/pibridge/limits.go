package pibridge

import "time"

// Resource bounds from the reviewed plan (section 3.4). Change them only
// through a reviewed plan revision when acceptance behavior changes.
const (
	// ProtocolVersion is the only supported wire protocol version.
	ProtocolVersion uint32 = 1

	// maxHelloBytes bounds the application data of the first Hello message.
	maxHelloBytes = 16 * 1024
	// helloDeadline bounds the time from stream admission to a valid Hello.
	helloDeadline = 5 * time.Second
	// maxMetadataBytes bounds gRPC metadata (headers) per RPC.
	maxMetadataBytes = 8 * 1024
	// maxMessageBytes bounds one application message in either direction.
	maxMessageBytes = 256 * 1024
	// maxQueuedMessages bounds the outbound application queue per peer.
	maxQueuedMessages = 16
	// maxQueuedBytes bounds the outbound application queue bytes per peer.
	maxQueuedBytes = 256 * 1024
	// blockedSendTimeout stops a stream whose outbound write makes no
	// progress for this long.
	blockedSendTimeout = 5 * time.Second
	// maxJournalRecords bounds retained lifecycle records per runtime.
	maxJournalRecords = 64
	// shutdownDrainTimeout bounds gRPC drain before force-stop.
	shutdownDrainTimeout = 5 * time.Second

	// metadataTokenKey carries the hex-encoded per-process token.
	metadataTokenKey = "phi-pi-token"
	// metadataPaneKey carries the non-secret pane identity.
	metadataPaneKey = "phi-pi-pane"
	// metadataProcessKey carries the non-secret process identity.
	metadataProcessKey = "phi-pi-process"

	// CapabilityLifecycle is the lifecycle-event capability name.
	CapabilityLifecycle = "pi.lifecycle.v1"
	// CapabilityHistory is the on-demand editor-history capability name.
	CapabilityHistory = "pi.history.v1"
	// CapabilityModels is the on-demand model-list/switch capability name.
	CapabilityModels = "pi.models.v1"
	// CapabilityThinking is the native thinking read/set capability name.
	CapabilityThinking = "pi.thinking.v1"
	// CapabilityFastMode is psi's optional OpenAI Fast mode capability name.
	// Real Pi never advertises it; its absence hides the Fast mode control.
	CapabilityFastMode = "psi.fast-mode.v1"
	// CapabilityContext is the context-telemetry capability name.
	CapabilityContext = "pi.context.v1"
	// CapabilityCompact is the native-compaction capability name.
	CapabilityCompact = "pi.compact.v1"
	// CapabilityCompactV2 allows manual instructions and an active run or
	// queued input, fenced by the expected logical run id.
	CapabilityCompactV2 = "pi.compact.v2"
	// CapabilityReload is the native resource-reload capability name.
	CapabilityReload = "pi.reload.v1"
	// CapabilitySkills is the on-demand skill list/invocation capability name.
	CapabilitySkills = "pi.skills.v1"
	// CapabilityCommands is the on-demand host command-catalog capability
	// name. It is a distinct capability from CapabilitySkills: a peer
	// may offer skills without exposing its full command registry.
	CapabilityCommands = "pi.commands.v1"
	// CapabilitySyncboard is the fixed Syncboard REST capability.
	CapabilitySyncboard = "pi.syncboard.v1"
	// CapabilitySyncboardPush is the addressed-message injection capability.
	// Advertised separately from CapabilitySyncboard: reading the board and
	// accepting an injected turn are different hazards, and a host may offer
	// one without the other.
	CapabilitySyncboardPush = "pi.syncboard.push.v1"
	// maxPendingPushes bounds unacknowledged pushes retained per lease for a
	// post-reconnect resend. At the limit new work is refused rather than
	// queued or evicted: an unacknowledged message is the one thing this path
	// must not silently drop, and the caller keeps its own copy.
	maxPendingPushes = 32
	// maxPushMessageIDBytes bounds the idempotency key carried on the wire.
	maxPushMessageIDBytes = 128
	// CapabilityAttachments is the user-triggered native attachment capability.
	CapabilityAttachments = "pi.attachments.v3"
	// CapabilityState is the read-only live snapshot refresh capability.
	CapabilityState = "pi.state.v2"
	maxStatePending = 4
	// CapabilityTerminalRefresh is the live TUI repaint capability name.
	CapabilityTerminalRefresh = "pi.terminal-refresh.v1"
	// terminalRefreshDeadline bounds one repaint receipt wait. A repaint
	// is a local TUI operation, so a host silent for this long is
	// unknown, never a reason to wait or retry.
	terminalRefreshDeadline = time.Second
	// CapabilityTranscriptSearch is the bounded active-branch search capability.
	CapabilityTranscriptSearch = "pi.transcript-search.v2"

	// maxHistoryPending bounds history requests awaiting replies per
	// peer. Excess callers fail fast into fallback; the map never
	// grows under a wedged or silent extension.
	maxHistoryPending = 4
	// maxModelsPending bounds models and set-model requests awaiting
	// replies per peer, each. Excess callers fail fast; the maps
	// never grow under a wedged or silent extension.
	maxModelsPending = 4
	// maxThinkingPending bounds thinking list and set requests per peer,
	// each, independently.
	maxThinkingPending = 4
	maxThinkingLevels  = 7
	maxThinkingField   = 256
	maxThinkingLevel   = 16
	maxFastModePending = 4
	maxServiceTier     = 16

	// maxSkillsPending bounds skill list and invocation requests per
	// peer, each, independently. Excess callers fail fast; the maps
	// never grow under a wedged or silent extension.
	maxSkillsPending = 4
	// maxCommandsPending bounds command-catalog requests per peer. The
	// catalog is one read per pane object, so four is generous headroom.
	maxCommandsPending = 4
	// maxSyncboardPending bounds coordinator calls awaiting dispatch or response.
	maxSyncboardPending = 4
	// Syncboard values and responses stay below the bridge frame limit.
	MaxSyncboardValueBytes    = 64 * 1024
	MaxSyncboardResponseBytes = 192 * 1024
	// Syncboard responses preserve room for lifecycle traffic in the peer queue.
	syncboardLifecycleHeadroomBytes    = 16 * 1024
	syncboardLifecycleHeadroomMessages = 2
	// Attachment prompts are single-flight per Pi process. A second
	// request refuses rather than growing a prompt queue.
	maxAttachmentPending = 1
	// maxSkillEntries caps one skill list; a longer list is truncated
	// and flagged, never silently partial.
	maxSkillEntries = 200
	// maxSkillNameBytes and maxSkillDescriptionBytes are the wire
	// bounds for one skill entry, in UTF-8 bytes. Pi validates
	// character counts and only warns, so a loaded skill can exceed
	// them.
	maxSkillNameBytes        = 64
	maxSkillDescriptionBytes = 1024

	// Command-catalog bounds use the composer limits: 200 entries,
	// 128-byte names, 256-byte descriptions, all UTF-8. They are
	// narrower than the skill bounds on purpose: a menu row is a
	// display field, and the extension applies the same caps first.
	maxCommandEntries          = 200
	maxCommandNameBytes        = 128
	maxCommandDescriptionBytes = 256

	// Transcript search bounds mirror bonus/pi-phi/src/transcript-search.ts.
	maxTranscriptSearchPending = 2
	maxTranscriptSearchMatches = 50
	maxTranscriptSearchEntries = 256
	maxTranscriptQueryBytes    = 1024
	maxTranscriptQueryRunes    = 256
	maxTranscriptSnippetBytes  = 2048
	maxTranscriptIdentityBytes = 256
)
