/* Φ phi — Terminal & Tab Manager */

import type { FitAddon } from '@xterm/addon-fit';
import type { SearchAddon } from '@xterm/addon-search';
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { Terminal } from '@xterm/xterm';

import type { AppLike } from './types.js';
import type { SlashCatalogState, SlashTabLike } from './slash-autocomplete.js';
import { SlashAutocomplete } from './slash-autocomplete.js';

import { PTYWebSocket } from './ws.js';
import { modelRequestJson } from './model-request.js';
import { terminalSnapshot, resetTerminalState } from './terminal-state.js';
import { normalizePath } from './sessions.js';
import {
    projectWorktreeLabel,
    formatWorkspaceLabel,
    cpuLevel,
    worktreeGlyph,
    getTerminalActivityState,
    formatTerminalActivityTitle,
    buildSelfHud,
    formatHudLine,
    formatHudCpu,
    formatDurationMin,
    escapeHtml,
    isMacPlatform,
    tabShortcutDigit,
    isCoarseViewport,
    isCompactViewport,
    prefersInputBarFocus,
    terminalPreferredFontSize,
    responsiveTerminalFontSize,
    TERMINAL_TARGET_COLUMNS,
    openExternalLink,
    installTerminalLinkProvider,
    serverKey,
    getEmbeddedProfileId,
    getEmbeddedBackendOrigin,
    isAbortError,
} from './util.js';
import { SNAPSHOT_SCROLLBACK_ROWS } from './backend-store.js';
import {
    ThinkingPresetStore,
    thinkingPresetTokens,
    THINKING_PRESET_LEVELS,
} from './thinking-presets.js';
import {
    providerMarkFor,
    providerMarkUrlFor,
    thinkingGlyphFor,
} from './model-icons.js';
import {
    AttachmentStore,
    attachmentOwnerKey,
    type AttachmentOwnerRecord,
    type AttachmentSendState,
    type AttachmentUploadState,
    type StoredAttachmentItem,
} from './attachment-store.js';
import type { BackendScope } from './backend-scope.js';
import type { BackendStore, ScreenSnapshot, TabMeta } from './backend-store.js';
import type { TerminalInternals } from './terminal-state.js';
import type { ToastOptions } from './types.js';
import type { AttachCheckpoint, AttachHeadInfo, RefreshReceipt } from './ws.js';
import {
    applyBrandCpuTier,
    applyTerminalActivityIndicator,
} from './header-state.js';
import type { AttachmentItem } from './attachments.js';
import {
    formatAttachment,
    extractImageItems,
    extractImageFiles,
    uploadClipboardImage,
    uploadAttachmentItem,
    getAttachmentItemStatus,
    getAttachmentPiContext,
    type AttachmentPiContext,
    sendAttachmentPrompt,
    getAttachmentSendStatus,
    browseServerFiles,
    snapshotServerFile,
    newAttachmentID,
    AttachmentRequestError,
    formatChipName,
    attachmentRefusalNotice,
    type ServerFileListing,
    type AttachmentSendBody,
} from './attachments.js';
import {
    type BrowseResponse,
    type DirectoryTreeController,
    mountDirectoryTree,
} from './path-picker.js';
import {
    executeRecipe,
    recipeFor,
    isOpenCodeMini,
    openCodePaneMode,
    opencodeMiniRecipe,
    logoFor,
    inputMode,
    hasModelSwitch,
    getCoder,
    isShell,
    isAgyAutoEnterEligible,
} from './coders.js';
import {
    createSessionSearchBar,
    type SessionSearchBar,
} from './session-search.js';
import type {
    TranscriptSearchResult,
    TranscriptSearchUpdate,
} from './review-transcript.js';
import {
    mountRpcChat,
    rpcChatSend,
    rpcChatSendPsi,
    rpcChatSearch,
    rpcChatReveal,
    destroyRpcChat,
    getPiRpcStatus,
    getPiRpcControls,
    rpcChatModels,
    rpcChatThinkingLevels,
    rpcChatSetModel,
    rpcChatSetThinking,
    rpcChatReset,
    rpcChatCompact,
    rpcChatInterrupt,
    closePiSubagentViewer,
    rpcChatSetName,
    subscribePiRpcStatus,
    syncPiSubagentStrip,
} from './chat-pi/controller.js';
import { formatPiRpcStatus } from './chat-pi/render.js';
import { ACCENT_COLORS } from './theme.js';

export const DEFAULT_ANSI_THEME = {
    background: '#08080a',
    foreground: '#e4e3e9',
    cursor: '#7c6af7',
    cursorAccent: '#08080a',
    black: '#18181b',
    red: '#ef4444',
    green: '#22c55e',
    yellow: '#eab308',
    blue: '#3b82f6',
    magenta: '#a855f7',
    cyan: '#06b6d4',
    white: '#fafafa',
    brightBlack: '#71717a',
    brightRed: '#f87171',
    brightGreen: '#4ade80',
    brightYellow: '#facc15',
    brightBlue: '#60a5fa',
    brightMagenta: '#c084fc',
    brightCyan: '#22d3ee',
    brightWhite: '#ffffff',
};

// getTerminalTheme derives the xterm theme object for a tab.
// Normal tabs and tabs for unselected coders receive the standard
// ANSI palette with only cursor colour updated. When agy_theme_ansi
// is enabled and the coder is agy, ANSI accent slots (blue, cyan,
// magenta) harmonise with Phi's active accent theme while preserving
// semantic red/green/yellow indicators.
export function getTerminalTheme(
    coder: string,
    accentColorKeyOrHex: string | null | undefined,
    config: { agy_theme_ansi?: boolean } | null | undefined,
    activeThemeKey?: string | null,
    hasCustomBg?: boolean,
) {
    const isAgyThemed = coder === 'agy' && !!config?.agy_theme_ansi;
    const themeKey =
        activeThemeKey ||
        (typeof document !== 'undefined' &&
            document.documentElement?.getAttribute('data-theme-color')) ||
        'purple';
    const tokens = ACCENT_COLORS?.[themeKey as keyof typeof ACCENT_COLORS] ||
        ACCENT_COLORS?.purple || {
            accent: '#7c6af7',
            accentDim: '#5b4ec2',
            accentBright: '#9a8dfa',
        };
    const cursorColor =
        accentColorKeyOrHex ||
        (typeof document !== 'undefined' &&
            document.documentElement?.style?.getPropertyValue('--accent')) ||
        tokens.accent;

    const bgActive =
        hasCustomBg !== undefined
            ? !!hasCustomBg
            : typeof document !== 'undefined' &&
              !!document.body?.classList?.contains('has-terminal-bg');
    const background = bgActive
        ? 'rgba(0, 0, 0, 0)'
        : DEFAULT_ANSI_THEME.background;

    if (!isAgyThemed) {
        return {
            ...DEFAULT_ANSI_THEME,
            background,
            cursor: cursorColor,
        };
    }

    return {
        ...DEFAULT_ANSI_THEME,
        background,
        cursor: cursorColor,
        blue: tokens.accentDim,
        brightBlue: tokens.accentBright,
        cyan: tokens.accent,
        brightCyan: tokens.accentBright,
        magenta: tokens.accent,
        brightMagenta: tokens.accentBright,
        selectionBackground: `${tokens.accent}40`,
    };
}

// Control-key presets render as icons instead of their key name.
const PRESET_ICONS = {
    // ctrl+c — interrupt
    '\x03': '<rect x="5" y="5" width="14" height="14" rx="2"></rect>',
    // ctrl+d — end of input
    '\x04': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line>',
    // ctrl+o — expand output
    '\x0f': '<polyline points="7 15 12 20 17 15"></polyline><polyline points="7 9 12 4 17 9"></polyline>',
    // ctrl+p — menu
    '\x10': '<line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line>',
    // ctrl+l — clear screen
    '\x0c': '<path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path>',
};

const MOVED_PRESET_VALUES = new Set([
    '/quit\r',
    '/exit\r',
    '/resume\r',
    '/sessions\r',
    // The Models picker replaces the chip; the command stays in Cmds.
    '/model\r',
    // Native bridge execution with a turn-scoped queue; the PTY
    // paste stays as the bridge-free fallback only.
    '/reload\r',
]);

// Identity of a preset-row control across a full rebuild. Class plus title,
// not text: compact viewports rewrite the visible label. Both the capture and
// the restore must agree on this, so it lives in one place.
/** Resolve an element that `web/index.html` always ships. The cast states the
 *  layout contract; it does not create the element, so a partial DOM still
 *  yields null at runtime and fails on first use, as it always did. */
/** Map a chip's upload state onto the store's vocabulary. Chips staged
 *  before the store existed used `uploading`; the store only knows
 *  `attempted`. */
function storedUploadState(state: string | undefined): AttachmentUploadState {
    if (state === 'uploading') return 'attempted';
    if (
        state === 'waiting' ||
        state === 'attempted' ||
        state === 'ready' ||
        state === 'error' ||
        state === 'unknown'
    )
        return state;
    return 'waiting';
}

/** A parsed JSON body. Fields still need their own checks: the record only
 *  says the body was an object, never that a given field has a given shape. */
type JsonBody = Record<string, unknown>;

/** Read a parsed body as a record. A non-object body reads as empty, so a
 *  malformed reply takes the same path as a missing one. */
function jsonBody(value: unknown): JsonBody {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonBody)
        : {};
}

function chrome<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

function presetFocusSignature(el: Element) {
    const element = el as HTMLElement;
    return `${element.className}\u0000${element.title || ''}`;
}

// Pi thinking vocabulary, in display order. `max` is a distinct level
// from `xhigh` in the bridge protocol; keep both.
const PI_BRIDGE_THINKING_LEVELS = [
    'off',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
];

// Native Compact waits at most 125s in the browser against the
// server's 120s bound. Expiry reports unknown; it never cancels
// native provider work and never permits a replay.
const PI_BRIDGE_COMPACT_TIMEOUT_MS = 125_000;

// Native Reload waits at most 45s in the browser against the
// server's 30s bound. Expiry reports unconfirmed; it never cancels
// native work and never permits a replay.
const PI_BRIDGE_RELOAD_TIMEOUT_MS = 45_000;

// Fixed Reload reason vocabulary shared with the Go/wire contract.
// Only these words may reach the toast; anything else (including
// word-shaped provider text) is dropped, never rendered.
const PI_BRIDGE_RELOAD_REASONS = new Set([
    'duplicate',
    'stale',
    'busy',
    'queued',
    'compaction-active',
    'pending',
    'unavailable',
]);

// Versioned localStorage key prefix for one pane's Reload intent.
// Memory is authoritative; storage only restores uncertainty.
const PI_BRIDGE_RELOAD_STORE_PREFIX = 'phi.piBridge.reload.v1.';

// Fixed Compact reason vocabulary shared with the Go/wire contract.
// Only these words may reach the toast; anything else (including
// word-shaped provider text) is dropped, never rendered.
const PI_BRIDGE_COMPACT_REASONS = new Set([
    'duplicate',
    'stale',
    'busy',
    'queued',
    'compaction-active',
    'pending',
    'unavailable',
    'cancelled',
    'already-compacted',
    'error',
    'uncertain',
]);

// piBridgeContextNumber parses one context telemetry field: HTTP
// numbers and WS decimal strings land here. Missing, empty, null,
// boolean, or unparsable input is unknown (null), never zero.
function piBridgeContextNumber(raw: unknown) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string' && raw !== '' && /^\d+(\.\d+)?$/.test(raw)) {
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    }
    return null;
}

// piBridgeReadinessBool parses one readiness field: HTTP booleans
// and WS true/false strings land here. Anything else is unknown.
function piBridgeReadinessBool(raw: unknown) {
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    return null;
}

// piBridgeCapable feature-detects one bridge capability at the
// point of use: Pi PTY, live tab, current socket confirmed fresh,
// managed lease, connected peer, negotiated capability. Never
// sticky, never cached across reconnects. Module-level so the
// ordered-view key can use it without new prototype surface.
export function piBridgeCapable(
    tab: SlashTabLike | null | undefined,
    capability: string,
) {
    return (
        tab?.coder === 'pi' &&
        !tab.isDead &&
        !!tab.ws &&
        tab._piBridgeFresh === tab.ws &&
        tab.piBridge?.state === 'managed' &&
        tab.piBridge.connected === true &&
        Array.isArray(tab.piBridge.capabilities) &&
        tab.piBridge.capabilities.includes(capability)
    );
}

// piBridgeCompactReady is the one readiness predicate behind both the
// Compact control and the dispatch guard. The control never greys out
// a merely-busy action: it queues a press for the active turn or shows
// the reason, so only an already-running compaction is disabled. The
// reason is the control's title when it cannot act immediately.
function piBridgeCompactReady(view: PiBridgeView | null | undefined) {
    const known =
        typeof view?.generation === 'string' &&
        view.generation !== '' &&
        typeof view?.telemetry_revision === 'string' &&
        view.telemetry_revision !== '' &&
        typeof view?.compact_idle === 'boolean' &&
        typeof view?.compact_queued === 'boolean' &&
        typeof view?.compact_active === 'boolean' &&
        typeof view?.compact_pending === 'boolean';
    if (!known)
        return {
            ready: false,
            reason: 'Compact unavailable: unknown Pi state',
        };
    // A sampled idle flag does not override a logically running
    // runtime; an unknown (absent) running flag stays ready.
    if (view.compact_idle !== true || view.running === true)
        return { ready: false, reason: 'Compact unavailable: Pi is busy' };
    if (view.compact_queued === true)
        return {
            ready: false,
            reason: 'Compact unavailable: messages queued',
        };
    if (view.compact_active === true)
        return {
            ready: false,
            reason: 'Compact unavailable: compaction active',
        };
    if (view.compact_pending === true)
        return {
            ready: false,
            reason: 'Compact unavailable: compaction pending',
        };
    return { ready: true, reason: 'Compact via bridge' };
}

// piBridgeCompactReasonText turns the readiness predicate's stable
// diagnostic into a toast sentence; titles keep the precise form.
function piBridgeCompactReasonText(reason: string) {
    switch (reason) {
        case 'Compact unavailable: unknown Pi state':
            return 'Pi state is unknown';
        case 'Compact unavailable: Pi is busy':
            return 'Pi is busy';
        case 'Compact unavailable: messages queued':
            return 'Pi has queued messages';
        case 'Compact unavailable: compaction active':
            return 'A compaction is already running';
        case 'Compact unavailable: compaction pending':
            return 'A compaction is already pending';
        default:
            return reason.replace('Compact unavailable: ', '');
    }
}

// piBridgeReloadReady is the one readiness predicate behind the
// Reload dispatch guard. Only a complete sample with identity,
// run/context fences, and idle/no-pending state dispatches; every
// other shape reports its reason instead of guessing.
function piBridgeReloadReady(view: PiBridgeView | null | undefined) {
    const known =
        typeof view?.generation === 'string' &&
        view.generation !== '' &&
        typeof view?.telemetry_revision === 'string' &&
        view.telemetry_revision !== '' &&
        typeof view?.process_id === 'string' &&
        view.process_id !== '' &&
        typeof view?.run_id === 'string' &&
        view.run_id !== '' &&
        typeof view?.context_revision === 'string' &&
        view.context_revision !== '' &&
        typeof view?.reload_idle === 'boolean' &&
        typeof view?.reload_queued === 'boolean' &&
        typeof view?.reload_active === 'boolean' &&
        typeof view?.reload_compact_pending === 'boolean' &&
        typeof view?.reload_pending === 'boolean';
    if (!known)
        return {
            ready: false,
            reason: 'Reload unavailable: unknown Pi state',
        };
    // A sampled idle flag does not override a logically running
    // runtime; an unknown (absent) running flag stays ready.
    if (view.reload_idle !== true || view.running === true)
        return { ready: false, reason: 'Reload unavailable: Pi is busy' };
    if (view.reload_queued === true)
        return {
            ready: false,
            reason: 'Reload unavailable: messages queued',
        };
    if (view.reload_active === true)
        return {
            ready: false,
            reason: 'Reload unavailable: compaction active',
        };
    if (view.reload_compact_pending === true || view.reload_pending === true)
        return {
            ready: false,
            reason: 'Reload unavailable: operation pending',
        };
    return { ready: true, reason: 'Reload via bridge' };
}

// piBridgeReloadReasonText turns the readiness predicate's stable
// diagnostic into a toast sentence; statuses keep the precise form.
function piBridgeReloadReasonText(reason: string) {
    switch (reason) {
        case 'Reload unavailable: unknown Pi state':
            return 'Pi state is unknown';
        case 'Reload unavailable: Pi is busy':
            return 'Pi is busy';
        case 'Reload unavailable: messages queued':
            return 'Pi has queued messages';
        case 'Reload unavailable: compaction active':
            return 'A compaction is already running';
        case 'Reload unavailable: operation pending':
            return 'Another operation is already pending';
        default:
            return reason.replace('Reload unavailable: ', '');
    }
}

// piBridgeEqualRevAgrees compares the retained publication fields:
// an equal revision must agree on identity and telemetry, while
// connected alone may flip to propagate peer-down. Lifecycle fields
// (running, last_run, last_outcome) are deliberately NOT compared:
// the settled path mutates them without advancing the publication
// revision, so a same-revision peer-down carrying newer settlement
// metadata must still adopt availability.
function piBridgeEqualRevAgrees(
    current: PiBridgeView | null | undefined,
    view: PiBridgeView | null | undefined,
) {
    const text = (record: PiBridgeView | null | undefined, key: string) =>
        typeof record?.[key] === 'string' ? (record[key] as string) : '';
    const count = (record: PiBridgeView | null | undefined, key: string) =>
        typeof record?.[key] === 'number' ? (record[key] as number) : null;
    const flag = (record: PiBridgeView | null | undefined, key: string) =>
        typeof record?.[key] === 'boolean' ? (record[key] as boolean) : null;
    const caps = (record: PiBridgeView | null | undefined) =>
        (record?.capabilities || []).join(',');
    return (
        text(current, 'generation') === text(view, 'generation') &&
        text(current, 'model') === text(view, 'model') &&
        text(current, 'thinking_level') === text(view, 'thinking_level') &&
        text(current, 'service_tier') === text(view, 'service_tier') &&
        flag(current, 'service_tier_applies') ===
            flag(view, 'service_tier_applies') &&
        caps(current) === caps(view) &&
        count(current, 'context_tokens') === count(view, 'context_tokens') &&
        count(current, 'context_window') === count(view, 'context_window') &&
        count(current, 'context_percent') === count(view, 'context_percent') &&
        flag(current, 'compact_idle') === flag(view, 'compact_idle') &&
        flag(current, 'compact_queued') === flag(view, 'compact_queued') &&
        flag(current, 'compact_active') === flag(view, 'compact_active') &&
        flag(current, 'compact_pending') === flag(view, 'compact_pending') &&
        text(current, 'process_id') === text(view, 'process_id') &&
        text(current, 'run_id') === text(view, 'run_id') &&
        text(current, 'context_revision') === text(view, 'context_revision') &&
        text(current, 'reload_high_water') ===
            text(view, 'reload_high_water') &&
        flag(current, 'reload_idle') === flag(view, 'reload_idle') &&
        flag(current, 'reload_queued') === flag(view, 'reload_queued') &&
        flag(current, 'reload_active') === flag(view, 'reload_active') &&
        flag(current, 'reload_compact_pending') ===
            flag(view, 'reload_compact_pending') &&
        flag(current, 'reload_pending') === flag(view, 'reload_pending')
    );
}

// Shared "session done" chime. Constructing a new Audio per chime
// re-fetches bell.wav; one object per page is enough.
let doneChimeAudio: HTMLAudioElement | null = null;

// CODER_FAVICONS is a *fallback-only* map for UI pseudo-tabs
// (review, kanban, pi-rpc) that the registry does not advertise.
// Built-in coder favicons (opencode, claude, agy, pi, bash, pwsh)
// come from the registry via logoFor(id) — exported by coders.js.
// Keep this map only for entries the registry does not advertise.
const CODER_FAVICONS: Record<string, string> = {
    'pi-rpc': 'vendor/logos/pi.png',
    review: 'vendor/logos/review.png',
    kanban: 'vendor/logos/kanban.png',
};

// Automatic-reconnect retry policy: full-jitter exponential backoff.
// Attempt n (1-based) waits random(0, min(CAP, 1s * 2^(n-1))). Referenced by
// maybeAutoReconnect and the reconnect overlay's attempt counter.
const AUTO_RECONNECT_MAX_ATTEMPTS = 10;
const AUTO_RECONNECT_MAX_DELAY_MS = 20000;
// Floor under every redial. Full jitter alone can return ~0ms, which turned a
// flapping PTY into a near-instant hammer loop against the server.
const AUTO_RECONNECT_GRACE_MS = 1000;
// After the rapid budget is spent recovery does not end. One gentle probe
// keeps running while the page is visible, so a long outage heals without a
// click and a red banner never becomes a dead end.
const AUTO_RECONNECT_SLOW_RETRY_MS = 30000;
// At the cap, ask the server whether the pane still exists. A pane that is
// gone can never attach, so the tab must offer Restart instead of redialing
// forever.
const RECONNECT_PANE_PROBE_ATTEMPTS = 10;
// Gap between the steps of pi's /model sequence. Time only -- long enough for
// pi-tui to render the autocomplete before Esc dismisses it, and to settle
// after the dismissal before Enter commits.
const PI_MODEL_STEP_MS = 200;
// How long a socket must stay up before it counts as a successful connection
// rather than a failed attempt that happened to reach onopen.
const AUTO_RECONNECT_STABLE_MS = 5000;
// Ambient CPU sampling cadence. The reading only tints the header logo and
// fills one line of the hover HUD, so it is a coarse background refresh rather
// than a metric: 10s still catches sustained load, and the whole chain freezes
// while the tab is hidden or low power mode is on (see _cpuPollAllowed).
// Sampling costs the server ~1us; the request is the expense.
const CPU_POLL_INTERVAL_MS = 10000;

// Configuration for performance marks and the bounded screen-checkpoint
// pipeline: hot live stream plus cold recording fetch.
const PERF_SLOW_MS = 16;
// Client checkpoints ride a beacon so a navigation cannot abort them, and
// Chromium refuses a beacon body over 64 KiB. Every lane keeps its snapshot
// under this budget (JSON envelope, mouse-mode prefix, and text included), so
// a hide or unload upload is never dropped and a live one never needs the
// fetch fallback.
const CHECKPOINT_BYTES = 48 * 1024;
const MAX_WRITE_CHARS = 64 * 1024;
// Arrivals this fast are a replay or a transcript repaint (pi reprinting a
// resumed session, a large cat), not live output. Skipping frames keeps the
// reader from watching the whole buffer scroll past before they can read it.
const BURST_PAINT_SKIP_BYTES = 256 * 1024;
// Arrival is judged over this window: a replay delivers megabytes inside one
// window, live output does not.
const BURST_PAINT_SKIP_WINDOW_MS = 400;
// A stream that outlives this window reveals and paints normally: no pane may
// stay blank long enough to look hung.
const BURST_PAINT_SKIP_MAX_MS = 5000;
// A burst is over once its queue stays empty this long. Shorter pauses are
// chunking (a script writing in steps, a coalescing link), not the end.
const BURST_PAINT_SKIP_SETTLE_MS = 400;
// Once revealed, the pane stays readable for at least this long. A chunked
// producer (a script writing in steps, a coalescing link) looks quiet between
// chunks, and re-skipping on the next one would blank the pane in pulses.
const BURST_PAINT_SKIP_MIN_VISIBLE_MS = 1200;
// Full live scrollback, desktop and unset-mobile alike. The mobile lane
// below references this — never a second literal.
const LIVE_SCROLLBACK_ROWS = 10000;

/**
 * One background history/refresh recovery episode: a 10-second budget and
 * two bootstrap attempts, including the first. Replacement sockets and
 * HEAD adoptions never renew it; only a new episode does.
 */
const REPLAY_RECOVERY_BUDGET_MS = 10_000;
const REPLAY_RECOVERY_ATTEMPTS = 2;
// A phone checkpoint is an instant screen restore, not an archive copy.
// Older output remains in the recording and arrives through raw replay.
const PHONE_CHECKPOINT_ROWS = 256;
// The desktop lane carries the same intent with a little more history. The
// live buffer keeps LIVE_SCROLLBACK_ROWS rows; the snapshot starts at the
// visible screen plus this many and shrinks further to fit CHECKPOINT_BYTES.
const CHECKPOINT_SCROLLBACK_ROWS = 512;
// A bounded recording span can arrive in several positive-progress parts.
// No client byte/hash cache participates in recovery.
// After output stays quiet this long, the client uploads a screen
// checkpoint so the next attach restores instantly. A stream that never
// pauses uploads nothing: re-serializing the whole scrollback on a timer
// costs more than the snapshot is worth, and raw replay already covers a
// mid-stream attach.
const CHECKPOINT_QUIET_MS = 2000;

function isTerminalFindShortcut(e: KeyboardEvent) {
    return (
        e.type === 'keydown' &&
        !e.altKey &&
        !e.isComposing &&
        e.key?.toLowerCase() === 'f' &&
        ((e.ctrlKey && !e.metaKey && !e.shiftKey) ||
            (e.metaKey && !e.ctrlKey && !e.shiftKey) ||
            (e.ctrlKey && e.shiftKey && !e.metaKey))
    );
}

function isFindBarTarget(target: EventTarget | null) {
    return (
        typeof Element !== 'undefined' &&
        target instanceof Element &&
        target.closest('.find-bar') !== null
    );
}

// Each name written through these two helpers keeps at most one entry, so
// repeated tab selections and overlapping switches cannot grow the User
// Timing buffer without limit. termPerfMeasureSince below still appends
// directly and is deliberately unchanged.
export function termPerfMark(name: string) {
    try {
        if (typeof performance !== 'undefined' && performance.mark) {
            performance.clearMarks(`phi:${name}`);
            performance.mark(`phi:${name}`);
        }
    } catch (_e) {}
}
export function termPerfMeasureBetween(
    name: string,
    startTs: number,
    endTs: number | undefined = undefined,
) {
    try {
        if (
            typeof performance !== 'undefined' &&
            performance.measure &&
            typeof startTs === 'number'
        ) {
            const dur = (endTs ?? performance.now()) - startTs;
            performance.clearMeasures(`phi:${name}`);
            performance.measure(`phi:${name}`, {
                start: startTs,
                duration: dur,
            });
            return dur;
        }
    } catch (_e) {}
    return 0;
}
// Tablet-gate readout without devtools: one greppable console line per
// attach, one warn per genuinely slow fit. Remote-console copy-paste is
// the only measurement path on the weak device, so these stay terse.
// Exported for the threshold contract test; production import graph
// is unaffected.
export function termPerfLogSlowFit(
    ms: number,
    cols: number,
    rows: number,
    bufLen: number,
) {
    if (ms >= 50)
        console.warn(
            `[phi-perf] slow fit: ${ms.toFixed(0)}ms grid=${cols}x${rows} buf=${bufLen}`,
        );
}
function termPerfMeasureSince(name: string, startTime: number) {
    try {
        const dur = performance.now() - startTime;
        if (
            dur >= PERF_SLOW_MS &&
            typeof performance !== 'undefined' &&
            performance.measure
        )
            performance.measure(`phi:${name}`, {
                start: startTime,
                duration: dur,
            });
        return dur;
    } catch (_e) {
        return 0;
    }
}

// Redraw tracepoints. A redraw is anything that changes the grid or forces the
// renderer: a window resize, a panel resize, a tab reveal, an explicit
// refresh. Every one is recorded, fast or slow — this is the series a
// regression shows up in, and a threshold would hide its cheapest members.
//
// console.timeStamp writes a custom track into a DevTools trace and nothing
// else: no User Timing entry accumulates, so the bounded-buffer rule that
// governs termPerfMark does not apply, and a session without DevTools
// recording pays one feature check. The Performance panel draws the track
// only with Capture settings → Show custom tracks enabled.
const REDRAW_TRACE_MAX_MS = 3000;
const REDRAW_TRACE_TRACK = 'redraw';
function redrawTraceEmit(reason: string, startTs: number, endTs: number) {
    try {
        const stamp = (console as unknown as { timeStamp?: unknown }).timeStamp;
        if (typeof stamp !== 'function') return;
        // The performance panel reads start/end and draws the bar. Chrome
        // drops the optional trailing payload argument, so none is passed:
        // no per-redraw object is allocated for data nobody renders.
        stamp.call(
            console,
            reason,
            startTs,
            endTs,
            REDRAW_TRACE_TRACK,
            'phi',
            'primary',
        );
    } catch (_e) {}
}

/**
 * Inspects the terminal buffer around the cursor line to distinguish
 * between an actively running process (e.g. spinning animated spinners,
 * thinking indicators) vs a completed task resting at an interactive prompt.
 *
 * @param {import('@xterm/xterm').Terminal} term
 * @returns {{ hasSpinner: boolean, hasPrompt: boolean, promptLine: string }}
 */
export function detectTerminalBufferState(term: Terminal) {
    if (!term?.buffer?.active) {
        return { hasSpinner: false, hasPrompt: false, promptLine: '' };
    }

    const buffer = term.buffer.active;
    const cursorY = buffer.cursorY ?? 0;
    const baseY = buffer.baseY ?? 0;
    const currentLineIdx = baseY + cursorY;

    // Scan lines in the vicinity of the cursor (where spinners and prompts live)
    const startLine = Math.max(0, currentLineIdx - 4);
    const endLine = Math.min((buffer.length || 1) - 1, currentLineIdx + 2);

    let hasSpinner = false;
    let hasPrompt = false;
    let promptLine = '';

    // Braille patterns: universal CLI spinners (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏, ⣾⣽⣻⢿⡿⣟⣯⣷, ⠁⠂⠄⡀⢀⠠⠐⠈)
    // Geometric / circle / arrow spinners: ◐◓◑◒◜◝◞◟←↖↑↗→↘↓↙▖▘▝▗
    // Progress blocks: ▓▒░
    const SPINNER_CHARS_RE = /[\u2800-\u28FF◐◓◑◒◜◝◞◟▖▘▝▗←↖↑↗→↘↓↙▓▒░]/;

    // Active status keywords indicating work in flight
    const ACTIVE_STATUS_RE =
        /\b(?:thinking|running|executing|working|generating|searching|compiling|building|fetching|loading|installing|waiting|processing)\b/i;

    // Trailing word with ellipsis indicating continuous action: e.g. "Thinking…", "Running bash…"
    const ELLIPSIS_ACTION_RE = /\b[a-zA-Z]{3,}(?:…|\.{3})\b/;

    // Interrupt / cancel hints indicating the process is currently running
    const RUNNING_HINT_RE =
        /(?:esc to (?:interrupt|cancel)|ctrl\+c to (?:interrupt|cancel)|\([0-9.]+s\b)/i;

    // Interactive prompt regex (matches prompts waiting for user input):
    // e.g. ">", "> ", "│ > │", "$ ", "user@host:~$ ", "repo (main) ❯ ", "pi> ", "agy> ", "opencode> "
    const PROMPT_RE =
        /^\s*(?:[│|]\s*)?(?:[\w\s().@:~/-]+?[$#%❯>]|agy>|opencode>|pi>|claude>|[>❯$#%])\s*[│|]?\s*$/;

    // First, scan lines in the window for any active spinner or in-progress indicators
    for (let idx = startLine; idx <= endLine; idx++) {
        const lineObj = buffer.getLine?.(idx);
        if (!lineObj) continue;
        const lineText =
            typeof lineObj.translateToString === 'function'
                ? lineObj.translateToString(true)
                : String(lineObj);
        if (!lineText) continue;

        if (
            SPINNER_CHARS_RE.test(lineText) ||
            ACTIVE_STATUS_RE.test(lineText) ||
            ELLIPSIS_ACTION_RE.test(lineText) ||
            RUNNING_HINT_RE.test(lineText)
        ) {
            hasSpinner = true;
            break;
        }
    }

    // If an active spinner or in-progress indicator is found, the process is definitively spinning/running!
    if (hasSpinner) {
        return { hasSpinner: true, hasPrompt: false, promptLine: '' };
    }

    // Otherwise, check if the cursor line or the immediately preceding non-empty line is a prompt
    const candidateIndices = [currentLineIdx, currentLineIdx - 1];
    for (const idx of candidateIndices) {
        if (idx < 0 || idx >= (buffer.length || 0)) continue;
        const lineObj = buffer.getLine?.(idx);
        if (!lineObj) continue;
        const lineText =
            typeof lineObj.translateToString === 'function'
                ? lineObj.translateToString(true)
                : String(lineObj);
        if (!lineText) continue;

        if (PROMPT_RE.test(lineText)) {
            hasPrompt = true;
            promptLine = lineText;
            break;
        }
    }

    return { hasSpinner: false, hasPrompt, promptLine };
}

/** The live PTY socket a tab talks to. */
interface TabSocket {
    ws?: {
        readyState: number;
        close?(): void;
        send?(data: string): void;
    } | null;
    mode?: string;
    sendInput(data: string): boolean;
    sendBinaryInput?(data: string | Uint8Array): void;
    sendResize?(cols: number, rows: number): boolean;
    /** Resize plus one targeted Pi repaint request, correlated by ID. */
    sendRefreshResize?(cols: number, rows: number, requestId: string): boolean;
    /** WebSocket.OPEN / CLOSING / CLOSED, as the socket reports it. */
    readyState?: number;
    attach?(): void;
    detach?(): void;
    close?(): void;
    hold?(): void;
    release?(): void;
    adoptState?(frontier: number): void;
    requestSnapshot?(): void;
    markFrontierResolved?(): void;
    lastFrameEnd?: number;
    liveSeq?: number;
    pendingUTF8Bytes?: number;
    receivedThrough?: number;
    /** Switch held delivery to raw retention from `from`. */
    beginCapture?(from: number): boolean;
    /** Drop a retention window and return to discard. */
    abortCapture?(): void;
    /** Stop retaining raw spans; the attempt is abandoned. */
    discard?(): void;
    /** Close a retention window into the bytes it retained. */
    finishCapture?(
        from: number,
    ): { from: number; through: number; bytes: Uint8Array } | null;
    decoder?: TextDecoder;
    supportsGapRecovery?: boolean;
    /** Hot protocol: decode a source span with the socket's own decoder, so
     *  a checkpoint or replay never splits a UTF-8 sequence. */
    decodeOutput?(bytes: Uint8Array): string;
    applyGapPatch?(bytes: Uint8Array): void;
}

/** One chip in the staged strip. v2 items come from AttachmentStore and carry
 *  the persisted fields; items staged before that store existed carry the
 *  upload state instead. One strip renders both, so the record is the union. */
interface StagedAttachment extends Omit<AttachmentItem, 'source'> {
    /** v2 chips say where the bytes came from; chips staged before the store
     *  existed (and legacy drafts) carry the old upload vocabulary. */
    source?: 'device' | 'server' | 'drop' | 'paste';
    owner?: AttachmentOwnerRecord;
    uploadState?: string;
    errorReason?: string;
    phiAttachment?: boolean;
    file?: File | null;
    serverPath?: string;
    serverFingerprint?: string;
    mimeType?: string;
    _attachmentUploadPending?: boolean;
    _attachmentSnapshotPending?: boolean;
    _attachmentStatusPending?: boolean;
    _attachmentQueuedExplicit?: boolean;
}

/** One row of the Pi model menu. */
/** A tab's parked staged input, as persisted in localStorage. */
const psiOffline = 'Psi is not connected. Draft kept.';
const psiBusy = 'Psi is busy. Wait for it to finish, then send.';

interface PsiSend {
    id: string;
    text: string;
    state: 'pending' | 'uncertain' | 'refused';
}

interface SavedTabDraft {
    psiSend?: PsiSend;
    draft?: string;
    draftAttachments?: StagedAttachment[];
    pasteRecovery?: 'not_sent' | 'unconfirmed';
}

/** An open server-browser modal and the listing request it owns. */
interface AttachmentServerSelection {
    tab: TabInfo;
    owner: AttachmentOwnerRecord;
    scope: BackendScope | undefined;
    generation: number;
}

/** One page of a server directory listing, exactly as the bridge sends it. */
type AttachmentServerListing = ServerFileListing;

/** What one bridge round trip proved, once its reply was checked. */
interface BridgeOutcome {
    kind: string;
    reason?: unknown;
    /** The opaque id the server assigned when it accepted the work. */
    requestId?: string | null;
    /** The refusal means the capability is gone, not merely busy. */
    unavailable?: boolean;
    status?: string;
    detail?: string;
    retryable?: boolean;
}

/** The PTY-command thinking picker's view of one tab.
 *  `capable` is false when the bridge owns the picker instead. */
interface ThinkingFallbackContext {
    tab: TabInfo;
    paneId: string;
    socket: TabSocket | null | undefined;
    ownerId: string | undefined;
    capable: boolean;
}

/** A Pi skill row, as the picker filters and renders it. */
type PiSkillRow = PiSkillEntry;

/** A built-in coder preset row: the label and the text it sends. */
interface CoderPreset {
    name: string;
    value: string;
}

/** A user-defined quick command, as the dropup renders it. */
interface QuickCommandEntry {
    name: string;
    command?: string;
    coder?: string;
}

/** One entry of the server-side attachment browser. */
interface AttachmentServerEntry {
    kind: string;
    path: string;
    name?: string;
    size?: number;
    sizeBytes?: number;
    fingerprint?: string;
}

/** A bridge control frame: every field is optional because the server
 *  only sends the ones that changed. */
interface PiBridgeControl {
    type?: string;
    state?: PiBridgeView;
    settled?: { run?: unknown; generation?: string };
    title?: string;
    session?: string;
    model?: string;
    generation?: string;
    session_id?: string;
    pane_id?: string;
    /** Monotonic decimal-safe title revision from the bridge. */
    revision?: number;
    [key: string]: unknown;
}

/** One admitted write batch, and the source byte it completes. */
interface WriteRun {
    end: number;
    frontier?: number;
}

/** One attachment send in flight: frozen content, its owner, and the
 *  lifecycle state that decides whether it may still be dispatched. */
interface AttachmentSnapshot {
    id: string;
    pane: string;
    owner: AttachmentOwnerRecord;
    ownerKey: string;
    draftRevision: number;
    scope: BackendScope;
    context: AttachmentContextView;
    refreshContextBeforeDispatch?: boolean;
    explicit?: boolean;
    text: string;
    items: StagedAttachment[];
    state: string;
    outboxState: string;
    reason: string;
    /** A status read for this snapshot is in flight; one at a time. */
    _statusPending?: boolean;
}

/** The bridge-visible slice of the attachment context. */
/** The bridge-visible slice of the attachment context. Fields are optional:
 *  an older server omits them, and the UI reads presence, not shape. */
interface AttachmentContextView {
    process_id?: string | null;
    generation?: string | null;
    session_id?: string | null;
    leaf_id?: string | null;
    model?: { provider?: string; id?: string } | null;
    idle?: boolean | null;
    queued?: boolean | null;
    image_available?: boolean | null;
    /** The pane can take native attachments right now. */
    available?: boolean;
}

/** Runtime identity a skills request was made against. */
interface PiBridgeSkillsContext {
    paneId: string;
    tab: TabInfo;
    socket: TabSocket | null | undefined;
    seen: string;
    origin: PiBridgeOrigin | null;
}

/** Runtime identity a thinking request was made against. */
interface PiBridgeThinkingContext {
    tab: TabInfo;
    paneId: string;
    socket: TabSocket | null | undefined;
    generation: string | undefined;
    model: string;
}

/** Who answered a bridge dispatch. */
/** What one bridge answer names about the runtime that served it. */
interface PiBridgeOrigin {
    provider?: string;
    model?: string;
    processId?: string;
    process_id?: string;
    generation?: string;
    /** Did the request land on a runtime that could not serve it. */
    unavailable?: boolean;
    levels?: readonly string[];
}

/** A bridge dispatch still waiting for its reply. */
interface PiBridgeOperation {
    paneId?: string;
    name?: string;
    origin?: PiBridgeOrigin | null;
    tab?: TabInfo;
    socket?: TabSocket | null;
    intent?: unknown;
}

interface PiModelEntry {
    id?: string;
    provider?: string;
    model?: string;
    label?: string;
    group?: string;
    name?: string;
    context?: string;
}

/** One row of the Pi skill menu. */
interface PiSkillEntry {
    name?: string;
    description?: string;
    source?: string;
}

/** The snapshot parked for one staged-box recall cycle. */
interface PiRecallSnapshot {
    tab: TabInfo;
    socket: TabSocket | null;
    paneId: string;
    gen: string | undefined;
    cursor: number;
    cache?: string[];
    preCycleValue: string;
    pending:
        | {
              controller: AbortController;
              deferKey: string | null;
              timer: ReturnType<typeof setTimeout> | null;
          }
        | null
        | undefined;
}

/** Creation-time view overrides: a restored tab paints a cached screen
 *  instead of attaching, and Pi panes carry their launch mode. */
interface CreateTabOptions {
    /** Restoring a cached view: no PTY attach, no live frames. */
    live?: boolean;
    cachedScreen?: ScreenSnapshot | null;
    piMode?: string | null;
    /** Open this pane on a fresh screen instead of the retained prefix. */
    fresh?: boolean;
}

/** One `[sourceOffset, cols, rows]` resize marker inside a replay page. */
type ReplayResize = [number, number, number];

/** The header the server frames in front of each raw replay page. */
interface ReplayPageHeader {
    epoch: number;
    start: number;
    end: number;
    through: number;
    through_event_cursor: string;
    event_cursor: string;
    initial_cols: number;
    initial_rows: number;
    resizes?: ReplayResize[];
    history_incomplete?: boolean;
    ephemeral?: boolean;
    floor_event_cursor?: string;
    floor_cols?: number;
    floor_rows?: number;
    head_cols?: number;
    head_rows?: number;
}

/** Certified RAM-window metadata returned with an expired replay read. */
interface ReplayWindowMeta {
    epoch: number;
    oldest: number;
    head: number;
    floor_cols: number;
    floor_rows: number;
    head_cols: number;
    head_rows: number;
    floor_event_cursor: string;
    event_cursor: string;
}

/** Mirrors the chat module's `phi:pi-queue-recovery` event payload. */
interface QueueRecoveryDetail {
    paneId?: string;
    recovery?: { item?: { message?: string } | null } | null;
}

/** A live-pane resize marker, as the head frame carries it. */
interface ReplayGeometry {
    event_cursor?: string;
    cols?: number;
    rows?: number;
}

/** What one caller asks a replay read to respect. */
interface ReplayFences {
    signal?: AbortSignal;
    deadline?: number;
    /** Fence the read at an attach-head event cursor. */
    throughCursor?: string;
    /** Continue the server's marker chain from a previous page. */
    afterCursor?: string;
    /** Ask for the newest span instead of an exact window. */
    latest?: boolean;
    /** An explicit end when the caller cannot name a cursor. */
    requestThrough?: number;
}

/** One admitted replay page: raw bytes plus the geometry they paint under. */
interface ReplayPage {
    start: number;
    end: number;
    through: number;
    throughCursor: string;
    byteLength: number;
    bytes: Uint8Array;
    readonly text: string;
    resizes: ReplayResize[];
    initCols: number;
    initRows: number;
    historyIncomplete: boolean;
    ephemeral: boolean;
    endCursor?: string;
}

/** One native reload that is still waiting for an answer. */
interface PiReloadOp {
    tab: TabInfo;
    ws: TabSocket | null;
    generation: string | undefined;
    paneId: string;
    intentId: string | undefined;
    controller: AbortController;
    timer: ReturnType<typeof setTimeout> | null;
}

/** One native bridge request that is still waiting for an answer. */
interface PiCompactOp {
    tab: TabInfo;
    ws: TabSocket | null;
    generation: string | undefined;
    paneId: string;
    controller: AbortController;
    timer: ReturnType<typeof setTimeout> | null;
}

/** One open tab. Created in `createTab`, mutated in place for its whole
 *  lifetime. */
export interface TabInfo {
    paneId: string;
    sessionId: string;
    title: string;
    coder: string;
    workspace: string;
    cwd: string;
    opencodeMode: string | null;
    piMode: string | null;
    term: Terminal;
    fitAddon: FitAddon | null;
    searchAddon: SearchAddon | null;
    serializeAddon: SerializeAddon | null;
    tabEl: HTMLDivElement;
    termContainer: HTMLDivElement;
    loaderEl: HTMLElement | null;
    directMode: boolean;
    isDead: boolean;
    /** A hot attach is waiting for its replay/catch-up before live. */
    awaitingReplay?: boolean;
    isBusy: boolean;
    isAttention: boolean;
    isAtBottom: boolean | undefined;
    isBtop: boolean;
    pinned: boolean;
    marked: boolean;
    hasStarted: boolean;
    draft: string;
    draftAttachments: StagedAttachment[];
    psiSend?: PsiSend;
    psiEdit?: number;
    pasteRecovery?: 'not_sent' | 'unconfirmed';
    lastOutputAt: number | undefined;
    userTaskActive: boolean;
    userTaskStartTime: number | null;
    busyStartTime: number | null;
    writeBuffer: string;
    writePending: boolean;
    userFollowBottom: boolean;
    paneEpoch: number | undefined;
    paneOldest: number | undefined;
    queuedSeq: number | undefined;
    drainedSeq: number | undefined;
    loadHistoryBtn: HTMLButtonElement;
    scrollToBottomBtn: HTMLButtonElement | null;
    ws: TabSocket | null;
    _piTitleRevision: number;
    _termOpened: boolean;
    _ckptEnabled: boolean;
    _detachedCache?: boolean;
    _cachedScreen?: { ansi?: string; cols: number; rows: number } | null;

    // Per-coder role flags, set once at creation.
    isReview: boolean;
    isKanban: boolean;
    isChatRpc: boolean;

    // Persistence and connection recovery.
    sessionPath: string | null;
    tabId?: string;
    id?: string;
    promptHistory: string[];
    chatHistoryCursor: number;
    chatHistoryPreCycleValue: string | undefined;
    exitCode?: number | null;
    finalizing?: boolean;
    softClosing: boolean;
    softCloseStartedAt: number | null;
    softCloseTimer: ReturnType<typeof setTimeout> | null;
    softCloseToast: HTMLElement | null;
    autoReconnectTimer: ReturnType<typeof setTimeout> | null;
    autoReconnectPending: boolean;
    reconnectWatchdogTimer: ReturnType<typeof setTimeout> | null;
    reconnectStableTimer: ReturnType<typeof setTimeout> | null;
    reconnectAttempts: number;
    reconnectInFlight: boolean;
    /** Gentler probe used after the rapid retry budget is spent. */
    _slowReconnectTimer?: ReturnType<typeof setTimeout> | null;
    /** A credential refresh is running before this tab may dial. */
    _credentialWait?: boolean;
    /** Identifies the newest dial; older waits and callbacks are inert. */
    _dialGen?: number;
    /** One in-flight pane-existence probe after repeated failures. */
    _paneProbe?: Promise<void> | null;
    /** A restart owns its tab until the replacement pane is provisioned. */
    _restartInFlight?: boolean;
    _resyncNeeded?: boolean;
    /** Last queued or server-certified grid, scoped to its socket. */
    _sizedGrid?: { ws: TabSocket | null; cols: number; rows: number };
    _piBridgeState?: unknown;
    _slashCatalog?: SlashCatalogState;
    autoEnterActive?: boolean;
    _autoEnterTimer?: ReturnType<typeof setInterval> | null;
    _autoEnterIntervalMs?: number;
    _piBridgeLive?: boolean;
    /** Bridge snapshot: null before provision, undefined once dropped. */
    piBridge: PiBridgeView | null | undefined;

    // Viewport follow and the anti-spam guard.
    isAtBottomPrev?: boolean;
    isSpammingBottom?: boolean;
    spamInterval: ReturnType<typeof setInterval> | null;
    stopSpamTimeout: ReturnType<typeof setTimeout> | null;
    spamScrollY: number | undefined;
    lastScrollY?: number;
    _pendingForceResize?: boolean;
    _pendingPanelFit?: boolean;
    _panelFitRAF: number | null;
    _panelObserver: ResizeObserver | null;
    _openFallbackTimer: ReturnType<typeof setTimeout> | null;
    _writeRetryTimer: ReturnType<typeof setTimeout> | null;
    _ckptTimer: ReturnType<typeof setTimeout> | null;

    // Bootstrap, checkpoints, attachment recovery.
    _bootstrapGate: Promise<void> | null;
    _piRpcCompactQueued?: boolean;
    _inputRestriction: string;
    _attachmentNotice: string;
    _attachmentPendingSnapshot: AttachmentSnapshot | null;
    _attachmentRestorePending: string | null;
    _attachmentRecoveryAttempt: number;
    _attachmentContextController: AbortController | null;
    _attachmentContext: AttachmentContextView | null;
    _attachmentContextOwnerKey: string | null;
    _attachmentContextPending: string | null;
    _attachmentContextNeedsRefresh: boolean;
    _attachmentConflict: boolean;
    _attachmentDurable: boolean;
    _attachmentDraftOwner: AttachmentOwnerRecord | null;
    _attachmentEditVersion: number;
    _attachmentIngestActive: number;
    _attachmentLastSubmitted: AttachmentSnapshot | null;
    _attachmentPendingPersists: Map<string, number>;
    _attachmentPersistChain: Promise<unknown> | null;
    _attachmentRecoveryTimer: ReturnType<typeof setTimeout> | null;
    _attachmentRestoredOwnerKey: string | null;
    _attachmentRevision: number;

    _bootstrapGen: number;
    /** Burst paint-skip: start time while a replay/repaint burst owns the paint. */
    _burstPaintSkip: number | undefined;
    /** The busy pill shown while the burst paints nothing. */
    _burstPaintSkipEl?: HTMLElement;
    /** Set after a burst expires or a gesture cancels it; cleared at quiet. */
    _burstPaintSkipCooldown?: boolean;
    /** Arrival-rate window: bytes received since the window opened. */
    _burstWindowStart?: number;
    _burstWindowBytes?: number;
    /** Deferred settle: a burst reveals once the queue stays empty. */
    _burstRevealTimer?: ReturnType<typeof setTimeout> | null;
    /** Last time a burst handed the pane back; gates the next skip. */
    _burstRevealedAt?: number;
    /** Independent deadline: a stalled parser must not leave the pane hidden. */
    _burstMaxTimer?: ReturnType<typeof setTimeout> | null;
    _drainWaiters: Array<() => void>;
    _gapInFlight: boolean;
    /** Set while the history mixin owns the screen: input and repaints change. */
    _historyParsing?: boolean;
    /** The socket whose HTTP bridge view is still authoritative; any other
     *  socket (or none) means the view is stale. Compared by identity. */
    _piBridgeFresh: TabSocket | null;
    /** The bridge runtime generation, a u64 decimal string. */
    _piBridgeGeneration: string;
    _piBridgeLastRun: unknown;
    _piBridgeRev: bigint | null;
    _piBridgeFastDowngradeGen?: string;
    _piBridgeFastDowngradeSeq?: bigint;
    _piCompactQueued: {
        ws: TabSocket | null;
        generation: string | undefined;
        lastRun: string;
    } | null;
    _piReloadIntent: PiReloadIntent | null;
    /** Last transcript search: reused when query, socket and bridge agree. */
    _piTranscriptSearchCache?: {
        query: string;
        generation: string;
        socket: TabSocket | null | undefined;
        results: readonly TranscriptSearchResult[];
        complete: boolean;
        capped: boolean;
        index: number;
    };
    /** Gate satisfied once, then dropped: bootstrap ordering, not state. */
    _pendingBootstraps?: Array<Promise<unknown>>;
    /** Restart banner held until the attach bootstrap paints the new screen. */
    _pendingResetBanner?: string | null;
    _pendingViewport: (() => void) | null;
    /** Deferred xterm-viewport wiring: the viewport only exists post-open. */
    _postOpenHooks?: Array<(term: Terminal) => void>;
    /** True while a client-side repaint emits buffer changes of its own. */
    _ownBufferReset?: boolean;
    /** Window key (epoch:head:cols x rows) of the last completed repaint. */
    _redrawnKey?: string;
    /** Repaints completed in this lifetime; a repeated window is suppressed. */
    _redraws?: number;
    /** Manual Refresh Console forces one more repaint of the same window. */
    _forceRedraw?: boolean;
    /** Floor already reported to the user, so the note is shown once. */
    _truncationShown?: number;
    /** Attach-provided cursor at the certified floor (v3). */
    _floorCursor?: string;
    /** Bounded Pi-repaint recovery episode; carried across replacement sockets. */
    _recovery?: {
        deadline: number;
        attempts: number;
        suppressFastPath: boolean;
        socket?: TabSocket | null;
    } | null;
    _attachHead?: AttachHeadInfo;
    _limitedRecovery?: boolean;
    /** In-flight repaint request for this attach, if any. */
    _refreshRequest?: {
        id: string;
        socket: TabSocket | null;
        gen: number;
        head: number;
        dispatched: boolean;
        timer: ReturnType<typeof setTimeout> | null;
    } | null;
    /** Set when the next bootstrap must request one Pi repaint. */
    _piRefreshNext?: boolean;
    /** Per-tab repaint correlation counter. */
    _refreshSeq?: number;
    /** Bounded repaint log: one entry per decision, newest last. */
    _redrawLog?: Array<{ outcome: 'painted' | 'suppressed'; key: string }>;
    /** Measured panel box, used to decide whether a resize needs a refit. */
    _panelBox?: { width: number; height: number } | null;
    /** App root height at the last measured panel box. */
    _panelRootHeight?: number;
    _pasteRecoveryUnsaved?: boolean;
    _terminalPaste?: { text: string; outcome: string } | null;
    _viewportIntentSeq?: number;
    _perfAttachAt: number;
    _perfWrote: boolean;
    /** Pending redraw span: when its paint work started, and why it was
     * asked for. */
    _redrawTraceAt?: number;
    _redrawTraceReason?: string;
    _streamDecoder: TextDecoder | null;
    softCloseCountdownTimer: ReturnType<typeof setTimeout> | null;
    writeRuns: WriteRun[] | undefined;
    /** Replay bookkeeping: the cursor this pane has admitted so far. */
    _replayCursor?: string | null;
    /** The grid the replay started under, restored on adopt. */
    _replayBaseline?: { cols: number; rows: number } | null;
    /** This view is painting retained history, not the live head. */
    _replayHistorical?: boolean;
    /** This pane has painted a fresh (non-restored) screen. */
    _freshReplay?: boolean;
    /** The attach head a historical replay must stay behind. */
    _historicalReplayFence?: { head: number; cursor: string } | null;
    /** An exit drain is in flight: final output before the tab dies. */
    _exitDrain?: Promise<void> | null;
    /** A restart notice waits for the new screen to paint. */
    _pendingRestartNotice?: boolean;
    /** The server rejected this pane's terminal protocol version. */
    _protocolBlocked?: boolean;
    /** Pane epochs whose durability warning was already surfaced. */
    _durabilityNoted?: Record<number, boolean>;
    /** The inline replay progress pill, while one is shown. */
    _replayProgressEl?: HTMLElement | null;
    /** The user asked to stop replaying and show live output. */
    _replayCancel?: boolean;
    /** Aborts the in-flight replay read on cancel or teardown. */
    _replayAbort?: AbortController | null;
}

/** The queued Pi reload this tab is waiting on. */
interface PiReloadIntent {
    v?: number;
    id?: string;
    phase?: string;
    paneId?: string;
    processId?: string | null;
    generation?: string | null;
    /** A u64 decimal string, as the server stamps it. */
    pubRev?: string;
    runId?: string | null;
    contextRevision?: string | null;
    requestId?: string | null;
    [key: string]: unknown;
}

/** The bridge snapshot a Pi PTY tab carries. */
interface PiBridgeView {
    model?: string;
    title?: string;
    rev?: number;
    session?: string;
    capabilities?: string[];
    generation?: string;
    thinking_level?: string;
    service_tier?: string;
    service_tier_applies?: boolean;
    context_tokens?: number;
    context_window?: number;
    /** A u64 decimal string, as the server stamps it. */
    telemetry_revision?: string;
    run_id?: string | null;
    context_revision?: string | null;
    process_id?: string | null;
    [key: string]: unknown;
}

/** xterm's public typings stop above the parser/viewport internals this
 *  module reads. `internals()` is the single cast that reaches them. */

function internals(term: Terminal | null | undefined): TerminalInternals {
    return (term ?? {}) as TerminalInternals;
}

/** Two renderers, two cell metrics. The DOM renderer keeps the fractional
 *  advance it measures (8.4 px at the default 14 px font); the WebGL renderer
 *  quantizes it to whole device pixels. A tab switch disposes the GL addon to
 *  release its framebuffer and re-creates it on return, so each switch
 *  proposed the grid through the other renderer: five columns either way, a
 *  real PTY resize, SIGWINCH, and a full application repaint with no layout
 *  change behind it. Quantize at the measurement boundary with WebGL's
 *  floor-width/ceil-height rules. CharSizeService can then compare equal
 *  values normally; accessor-based quantization would report a font change on
 *  every measure because the raw result never equals the stored value. */
export function pinCharMetrics(term: Terminal): void {
    const service = internals(term)._core?._charSizeService;
    const strategy = service?._measureStrategy;
    if (!service?.measure || !strategy?.measure) return;
    const measure = strategy.measure.bind(strategy);
    const quantize = (value: number, round: (value: number) => number) => {
        if (!(value > 0)) return value;
        const dpr = window.devicePixelRatio || 1;
        return round(value * dpr) / dpr;
    };
    strategy.measure = () => {
        const size = measure();
        return {
            width: quantize(size.width, Math.floor),
            height: quantize(size.height, Math.ceil),
        };
    };
    // open() measured before this hook was installed. Replace those raw
    // values now; later font and display changes use the wrapped strategy.
    service.measure();
}

export class TabManager {
    // Declared explicitly: TypeScript does not infer instance fields from
    // constructor assignments, and every member below is part of the shape
    // the mixins, the settings view, and app.ts read.
    app: AppLike;
    /** paneId -> TabInfo. */
    tabs: Map<string, TabInfo>;
    activePaneId: string | null;

    tabsContainer: HTMLElement;
    terminalsWrapper: HTMLElement;
    inputBarContainer: HTMLElement;
    inputTextArea: HTMLTextAreaElement;
    attachmentStrip: HTMLElement | null;
    attachmentStatus: HTMLElement | null;
    attachInputBtn: HTMLElement | null;
    attachmentFileInput: HTMLInputElement | null;
    attachmentPhotoInput: HTMLInputElement | null;
    attachmentCameraInput: HTMLInputElement | null;
    attachmentSourceDropup: HTMLElement | null;
    attachmentServerModal: HTMLElement | null;
    attachmentServerTree: HTMLElement | null;
    attachmentServerStatus: HTMLElement | null;
    /** One server-browser session: a listing belongs to the modal that
     *  opened it, so a generation bump drops every pending answer. */
    _attachmentServerGeneration!: number;
    _attachmentServerSelection!: AttachmentServerSelection | null;
    _attachmentServerEntries!: Map<string, AttachmentServerEntry>;
    /** The mounted directory tree for one modal session. */
    _attachmentServerTree!: DirectoryTreeController | null;
    /** Last good listing per owner+path, alive across modal sessions. */
    _attachmentServerMemory!: Map<
        string,
        { at: number; listing: AttachmentServerListing }
    >;
    selfHudEl: HTMLElement | null;
    sendInputBtn: HTMLElement | null;
    agyAutoEnterBtn: HTMLButtonElement | null;
    _autoEnterClock: {
        setInterval: typeof setInterval;
        clearInterval: typeof clearInterval;
    };
    cancelInputBtn: HTMLElement | null;
    sessionSearchBtn: HTMLButtonElement | null;
    copyInputBtn: HTMLElement | null;
    thinkingVisibilityBtn: HTMLButtonElement | null;
    directModeToggle: HTMLButtonElement;
    presetsContainer: HTMLElement;
    piRpcStatusBar: HTMLElement | null;
    ctrlTBtn: HTMLElement | null;
    brandEl!: HTMLElement | null;

    attachmentStore: AttachmentStore;
    _attachmentStorageWarning: string | null;
    _attachmentPickerOwner: {
        tab: TabInfo;
        scope: BackendScope | undefined;
        owner: AttachmentOwnerRecord;
    } | null;
    _attachmentServerDialog: DirectoryTreeController | null;
    _attachmentServerCache: Map<string, unknown>;
    _attachmentRequestScopes: Map<
        string,
        { scope: BackendScope; controller: AbortController }
    >;
    stagedAttachments: StagedAttachment[];

    lastCpuPercent: number | null;
    lastCpuSampleAt: number;
    cpuPollTimer: ReturnType<typeof setTimeout> | null;
    idlePollTimer: ReturnType<typeof setInterval> | null;
    _lastWindowW: number;
    _lastWindowH: number;
    _windowResizeTimeout!: ReturnType<typeof setTimeout> | null;
    _presetsCompact: boolean;
    isResizing!: boolean;
    restoringTabs!: boolean;

    /** Newest-first prompt history, as /api/n/recent returns it. */
    _historyCache: Array<{ ts?: string; cwd?: string; text: string }>;
    _historyCursor: number;
    _historyCwd: string;
    _historyLoaded: boolean;
    _historyPreCycleValue: string | undefined;
    _piRecall: PiRecallSnapshot | null;
    _slashMenu: SlashAutocomplete | null;

    selfHudOpen: boolean;
    selfHudCloseTimer: ReturnType<typeof setTimeout> | null;
    _closeSelfHudNow?: () => void;
    _bannerDismissed!: boolean;
    _dismissedCount!: number;

    _contentBannerEl!: HTMLElement | null;
    _hieroPreview!: HTMLElement | null;
    _hieroPreviewSourceEl!: HTMLElement | null;
    _hieroPreviewGlyph!: HTMLElement;
    _hieroPreviewTitle!: HTMLElement;
    _hieroPreviewLabel!: HTMLElement;
    _hieroPreviewPath!: HTMLElement;
    _hieroPreviewCount!: HTMLElement;
    _hieroPreviewStatus!: HTMLElement;
    _restoringReaderAnchor!: boolean;

    _dragScrollDir!: number;
    _dragScrollVel!: number;
    _dragScrollRaf!: number | null;
    dragSourceId!: string | null;

    thinkingPresetStore: ThinkingPresetStore | null;
    _thinkingAllVisible: Map<string, boolean>;
    _piRpcThinkingPending: {
        paneId: string;
        level: string;
        context?: PiBridgeThinkingContext | null;
    } | null;
    _piRpcResetPending: Set<string>;
    _piRpcCompactPending!: Set<string>;
    _piRpcMenuRequest: number;
    _piBridgeThinkingMenuRequest: number;
    _piRpcModels: PiModelEntry[] | null;
    _piRpcModelsNote: string | null;
    _piRpcModelMemory: Map<
        string,
        { models: PiModelEntry[]; truncated: boolean }
    >;
    _piRpcModelNextByPane: Map<
        string,
        {
            paneId: string;
            coder: string;
            provider: string;
            modelId: string;
        }
    >;
    _piRpcModelInflight: Map<
        string,
        { paneId: string; provider: string; modelId: string }
    >;
    /** The pick this tab is waiting on; cleared by its settle path. */
    _reloadArmed!: boolean;
    _piRpcModelPending!: {
        paneId: string;
        provider: string;
        modelId: string;
    } | null;
    _piRpcModelQuery: string;
    _piRpcModelExpandedGroup: string | null;
    _piRpcModelAutoOpened: boolean;
    _piRpcFavorites: Set<string>;
    _piRpcFavoritesLoaded: boolean;
    _piRpcStatusUnsubscribe: (() => void) | null;

    _piBridgeSkills: PiSkillEntry[] | null;
    _piBridgeSkillQuery: string;
    _piBridgeSkillsTruncated: boolean;
    _piBridgeSkillsUnavailable: boolean;
    _piBridgeSkillsStale: boolean;
    _piBridgeSkillsRequest: number;
    _piBridgeSkillsContext: PiBridgeSkillsContext | null;
    _piBridgeSkillPending: Map<string, unknown>;
    _piBridgeFastModePending: Set<string>;
    _piBridgeModelsTruncated!: boolean;
    _piBridgeModelsUnavailable!: boolean;
    /** The Pi RPC skills search box's current filter (lowercased). */
    _piRpcSkillQuery = '';
    /** Panes whose socket protocol is older than this client needs. */
    _protocolBlockedTabs?: Set<TabInfo>;
    /** A queue-recovery listener is installed for the page lifetime. */
    _queueRecoveryListening = false;
    _piBridgeCompactPending!: Map<string, PiCompactOp>;
    _piReloadPending!: Map<string, PiReloadOp>;
    _piReloadSeq: number | undefined;

    lastInputValue: string;

    constructor(app: AppLike) {
        this.app = app;
        this.tabs = new Map(); // paneId -> TabInfo
        this.activePaneId = null;

        this.tabsContainer = chrome<HTMLElement>('tabs-container');
        this.terminalsWrapper = chrome<HTMLElement>('terminals-wrapper');
        this.inputBarContainer = chrome<HTMLElement>('input-bar-container');
        this.inputTextArea = chrome<HTMLTextAreaElement>('input-textarea');
        this.attachmentStrip = document.getElementById('attachment-strip');
        this.attachmentStatus = document.getElementById('attachment-status');
        this.attachInputBtn = document.getElementById('attach-input-btn');
        this.attachmentFileInput = chrome<HTMLInputElement>(
            'attachment-file-input',
        );
        this.attachmentPhotoInput = chrome<HTMLInputElement>(
            'attachment-photo-input',
        );
        this.attachmentCameraInput = chrome<HTMLInputElement>(
            'attachment-camera-input',
        );
        this.attachmentSourceDropup = document.getElementById(
            'attachment-source-dropup',
        );
        this.attachmentServerModal = document.getElementById(
            'attach-server-modal',
        );
        this.attachmentServerTree = document.getElementById(
            'attach-server-modal-tree',
        );
        this.attachmentServerStatus = document.getElementById(
            'attach-server-modal-status',
        );
        this._attachmentPickerOwner = null;
        this._attachmentServerDialog = null;
        this._attachmentServerCache = new Map();
        this._attachmentRequestScopes = new Map();
        this.attachmentStore = new AttachmentStore();
        this.attachmentStore.bind(this.app?.scope);
        this._attachmentStorageWarning = this.attachmentStore.storageWarning;
        this.attachmentStore.subscribe((warning) => {
            this._attachmentStorageWarning = warning;
            this._renderAttachmentStatus(this.getActiveTab());
        });
        this.stagedAttachments = []; // Legacy and v2 items share the chip strip.
        this.lastCpuPercent = null; // updated by applyCPUIndicator; read by the self-HUD popover
        this.lastCpuSampleAt = 0; // when lastCpuPercent was sampled; the HUD ages it out
        this.cpuPollTimer = null; // pending turn of the gated CPU poll chain
        // Last-seen window dims for classifyGeometryChange. On touch
        // shells a height-only change is the software keyboard, which
        // must NEVER refit (frozen rows) — see setupEventListeners.
        this._lastWindowW =
            typeof window !== 'undefined' ? window.innerWidth : 0;
        this._lastWindowH =
            typeof window !== 'undefined' ? window.innerHeight : 0;
        // Layout the presets row was last built for (own picker row on
        // desktop, single swipe strip on compact).
        this._presetsCompact = isCompactViewport();
        // Prompt history. Alt+Up / Alt+Down on the textarea cycles through
        // previously-sent prompts in the active cwd. _historyCursor is the
        // index into _historyCache for the currently-shown entry; -1 means
        // no entry shown (the textarea holds fresh text the user is typing).
        this._historyCache = []; // newest-first: index 0 = most recent entry
        this._historyCursor = -1; // -1 = free-form, ≥0 = showing cache[idx]
        this._historyCwd = ''; // cwd the cache was loaded for
        this._historyLoaded = false; // first Alt+Up needs a fetch
        // One Pi snapshot per staged-box recall cycle; never persisted.
        this._piRecall = null;
        this._slashMenu = null;
        this.selfHudEl = document.getElementById('self-hud-popover');
        this.selfHudOpen = false;
        this.selfHudCloseTimer = null;
        this.sendInputBtn = document.getElementById('send-input-btn');
        this.agyAutoEnterBtn = document.getElementById(
            'agy-auto-enter-btn',
        ) as HTMLButtonElement | null;
        this._autoEnterClock = {
            setInterval: ((
                handler: TimerHandler,
                timeout?: number,
                ...args: unknown[]
            ) =>
                globalThis.setInterval(
                    handler,
                    timeout,
                    ...args,
                )) as typeof setInterval,
            clearInterval: ((id: ReturnType<typeof setInterval> | undefined) =>
                globalThis.clearInterval(id)) as typeof clearInterval,
        };
        this.cancelInputBtn = document.getElementById('cancel-input-btn');
        this.sessionSearchBtn = document.getElementById(
            'session-search-btn',
        ) as HTMLButtonElement | null;
        this.copyInputBtn = document.getElementById('copy-input-btn');
        this.thinkingVisibilityBtn = document.getElementById(
            'thinking-visibility-btn',
        ) as HTMLButtonElement | null;

        // Leave a fresh screen checkpoint behind so the next client restores
        // instantly instead of falling back to the bounded delta. A hidden
        // page counts as leaving: iOS can kill a backgrounded page without
        // ever firing pagehide, and the beacon needs to be queued first.
        if (typeof window !== 'undefined') {
            window.addEventListener('pagehide', () =>
                this._checkpointOnLeave(),
            );
            document.addEventListener('visibilitychange', () => {
                // A hidden page is still alive, so a refused beacon may retry
                // over fetch; pagehide gets the beacon-only path.
                if (document.visibilityState === 'hidden')
                    this._checkpointOnLeave(false);
            });
        }
        this.directModeToggle = chrome<HTMLButtonElement>('direct-mode-toggle');
        this.presetsContainer = chrome<HTMLElement>('presets-container');
        this.piRpcStatusBar = document.getElementById('pi-rpc-status-bar');
        this.thinkingPresetStore = new ThinkingPresetStore();
        this.thinkingPresetStore.bind(this.app?.scope);
        this.thinkingPresetStore.subscribe(() => {
            if (this.getActiveTab()?.coder !== 'pi') return;
            const dropup = document.getElementById('pi-rpc-thinking-dropup');
            if (!dropup || dropup.classList.contains('hidden')) return;
            this._renderPiRpcThinkingDropup();
        });
        this._thinkingAllVisible = new Map(); // paneId -> bool (global thinking visibility)
        this._piRpcThinkingPending = null;
        this._piRpcResetPending = new Set();
        this._piRpcMenuRequest = 0;
        this._piBridgeThinkingMenuRequest = 0;
        this._piRpcModels = null;
        this._piRpcModelsNote = null;
        this._piRpcModelMemory = new Map();
        this._piRpcModelNextByPane = new Map();
        this._piRpcModelInflight = new Map();
        this._piRpcModelQuery = '';
        this._piRpcModelExpandedGroup = null;
        this._piBridgeSkills = null;
        this._piBridgeSkillQuery = '';
        this._piBridgeSkillsTruncated = false;
        this._piBridgeSkillsUnavailable = false;
        // A failed refresh keeps the last good rows; this marks them
        // as possibly out of date until a refresh succeeds.
        this._piBridgeSkillsStale = false;
        this._piBridgeSkillsRequest = 0;
        this._piBridgeSkillsContext = null;
        // Pending invocations are per pane: one pane's dispatch never
        // hides another pane's outcome.
        this._piBridgeSkillPending = new Map();
        this._piBridgeFastModePending = new Set();
        this._piRpcFavorites = new Set();
        this._piRpcFavoritesLoaded = false;
        this._piRpcModelAutoOpened = false;
        this._piRpcStatusUnsubscribe = subscribePiRpcStatus(
            (paneId, status) => {
                this._promotePiRpcSessionPath(paneId, status);
                // The backend resolves the native Pi session name, the request
                // fallback, and the generic label into one title. Apply it to
                // the tab and persist only on an actual change.
                const nextTitle = status?.title;
                if (typeof nextTitle === 'string' && nextTitle.trim()) {
                    const tab = this.tabs.get(paneId);
                    if (
                        tab &&
                        tab.coder === 'pi-rpc' &&
                        this._setTabTitle(tab, nextTitle)
                    ) {
                        this.savePiRpcTabs();
                    }
                }
                const tab = this.tabs.get(paneId);
                if (tab?.coder === 'pi-rpc') {
                    this._flushPiRpcCompactQueue(tab);
                    if (
                        tab.piMode === 'psi' &&
                        (tab._inputRestriction === psiBusy ||
                            tab._inputRestriction === psiOffline)
                    ) {
                        const state = getPiRpcControls(paneId);
                        if (state?.ready && !state.exited) {
                            tab._inputRestriction =
                                state.busy || state.queueDepth ? psiBusy : '';
                            if (this.getActiveTab() === tab)
                                this._renderInputRestriction();
                        }
                    }
                    // The chat catalog rides the same sequenced status:
                    // null is a clear, rows are a publish. Absence never
                    // retains old rows.
                    this._slashMenu?.applyChatCatalog(
                        tab,
                        status?.commands ?? null,
                    );
                }
                this.renderPiRpcStatusBar();
                const activeTab = this.getActiveTab();
                if (
                    activeTab?.paneId === paneId &&
                    activeTab.coder === 'pi-rpc'
                ) {
                    this.renderPresets('pi-rpc');
                }
            },
        );
        this.ctrlTBtn = document.getElementById('ctrl-t-btn');
        this.lastInputValue = '';

        if (isCompactViewport() && this.inputTextArea) {
            this.inputTextArea.placeholder = 'Type a prompt...';
        }

        this.setupEventListeners();

        // Prompt for OS-level notification permissions on page load if not configured.
        if (
            typeof Notification !== 'undefined' &&
            Notification.permission === 'default'
        ) {
            Notification.requestPermission();
        }

        // Listen for visibility state changes to clear indicators dynamically.
        // Returning to the page (laptop wake, phone unlock, tab switch-back)
        // is also the moment to revive a dead active tab: the PTY survives
        // detach server-side for 30 minutes, so an immediate redial repaints
        // it from the replay buffer.
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                const activeTab = this.getActiveTab();
                if (activeTab?.isAttention) {
                    this._setTabAttention(activeTab, false);
                    this.updateDocumentTitle();
                }
                this._reviveActiveTabIfDead();
                this._queueActiveRefresh();
                // A hidden tab samples nothing, so coming back is the moment to
                // restart the chain (and refresh the reading the HUD shows).
                this.resumeCpuPolling();
            } else {
                this._stopCpuPolling();
            }
        });
        // Network restore, bfcache restore and window focus are the "we may have
        // silently lost the socket" signals. The helper is idempotent (config
        // gate + reconnectInFlight guard), so overlapping firings are harmless.
        const resumeViewport = () => {
            this._reviveActiveTabIfDead();
            this._queueActiveRefresh();
            this._wakeAttachmentRecovery();
        };
        for (const event of ['online', 'pageshow', 'focus', 'phi:desktop-wake'])
            window.addEventListener(event, resumeViewport);
        // Focus and the desktop wake prove the window is in front, while the
        // renderer's visibility flag can lag the host focus event (a retained
        // view is shown and woken in the same tick) or trail an occluded
        // window. These hints redial without waiting for that flag.
        const wakeViewport = () => this._reviveActiveTabIfDead({ woken: true });
        window.addEventListener('focus', wakeViewport);
        window.addEventListener('phi:desktop-wake', wakeViewport);
        document.addEventListener('resume', resumeViewport);
        document.fonts?.ready?.then(() => this._queueActiveRefresh());
        document.fonts?.addEventListener?.('loadingdone', () =>
            this._queueActiveRefresh(),
        );

        // Initialise the 1-second background visual idle and prompt detection loop.
        // Also poll CPU stats independently so a stats fetch failure cannot
        // break the idle/notification path (CPU is decorative, never load-bearing).
        // Handles are kept so dispose() can stop them (jsdom teardown in tests).
        this.idlePollTimer = setInterval(() => {
            this.pollTerminalIdleAndNotifications();
        }, 1000);
        // CPU rides its own gated chain rather than an interval: it stops while
        // the tab is hidden or low power mode is on, and resumeCpuPolling
        // revives it from the visibility, wake and low-power paths.
        this.resumeCpuPolling();
    }

    /**
     * Stop the background polls armed by the constructor. The page creates one
     * TabManager for its whole lifetime, so production never calls this; test
     * harnesses do, because an interval still armed after the jsdom environment
     * is torn down fires against a missing `document` and fails the next spec.
     */
    dispose() {
        clearInterval(this.idlePollTimer ?? undefined);
        // A pending CPU turn is a timeout, not an interval: the chain re-arms
        // itself after each sample, so the handle is whichever turn is waiting.
        clearTimeout(this.cpuPollTimer ?? undefined);
        this.idlePollTimer = null;
        this.cpuPollTimer = null;
    }

    /**
     * Fetch current system CPU% from /api/system/cpu and update the phi
     * logo's CPU state class (.cpu-idle / .cpu-moderate / .cpu-high).
     *
     * Independent of the terminal idle poll — a fetch failure here
     * must NOT break anything else.
     */
    async pollSystemCPU() {
        try {
            // Bounded like every other ambient fetch: the chain re-arms only
            // after this settles, so a hung request would freeze the tint.
            const timeout =
                typeof AbortSignal?.timeout === 'function'
                    ? AbortSignal.timeout(CPU_POLL_INTERVAL_MS)
                    : undefined;
            const res = await fetch('/api/system/cpu', { signal: timeout });
            if (!res.ok) return;
            const data = await res.json();
            const cpu = typeof data.cpu === 'number' ? data.cpu : 0;
            this.applyCPUIndicator(cpu);
        } catch (_e) {
            // Silent: decorative feature, never break anything.
        }
    }

    // _cpuPollAllowed reports whether an ambient CPU sample is worth taking:
    // the tab is visible and the effects profile ("low power mode" in the
    // settings dialog and the desktop tray) is off. App.applyFastMode is the
    // only writer of that body class, and the scrollback clamp reads it the
    // same way. It is forced on for mobile viewports, so a phone takes no
    // ambient samples at all. Read on every turn, so hiding the tab, waking it,
    // and flipping the switch all take effect without restarting the chain.
    _cpuPollAllowed() {
        if (typeof document === 'undefined' || document.hidden) return false;
        return !document?.body?.classList?.contains('fast-mode');
    }

    // _hudCpuPercent is the CPU line the hover HUD shows. A reading is only
    // current for a few poll turns: once the chain stops (hidden tab, low power
    // mode) the last sample must decay to "unknown" rather than present an
    // hours-old number as the machine's current load.
    _hudCpuPercent() {
        if (typeof this.lastCpuPercent !== 'number') return null;
        const age = Date.now() - (this.lastCpuSampleAt || 0);
        return age < CPU_POLL_INTERVAL_MS * 3 ? this.lastCpuPercent : null;
    }

    // _scheduleCpuPoll arms exactly one turn of the CPU chain. A turn that
    // lands with a gate closed rearms nothing, so the chain stays stopped until
    // something calls resumeCpuPolling(). The timer id is held for the whole
    // turn, including the fetch, so a resume that lands mid-turn cannot stack a
    // second one.
    _scheduleCpuPoll(delay = CPU_POLL_INTERVAL_MS) {
        this._stopCpuPolling();
        if (!this._cpuPollAllowed()) return;
        this.cpuPollTimer = setTimeout(async () => {
            // A gate closed while this turn was waiting (hidden tab, low power
            // switched on) drops the sample instead of taking it late.
            if (!this._cpuPollAllowed()) {
                this.cpuPollTimer = null;
                return;
            }
            await this.pollSystemCPU();
            this.cpuPollTimer = null;
            this._scheduleCpuPoll();
        }, delay);
    }

    _stopCpuPolling() {
        if (this.cpuPollTimer) clearTimeout(this.cpuPollTimer);
        this.cpuPollTimer = null;
    }

    // resumeCpuPolling starts the chain (now, then every CPU_POLL_INTERVAL_MS)
    // unless it is already running or both gates say no.
    resumeCpuPolling() {
        if (this.cpuPollTimer) return;
        this._scheduleCpuPoll(0);
    }

    // syncCpuPolling reconciles the chain with the effects profile and is what
    // App.applyFastMode calls after it flips the body class. Low power on: stop
    // sampling and drop the reading, so neither the brand tint nor the HUD
    // keeps asserting a value nobody refreshes. Low power off: resume at once.
    // The hidden path never comes through here — a hidden tab keeps its last
    // reading for the desktop host to mirror.
    syncCpuPolling() {
        if (typeof document === 'undefined') return;
        if (!document?.body?.classList?.contains('fast-mode')) {
            this.resumeCpuPolling();
            return;
        }
        this._stopCpuPolling();
        this.lastCpuPercent = null;
        this.lastCpuSampleAt = 0;
        applyBrandCpuTier(0);
    }

    applyCPUIndicator(cpuPercent: number | null) {
        // Cache for the self-state HUD so hovering doesn't trigger a fetch.
        // The HUD reads this on every render — polling keeps it fresh, and
        // _hudCpuPercent ages it out once polling stops.
        this.lastCpuPercent = cpuPercent;
        this.lastCpuSampleAt = Date.now();
        const status = applyBrandCpuTier(cpuPercent);
        // The tiers are static now, so the change itself has to be what
        // moves. A finite burst costs ~2.4ms/frame for its duration and
        // then nothing, where the old per-tier loops cost that forever
        // (cpu-critical was +87% of a core -- worst exactly when the
        // machine was already loaded). Skipped on the first
        // classification so the page doesn't pop on load.
        if (status === 'changed') {
            const logo = document.querySelector('.brand .logo');
            const brandName = document.querySelector('.brand .brand-name');
            if (logo && brandName) this._flourishBrand([logo, brandName]);
        }
    }

    // Play the one-shot tier-change animation and clean up after itself, so
    // nothing is left animating at rest.
    _flourishBrand(els: Element[]) {
        for (const el of els) {
            if (!el) continue;
            // offsetWidth forces a reflow; it only exists on HTMLElement.
            const element = el as HTMLElement;
            el.classList.remove('cpu-flourish');
            // Force a reflow so re-adding the class restarts the animation;
            // without it a rapid second tier change would not replay.
            void element.offsetWidth;
            el.classList.add('cpu-flourish');
            const done = () => {
                el.classList.remove('cpu-flourish');
                el.removeEventListener('animationend', done);
                el.removeEventListener('animationcancel', done);
            };
            el.addEventListener('animationend', done);
            el.addEventListener('animationcancel', done);
        }
    }

    loadTabDraft(paneId: string): SavedTabDraft {
        try {
            const raw = localStorage.getItem(
                serverKey(`phi_tab_draft_${paneId}`),
            );
            if (!raw || raw.length > 1024 * 1024) return {};
            const draft: Record<string, unknown> = JSON.parse(raw);
            const out: SavedTabDraft = {
                draft: typeof draft.text === 'string' ? draft.text : '',
                draftAttachments: Array.isArray(draft.attachments)
                    ? draft.attachments
                          .filter(
                              (a: StagedAttachment | null) =>
                                  a &&
                                  typeof a.id === 'string' &&
                                  typeof a.name === 'string' &&
                                  typeof a.path === 'string' &&
                                  typeof a.type === 'string' &&
                                  Number.isFinite(a.sizeBytes) &&
                                  (a.source === 'drop' || a.source === 'paste'),
                          )
                          .slice(0, 100)
                    : [],
            };
            if (
                draft.pasteRecovery === 'not_sent' ||
                draft.pasteRecovery === 'unconfirmed'
            )
                out.pasteRecovery = draft.pasteRecovery;
            const pending = draft.psiSend as Partial<PsiSend> | undefined;
            if (
                paneId.startsWith('psi-rpc:session:') &&
                typeof pending?.id === 'string' &&
                pending.id &&
                typeof pending.text === 'string' &&
                pending.text
            ) {
                out.psiSend = {
                    id: pending.id,
                    text: pending.text,
                    state:
                        pending.state === 'refused' ? 'refused' : 'uncertain',
                };
            }
            return out;
        } catch {
            return {};
        }
    }

    _writeLegacyTabDraft(tab: TabInfo) {
        if (!tab || tab.coder === 'review' || tab.coder === 'kanban')
            return true;
        const hadRecovery = !!tab.pasteRecovery;
        if (!tab.draft) tab.pasteRecovery = undefined;
        const legacy = (tab.draftAttachments || []).filter(
            (item: StagedAttachment) => !item.phiAttachment,
        );
        let saved = false;
        try {
            const key = serverKey(`phi_tab_draft_${tab.paneId}`);
            if (!tab.draft && !legacy.length && !tab.psiSend) {
                localStorage.removeItem(key);
                saved = true;
            } else {
                const record: {
                    text: string;
                    attachments: StagedAttachment[];
                    pasteRecovery?: string;
                    psiSend?: PsiSend;
                } = {
                    text: tab.draft || '',
                    attachments: legacy,
                    psiSend: tab.psiSend,
                };
                if (tab.pasteRecovery) record.pasteRecovery = tab.pasteRecovery;
                const serialized = JSON.stringify(record);
                if (serialized.length <= 1024 * 1024) {
                    localStorage.setItem(key, serialized);
                    saved = true;
                }
            }
        } catch {
            /* Keep the full draft in memory if storage is unavailable. */
        }
        if (hadRecovery) {
            tab._pasteRecoveryUnsaved = !!tab.pasteRecovery && !saved;
            tab._inputRestriction = this._pasteRecoveryStatusText(tab);
            this._renderInputRestriction();
        }
        return saved;
    }

    saveTabDraft(tab: TabInfo) {
        if (!tab || tab.coder === 'review' || tab.coder === 'kanban')
            return true;
        tab._attachmentEditVersion = (tab._attachmentEditVersion || 0) + 1;
        const saved = this._writeLegacyTabDraft(tab);
        if (
            tab.coder !== 'pi' ||
            (!tab._attachmentDraftOwner &&
                !tab.draftAttachments?.some(
                    (item: StagedAttachment) => item.phiAttachment,
                ))
        )
            return saved;
        return this._persistAttachmentDraft(tab);
    }

    async _persistAttachmentDraft(tab: TabInfo) {
        const items = (tab?.draftAttachments || []).filter(
            (item: StagedAttachment) => item.phiAttachment,
        );
        const owner = tab?._attachmentDraftOwner || items[0]?.owner;
        if (!tab || tab.coder !== 'pi' || !owner) return null;
        tab._attachmentDraftOwner = owner;
        const ownerKey = this._attachmentOwnerKey(owner);
        if (!tab._attachmentPendingPersists) {
            tab._attachmentPendingPersists = new Map();
        }
        const pendingPersists = tab._attachmentPendingPersists;
        pendingPersists.set(ownerKey, (pendingPersists.get(ownerKey) || 0) + 1);
        // Same-tab saves run one at a time. Overlapping persists would
        // present stale expected revisions to the store and report a false
        // cross-tab conflict, which blocks Send. An idle tab saves
        // synchronously, preserving the existing save/upload ordering; a
        // queued run uses the revision at execution time, but captures its
        // draft now so a later Send cannot replace it with the next draft.
        // Genuine cross-tab conflicts still use the store's revision check.
        const draft = { text: tab.draft || '', items: items.slice() };
        const previous = tab._attachmentPersistChain;
        const run = previous
            ? previous
                  .catch(() => {})
                  .then(() =>
                      this._runAttachmentDraftPersist(tab, owner, draft),
                  )
            : this._runAttachmentDraftPersist(tab, owner, draft);
        tab._attachmentPersistChain = run;
        try {
            return await run;
        } finally {
            const remaining = (pendingPersists.get(ownerKey) || 1) - 1;
            if (remaining > 0) pendingPersists.set(ownerKey, remaining);
            else pendingPersists.delete(ownerKey);
            if (tab._attachmentPersistChain === run)
                tab._attachmentPersistChain = null;
        }
    }

    async _runAttachmentDraftPersist(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        draft: { text: string; items: StagedAttachment[] },
    ) {
        const items = draft.items;
        const expectedRevision = Number.isSafeInteger(tab._attachmentRevision)
            ? tab._attachmentRevision
            : 0;
        const revision = expectedRevision + 1;
        tab._attachmentRevision = revision;
        const storedItems = items.map((item: StagedAttachment) => ({
            id: item.id,
            name: item.name,
            type: item.type || 'application/octet-stream',
            sizeBytes: item.sizeBytes,
            kind: item.kind || 'file',
            sha256: item.sha256 || '',
            path: item.path || '',
            uploadState: storedUploadState(item.uploadState),
            errorReason: item.errorReason || '',
            source:
                item.source === 'drop' || item.source === 'paste'
                    ? undefined
                    : item.source,
            serverPath: item.serverPath,
            serverFingerprint: item.serverFingerprint,
        }));
        const blobs = items.flatMap((item: StagedAttachment) => {
            const blob = item.file;
            if (
                !blob ||
                typeof blob.size !== 'number' ||
                typeof blob.slice !== 'function' ||
                blob.size > 25 * 1024 * 1024
            )
                return [];
            return [
                {
                    id: item.id,
                    name: item.name,
                    type: item.type || '',
                    sizeBytes: item.sizeBytes,
                    blob,
                },
            ];
        });
        const result = await this.attachmentStore.saveDraft(
            owner,
            expectedRevision,
            draft.text,
            storedItems,
            blobs,
        );
        if (tab._attachmentRevision !== revision) return result;
        if (result.conflict) {
            tab._attachmentConflict = true;
            tab._attachmentNotice =
                result.warning ||
                'Draft changed in another tab. Keep this copy open; it was not overwritten.';
        } else {
            tab._attachmentConflict = false;
            tab._attachmentDurable = result.durable;
            if (result.warning) tab._attachmentNotice = result.warning;
            else if (
                tab._attachmentNotice === result.warning ||
                tab._attachmentNotice === 'Saving attachment to this device…'
            )
                tab._attachmentNotice = '';
        }
        this._renderAttachmentStatus(tab);
        return result;
    }

    saveActiveDraft() {
        const tab = this.getActiveTab();
        if (
            !tab ||
            !this.inputTextArea ||
            tab.coder === 'review' ||
            tab.coder === 'kanban'
        )
            return;
        if (
            tab.piMode === 'psi' &&
            tab.coder === 'pi-rpc' &&
            tab.draft !== this.inputTextArea.value
        ) {
            tab.psiEdit = (tab.psiEdit || 0) + 1;
            if (!tab.psiSend) tab._inputRestriction = '';
            this._renderInputRestriction();
        }
        tab.draft = this.inputTextArea.value;
        tab.draftAttachments = this.stagedAttachments || [];
        this.saveTabDraft(tab);
    }

    saveTabsState() {
        localStorage.setItem(
            serverKey('phi_active_pane'),
            this.activePaneId || '',
        );
        // Tab order is localStorage-only (no backend sync). Drag-reorder
        // mutates the Map; saving the Map's iteration order here keeps the
        // ordering across page reloads in the same browser.
        this.saveTabOrder();
    }

    // The persisted order is a JSON array of paneIds. Stale entries
    // (closed tabs, or paneIds that were renamed during a session restart)
    // are filtered out at restore time - see restoreTabsState.
    saveTabOrder() {
        if (this.restoringTabs) return;
        try {
            localStorage.setItem(
                serverKey('phi_tab_order'),
                JSON.stringify(Array.from(this.tabs.keys())),
            );
        } catch (e) {
            // localStorage can throw in private-mode / quota-exceeded. Failing
            // to persist order shouldn't break tab switching - just log.
            console.warn('phi: failed to save tab order', e);
        }
    }

    private restoringRpcTabs = false;
    savePiRpcTabs() {
        if (this.restoringRpcTabs) return;
        for (const agent of ['pi', 'psi'])
            try {
                const piTabs = Array.from(this.tabs.values())
                    .filter(
                        (t) =>
                            t.coder === 'pi-rpc' &&
                            (t.piMode === 'psi') === (agent === 'psi'),
                    )
                    .map((t) => ({
                        paneId: t.paneId,
                        cwd: t.cwd || '',
                        title: t.title || '',
                        workspace: t.workspace || '',
                        sessionPath: this._piRpcStoredSessionPath(t),
                    }));
                localStorage.setItem(
                    serverKey(`phi_${agent}_rpc_tabs`),
                    JSON.stringify(piTabs),
                );
            } catch {}
    }

    // Serialize a pi-rpc tab's resume path. An explicit nonempty string is
    // exact; explicit null means Clear removed the path and must NOT fall
    // back to the pane ID. Only legacy in-memory tabs that predate the
    // sessionPath property still decode from pi-rpc:session:<path> panes.
    _piRpcStoredSessionPath(tab: TabInfo) {
        if (tab.sessionPath) return tab.sessionPath;
        if (tab.sessionPath === null) return null;
        return tab.paneId.startsWith('pi-rpc:session:')
            ? decodeURIComponent(tab.paneId.slice('pi-rpc:session:'.length))
            : null;
    }

    // A backend-published sessionPath is file-backed by the manager
    // contract: promote it onto the matching tab and persist, saving only
    // when the stored path actually changes.
    _promotePiRpcSessionPath(
        paneId: string,
        status: { sessionPath?: string | null } | null | undefined,
    ) {
        const path = status?.sessionPath;
        if (!path) return;
        const tab = this.tabs?.get(paneId);
        if (
            tab?.coder !== 'pi-rpc' ||
            tab.piMode === 'psi' ||
            tab.sessionPath === path
        )
            return;
        tab.sessionPath = path;
        this.savePiRpcTabs();
    }

    restorePiRpcTabs() {
        const read = (agent: string): any[] => {
            try {
                const tabs = JSON.parse(
                    localStorage.getItem(serverKey(`phi_${agent}_rpc_tabs`)) ||
                        '[]',
                );
                return Array.isArray(tabs) ? tabs : [];
            } catch {
                return [];
            }
        };
        const lists = [read('pi'), read('psi')];
        this.restoringRpcTabs = true;
        try {
            for (const [index, tabs] of lists.entries())
                for (const t of tabs) {
                    const psi = index === 1;
                    if (
                        typeof t?.paneId !== 'string' ||
                        this.tabs.has(t.paneId)
                    )
                        continue;
                    if (psi) {
                        if (
                            typeof t.sessionPath !== 'string' ||
                            !t.sessionPath.trim() ||
                            !t.cwd
                        )
                            continue;
                        try {
                            if (
                                t.paneId !==
                                `psi-rpc:session:${encodeURIComponent(t.sessionPath)}`
                            )
                                continue;
                        } catch {
                            continue;
                        }
                    } else if (!t.paneId.startsWith('pi-rpc:')) continue;
                    if (
                        (t.cwd != null && typeof t.cwd !== 'string') ||
                        (t.title != null && typeof t.title !== 'string') ||
                        (t.workspace != null && typeof t.workspace !== 'string')
                    )
                        continue;
                    const title =
                        t.title ||
                        `${psi ? 'Psi' : 'Pi'} RPC · ${t.cwd ? t.cwd.split('/').pop() : t.paneId}`;
                    // Only a stored nonempty path resumes; null (Clear) or a
                    // legacy missing field mounts a fresh chat. The path is
                    // passed into createTab before its first savePiRpcTabs call.
                    const sessionPath =
                        typeof t.sessionPath === 'string' && t.sessionPath
                            ? t.sessionPath
                            : null;
                    const options: [null?, null?, CreateTabOptions?] = psi
                        ? [null, null, { piMode: 'psi' }]
                        : [];
                    this.createTab(
                        t.paneId,
                        '',
                        title,
                        'pi-rpc',
                        t.workspace || '',
                        t.cwd || '',
                        true,
                        false,
                        '',
                        sessionPath,
                        ...options,
                    );
                    const tab = this.tabs.get(t.paneId);
                    if (!tab) continue;
                    // Mirror openPiRpcChatTab font wiring so F5 text matches live
                    const fontSize = terminalPreferredFontSize(
                        this.app?.terminalFontSize,
                    );
                    tab.termContainer.style.fontFamily =
                        this.app?.terminalFontFamily ||
                        'JetBrains Mono, monospace';
                    tab.termContainer.style.fontSize = `${fontSize}px`;
                    try {
                        if (psi)
                            mountRpcChat(
                                t.paneId,
                                tab.termContainer,
                                t.cwd,
                                sessionPath!,
                                'psi',
                            );
                        else if (sessionPath)
                            mountRpcChat(
                                t.paneId,
                                tab.termContainer,
                                t.cwd || '',
                                sessionPath,
                            );
                        else
                            mountRpcChat(
                                t.paneId,
                                tab.termContainer,
                                t.cwd || '',
                            );
                    } catch (e) {
                        console.warn(
                            'phi: failed to restore pi-rpc tab',
                            t.paneId,
                            e,
                        );
                    }
                }
        } finally {
            this.restoringRpcTabs = false;
        }
    }

    // ---- Drag-to-reorder (localStorage-only, v0.8.x polish) ----

    _workspaceTabGroups(entries: Array<[string, TabInfo]>) {
        const workspaces = Array.from(
            new Set(
                entries.map(([, tab]) => tab.workspace || '').filter(Boolean),
            ),
        );
        const groups: Array<{
            workspace: string;
            label: string;
            entries: Array<[string, TabInfo]>;
        }> = workspaces.map((workspace) => ({
            workspace,
            label: formatWorkspaceLabel(workspace, workspaces),
            entries: [],
        }));
        groups.sort((a, b) => {
            const nameOrder = a.label.localeCompare(b.label, undefined, {
                sensitivity: 'base',
                numeric: true,
            });
            if (nameOrder !== 0) return nameOrder;
            const pathOrder = a.workspace.localeCompare(
                b.workspace,
                undefined,
                {
                    sensitivity: 'case',
                },
            );
            if (pathOrder !== 0) return pathOrder;
            if (a.workspace < b.workspace) return -1;
            if (a.workspace > b.workspace) return 1;
            return 0;
        });
        groups.push({ workspace: '', label: 'No workspace', entries: [] });

        const groupsByWorkspace = new Map(
            groups.map((group) => [group.workspace, group]),
        );
        for (const entry of entries) {
            const workspace = entry[1].workspace || '';
            // Every workspace had a group built above, including the
            // empty one appended for tabs with none.
            groupsByWorkspace.get(workspace)?.entries.push(entry);
        }

        const labelCounts = new Map();
        for (const { label } of groups) {
            labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
        }
        for (const group of groups) {
            if (group.workspace && labelCounts.get(group.label) > 1) {
                group.label = group.workspace;
            }
        }
        return groups;
    }

    sortTabsByWorkspace() {
        if (this.tabs.size < 2) return;
        const groups = this._workspaceTabGroups(
            Array.from(this.tabs.entries()),
        );
        // Unread (needing attention) first; workspace grouping stays
        // secondary and each partition keeps its existing order (stable).
        // Closing tabs keep their IDs in the read partition: no unread
        // priority during the undo grace period.
        const unread: string[] = [];
        const read: string[] = [];
        for (const group of groups) {
            for (const [paneId, tab] of group.entries) {
                (!tab.softClosing && tab.isAttention ? unread : read).push(
                    paneId,
                );
            }
        }
        this.applyTabOrder([...unread, ...read]);
    }

    applySavedTabOrder() {
        let saved = [];
        try {
            const raw = localStorage.getItem(serverKey('phi_tab_order'));
            if (raw) saved = JSON.parse(raw);
        } catch (_e) {
            // Corrupted entry: just ignore and fall back to API order.
            return;
        }
        if (!Array.isArray(saved) || saved.length === 0) return;

        const present = new Set(this.tabs.keys());
        const filtered = saved.filter((id) => present.has(id));
        // Any tabs not in the saved order get appended at the end in the
        // order they currently sit (preserves API order for newly-spawned
        // tabs that the user hasn't touched yet).
        const missing = Array.from(present).filter(
            (id) => !filtered.includes(id),
        );
        const final = [...filtered, ...missing];
        if (final.length !== this.tabs.size) return; // safety
        this.applyTabOrder(final, { persist: false });
    }

    // Reorders both the tabs Map (which drives `this.tabs.keys()` iteration)
    // and the DOM (via appendChild, which moves existing nodes). When
    // `persist` is true, also writes the new order to localStorage.
    applyTabOrder(
        order: string[],
        { persist = true }: { persist?: boolean } = {},
    ) {
        // Rebuild the Map preserving the new order. TabInfo objects keep
        // their identity (same refs) - we're just rearranging the slots.
        const newMap = new Map();
        for (const id of order) {
            const tab = this.tabs.get(id);
            if (tab) newMap.set(id, tab);
        }
        // Defensive: any tab not in `order` (shouldn't happen) gets appended.
        for (const [id, tab] of this.tabs) {
            if (!newMap.has(id)) newMap.set(id, tab);
        }
        this.tabs = newMap;
        // Reorder DOM children - appendChild on an existing node moves it,
        // doesn't clone it. The terminal-content side (`terminalsWrapper`)
        // is untouched; only the tab strip is reordered.
        for (const id of order) {
            const tabEl = this.tabsContainer.querySelector(
                `[data-pane-id="${id}"]`,
            );
            if (tabEl) this.tabsContainer.appendChild(tabEl);
        }
        if (persist) this.saveTabOrder();
        if (document.body.classList.contains('show-tab-shortcuts')) {
            this.updateTabShortcutHints(true);
        }
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();
    }

    // Splice `sourceId` into the order immediately before or after
    // `targetId`. Returns true if the order actually changed.
    moveTabTo(sourceId: string, targetId: string, before: boolean) {
        if (sourceId === targetId) return false;
        const order = Array.from(this.tabs.keys());
        const sourceIdx = order.indexOf(sourceId);
        const targetIdx = order.indexOf(targetId);
        if (sourceIdx < 0 || targetIdx < 0) return false;

        order.splice(sourceIdx, 1);
        // After removing source, if source was BEFORE target originally,
        // every later index shifted left by 1. Adjust the target's effective
        // index in the post-removal array before computing the insert slot.
        const targetIdxPost = targetIdx - (sourceIdx < targetIdx ? 1 : 0);
        const insertPos = targetIdxPost + (before ? 0 : 1);
        order.splice(insertPos, 0, sourceId);
        this.applyTabOrder(order);
        return true;
    }

    // Place a newly created tab after the rightmost strip peer with the
    // same nonempty workspace. Visible DOM order is the source of truth:
    // restart reinserts Map keys without moving nodes, so Map order can
    // differ from the strip. Existing tabs never move relative to each other.
    _placeNewTabByWorkspace(paneId: string) {
        if (this.restoringTabs) return;
        const tab = this.tabs.get(paneId);
        if (!tab) return;
        const desired = [];
        for (const el of this.tabsContainer
            .children as HTMLCollectionOf<HTMLElement>) {
            const id = el.dataset.paneId;
            if (id && this.tabs.has(id)) desired.push(id);
        }
        if (!desired.includes(paneId)) desired.push(paneId);
        const workspace = tab.workspace || '';
        if (workspace !== '') {
            let anchor = null;
            for (const id of desired) {
                if (
                    id !== paneId &&
                    (this.tabs.get(id)?.workspace || '') === workspace
                )
                    anchor = id;
            }
            if (anchor !== null) {
                desired.splice(desired.indexOf(paneId), 1);
                desired.splice(desired.indexOf(anchor) + 1, 0, paneId);
            }
        }
        const mapOrder = Array.from(this.tabs.keys());
        const matchesDom =
            desired.length === this.tabsContainer.children.length &&
            desired.every(
                (id, i) =>
                    (this.tabsContainer.children[i] as HTMLElement).dataset
                        .paneId === id,
            );
        const matchesMap =
            desired.length === mapOrder.length &&
            desired.every((id, i) => mapOrder[i] === id);
        if (!matchesDom || !matchesMap) this.applyTabOrder(desired);
    }

    // _bindTabContextMenu hooks one tab's right-click to the one-shot
    // agent override (see SessionsManager.openTabWithOppositeAgent).
    // The pane id is read at event time: reconnects can reseat it after
    // this binding runs. Non-Pi tabs keep the native menu; only the Pi
    // family (Pi and Psi panes share coder 'pi') is intercepted.
    _bindTabContextMenu(tabEl: HTMLDivElement) {
        tabEl.addEventListener('contextmenu', (e) => {
            const currentPaneId = tabEl.getAttribute('data-pane-id') ?? '';
            const tab = this.tabs.get(currentPaneId);
            if (!tab || tab.coder !== 'pi') return;
            e.preventDefault();
            this.app.sessionsManager?.openTabWithOppositeAgent(e, tab);
        });
    }

    handleTabDragStart(e: DragEvent, paneId: string) {
        // Only honor left-button drags. Touch and right-click shouldn't
        // initiate a reorder - the latter opens the context menu (if any).
        if (e.button !== undefined && e.button !== 0) {
            e.preventDefault();
            return;
        }
        this.dragSourceId = paneId;
        try {
            const transfer = e.dataTransfer;
            if (transfer) {
                transfer.effectAllowed = 'move';
                transfer.setData('text/plain', paneId);
            }
        } catch (_) {
            /* some browsers throw if dataTransfer is accessed oddly */
        }
        // Use rAF so the drag image captures the un-faded tab.
        requestAnimationFrame(() => {
            const tabEl = this.tabsContainer.querySelector(
                `[data-pane-id="${paneId}"]`,
            );
            if (tabEl) tabEl.classList.add('dragging');
        });
    }

    handleTabDragEnd(e: DragEvent) {
        const tabEl = e.currentTarget as HTMLElement | null;
        if (tabEl) tabEl.classList.remove('dragging');
        this.clearDropIndicators();
        this.dragSourceId = null;
        this._stopDragAutoScroll();
    }

    // ---- Edge auto-scroll during drag --------------------------------
    //
    // Per-tab dragover only fires when the cursor is OVER a tab. The
    // empty whitespace between/after tabs gets nothing — so even with
    // overflow we can't drag past the visible window. This container-
    // level handler fires over the whitespace (with preventDefault so
    // dragover continues firing), and when the cursor is near the
    // left/right edge, ramps a small horizontal scroll so the strip
    // follows the cursor.
    //
    // Velocity ramp: closer to the edge = faster, capped at ~15px/frame.
    // 48px edge zone is wide enough on trackpads that you don't fight
    // the scroll, narrow enough that mid-strip drags stay put.
    //
    // STATIC so they're available even on `Object.create(prototype)`
    // test harnesses that skip the constructor.
    static _EDGE_ZONE_PX = 48;
    static _EDGE_MAX_VEL = 15; // px per animation frame

    _setupContainerDragHandlers() {
        // The flag lives on the element: one set of container listeners per
        // strip, however many managers attach to it.
        const strip = this.tabsContainer as HTMLElement & {
            _dragHandlersWired?: boolean;
        };
        if (!strip || strip._dragHandlersWired) return;
        strip._dragHandlersWired = true;
        // Initialize drag-scroll state so callers reading from outside
        // (and tests) get 0 rather than undefined on a fresh instance.
        this._dragScrollDir = 0;
        this._dragScrollVel = 0;
        this._dragScrollRaf = null;

        const onDragOver = (e: DragEvent) => {
            // Only act if a tab is being dragged inside phi. If a file
            // from outside is dragged in we still want drop targets to
            // work via the per-tab handlers, but auto-scroll would be
            // a weird experience.
            if (!this.dragSourceId) return;
            const EDGE_ZONE_PX = TabManager._EDGE_ZONE_PX;
            const EDGE_MAX_VEL = TabManager._EDGE_MAX_VEL;
            const rect = strip.getBoundingClientRect();
            const x = e.clientX;
            let dir = 0;
            let prox = 0;
            if (x < rect.left + EDGE_ZONE_PX) {
                dir = -1;
                prox = (rect.left + EDGE_ZONE_PX - x) / EDGE_ZONE_PX;
            } else if (x > rect.right - EDGE_ZONE_PX) {
                dir = 1;
                prox = (x - (rect.right - EDGE_ZONE_PX)) / EDGE_ZONE_PX;
            }
            this._dragScrollDir = dir;
            this._dragScrollVel = Math.min(Math.max(prox, 0), 1) * EDGE_MAX_VEL;
            if (dir !== 0 && !this._dragScrollRaf) {
                this._dragScrollRaf = requestAnimationFrame(() =>
                    this._stepDragAutoScroll(),
                );
            }
            // The whitespace case: we still need to preventDefault so
            // that dragover keeps firing and the drop event is allowed.
            // The per-tab handler does this too, but only over tabs.
            if (!e.defaultPrevented) e.preventDefault();
            try {
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            } catch (_) {}
        };

        const onDragLeave = (e: DragEvent) => {
            // Only when the cursor leaves the strip's bounding box
            // entirely (not when sliding between tabs/whitespace inside).
            const to = e.relatedTarget as Node | null;
            if (to && strip.contains(to)) return;
            // Hit a tab and re-entered its dragover? per-tab keeps things
            // alive. We're only clearing edge-scroll when truly gone.
            // The dragend/drop on a tab will also clear via _stopDragAutoScroll.
        };

        strip.addEventListener('dragover', onDragOver);
        strip.addEventListener('dragleave', onDragLeave);

        // Container-level drop: fires when the user releases over
        // whitespace past the last tab (or before the first). Without
        // this the auto-scroll gets you there but the drop has no
        // target - the reorder silently no-ops.
        strip.addEventListener('drop', (e) => {
            // Only handle drops in the whitespace area. Per-tab drop
            // handlers have already eaten drops that fell on a tab.
            const targetTab = (e.target as Element | null)?.closest?.('.tab');
            if (targetTab) return; // per-tab already handled
            e.preventDefault();
            this._stopDragAutoScroll();
            if (!this.dragSourceId) return;
            const order = Array.from(this.tabs.keys());
            const sourceIdx = order.indexOf(this.dragSourceId);
            if (sourceIdx < 0) {
                this.dragSourceId = null;
                return;
            }
            const rect = strip.getBoundingClientRect();
            // Cursor past the right edge -> append to end.
            // Cursor before the left edge -> prepend to start.
            const atEnd = e.clientX > rect.right - 4;
            order.splice(sourceIdx, 1);
            if (atEnd) order.push(this.dragSourceId);
            else order.unshift(this.dragSourceId);
            this.applyTabOrder(order);
            this.dragSourceId = null;
        });

        // Mouse wheel: when the strip is overflowing, map vertical wheel
        // to horizontal scroll. Trackpads handle this natively via deltaX
        // but most mice don't, so without this you can scroll horizontally
        // on a trackpad but not on a regular mouse. We do NOT prevent
        // default when there's no horizontal overflow so the page scrolls
        // normally.
        const onWheel = (e: WheelEvent) => {
            const overflowX = strip.scrollWidth - strip.clientWidth;
            if (overflowX <= 4) return;
            // Trackpad horizontal gestures come through as deltaX. Mouse
            // vertical wheels come through as deltaY. We accept both.
            const dx =
                Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            if (dx === 0) return;
            // Only consume the event when there's actually room to scroll
            // in the requested direction (so we don't trap a wheel that
            // overshoots).
            const before = strip.scrollLeft;
            strip.scrollLeft = Math.max(
                0,
                Math.min(
                    strip.scrollWidth - strip.clientWidth,
                    strip.scrollLeft + dx,
                ),
            );
            if (strip.scrollLeft !== before) {
                e.preventDefault();
                this.updateTabOverflow();
            }
        };
        strip.addEventListener('wheel', onWheel, { passive: false });
    }

    _stepDragAutoScroll() {
        this._dragScrollRaf = null;
        if (!this._dragScrollDir) return;
        const strip = this.tabsContainer;
        if (!strip) return;
        // Velocity may have been set to 0 if cursor moved to mid-strip;
        // keep the rAF idling so it can pick back up on edge re-entry.
        if (this._dragScrollVel > 0) {
            strip.scrollLeft = Math.max(
                0,
                Math.min(
                    strip.scrollWidth - strip.clientWidth,
                    strip.scrollLeft +
                        this._dragScrollDir * this._dragScrollVel,
                ),
            );
            this.updateTabOverflow();
        }
        this._dragScrollRaf = requestAnimationFrame(() =>
            this._stepDragAutoScroll(),
        );
    }

    _stopDragAutoScroll() {
        this._dragScrollDir = 0;
        this._dragScrollVel = 0;
        if (this._dragScrollRaf) {
            cancelAnimationFrame(this._dragScrollRaf);
            this._dragScrollRaf = null;
        }
    }

    handleTabDragOver(e: DragEvent, targetPaneId: string) {
        if (!this.dragSourceId || this.dragSourceId === targetPaneId) return;
        // Pin status no longer blocks drag targets - tabs default to
        // pinned so we can't gate on the class. Order is purely visual
        // and handled by moveTabTo's insert-before/after logic.
        const tabEl = e.currentTarget as HTMLElement | null;
        if (!tabEl) return;
        e.preventDefault(); // required so the `drop` event fires
        try {
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        } catch (_) {}

        const rect = tabEl.getBoundingClientRect();
        const insertBefore = e.clientX < rect.left + rect.width / 2;
        this.showDropIndicator(tabEl, insertBefore);
    }

    handleTabDragLeave(e: DragEvent) {
        // Only clear when we leave the tab entirely (not when moving between
        // child elements within it - relatedTarget tells us where we went).
        const to = e.relatedTarget as Node | null;
        const current = e.currentTarget as HTMLElement | null;
        if (to && current?.contains(to)) return;
        const tabEl = e.currentTarget as HTMLElement | null;
        tabEl?.classList.remove('drop-before', 'drop-after');
    }

    handleTabDrop(e: DragEvent, targetPaneId: string) {
        e.preventDefault();
        const tabEl = e.currentTarget as HTMLElement | null;
        const insertBefore = tabEl?.classList.contains('drop-before') === true;
        this.clearDropIndicators();
        if (!this.dragSourceId || this.dragSourceId === targetPaneId) {
            this.dragSourceId = null;
            return;
        }
        this.moveTabTo(this.dragSourceId, targetPaneId, insertBefore);
        this.dragSourceId = null;
    }

    showDropIndicator(tabEl: HTMLElement, insertBefore: boolean) {
        // Drop indicators are box-shadow classes on the target tab itself
        // (so we never need to measure absolute positions in the scroll
        // container). Only one indicator at a time - clear before showing.
        this.clearDropIndicators();
        tabEl.classList.add(insertBefore ? 'drop-before' : 'drop-after');
    }

    clearDropIndicators() {
        for (const el of this.tabsContainer.querySelectorAll(
            '.drop-before, .drop-after',
        )) {
            el.classList.remove('drop-before', 'drop-after');
        }
    }

    async syncTabs(
        instances: TabMeta[] = [],
        {
            live = true,
            screens = null,
        }: {
            live?: boolean;
            screens?: Map<string, ScreenSnapshot> | null;
        } = {},
    ) {
        this.restoringTabs = true;
        const savedActive =
            localStorage.getItem(serverKey('phi_active_pane')) || '';
        try {
            const serverIds = new Set(instances.map((t) => t.id ?? t.paneId));
            for (const [paneId, tab] of Array.from(this.tabs.entries())) {
                if (
                    !tab.isKanban &&
                    !tab.isReview &&
                    tab.coder !== 'pi-rpc' &&
                    !tab.softClosing
                ) {
                    if (!serverIds.has(paneId)) {
                        this.disposeTabClient(paneId, {
                            preserveStorage: false,
                        });
                    }
                }
            }

            for (const t of instances) {
                const paneId = t.id ?? t.paneId;
                const existing = this.tabs.get(paneId);
                if (existing) {
                    const tab = existing;
                    tab.sessionId = t.session_id ?? tab.sessionId;
                    tab.workspace = t.workspace ?? tab.workspace;
                    tab.cwd = t.cwd ?? tab.cwd;
                    tab.pinned = !!t.pinned;
                    tab.marked = !!t.marked;
                    tab.tabEl?.classList?.toggle('pinned', tab.pinned);
                    this._setTabTitle(tab, t.title || t.coder || tab.title);
                    if (t.pi_bridge != null) {
                        this._seedHttpPiBridge(tab, t.pi_bridge);
                    }
                    const wasDetached = Boolean(tab._detachedCache);
                    if (
                        live &&
                        (tab._detachedCache || !tab.ws) &&
                        tab.coder !== 'review' &&
                        tab.coder !== 'kanban' &&
                        tab.coder !== 'pi-rpc'
                    ) {
                        tab._detachedCache = false;
                        this._connectTabSocket(tab);
                    } else if (live && tab._detachedCache) {
                        tab._detachedCache = false;
                    }
                    if (live && wasDetached) {
                        tab._resyncNeeded = true;
                    }
                } else {
                    const cachedScreen =
                        screens instanceof Map
                            ? screens.get(paneId)
                            : (screens?.[paneId] ?? null);
                    const createOpts =
                        !live || cachedScreen || t.pi_mode
                            ? [
                                  {
                                      live,
                                      cachedScreen,
                                      ...(t.pi_mode
                                          ? { piMode: t.pi_mode }
                                          : {}),
                                  },
                              ]
                            : [];
                    this.createTab(
                        paneId,
                        t.session_id,
                        t.title || t.coder,
                        t.coder,
                        t.workspace || '',
                        t.cwd || '',
                        !!t.pinned,
                        !!t.marked,
                        '',
                        null,
                        t.coder === 'opencode'
                            ? openCodePaneMode(t.opencode_mode)
                            : null,
                        t.pi_bridge,
                        ...createOpts,
                    );
                }
            }

            if (
                localStorage.getItem(serverKey('phi_kanban_open')) === '1' &&
                !this.tabs.has('kanban') &&
                this.app?.kanbanManager
            ) {
                await this.app.kanbanManager.openBoard();
            }
            this.restorePiRpcTabs();
            this.applySavedTabOrder();
            if (savedActive && this.tabs.has(savedActive)) {
                this.switchTab(savedActive);
            } else if (instances.length > 0) {
                this.switchTab(instances[0].id ?? instances[0].paneId);
                if (!live && savedActive) {
                    try {
                        localStorage.setItem(
                            serverKey('phi_active_pane'),
                            savedActive,
                        );
                    } catch {}
                }
            } else if (this.tabs.size > 0) {
                this.switchTab(Array.from(this.tabs.keys())[0]);
                if (!live && savedActive) {
                    try {
                        localStorage.setItem(
                            serverKey('phi_active_pane'),
                            savedActive,
                        );
                    } catch {}
                }
            } else {
                this.showEmptyState();
                this.updateAgyAutoEnterUI(null);
            }
            this.updateAgyAutoEnterUI();
        } finally {
            this.restoringTabs = false;
            this.saveTabOrder();
        }
    }

    async restoreTabsState(scope = this.app?.scope) {
        localStorage.removeItem('phi_tabs'); // Clear legacy browser storage tabs
        try {
            const fetchFn =
                scope && typeof scope.fetch === 'function'
                    ? (url: string, opts?: RequestInit) =>
                          scope.fetch(url, opts)
                    : fetch;
            const res = await fetchFn('/api/terminals');
            if (scope?.aborted) return;
            if (!res.ok) throw new Error('Failed to load server terminal list');
            const instances = await res.json();
            if (scope?.aborted) return;
            const store = this.app?.getActiveStore?.();
            if (store) store.tabs = instances;
            await this.syncTabs(instances, {
                live: true,
                screens: store?.screens || null,
            });
        } catch (e) {
            if (
                (e as { name?: string })?.name === 'AbortError' ||
                scope?.aborted
            )
                return;
            console.error('Failed to restore tabs from server-side state:', e);
        }
    }

    captureBackendState(store: BackendStore) {
        if (!store) return;
        const tabList = [];
        const nextScreens = new Map();
        for (const tab of this.tabs.values()) {
            if (
                tab.softClosing ||
                tab.finalizing ||
                tab.isKanban ||
                tab.isReview ||
                tab.coder === 'kanban' ||
                tab.coder === 'review' ||
                tab.coder === 'pi-rpc'
            ) {
                continue;
            }
            tabList.push({
                id: tab.paneId,
                paneId: tab.paneId,
                session_id: tab.sessionId || '',
                title: tab.title || tab.coder || '',
                coder: tab.coder || '',
                workspace: tab.workspace || '',
                cwd: tab.cwd || '',
                pinned: !!tab.pinned,
                marked: !!tab.marked,
                opencode_mode: tab.opencodeMode || null,
                pi_mode: tab.piMode || null,
                pi_bridge: tab._piBridgeState || undefined,
            });

            let captured = null;
            if (tab.term && tab.serializeAddon) {
                try {
                    const encoding = internals(tab.term)._core
                        ?.mouseStateService?.activeEncoding;
                    const mouseMode =
                        encoding === 'SGR'
                            ? '\x1b[?1006h'
                            : encoding === 'SGR_PIXELS'
                              ? '\x1b[?1016h'
                              : '';
                    const snap =
                        terminalSnapshot(tab.term, tab.serializeAddon, {
                            scrollback: SNAPSHOT_SCROLLBACK_ROWS,
                        }) || '';
                    const ansi = mouseMode + snap;
                    if (ansi) {
                        captured = {
                            ansi,
                            cols: tab.term.cols || 80,
                            rows: tab.term.rows || 24,
                        };
                    }
                } catch (e) {
                    console.warn('[term] snapshot on leave failed:', e);
                }
            }
            if (!captured && tab._cachedScreen) {
                captured = tab._cachedScreen;
            } else if (!captured && store.screens?.has(tab.paneId)) {
                captured = store.screens.get(tab.paneId);
            }
            if (captured) {
                nextScreens.set(tab.paneId, captured);
            }
        }
        store.tabs = tabList;
        store.screens = nextScreens;
    }

    paintFromStore(store: BackendStore) {
        if (!store || !Array.isArray(store.tabs)) return false;
        void this.syncTabs(store.tabs, { live: false, screens: store.screens });
        return true;
    }

    setupEventListeners() {
        document.addEventListener('keydown', (e) =>
            this.handleGlobalTabShortcuts(e),
        );
        this._listenQueueRecovery();
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Alt') {
                this.updateTabShortcutHints(true);
            }
        });
        window.addEventListener('keyup', (e) => {
            if (e.key === 'Alt') {
                this.updateTabShortcutHints(false);
            }
        });
        window.addEventListener('blur', () => {
            this.updateTabShortcutHints(false);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                this.updateTabShortcutHints(false);
            }
        });

        // Hover preview card (glassmorphism, big hieroglyph). Shows on
        // mouseover of a tab so users can identify the worktree at a
        // glance without reading the path. Hides on mouseout or scroll.
        this._initHieroPreview();

        // Container-level drag-and-drop wiring: edge auto-scroll + drop-into-
        // whitespace. Per-tab drag handlers already handle dragover/drop on
        // tabs themselves; this covers the gaps.
        this._setupContainerDragHandlers();

        // Click/focus input bar → exit direct mode
        this.inputTextArea.addEventListener('focus', () => {
            const activeTab = this.getActiveTab();
            if (activeTab?.directMode) {
                activeTab.directMode = false;
                // Coarse pointers: the keyboard is opening right now.
                // Toggle the UI but NEVER fit for it — frozen rows.
                this.updateDirectModeUI(activeTab, isCoarseViewport());
            }
            if (isCoarseViewport()) {
                // Only an input-focus transition may correct iOS WebKit's
                // focus-scroll. Generic page/terminal scrolling must never
                // be reset to the document origin.
                //
                // No fit, no PTY send, no scroll touch of any kind: the
                // keyboard overlays, the grid stays. (NEVER contract.)
                this.app.updateLayoutPosition?.(false, true);
            }
        });

        this.inputTextArea.addEventListener('blur', () => {
            this._slashMenu?.onBlur();
            if (isCoarseViewport()) {
                // Keyboard hiding: refresh the var only. No fit, no PTY
                // send, no scroll touch — frozen rows both ways.
                setTimeout(() => {
                    this.app.updateLayoutPosition?.(false);
                }, 150);
            }
        });

        this.inputTextArea.addEventListener('input', (event) => {
            const currentVal = this.inputTextArea.value;
            // Typing is not a submit: it must leave a scrolled-up reader where
            // they are. Follow is re-applied by the submit paths only.
            this.lastInputValue = currentVal;
            this.saveActiveDraft();
            this.adjustInputHeight();
            this._slashMenu?.onInput((event as InputEvent).isComposing);
            // Cursor-reset-on-type for prompt history lives in
            // _initPromptHistoryKeydown's own 'input' listener (kept
            // separate so it's independently unit-testable).
        });

        // Staged input send on Enter
        this.inputTextArea.addEventListener('keydown', (e) => {
            if (this.handleInputToggleShortcut?.(e)) return;
            // The menu check runs after the toggle shortcut and before
            // recall, forwarding, and submit branches. Only unmodified
            // menu keys are consumed; everything else keeps its path.
            if (this._slashMenu?.handleKeydown(e)) return;

            // When input is empty, capture arrows, enter, escape and ctrl key
            // shortcuts to control PTY directly. The map lives in
            // _forwardKeyToPty, shared with the terminal-focused and mobile
            // paths; the emptiness gate is this caller's concern.
            const inputTab = this.getActiveTab();

            // Recall must run before empty-input PTY forwarding. During
            // a cycle, recalled multiline entries remain browsable.
            // Plain arrows never replace a live draft: with text in the
            // box they move the caret natively and no history read
            // starts, so Up can no longer delete a multiline prompt.
            // Shift+Up forces the read even with a draft present; the
            // draft is the cycle's newest end, and Down past the
            // newest entry restores it, so the current prompt rides
            // along as a history item instead of being lost.
            if (
                (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
                inputTab?.coder === 'pi' &&
                !inputTab.isDead &&
                !e.altKey &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.isComposing &&
                this.inputTextArea.selectionStart ===
                    this.inputTextArea.selectionEnd &&
                (this._piRecallCycleValid(inputTab) ||
                    e.shiftKey ||
                    (e.key === 'ArrowUp'
                        ? this._caretOnFirstLine()
                        : this._caretOnLastLine())) &&
                this._piRecallEligible(inputTab)
            ) {
                const recallDir = e.key === 'ArrowUp' ? 'older' : 'newer';
                if (this._piRecall?.pending) {
                    // Repeated keys keep their old order on a slow read.
                    this._resetPiRecall({ flush: true });
                } else if (this._piRecallCycleValid(inputTab)) {
                    if (this._cyclePiRecallCached(recallDir)) {
                        e.preventDefault();
                        return;
                    }
                    // Cache walk declined ('newer' at -1): fall through.
                } else if (
                    recallDir === 'older' &&
                    (this.inputTextArea.value === '' || e.shiftKey)
                ) {
                    // Empty input defers the PTY arrow until the read;
                    // a shifted Up owns the key even with a draft, and
                    // an empty box keeps the PTY fallback on failure
                    // while a draft never replays an arrow it did not
                    // send.
                    e.preventDefault();
                    this._fetchPiRecall(
                        recallDir,
                        inputTab,
                        this.inputTextArea.value === '' ? e.key : null,
                    );
                    return;
                }
                // Anything else (plain arrows on a live draft, fresh
                // Down) keeps native caret movement: no fetch, no
                // replacement.
            }
            if (
                this.inputTextArea.value === '' &&
                inputTab?.coder !== 'pi-rpc' &&
                this._forwardKeyToPty(e, inputTab)
            ) {
                return;
            }

            // Plain Up/Down on a Pi RPC chat tab cycles the per-chat prompt
            // history (see _cycleChatHistory). Modifiers stay reserved
            // (Alt+Up/Down owns the global cross-cwd history); multiline
            // editing keeps the arrows — Up cycles only from the first line,
            // Down only from the last, and only with a collapsed selection.
            if (
                (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
                inputTab?.coder === 'pi-rpc' &&
                !e.altKey &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.shiftKey &&
                !e.isComposing &&
                this.inputTextArea.selectionStart ===
                    this.inputTextArea.selectionEnd &&
                (e.key === 'ArrowUp'
                    ? this._caretOnFirstLine()
                    : this._caretOnLastLine())
            ) {
                if (
                    this._cycleChatHistory(
                        e.key === 'ArrowUp' ? 'older' : 'newer',
                        inputTab,
                    )
                ) {
                    e.preventDefault();
                    return;
                }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                // Alt+Enter queues a follow-up behind the running turn on
                // pi-rpc panes, matching Pi's TUI. Other coders keep the
                // plain submit path.
                this.sendStagedInput(e.altKey ? { followUp: true } : undefined);
            } else if (e.key === 'Escape') {
                if (this._handlePiRpcEscape(e)) return;
                // Return focus to terminal in Hybrid mode
                e.preventDefault();
                this.inputTextArea.blur();
                this.focusActiveTerminal();
            }
        });

        this.sendInputBtn?.addEventListener('click', () => {
            this.sendStagedInput();
        });

        this.agyAutoEnterBtn?.addEventListener('click', () => {
            const activeTab = this.getActiveTab();
            if (!activeTab) return;
            this.toggleTabAutoEnter(activeTab);
        });

        // Drag-and-drop and clipboard-paste attachments. Drop handler is on
        // .input-bar-container (not document) so tab-reorder drags on the
        // tabs strip don't conflict. Paste handler is on #input-textarea
        // so Cmd+V in the terminal pane still flows raw bytes to the PTY.
        this._initAttachmentControl();
        this._initAttachmentDropZone();
        this._initAttachmentPasteHandler();
        this._initPromptHistoryKeydown();
        this._initBrandHud();
        this._slashMenu = new SlashAutocomplete({
            getActiveTab: () => this.getActiveTab(),
            getTab: (paneId) => this.tabs.get(paneId) ?? null,
            inputTextArea: this.inputTextArea,
            inputBarContainer: this.inputBarContainer,
            saveActiveDraft: () => this.saveActiveDraft(),
        });
        this._slashMenu.attach();

        // Global Ctrl+Shift+X -> send staged input. Fires regardless of
        // which element is focused (textarea, terminal, anywhere). The
        // row has no chip for it, so the shortcut is keyboard-only.
        document.addEventListener('keydown', (e) => {
            if (
                e.ctrlKey &&
                e.shiftKey &&
                !e.altKey &&
                !e.metaKey &&
                (e.key === 'X' || e.key === 'x')
            ) {
                e.preventDefault();
                this.sendStagedInput();
                return;
            }
            // Mobile arrow-key capture fallback. On mobile the WebKit
            // soft keyboard sometimes yanks focus off the input bar
            // mid-type, so the per-textarea handler never fires. Forward
            // control keys at the document level whenever the staged
            // input is empty AND a tab is active. Desktop keeps the
            // original textarea-bound path; document-level capture would
            // steal arrow keys from terminal-internal tools (fzf, less,
            // etc.) on a real keyboard.
            if (!isCoarseViewport()) return;
            if (this.inputTextArea?.value !== '') return;
            if (this.inputBarContainer?.classList.contains('hidden')) return;
            const activeTab = this.getActiveTab();
            if (!activeTab || activeTab.isDead) return;
            // Skip if a modal is open - let the modal handler have the key.
            if (
                document.querySelector(
                    '.modal-overlay:not(.hidden), .md-modal-overlay:not(.hidden)',
                )
            )
                return;

            // Shared map (see _forwardKeyToPty). Two guards the old private
            // map made unnecessary: skip keys another handler already
            // consumed (the staged textarea's own listener — else Enter
            // double-fires), and skip keys typed into other editable
            // elements (find bar, tab renamer) now that Backspace/Tab are
            // in the map. Modifier combos stay excluded on mobile so
            // hardware keyboards on tablets keep their browser shortcuts.
            if (e.defaultPrevented) return;
            const t = e.target;
            if (
                t instanceof Element &&
                (isFindBarTarget(t) ||
                    t.closest('#tab-overflow-dropdown') ||
                    t.closest('#tab-overflow-btn') ||
                    t.closest('#sort-tabs-btn') ||
                    t.closest('#desktop-sidebar-toggle') ||
                    // Attachment menu keys belong to the UI, not the PTY.
                    t.closest('#attach-input-btn') ||
                    t.closest('#attachment-source-dropup') ||
                    // The compact drawer holds buttons, not terminal input:
                    // its Enter/Tab must activate and move focus, never
                    // reach the PTY as raw keys.
                    t.closest('#sidebar-panel') ||
                    // Bottom-bar controls keep native keyboard activation,
                    // including Expand and Interrupt in direct-input mode.
                    t.closest('.presets-actions') ||
                    // The search launcher parks in the bottom bar when input
                    // is collapsed but sits in the composer row when it is
                    // staged. Its Enter/Tab must open search, never type.
                    t.closest('#session-search-btn') ||
                    t.closest('#agy-auto-enter-btn') ||
                    // Thinking is UI-only: its Enter/Tab must not reach the
                    // PTY as raw keys on coarse pointers.
                    t.closest('.pi-rpc-thinking-trigger') ||
                    t.closest('#pi-rpc-thinking-dropup'))
            )
                return;
            if (
                t instanceof HTMLElement &&
                t !== this.inputTextArea &&
                (t.tagName === 'INPUT' ||
                    t.tagName === 'TEXTAREA' ||
                    t.isContentEditable)
            )
                return;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            this._forwardKeyToPty(e, activeTab);
        });

        if (this.cancelInputBtn) {
            this.cancelInputBtn.addEventListener('click', () => {
                const activeTab = this.getActiveTab();
                if (activeTab?.coder === 'pi-rpc') {
                    this._interruptActivePiRpc();
                } else {
                    const cancelKey =
                        activeTab &&
                        ['pi', 'claude', 'opencode'].includes(activeTab.coder)
                            ? '\x1b'
                            : '\x03';
                    this.sendRawInput(cancelKey);
                }
                if (activeTab?.directMode) {
                    this.focusActiveTerminal();
                } else {
                    this.inputTextArea.focus({ preventScroll: true });
                }
            });
        }

        if (this.copyInputBtn) {
            this.copyInputBtn.addEventListener('click', () => {
                this.sendRawInput('/copy\r', { submit: true });
                this.inputTextArea.focus({ preventScroll: true });
            });
        }

        if (this.sessionSearchBtn) {
            this.sessionSearchBtn.addEventListener('click', () => {
                const activeTab = this.getActiveTab();
                if (!activeTab) return;
                if (!this._sessionSearchEligible(activeTab)) return;
                // Direct-mode search returns to the terminal, staged search
                // to the composer that owned the focus before the tap.
                this.toggleFindBar(
                    activeTab,
                    activeTab.directMode ? null : this.inputTextArea,
                );
            });
        }

        if (this.thinkingVisibilityBtn) {
            this.thinkingVisibilityBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                this._togglePiRpcThinkingVisibility(this.getActiveTab());
            });
        }

        if (this.ctrlTBtn) {
            this.ctrlTBtn.addEventListener('click', () => {
                const activeTab = this.getActiveTab();
                if (activeTab) {
                    this.sendRawInput('\x14');
                    this.focusActiveTerminal();
                }
            });
        }

        const closeAllBtn = document.getElementById('close-all-tabs-btn');
        const mobileCloseAllBtn = document.getElementById(
            'mobile-close-all-tabs-btn',
        );
        const handleCloseAll = () => {
            if (this.tabs.size === 0) return;
            if (
                confirm(
                    `Are you sure you want to close all ${this.tabs.size} active sessions?`,
                )
            ) {
                const keys = Array.from(this.tabs.keys());
                keys.forEach((paneId) => {
                    this.closeTab(paneId);
                });
                this.app.sessionsManager.loadSessions();
            }
        };
        closeAllBtn?.addEventListener('click', handleCloseAll);
        mobileCloseAllBtn?.addEventListener('click', handleCloseAll);

        const refreshConsoleBtn = document.getElementById(
            'refresh-console-btn',
        );
        const mobileRefreshConsoleBtn = document.getElementById(
            'mobile-refresh-console-btn',
        );
        const handleRefreshConsole = () => this.refreshConsole();
        refreshConsoleBtn?.addEventListener('click', handleRefreshConsole);
        mobileRefreshConsoleBtn?.addEventListener(
            'click',
            handleRefreshConsole,
        );

        // Direct Mode toggle
        this.directModeToggle.addEventListener('click', () => {
            const activeTab = this.getActiveTab();
            if (!activeTab || activeTab.coder === 'pi-rpc') return;

            activeTab.directMode = !activeTab.directMode;
            this._slashMenu?.onDirectModeChange();
            this.updateDirectModeUI(activeTab);

            if (activeTab.directMode) {
                this.focusActiveTerminal();
            } else {
                this.inputTextArea.focus({ preventScroll: true });
            }
        });

        // Window resize: on touch shells a height-only change is the
        // software keyboard, which must NEVER refit, resend, or touch
        // scroll (frozen rows — the keyboard overlays, the grid stays).
        // Width changes (rotation, drawer) and every fine-pointer
        // resize (including docked devtools) keep the immediate path.
        window.addEventListener('resize', () => this.handleWindowResize());

        const hostEl = document.getElementById('hostname-display');
        if (hostEl) {
            hostEl.addEventListener('click', (e) => {
                e.stopPropagation();
                // Clicking the hostname opens its tab-selector dropdown
                // — close the brand HUD first so the two popovers never
                // coexist. Without this, the HUD stays open while the
                // hostname dropdown shows underneath (visible clash).
                if (typeof this._closeSelfHudNow === 'function') {
                    this._closeSelfHudNow();
                }
                // On phones the compact drawer already lists active tabs,
                // so the brand opens that instead of a second flat list.
                if (isCompactViewport()) {
                    const sidebar = document.getElementById('sidebar-panel');
                    if (sidebar?.classList.contains('drawer-open')) {
                        sidebar.classList.remove('drawer-open');
                    } else {
                        this.app?.openTabsDrawer?.();
                    }
                    return;
                }
                const dropdown = document.getElementById(
                    'hostname-tabs-dropdown',
                );
                if (dropdown) {
                    const isHidden = dropdown.classList.contains('hidden');
                    if (isHidden) {
                        this.renderHostnameTabsDropdown();
                        dropdown.classList.remove('hidden');
                    } else {
                        dropdown.classList.add('hidden');
                    }
                }
            });
        }

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (this._closeAttachmentOverlays()) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                const quickCommands = document.getElementById(
                    'quick-commands-dropup',
                );
                if (
                    quickCommands &&
                    !quickCommands.classList.contains('hidden')
                ) {
                    quickCommands.classList.add('hidden');
                    document
                        .querySelector<HTMLButtonElement>(
                            '#presets-container .preset-btn[title="Open quick commands"]',
                        )
                        ?.focus({ preventScroll: true });

                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                this._handlePiRpcEscape(e);
            } else this._handlePiRpcKeydown(e);
        });

        // Close dropups and dropdowns on clicking outside
        document.addEventListener('click', (e) => {
            const target = e.target as Element | null;
            const modelDropup = document.getElementById('model-presets-dropup');
            if (modelDropup && !modelDropup.classList.contains('hidden')) {
                if (
                    !target?.closest('#model-presets-dropup') &&
                    !target?.closest('.model-trigger-btn')
                ) {
                    modelDropup.classList.add('hidden');
                }
            }

            const qcDropup = document.getElementById('quick-commands-dropup');
            if (qcDropup && !qcDropup.classList.contains('hidden')) {
                if (
                    !target?.closest('#quick-commands-dropup') &&
                    !target?.closest('.model-trigger-btn')
                ) {
                    qcDropup.classList.add('hidden');
                }
            }

            const keysDropup = document.getElementById('keys-presets-dropup');
            if (keysDropup && !keysDropup.classList.contains('hidden')) {
                if (
                    !target?.closest('#keys-presets-dropup') &&
                    !target?.closest('.keys-trigger-btn')
                ) {
                    keysDropup.classList.add('hidden');
                }
            }

            const slashDropup = document.getElementById('slash-presets-dropup');
            if (slashDropup && !slashDropup.classList.contains('hidden')) {
                if (
                    !target?.closest('#slash-presets-dropup') &&
                    !target?.closest('.slash-trigger-btn')
                ) {
                    slashDropup.classList.add('hidden');
                }
            }

            const piModelDropup = document.getElementById(
                'pi-rpc-model-dropup',
            );
            if (piModelDropup && !piModelDropup.classList.contains('hidden')) {
                if (
                    !target?.closest('#pi-rpc-model-dropup') &&
                    !target?.closest('.pi-rpc-model-trigger')
                ) {
                    piModelDropup.classList.add('hidden');
                }
            }

            const piThinkingDropup = document.getElementById(
                'pi-rpc-thinking-dropup',
            );
            if (
                piThinkingDropup &&
                !piThinkingDropup.classList.contains('hidden')
            ) {
                if (
                    !target?.closest('#pi-rpc-thinking-dropup') &&
                    !target?.closest('.pi-rpc-thinking-trigger')
                ) {
                    piThinkingDropup.classList.add('hidden');
                }
            }

            const piSkillsDropup = document.getElementById(
                'pi-rpc-skills-dropup',
            );
            if (
                piSkillsDropup &&
                !piSkillsDropup.classList.contains('hidden')
            ) {
                if (
                    !target?.closest('#pi-rpc-skills-dropup') &&
                    !target?.closest('.pi-rpc-skills-trigger')
                ) {
                    piSkillsDropup.classList.add('hidden');
                }
            }

            const attachmentSourceDropup = document.getElementById(
                'attachment-source-dropup',
            );
            if (
                attachmentSourceDropup &&
                !target?.closest('#attachment-source-dropup') &&
                !target?.closest('#attach-input-btn')
            ) {
                this._closeAttachmentSourceDropup();
            }

            const hostDropdown = document.getElementById(
                'hostname-tabs-dropdown',
            );
            if (hostDropdown && !hostDropdown.classList.contains('hidden')) {
                if (
                    !target?.closest('#hostname-display') &&
                    !target?.closest('#hostname-tabs-dropdown')
                ) {
                    hostDropdown.classList.add('hidden');
                }
            }

            const overflowDropdown = document.getElementById(
                'tab-overflow-dropdown',
            );
            if (
                overflowDropdown &&
                !overflowDropdown.classList.contains('hidden')
            ) {
                if (
                    !target?.closest('#tab-overflow-btn') &&
                    !target?.closest('#tab-overflow-dropdown')
                ) {
                    this._closeOverflowDropdown();
                }
            }
        });

        const sortTabsBtn = document.getElementById('sort-tabs-btn');
        if (sortTabsBtn) {
            sortTabsBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.sortTabsByWorkspace();
            });
        }

        const overflowBtn = document.getElementById('tab-overflow-btn');
        if (overflowBtn) {
            overflowBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._toggleOverflowDropdown();
            });
        }

        const handleOverflowEscape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            this._closeOverflowDropdown({ restoreFocus: true });
        };
        overflowBtn?.addEventListener('keydown', handleOverflowEscape);
        document
            .getElementById('tab-overflow-dropdown')
            ?.addEventListener('keydown', handleOverflowEscape);
        sortTabsBtn?.addEventListener('keydown', (e) => {
            const dropdown = document.getElementById('tab-overflow-dropdown');
            if (
                e.key === 'Escape' &&
                dropdown &&
                !dropdown.classList.contains('hidden')
            ) {
                handleOverflowEscape(e);
            }
        });

        // Passive scroll listener keeps the tab-list selector state in sync as the
        // user horizontally scrolls the strip. rAF-coalesced via a tiny
        // scheduler so we don't over-read.
        const strip = document.getElementById('tabs-container');
        if (strip) {
            let rafPending = false;
            const onScroll = () => {
                if (rafPending) return;
                rafPending = true;
                requestAnimationFrame(() => {
                    rafPending = false;
                    this.updateTabOverflow();
                });
            };
            strip.addEventListener('scroll', onScroll, { passive: true });
            // Recompute on resize to keep clipped-tab counts current.
            window.addEventListener('resize', onScroll, { passive: true });
        }
    }

    getActiveTab(): TabInfo | undefined {
        return this.activePaneId ? this.tabs.get(this.activePaneId) : undefined;
    }

    // Browser chrome has a deliberately small, composable language:
    // Φ = all quiet, ϕ = a live terminal emitted output recently, and
    // the pre-existing leading ● remains exclusively for done/attention.
    // The header cursor mirrors only the live-output half of that state.
    updateDocumentTitle() {
        const state = getTerminalActivityState(this.tabs.values());
        document.title = formatTerminalActivityTitle(this.app.hostname, state);

        const indicator = document.getElementById(
            'terminal-activity-indicator',
        );
        if (indicator) {
            const hostnameKnown = Boolean(this.app.hostname);
            applyTerminalActivityIndicator(state.hasActivity, hostnameKnown);
        }

        // App owns favicon generation; guard keeps TabManager independently
        // usable in focused tests and lightweight embeds.
        if (this.app && typeof this.app.setTerminalActivity === 'function') {
            this.app.setTerminalActivity(state.hasActivity);
        }
    }

    focusActiveTerminal() {
        const activeTab = this.getActiveTab();
        if (activeTab?.term) {
            activeTab.term.focus();
        }
    }

    focusInputTextArea() {
        if (!this.inputTextArea) return;
        if (this.inputBarContainer?.classList.contains('hidden')) return;
        this.inputTextArea.focus({ preventScroll: true });
        const len = this.inputTextArea.value.length;
        this.inputTextArea.setSelectionRange(len, len);
    }

    toggleInputFocus() {
        if (!this.inputTextArea) return;
        if (this.inputBarContainer?.classList.contains('hidden')) return;
        if (document.activeElement === this.inputTextArea) {
            this.inputTextArea.blur();
            this.focusActiveTerminal();
        } else {
            this.focusInputTextArea();
        }
    }

    handleInputToggleShortcut(e: KeyboardEvent) {
        if (e.defaultPrevented) return false;
        // Require Ctrl without Alt or Meta (Cmd).
        if (!e.ctrlKey || e.altKey || e.metaKey) return false;
        if (e.key !== '`' && e.key !== '~' && e.code !== 'Backquote') {
            return false;
        }

        e.preventDefault();
        this.toggleInputFocus();
        return true;
    }

    // ── Hot-v1 attach bootstrap, gap repair, screen checkpoints ──

    // The bounded delta ever allowed into the live terminal on attach or
    // reconnect. Checkpoint + delta ≤ 192 KiB first payload,
    // independent of session age.
    _paneData(tabInfo: TabInfo, data: string) {
        const pty = tabInfo.ws;
        if (pty && pty.mode === 'hot') {
            tabInfo._streamDecoder = pty.decoder ?? null;
            tabInfo.queuedSeq = pty.lastFrameEnd;
        }
        // The painted frontier is the source frontier this text completes,
        // never whatever happens to be received by then.
        this.writeToTerminal(tabInfo, data, pty?.lastFrameEnd);
        // Decoder-only frames have consumed source bytes but enqueue no
        // xterm write/callback. At quiescence they still own a frontier,
        // including the incomplete UTF-8 prefix retained by the decoder.
        // Checkpoints subtract that prefix exactly once; reconnect keeps it.
        if (
            pty?.mode === 'hot' &&
            data.length === 0 &&
            !tabInfo.writePending &&
            !tabInfo.writeBuffer?.length &&
            !tabInfo._bootstrapGate
        ) {
            this._advanceDrained(tabInfo, pty.lastFrameEnd ?? 0);
            this._scheduleCheckpointUpload(tabInfo);
        }
    }

    // Fetches raw replay pages from the server. Returns
    // { bytes, start, end, endCursor, resizes, initCols, initRows,
    // historyIncomplete, ephemeral } or null after transient failures. A
    // permanent failure (epoch change, malformed request, future fence)
    // throws an error flagged historyPermanent instead of retrying.
    // The journal never evicts, so every span from a live frontier is
    // servable; callers end their request or reattach on permanent errors.
    //
    // Recovery reads exact source spans with their current resize metadata.
    // No negotiated cached prefix, hashes, or omitted response bodies.
    async _fetchReplayPages(
        paneId: string,
        from: number,
        through: number,
        epoch: number | undefined,
        fences: ReplayFences = {},
    ): Promise<ReplayPage | null> {
        return this._fetchReplayPagesOnce(
            paneId,
            from,
            through,
            epoch,
            fences.signal,
            fences,
        );
    }

    /** Parses the certified-window header, or null when it is absent or
        malformed. A bad header never authorizes guessing a floor. */
    _parseReplayWindow(raw: string | null): ReplayWindowMeta | null {
        if (!raw || raw.length > 2048) return null;
        try {
            const v = JSON.parse(raw) as Partial<ReplayWindowMeta>;
            const seq = (n: unknown): n is number =>
                Number.isSafeInteger(n) && (n as number) >= 0;
            const size = (n: unknown): n is number =>
                Number.isInteger(n) &&
                (n as number) > 0 &&
                (n as number) <= 65535;
            if (
                !seq(v.epoch) ||
                !seq(v.oldest) ||
                !seq(v.head) ||
                v.oldest > v.head ||
                !size(v.floor_cols) ||
                !size(v.floor_rows) ||
                !size(v.head_cols) ||
                !size(v.head_rows) ||
                !this._replayPosition(
                    v.floor_event_cursor,
                    v.epoch,
                    v.oldest,
                ) ||
                !this._replayPosition(v.event_cursor, v.epoch, v.head) ||
                Number(v.floor_event_cursor!.split('.').at(-1)) >
                    Number(v.event_cursor!.split('.').at(-1))
            )
                return null;
            return v as ReplayWindowMeta;
        } catch (_e) {
            return null;
        }
    }

    _replayPosition(
        cursor: unknown,
        epoch: number,
        seq: number,
    ): cursor is string {
        if (
            typeof cursor !== 'string' ||
            cursor.length > 128 ||
            !/^v1\.\d+\.\d+\.\d+$/.test(cursor)
        )
            return false;
        const parts = cursor.split('.').slice(1).map(Number);
        return (
            parts.every(Number.isSafeInteger) &&
            parts[0] === epoch &&
            parts[1] === seq
        );
    }

    _historyPermanentError(message: string) {
        const error = new Error(message) as Error & { historyPermanent: true };
        error.historyPermanent = true;
        return error;
    }

    async _fetchReplayPagesOnce(
        paneId: string,
        from: number,
        through: number,
        epoch: number | undefined,
        requestSignal: AbortSignal | undefined,
        fences: ReplayFences = {},
    ): Promise<ReplayPage | null> {
        const { throughCursor, afterCursor, latest } = fences;
        const controller = new AbortController();
        const timer = setTimeout(
            () => controller.abort(),
            Math.max(
                0,
                (fences.deadline ?? Date.now() + REPLAY_RECOVERY_BUDGET_MS) -
                    Date.now(),
            ),
        );
        const abortOuter = () => controller.abort();
        if (requestSignal?.aborted) controller.abort();
        else
            requestSignal?.addEventListener('abort', abortOuter, {
                once: true,
            });
        try {
            // Bound each attempt with a timer-driven controller, so old
            // browsers without AbortSignal.timeout/any still get a deadline
            // instead of an unbounded fetch. Failure never authorizes
            // skipping bytes: callers keep the stream held and reconnect
            // for a fresh head.
            const signal = controller.signal;
            const validCursor = (v: unknown): v is string =>
                typeof v === 'string' &&
                v.length <= 128 &&
                /^v1\.\d+\.\d+\.\d+$/.test(v);
            let cursor = from;
            let chained = afterCursor;
            let endCursor: string | undefined;
            let targetThrough: number | undefined;
            let targetCursor: string | undefined;
            let pageInit: { initCols: number; initRows: number } | null = null;
            let incomplete = false;
            let ephemeralPage = false;
            // Through stays fenced at the attach head for every page: the
            // server caps each response at 2 MiB and the end cursor chains
            // marker filtering. Only the start advances.
            const throughParam = latest
                ? 'latest'
                : (fences.requestThrough ?? through);
            const fenceParam =
                !latest && throughCursor !== undefined
                    ? `&through_event_cursor=${encodeURIComponent(throughCursor)}`
                    : '';
            // One request per call: the caller pages, parses, yields, and
            // reports progress between responses. A marker-only page
            // advances the chain without moving the bytes.
            if (cursor > through) return null;
            let bytes: Uint8Array;
            let resizes: ReplayResize[];
            {
                // Epoch scopes the read server-side too: a pane rebirth
                // between our attach and this fetch must 409, never serve
                // another lifetime's bytes into this stream.
                const epochParam = epoch !== undefined ? `&epoch=${epoch}` : '';
                const cursorParam =
                    chained !== undefined
                        ? `&after_event_cursor=${encodeURIComponent(chained)}`
                        : '';
                const res = await fetch(
                    `/api/terminals/${encodeURIComponent(paneId)}/replay?from=${cursor}&through=${throughParam}${epochParam}${fenceParam}${cursorParam}`,
                    { cache: 'no-store', signal },
                );
                if (res.status === 204) return null;
                if ([400, 404, 409, 413].includes(res.status)) {
                    // An expired position carries the certified window, so
                    // the caller can resume at a floor instead of guessing.
                    const window = this._parseReplayWindow(
                        res.headers?.get?.('X-Phi-Replay-Window') ?? null,
                    );
                    const error = this._historyPermanentError(
                        `Terminal history unavailable (${res.status}); the requested range was not skipped.`,
                    ) as Error & { replayWindow?: ReplayWindowMeta };
                    if (res.status === 409 && window && window.epoch === epoch)
                        error.replayWindow = window;
                    throw error;
                }
                if (!res.ok) return null;
                // Bound decompressed data too: Content-Length can name
                // compressed bytes or be absent entirely.
                const maxBytes = 4 + 65536 + (2 << 20);
                let buf: Uint8Array;
                if (res.body?.getReader) {
                    const reader = res.body.getReader();
                    const parts: Uint8Array[] = [];
                    let size = 0;
                    try {
                        for (;;) {
                            const { value, done } = await reader.read();
                            if (done) break;
                            size += value.byteLength;
                            if (size > maxBytes) {
                                await reader.cancel();
                                return null;
                            }
                            parts.push(value);
                        }
                    } finally {
                        reader.releaseLock();
                    }
                    buf = new Uint8Array(size);
                    let offset = 0;
                    for (const part of parts) {
                        buf.set(part, offset);
                        offset += part.byteLength;
                    }
                } else {
                    buf = new Uint8Array(await res.arrayBuffer());
                }
                if (buf.byteLength < 4 || buf.byteLength > maxBytes)
                    return null;
                const jsonLen =
                    ((buf[0] << 24) |
                        (buf[1] << 16) |
                        (buf[2] << 8) |
                        buf[3]) >>>
                    0;
                if (jsonLen > 65536 || 4 + jsonLen > buf.byteLength)
                    return null;
                let hdr: ReplayPageHeader;
                try {
                    hdr = JSON.parse(
                        new TextDecoder().decode(buf.subarray(4, 4 + jsonLen)),
                    );
                } catch (_e) {
                    return null;
                }
                // No skipped prefixes: validate bytes, lifetime and geometry
                // before admitting any part into the terminal.
                const data = buf.subarray(4 + jsonLen);
                const seq = (n: unknown): n is number =>
                    Number.isSafeInteger(n) && (n as number) >= 0;
                if (
                    !hdr ||
                    !seq(hdr.epoch) ||
                    (epoch !== undefined && hdr.epoch !== epoch) ||
                    !seq(hdr.start) ||
                    !seq(hdr.end) ||
                    hdr.start !== cursor ||
                    hdr.end < hdr.start ||
                    (!latest && hdr.end > Number(throughParam)) ||
                    data.byteLength !== hdr.end - hdr.start ||
                    !validCursor(hdr.event_cursor) ||
                    !Number.isInteger(hdr.initial_cols) ||
                    hdr.initial_cols <= 0 ||
                    hdr.initial_cols > 65535 ||
                    !Number.isInteger(hdr.initial_rows) ||
                    hdr.initial_rows <= 0 ||
                    hdr.initial_rows > 65535 ||
                    (hdr.resizes !== undefined &&
                        (!Array.isArray(hdr.resizes) ||
                            hdr.resizes.length > 256 ||
                            hdr.resizes.some(
                                (m: ReplayResize, i: number) =>
                                    !Array.isArray(m) ||
                                    m.length !== 3 ||
                                    !seq(m[0]) ||
                                    m[0] < hdr.start ||
                                    m[0] > hdr.end ||
                                    (i > 0 &&
                                        m[0] <
                                            (hdr.resizes as ReplayResize[])[
                                                i - 1
                                            ][0]) ||
                                    !Number.isInteger(m[1]) ||
                                    !Number.isInteger(m[2]) ||
                                    m[1] <= 0 ||
                                    m[2] <= 0 ||
                                    m[1] > 65535 ||
                                    m[2] > 65535,
                            )))
                )
                    return null;

                const event = hdr.event_cursor.split('.').slice(1).map(Number);
                const afterOrdinal =
                    chained === undefined
                        ? 0
                        : Number(chained.split('.').at(-1));
                if (
                    event.some((n) => !seq(n)) ||
                    event[0] !== hdr.epoch ||
                    event[1] !== hdr.end ||
                    event[2] - afterOrdinal !== (hdr.resizes?.length ?? 0) ||
                    (!latest &&
                        throughCursor !== undefined &&
                        event[2] > Number(throughCursor.split('.').at(-1)))
                )
                    return null;
                if (latest) {
                    if (
                        !seq(hdr.through) ||
                        hdr.through < hdr.end ||
                        !validCursor(hdr.through_event_cursor)
                    )
                        return null;
                    const target = hdr.through_event_cursor
                        .split('.')
                        .slice(1)
                        .map(Number);
                    if (
                        target.some((n) => !seq(n)) ||
                        target[0] !== hdr.epoch ||
                        target[1] !== hdr.through ||
                        target[2] < event[2]
                    )
                        return null;
                }
                if (
                    !latest &&
                    throughCursor !== undefined &&
                    (hdr.through !== throughParam ||
                        hdr.through_event_cursor !== throughCursor)
                )
                    return null;
                targetThrough = hdr.through;
                targetCursor = hdr.through_event_cursor;
                if (!pageInit)
                    pageInit = {
                        initCols: hdr.initial_cols,
                        initRows: hdr.initial_rows,
                    };
                if (hdr.history_incomplete === true) incomplete = true;
                if (hdr.ephemeral === true) ephemeralPage = true;
                // A latest page may overrun the requested end: trim bytes
                // and markers to it. Trimming only happens on the final
                // page, so no chained cursor is lost.
                let pageData = data;
                let pageResizes = hdr.resizes || [];
                let pageEnd = hdr.end;
                if (pageEnd > through) {
                    pageData = data.subarray(0, through - cursor);
                    pageResizes = pageResizes.filter((m) => m[0] <= through);
                    pageEnd = through;
                    // The response cursor certifies the untrimmed page.
                    // Carry only the geometry actually parsed by this view.
                    hdr.event_cursor = `v1.${hdr.epoch}.${pageEnd}.${afterOrdinal + pageResizes.length}`;
                }
                bytes = pageData;
                resizes = pageResizes;
                if (hdr.end <= cursor) {
                    // A marker-only page advances the chain, not the bytes.
                    // Neither advancing is a stuck server, not a slow one.
                    if (
                        hdr.event_cursor === undefined ||
                        hdr.event_cursor === chained
                    )
                        return null;
                    chained = hdr.event_cursor;
                    endCursor = hdr.event_cursor;
                } else {
                    cursor = pageEnd;
                    if (hdr.event_cursor !== undefined) {
                        chained = hdr.event_cursor;
                        endCursor = hdr.event_cursor;
                    }
                }
            }
            // One request per call: the caller pages, parses, yields, and
            // reports progress between responses.
            return {
                start: from,
                end: cursor,
                through: targetThrough,
                throughCursor: targetCursor,
                byteLength: bytes.byteLength,
                bytes,
                // Production replay consumes bytes through its stream decoder.
                // Keep the text convenience without decoding the span twice.
                get text() {
                    return new TextDecoder().decode(bytes);
                },
                resizes,
                initCols: pageInit ? pageInit.initCols : 80,
                initRows: pageInit ? pageInit.initRows : 24,
                historyIncomplete: incomplete,
                ephemeral: ephemeralPage,
                ...(endCursor === undefined ? {} : { endCursor }),
            };
        } catch (error) {
            // Permanent history failures propagate to the caller; anything
            // else (timeout, transport, abort, malformed envelope) stays a
            // transient null for the existing retry paths.
            if ((error as { historyPermanent?: boolean })?.historyPermanent)
                throw error;
            return null;
        } finally {
            clearTimeout(timer);
            requestSignal?.removeEventListener('abort', abortOuter);
        }
    }

    // Attaches the hot protocol's data/gap callbacks onto a pane's socket
    // options. Returns the PTYWebSocketOptions object for the ctor.
    // hostname_override is a display label only — it never rides a
    // socket option; the socket dials the real page origin.
    _hotOptions(tabInfo: TabInfo) {
        return {
            hot: true,
            onAttachHead: (info: AttachHeadInfo, socket?: TabSocket) => {
                if (socket && socket !== tabInfo.ws) return;
                return this._onAttachHead(tabInfo, info);
            },
            onGap: (from: number, to: number, socket?: TabSocket) => {
                if (socket && socket !== tabInfo.ws) return;
                return this._onLiveGap(tabInfo, from, to);
            },
            onRefreshResult: (result: RefreshReceipt, socket?: TabSocket) =>
                this._onRefreshResult(tabInfo, socket ?? tabInfo.ws, result),
        };
    }

    async _onAttachHead(tabInfo: TabInfo, info: AttachHeadInfo) {
        const pty = tabInfo.ws;
        if (!pty || pty.mode !== 'hot') return;
        // Live frames after the attach head must not overtake replay bytes.
        // Hold for every attach, including a same-epoch reconnect: a delta
        // still carries bytes below the live frontier. Every bootstrap path
        // releases this hold after the replay and fit settle.
        pty.hold?.();
        // A receipt from a replaced socket can never satisfy this attach.
        if (tabInfo._refreshRequest && tabInfo._refreshRequest.socket !== pty) {
            if (tabInfo._refreshRequest.timer)
                clearTimeout(tabInfo._refreshRequest.timer);
            tabInfo._refreshRequest = null;
            if (tabInfo._recovery) tabInfo._recovery.suppressFastPath = true;
        }
        const prevEpoch = tabInfo.paneEpoch;
        const samePane = prevEpoch !== undefined && prevEpoch === info.epoch;
        tabInfo._attachHead = info;
        if (prevEpoch !== undefined && !samePane) {
            this._finishRecoveryEpisode(tabInfo);
            tabInfo._limitedRecovery = false;
        }
        if (
            tabInfo._limitedRecovery ||
            (tabInfo._recovery && Date.now() >= tabInfo._recovery.deadline)
        ) {
            this._enterLimitedRecovery(tabInfo, true);
            return;
        }
        if (!samePane || !tabInfo._termOpened) {
            tabInfo._replayHistorical =
                !!tabInfo._termOpened || !tabInfo._freshReplay;
            tabInfo._historicalReplayFence = tabInfo._replayHistorical
                ? { head: info.head, cursor: info.eventCursor }
                : null;
        }
        if (!samePane) {
            // A different pane lifetime owns a different byte stream.
            tabInfo._bootstrapGen = (tabInfo._bootstrapGen ?? 0) + 1;
        }
        if (!samePane && tabInfo._termOpened) {
            // Finish admitted old-epoch writes before resetting the screen.
            tabInfo.paneEpoch = info.epoch;
            const drain = this._drainSettled(tabInfo);
            tabInfo._bootstrapGate = drain;
            await drain;
            if (
                tabInfo.ws !== pty ||
                tabInfo.paneEpoch !== info.epoch ||
                tabInfo.finalizing
            )
                return;
            if (tabInfo._bootstrapGate === drain) tabInfo._bootstrapGate = null;
        }
        // Durability warnings ride the attach and every replay page.
        // Surface them once per pane lifetime, beside the terminal.
        if (!samePane) this._noteReplayDurability(tabInfo, info);

        if (samePane && tabInfo._termOpened) {
            // Both replay and Pi repaint must finish the previous parser owner.
            while (tabInfo._bootstrapGate) {
                const pendingBootstrap = tabInfo._bootstrapGate;
                await pendingBootstrap.catch(() => {});
                if (
                    tabInfo.isDead ||
                    tabInfo.ws !== pty ||
                    tabInfo.paneEpoch !== info.epoch ||
                    tabInfo.finalizing
                )
                    return;
                if (tabInfo._bootstrapGate === pendingBootstrap) break;
            }
            // Finish old-socket writes before resetting or choosing a resume
            // point; a received frontier is not yet a parsed frontier.
            if (tabInfo.writePending || tabInfo.writeBuffer?.length) {
                const drainGate = this._drainSettled(tabInfo);
                tabInfo._bootstrapGen = (tabInfo._bootstrapGen ?? 0) + 1;
                tabInfo._bootstrapGate = drainGate;
                await drainGate;
                if (
                    tabInfo.isDead ||
                    tabInfo.ws !== pty ||
                    tabInfo._bootstrapGate !== drainGate ||
                    tabInfo.finalizing
                ) {
                    if (tabInfo._bootstrapGate === drainGate) {
                        tabInfo._bootstrapGate = null;
                    }
                    return;
                }
                // The queue is now actually parsed. Its gate suppressed
                // automatic advancement; publish that proven frontier here.
                tabInfo.drainedSeq = tabInfo.queuedSeq ?? tabInfo.drainedSeq;
                tabInfo._bootstrapGate = null;
            }
        }

        if (this._piRefreshEligible(tabInfo, info, samePane)) {
            if (!tabInfo._termOpened) {
                tabInfo._streamDecoder = pty.decoder ?? null;
                try {
                    tabInfo.term.resize(info.headCols!, info.headRows!);
                } catch (_e) {
                    /* default size; post-open fit corrects it */
                }
                tabInfo.paneEpoch = info.epoch;
                tabInfo.paneOldest = info.oldest;
                tabInfo._floorCursor = info.floorEventCursor;
                tabInfo.queuedSeq = 0;
                tabInfo.drainedSeq = 0;
                this._openTermAndViewport(tabInfo);
            }
            this._startRefreshFastPath(tabInfo, pty, info);
            return;
        }

        if (!tabInfo._termOpened) {
            tabInfo._streamDecoder = pty.decoder ?? null;
            // Fresh tab: size the parser to the replay baseline and open
            // the terminal now; the retained prefix replays in the
            // background. First paint is not gated on the network.
            try {
                tabInfo.term.resize(
                    info.floorCols ?? info.initialCols,
                    info.floorRows ?? info.initialRows,
                );
            } catch (_e) {
                /* default size; post-open fit corrects it */
            }
            tabInfo.paneEpoch = info.epoch;
            tabInfo.paneOldest = info.oldest;
            tabInfo._floorCursor = info.floorEventCursor;
            tabInfo.queuedSeq = 0;
            tabInfo.drainedSeq = 0;
            tabInfo._replayCursor = `v1.${info.epoch}.0.0`;
            this._openTermAndViewport(tabInfo);
            this._bootstrappedRelease(
                tabInfo,
                pty,
                0,
                info.head,
                info.eventCursor,
            );
            return;
        }

        if (samePane) {
            // Same-epoch reconnect preserves the parser and decoder: resume
            // from the proven frontier without resetting anything.
            const from = tabInfo.drainedSeq ?? 0;
            // A parsed batch can end with an incomplete UTF-8 prefix in
            // the decoder, even though no glyph reached xterm yet. Keep
            // that prefix on a same-pane, fully-drained reconnect.
            if (
                tabInfo._streamDecoder &&
                from === tabInfo.queuedSeq &&
                from <= info.head
            ) {
                pty.decoder = tabInfo._streamDecoder;
            }
            tabInfo._streamDecoder = pty.decoder ?? null;
            tabInfo.paneEpoch = info.epoch;
            // A certified floor only moves forward for one lifetime; a
            // reconnect must not re-open a prefix an earlier page refused.
            tabInfo.paneOldest = info.oldest;
            tabInfo._floorCursor = info.floorEventCursor;
            if (
                tabInfo._forceRedraw ||
                tabInfo._replayBaseline ||
                from < info.oldest ||
                tabInfo._recovery?.suppressFastPath
            ) {
                tabInfo._replayHistorical = true;
                tabInfo._historicalReplayFence = {
                    head: info.head,
                    cursor: info.eventCursor,
                };
                tabInfo._replayBaseline = {
                    cols: info.floorCols ?? info.initialCols,
                    rows: info.floorRows ?? info.initialRows,
                };
                this._bootstrappedRelease(
                    tabInfo,
                    pty,
                    0,
                    info.head,
                    info.eventCursor,
                );
                return;
            }
            if (from >= 0 && from <= info.head) {
                this._bootstrappedRelease(
                    tabInfo,
                    pty,
                    from,
                    info.head,
                    info.eventCursor,
                );
            } else {
                // A resize is not a repair for missing source bytes. Never
                // release a socket across an unfilled or regressed frontier.
                try {
                    pty.ws?.close?.();
                } catch (_e) {}
            }
            return;
        }

        // Keep the old lifetime's coherent view until a validated page
        // arrives. A slow or failed request must not erase the last view.
        pty.decoder = new TextDecoder('utf-8');
        tabInfo._streamDecoder = pty.decoder;
        tabInfo._replayBaseline = {
            cols: info.floorCols ?? info.initialCols,
            rows: info.floorRows ?? info.initialRows,
        };
        tabInfo.paneEpoch = info.epoch;
        tabInfo.paneOldest = info.oldest;
        tabInfo._floorCursor = info.floorEventCursor;
        tabInfo.queuedSeq = 0;
        tabInfo.drainedSeq = 0;
        tabInfo._replayCursor = `v1.${info.epoch}.0.0`;
        this._bootstrappedRelease(tabInfo, pty, 0, info.head, info.eventCursor);
    }

    // True when this attach may skip history and ask Pi for one repaint.
    // The hint is advisory: the receipt decides. A same-epoch reconnect
    // with a usable local frontier repairs only its missing range, and a
    // manual Refresh Console is an explicit repaint request.
    _piRefreshEligible(
        tabInfo: TabInfo,
        info: AttachHeadInfo,
        samePane: boolean,
    ): boolean {
        if (info.terminalRefreshAvailable !== true) return false;
        if (!info.headCols || !info.headRows) return false;
        if (tabInfo.isDead || tabInfo.finalizing) return false;
        if (this._terminalPanelVisible?.(tabInfo) === false) return false;
        const rec = tabInfo._recovery;
        if (
            rec &&
            (rec.suppressFastPath ||
                rec.attempts >= REPLAY_RECOVERY_ATTEMPTS ||
                Date.now() > rec.deadline)
        )
            return false;
        if (tabInfo._termOpened && samePane)
            return tabInfo._forceRedraw === true;
        return true;
    }

    // One recovery episode carries its deadline and attempt count across
    // replacement sockets: a WS open or a HEAD adoption never renews it.
    _beginRecoveryEpisode(tabInfo: TabInfo) {
        const rec = tabInfo._recovery;
        if (rec) return rec;
        tabInfo._recovery = {
            deadline: Date.now() + REPLAY_RECOVERY_BUDGET_MS,
            attempts: 1,
            suppressFastPath: false,
        };
        return tabInfo._recovery;
    }

    _finishRecoveryEpisode(tabInfo: TabInfo) {
        const pending = tabInfo._refreshRequest;
        if (pending?.timer) clearTimeout(pending.timer);
        tabInfo._refreshRequest = null;
        tabInfo._recovery = null;
    }

    // Starts one repaint-based attach. The parser is reset at the certified
    // head grid and no retained bytes are replayed: the Pi repaint is the
    // screen. Live delivery stays held until the refresh-marked resize goes
    // out, so the repaint and the geometry reach the viewer in that order.
    _startRefreshFastPath(
        tabInfo: TabInfo,
        pty: TabSocket,
        info: AttachHeadInfo,
    ) {
        this._beginRecoveryEpisode(tabInfo);
        tabInfo.paneEpoch = info.epoch;
        tabInfo.paneOldest = info.oldest;
        tabInfo._floorCursor = info.floorEventCursor;
        tabInfo._replayBaseline = null;
        pty.decoder = new TextDecoder('utf-8');
        tabInfo._streamDecoder = pty.decoder;
        try {
            this._resetPaneBuffer(tabInfo);
        } catch (e) {
            console.error('[term] reset before repaint failed:', e);
        }
        try {
            tabInfo.term.resize(info.headCols!, info.headRows!);
        } catch (_e) {
            /* the post-release fit corrects the grid */
        }
        tabInfo.queuedSeq = info.head;
        tabInfo.drainedSeq = info.head;
        tabInfo._replayCursor =
            info.eventCursor || `v1.${info.epoch}.${info.head}.0`;
        tabInfo._forceRedraw = false;
        tabInfo._piRefreshNext = true;
        this._bootstrappedRelease(
            tabInfo,
            pty,
            info.head,
            info.head,
            info.eventCursor,
        );
    }

    // Bounds the receipt wait with what is left of the episode budget. A
    // silent host is UNKNOWN: it is never resent.
    _armRefreshDeadline(tabInfo: TabInfo) {
        const pending = tabInfo._refreshRequest;
        if (!pending) return;
        if (pending.timer) clearTimeout(pending.timer);
        const remaining = Math.max(
            0,
            Math.min(
                tabInfo._recovery?.deadline ?? Date.now(),
                Date.now() + 3000,
            ) - Date.now(),
        );
        pending.timer = setTimeout(() => {
            if (tabInfo._refreshRequest !== pending) return;
            tabInfo._refreshRequest = null;
            this._fallbackAfterRefresh(tabInfo);
        }, remaining);
    }

    // One receipt decides. A late or foreign receipt can never complete a
    // different request; NOT_SENT and UNKNOWN are never resent.
    _onRefreshResult(
        tabInfo: TabInfo,
        socket: TabSocket | null,
        receipt: RefreshReceipt,
    ) {
        const pending = tabInfo._refreshRequest;
        if (!pending || pending.id !== receipt.requestId) return;
        if (pending.socket !== socket) return;
        if (pending.gen !== tabInfo._bootstrapGen) return;
        if (pending.dispatched) return;
        if (pending.timer) clearTimeout(pending.timer);
        pending.timer = null;
        if (receipt.outcome === 'dispatched') {
            // One accepted repaint for this window. Live delivery continues;
            // the episode ends only once a drained frame passes the head.
            pending.dispatched = true;
            if ((tabInfo.drainedSeq ?? 0) > pending.head) {
                this._finishRecoveryEpisode(tabInfo);
            } else {
                pending.timer = setTimeout(
                    () => {
                        if (tabInfo._refreshRequest === pending)
                            this._fallbackAfterRefresh(tabInfo);
                    },
                    Math.max(
                        0,
                        (tabInfo._recovery?.deadline ?? Date.now()) -
                            Date.now(),
                    ),
                );
            }
            const key = `${tabInfo.paneEpoch}:${pending.head}:${tabInfo.term?.cols}x${tabInfo.term?.rows}`;
            tabInfo._redrawnKey = key;
            tabInfo._redraws = (tabInfo._redraws ?? 0) + 1;
            this._debugRedraw(tabInfo, 'painted', key);
            return;
        }
        tabInfo._refreshRequest = null;
        this._fallbackAfterRefresh(tabInfo);
    }

    // A refused or uncertain repaint falls back to one finite history
    // replay inside the episode budget. The fast path stays suppressed for
    // the rest of the episode, and a spent budget leaves the last view in
    // place with a bounded live-only note instead of an empty screen.
    _fallbackAfterRefresh(tabInfo: TabInfo) {
        const rec = tabInfo._recovery;
        if (!rec) return;
        if (
            rec.attempts >= REPLAY_RECOVERY_ATTEMPTS ||
            Date.now() > rec.deadline
        ) {
            this._enterLimitedRecovery(tabInfo);
            return;
        }
        rec.suppressFastPath = true;
        rec.attempts += 1;
        rec.socket = null;
        this.reconnectTab(tabInfo, { auto: true });
    }

    // The start spinner covers the pane until the first write. Recovery can
    // finish with an empty screen (refused history, zero-byte window), and a
    // spinner parked over a usable terminal blocks the click that focuses it.
    _dismissTabLoader(tabInfo: TabInfo) {
        if (!tabInfo.loaderEl) return;
        const loader = tabInfo.loaderEl;
        tabInfo.loaderEl = null;
        tabInfo.hasStarted = true;
        loader.remove();
    }

    // Limited recovery: keep the last view and input, stop automatic
    // history recovery, and continue from the certified head. This is an
    // explicit fallback, never a claim that missing bytes were parsed.
    _enterLimitedRecovery(tabInfo: TabInfo, certifiedAttach = false) {
        const notify = !tabInfo._limitedRecovery;
        tabInfo._limitedRecovery = true;
        this._finishRecoveryEpisode(tabInfo);
        tabInfo._replayAbort?.abort();
        tabInfo._bootstrapGen = (tabInfo._bootstrapGen ?? 0) + 1;
        tabInfo._bootstrapGate = null;
        const pty = tabInfo.ws;
        const info = tabInfo._attachHead;
        if (certifiedAttach && !tabInfo.isDead && pty?.mode === 'hot' && info) {
            tabInfo.paneEpoch = info.epoch;
            tabInfo.queuedSeq = tabInfo.drainedSeq = info.head;
            tabInfo._replayCursor = info.eventCursor;
            pty.decoder = new TextDecoder('utf-8');
            tabInfo._streamDecoder = pty.decoder;
            pty.adoptState?.(info.head);
            this._dismissTabLoader(tabInfo);
            pty.release?.();
        } else if (!tabInfo.isDead) {
            pty?.ws?.close?.();
        }
        this._hideReplayProgress(tabInfo);
        if (notify)
            this.app?.showToast?.(
                'History could not be recovered; showing live output only.',
                { type: 'info', title: 'Terminal' },
            );
    }

    // Replays the raw journal from `from` to the attach head in the
    // background, then releases live delivery. Aborted silently when the
    // page is gone or the pane is dead. Ordered bootstrap: finish parsing,
    // adopt the last live geometry, then release. The release targets the
    // attach-time socket only: a reconnect swaps tabInfo.ws, and releasing
    // a stale socket would flush its orphaned frames into the new stream.
    _bootstrappedRelease(
        tabInfo: TabInfo,
        pty: TabSocket,
        from: number,
        head: number,
        throughCursor: string | undefined,
    ) {
        const rec = this._beginRecoveryEpisode(tabInfo);
        if (rec.socket && rec.socket !== pty) rec.attempts++;
        rec.socket = pty;
        if (
            rec.attempts > REPLAY_RECOVERY_ATTEMPTS ||
            Date.now() >= rec.deadline
        ) {
            this._enterLimitedRecovery(tabInfo);
            return;
        }
        tabInfo._replayAbort?.abort();
        // Generation counters serialize overlapping bootstraps on one
        // socket (a second head while a delta fetch is in flight): only
        // the newest generation writes or releases; older ones dissolve.
        // Production sends one head per connection, so this is purely
        // defensive — but without it a duplicate head would append a
        // stale delta below newer bytes.
        const gen = (tabInfo._bootstrapGen ?? 0) + 1;
        tabInfo._bootstrapGen = gen;
        tabInfo._gapInFlight = false;
        if (tabInfo._piRefreshNext) {
            tabInfo._piRefreshNext = false;
            tabInfo._refreshSeq = (tabInfo._refreshSeq ?? 0) + 1;
            tabInfo._refreshRequest = {
                id: String(tabInfo._refreshSeq),
                socket: pty,
                gen,
                head,
                dispatched: false,
                timer: null,
            };
        }
        // One barrier owns replay and sizing. Release is idempotent and
        // happens only after the parser and current geometry are settled.
        const releaseOnce = () => {
            if (tabInfo._bootstrapGate === boot) {
                tabInfo._bootstrapGate = null;
                if (tabInfo.ws === pty) {
                    try {
                        pty.release?.();
                    } catch (_e) {}
                    if (tabInfo._pendingPanelFit) this._queuePanelFit(tabInfo);
                }
            }
        };
        let boot: Promise<void> | null = null;
        boot = (async () => {
            const runDelta = async () => {
                try {
                    return await this._bootstrapDelta(
                        tabInfo,
                        from,
                        head,
                        gen,
                        releaseOnce,
                        throughCursor,
                    );
                } catch (error) {
                    console.warn('[term] bootstrap failed:', error);
                    return { kind: 'failed', error } as const;
                }
            };
            let outcome = await runDelta();
            const refused = (
                outcome as {
                    error?: { replayWindow?: ReplayWindowMeta };
                } | null
            )?.error?.replayWindow;
            if (
                outcome?.kind === 'failed' &&
                refused &&
                refused.epoch === tabInfo.paneEpoch &&
                (refused.oldest > from ||
                    (refused.oldest === from &&
                        Number(refused.floor_event_cursor.split('.').at(-1)) >
                            Number(
                                (
                                    tabInfo._replayCursor ??
                                    tabInfo._floorCursor ??
                                    '0'
                                )
                                    .split('.')
                                    .at(-1),
                            ))) &&
                rec.attempts < REPLAY_RECOVERY_ATTEMPTS &&
                Date.now() < rec.deadline &&
                tabInfo.ws === pty &&
                tabInfo._bootstrapGen === gen
            ) {
                // The server refused the requested prefix and certified where
                // its window now starts. Adopt that floor and replay once from
                // there; the refused pair is never sent twice.
                tabInfo.paneOldest = refused.oldest;
                tabInfo._floorCursor = refused.floor_event_cursor;
                rec.attempts++;
                from = refused.oldest;
                head = refused.head;
                throughCursor = refused.event_cursor;
                tabInfo._replayCursor = refused.floor_event_cursor;
                tabInfo._attachHead = {
                    ...tabInfo._attachHead!,
                    epoch: refused.epoch,
                    oldest: refused.oldest,
                    head: refused.head,
                    eventCursor: refused.event_cursor,
                };
                tabInfo._replayBaseline = {
                    cols: refused.floor_cols,
                    rows: refused.floor_rows,
                };
                outcome = await runDelta();
            }
            switch (outcome?.kind) {
                case 'applied':
                    releaseOnce();
                    if (!tabInfo._refreshRequest)
                        this._finishRecoveryEpisode(tabInfo);
                    return;
                case 'live-now': {
                    // The reader cancelled the replay: drop the partial
                    // prefix and show live output only. The frontier jumps
                    // to the attach head; held frames carry the tail.
                    if (tabInfo.ws !== pty || tabInfo._bootstrapGen !== gen)
                        return;
                    try {
                        this._resetPaneBuffer(tabInfo);
                    } catch (e) {
                        console.error(
                            '[term] reset on replay cancel failed:',
                            e,
                        );
                    }
                    tabInfo.queuedSeq = head;
                    tabInfo.drainedSeq = head;
                    pty.decoder = new TextDecoder('utf-8');
                    tabInfo._streamDecoder = pty.decoder;
                    tabInfo._replayCursor = throughCursor;
                    this._fitVisibleTerminal(tabInfo);
                    releaseOnce();
                    this.app?.showToast?.(
                        'Replay cancelled; showing live output only.',
                        { type: 'info', title: 'Terminal' },
                    );
                    return;
                }
                case 'cancelled':
                    // A successor owns the socket and the gate; nothing here
                    // is ours to release or close.
                    return;
                default: {
                    // Never release held live frames across an unfilled interval.
                    if (tabInfo.ws !== pty || tabInfo._bootstrapGen !== gen)
                        return;
                    tabInfo._bootstrapGate = null;
                    if (tabInfo.exitCode != null) return;
                    if (
                        rec.attempts >= REPLAY_RECOVERY_ATTEMPTS ||
                        Date.now() >= rec.deadline
                    ) {
                        this._enterLimitedRecovery(tabInfo);
                        return;
                    }
                    try {
                        pty.ws?.close?.();
                    } catch (_e) {}
                }
            }
        })();
        tabInfo._bootstrapGate = boot;
        this._trackBootstrap(tabInfo, boot);
    }

    // Tracked bootstrap: prod never awaits these, so settled entries prune
    // themselves (no per-reconnect slot leak) and rejections are swallowed
    // here — a failed delta only means a slower open, never a crash.
    // Tests use the live array as a flush barrier; Promise.all snapshots
    // at call time, so pruning after settle is invisible to them.
    _trackBootstrap(tabInfo: TabInfo, promise: Promise<unknown>) {
        tabInfo._pendingBootstraps = tabInfo._pendingBootstraps || [];
        tabInfo._pendingBootstraps.push(promise);
        promise
            .catch(() => {})
            .finally(() => {
                const arr = tabInfo._pendingBootstraps;
                if (!arr) return;
                const i = arr.indexOf(promise);
                if (i >= 0) arr.splice(i, 1);
            });
    }

    // Durability warnings ride the attach and every replay page. Note them
    // once per pane lifetime: some output may be missing, or the pane may
    // not survive a restart.
    _noteReplayDurability(
        tabInfo: TabInfo,
        info: { history_incomplete?: boolean; ephemeral?: boolean },
    ) {
        const epoch = tabInfo.paneEpoch;
        if (epoch === undefined) return;
        tabInfo._durabilityNoted ??= {};
        if (tabInfo._durabilityNoted[epoch]) return;
        const incomplete = info.history_incomplete === true;
        const ephemeral = info.ephemeral === true;
        if (!incomplete && !ephemeral) return;
        tabInfo._durabilityNoted[epoch] = true;
        const parts = [];
        if (incomplete) {
            parts.push(
                'some output from before the last shutdown was not recorded',
            );
        }
        if (ephemeral) {
            parts.push(
                'this pane is not persisted and will not survive a restart',
            );
        }
        this.app?.showToast?.(`Terminal history notice: ${parts.join('; ')}.`, {
            type: 'info',
            title: 'Terminal',
        });
    }

    // Concise replay progress beside the terminal, never a blocking modal.
    // Quick replays skip the pill; longer ones show bytes and a cancel.
    _showReplayProgress(tabInfo: TabInfo, done: number, total: number) {
        const remaining = total - done;
        if (remaining <= 262144 && !tabInfo._replayProgressEl) return;
        let el = tabInfo._replayProgressEl;
        if (!el || !el.isConnected) {
            el = document.createElement('div');
            el.className = 'replay-progress';
            el.innerHTML =
                '<span class="replay-progress-text"></span><button class="replay-progress-cancel btn">Cancel</button>';
            el.querySelector('.replay-progress-cancel')?.addEventListener(
                'click',
                () => {
                    tabInfo._replayCancel = true;
                    tabInfo._replayAbort?.abort();
                },
            );
            tabInfo.termContainer?.appendChild(el);
            tabInfo._replayProgressEl = el;
        }
        const fmt = (n: number) =>
            n >= 1048576
                ? `${(n / 1048576).toFixed(1)} MiB`
                : `${Math.max(0, Math.round(n / 1024))} KiB`;
        const text = el.querySelector('.replay-progress-text');
        if (text)
            text.textContent =
                total > 0
                    ? `Replaying history ${fmt(done)} / ${fmt(total)}`
                    : 'Replaying history';
    }

    _hideReplayProgress(tabInfo: TabInfo) {
        tabInfo._replayProgressEl?.remove();
        tabInfo._replayProgressEl = null;
    }

    // A received geometry marker is adopted, never answered: adopting must
    // not emit another resize, or two viewers would echo forever.
    async _adoptLiveGeometry(
        tabInfo: TabInfo,
        geom: ReplayGeometry | null | undefined,
        socket: TabSocket | null | undefined = tabInfo?.ws,
    ) {
        if (!socket) return;
        const current = () =>
            this.tabs.get(tabInfo.paneId) === tabInfo &&
            !tabInfo.finalizing &&
            socket === tabInfo.ws;
        if (!geom || socket?.mode !== 'hot' || !current()) return;
        const m = /^v1\.(\d+)\.(\d+)\.(\d+)$/.exec(geom.event_cursor || '');
        if (!m || Number(m[1]) !== tabInfo.paneEpoch) return;
        const cols = geom.cols ?? 0;
        const rows = geom.rows ?? 0;
        if (
            !Number.isInteger(cols) ||
            !Number.isInteger(rows) ||
            cols <= 0 ||
            rows <= 0 ||
            cols > 65535 ||
            rows > 65535
        )
            return;
        // Stop socket delivery synchronously, before yielding to xterm.
        // Bytes on each side of this marker must parse in different grids.
        socket.hold?.();
        await this._drainSettled(tabInfo);
        if (!current()) return;
        try {
            const ordinal = Number(m[3]);
            const previous = Number(
                tabInfo._replayCursor?.split('.').at(-1) ?? '0',
            );
            if (ordinal <= previous) {
                socket.release?.();
                return;
            }
            if (
                Number(m[2]) !== (tabInfo.drainedSeq ?? 0) ||
                ordinal !== previous + 1
            ) {
                socket.ws?.close?.();
                return;
            }
            if (
                tabInfo.term &&
                (tabInfo.term.cols !== cols || tabInfo.term.rows !== rows)
            )
                this._resizeWithReaderAnchor(tabInfo, () =>
                    tabInfo.term.resize(cols, rows),
                );
            // Another viewer may have resized the PTY since our last send.
            // Remember the committed grid without echoing it back.
            this._markBackendGrid(tabInfo);
            tabInfo._replayCursor = geom.event_cursor ?? null;
        } catch (_e) {
            try {
                socket.ws?.close?.();
            } catch (_ignored) {}
            return;
        }
        socket.release?.();
    }

    async _parseRecordingRange(
        tabInfo: TabInfo,
        range: ReplayPage,
        current: () => boolean,
        deliver: ((bytes: Uint8Array) => void) | undefined,
        decodeSocket: TabSocket | null | undefined = tabInfo.ws,
        historical = true,
    ) {
        // Resize only after preceding bytes reach the parser. Applying
        // geometry to a queued write interprets that write in the new grid.
        await this._drainSettled(tabInfo);
        if (!current()) return false;
        const markers = (range.resizes || [])
            .slice()
            .sort((a: ReplayResize, b: ReplayResize) => a[0] - b[0]);
        let prior: [number, number, number] | undefined;
        const changes: ReplayResize[] = [];
        for (const marker of markers) {
            if (marker[0] < range.start) prior = marker;
            else if (marker[0] <= range.end) changes.push(marker);
        }
        if (prior) changes.unshift(prior);
        // Replayed bytes can make xterm answer old queries; those replies
        // must not reach the live app. The input path suppresses non-user
        // output while this flag stands.
        tabInfo._historyParsing = historical;
        const epoch = tabInfo.paneEpoch;
        let ordinal = Number(tabInfo._replayCursor?.split('.').at(-1) ?? '0');
        let cursor = range.start;
        const parse = async (end: number) => {
            while (cursor < end) {
                const batchEnd = Math.min(end, cursor + (64 << 10));
                const bytes = range.bytes.subarray(
                    cursor - range.start,
                    batchEnd - range.start,
                );
                if (deliver) {
                    // The socket alone owns decoding and gap sequencing.
                    deliver(bytes);
                } else {
                    const text = decodeSocket?.decodeOutput
                        ? decodeSocket.decodeOutput(bytes)
                        : decodeSocket?.decoder
                          ? decodeSocket.decoder.decode(bytes, { stream: true })
                          : new TextDecoder().decode(bytes);
                    this.writeToTerminal(tabInfo, text);
                }
                await this._drainSettled(tabInfo);
                // A disconnect can cancel the rest of this page, not bytes
                // already parsed. Keep its byte/event position recoverable.
                if (!tabInfo.finalizing && tabInfo.paneEpoch === epoch) {
                    tabInfo.queuedSeq = Math.max(
                        tabInfo.queuedSeq ?? 0,
                        batchEnd,
                    );
                    this._advanceDrained(tabInfo, batchEnd);
                }
                if (!current()) return false;
                cursor = batchEnd;
            }
            return true;
        };
        try {
            for (const [at, cols, rows] of changes) {
                if (!(await parse(Math.max(range.start, at)))) return false;
                if (!current()) return false;
                if (tabInfo.term.cols !== cols || tabInfo.term.rows !== rows)
                    this._resizeWithReaderAnchor(tabInfo, () =>
                        tabInfo.term.resize(cols, rows),
                    );
                if (at >= range.start)
                    tabInfo._replayCursor = `v1.${epoch}.${at}.${++ordinal}`;
            }
            return await parse(range.end);
        } finally {
            tabInfo._historyParsing = false;
        }
    }

    async _bootstrapDelta(
        tabInfo: TabInfo,
        from: number,
        head: number,
        expectGen: number,
        onReady: (() => void) | undefined,
        throughCursor: string | undefined,
    ) {
        const ws = tabInfo.ws;
        const epoch = tabInfo.paneEpoch;
        const historicalFence =
            tabInfo._historicalReplayFence &&
            tabInfo._historicalReplayFence.head >= from
                ? tabInfo._historicalReplayFence
                : null;
        let admitted = false;
        const current = () =>
            !tabInfo.finalizing &&
            tabInfo.paneEpoch === epoch &&
            (tabInfo.ws === ws || admitted) &&
            (expectGen === undefined || tabInfo._bootstrapGen === expectGen);
        if (!current()) return { kind: 'cancelled', reason: 'stale' };
        // Even a zero-delta resume must finish its queued writes before
        // fitting the live viewport and synchronizing backend dimensions.
        if (
            from === head ||
            tabInfo.writePending ||
            tabInfo.writeBuffer?.length
        ) {
            await this._drainSettled(tabInfo);
            if (!current()) return { kind: 'cancelled', reason: 'stale' };
        }
        // A fresh viewer, or one whose cursor fell below the certified floor,
        // cannot replay evicted bytes. Start at the floor instead of asking
        // for a prefix the server refuses (409) and repainting nothing.
        const certifiedFloor = Number(tabInfo.paneOldest ?? 0);
        let startOrdinal: string | null = null;
        if (certifiedFloor > from) {
            from = certifiedFloor;
            // The floor can sit inside a resize timeline: take its ordinal
            // from the attach cursor instead of assuming zero.
            startOrdinal = tabInfo._floorCursor?.split('.').at(-1) ?? '0';
            tabInfo._replayBaseline = tabInfo._replayBaseline ?? {
                cols:
                    tabInfo._attachHead?.floorCols ?? tabInfo.term?.cols ?? 80,
                rows:
                    tabInfo._attachHead?.floorRows ?? tabInfo.term?.rows ?? 24,
            };
            this._noteReplayTruncated(tabInfo, certifiedFloor);
        }
        if (tabInfo._replayBaseline && from === certifiedFloor) {
            // A full repaint starts at the certified byte/ordinal pair,
            // never the ordinal left over from a later live frontier.
            startOrdinal = tabInfo._floorCursor?.split('.').at(-1) ?? '0';
        }
        let cursor = from;
        const target = head;
        // Bounded redraw. A cold attach repaints by resetting the pane buffer
        // and replaying the window. Repeating that for the same window appends
        // scrollback and moves the viewport, so a repeat is suppressed: the
        // screen already holds those bytes and live output continues from the
        // same head. Only an explicit Refresh Console overrides this.
        let redrawKey: string | null = null;
        const baselineForRedraw = tabInfo._replayBaseline;
        if (baselineForRedraw) {
            redrawKey = `${epoch}:${target}:${baselineForRedraw.cols}x${baselineForRedraw.rows}`;
            const repeated =
                !tabInfo._forceRedraw && tabInfo._redrawnKey === redrawKey;
            if (repeated) {
                tabInfo._replayBaseline = null;
                this._debugRedraw(tabInfo, 'suppressed', redrawKey);
                // This is already painted, not a cancelled replay. The
                // outer bootstrap must not erase it on its live-now path.
                tabInfo.queuedSeq = tabInfo.drainedSeq = target;
                tabInfo._replayCursor = throughCursor;
                ws?.adoptState?.(target);
                this._fitVisibleTerminal(tabInfo);
                onReady?.();
                return { kind: 'applied', through: target };
            }
        }
        // Cursor position includes the last parsed resize, not merely
        // the byte frontier. A zero-byte delta can still change geometry.
        const ordinal =
            startOrdinal ?? tabInfo._replayCursor?.split('.').at(-1) ?? '0';
        let chained = `v1.${epoch}.${from}.${ordinal}`;
        tabInfo._replayCancel = false;
        const abort = new AbortController();
        tabInfo._replayAbort = abort;
        this._showReplayProgress(tabInfo, cursor, target);
        const prepareParser = () => {
            const baseline = tabInfo._replayBaseline;
            if (!baseline) return current();
            this._resetPaneBuffer(tabInfo);
            tabInfo._forceRedraw = false;
            if (ws) {
                ws.decoder = new TextDecoder('utf-8');
                tabInfo._streamDecoder = ws.decoder;
            }
            tabInfo.term.resize(baseline.cols, baseline.rows);
            tabInfo.queuedSeq = tabInfo.drainedSeq = cursor;
            tabInfo._replayCursor = chained;
            tabInfo._replayBaseline = null;
            if (tabInfo._pendingRestartNotice) {
                tabInfo._pendingRestartNotice = false;
                this.app?.showToast?.('Session restarted.', {
                    type: 'info',
                    title: 'Terminal',
                });
            }
            return current();
        };
        while (
            cursor < target ||
            (throughCursor !== undefined && chained !== throughCursor)
        ) {
            if (tabInfo._replayCancel) {
                this._hideReplayProgress(tabInfo);
                return { kind: 'live-now' };
            }
            // Finish the original cold prefix silently after a failed page.
            // Later bytes missed while disconnected keep live reply handling.
            const historical = historicalFence
                ? cursor < historicalFence.head ||
                  (cursor === historicalFence.head &&
                      Number(chained.split('.').at(-1)) <
                          Number(historicalFence.cursor.split('.').at(-1)))
                : tabInfo._replayHistorical !== false;
            const pageTarget =
                historicalFence && historical ? historicalFence.head : target;
            const pageFence =
                historicalFence && historical
                    ? historicalFence.cursor
                    : throughCursor;
            let d: ReplayPage | null;
            try {
                // Through stays fenced at the attach head: the server
                // caps each page at 2 MiB and the end cursor chains.
                d = await this._fetchReplayPages(
                    tabInfo.paneId,
                    cursor,
                    pageTarget,
                    tabInfo.paneEpoch,
                    {
                        throughCursor: pageFence,
                        afterCursor: chained,
                        signal: abort.signal,
                        deadline: tabInfo._recovery?.deadline,
                    },
                );
            } catch (error) {
                this._hideReplayProgress(tabInfo);
                if (
                    !(error as { historyPermanent?: boolean })?.historyPermanent
                )
                    throw error;
                if (!current()) return { kind: 'cancelled', reason: 'stale' };
                // Only the certified 409 window can authorize a new
                // floor. Other refusals require a fresh atomic attach,
                // never an invented prefix or checkpoint restore.
                return { kind: 'failed', error };
            }
            if (!current()) {
                this._hideReplayProgress(tabInfo);
                return { kind: 'cancelled', reason: 'stale' };
            }
            if (tabInfo._replayCancel) {
                this._hideReplayProgress(tabInfo);
                return { kind: 'live-now' };
            }
            if (
                !d ||
                d.start !== cursor ||
                d.end < cursor ||
                d.end > target ||
                d.byteLength !== d.end - cursor ||
                (d.bytes && d.bytes.byteLength !== d.byteLength)
            ) {
                this._hideReplayProgress(tabInfo);
                return {
                    kind: 'failed',
                    error: new Error('malformed replay page'),
                };
            }
            if (d.end === cursor && d.endCursor === chained) {
                // Neither the bytes nor the chain advanced: stuck.
                this._hideReplayProgress(tabInfo);
                return {
                    kind: 'failed',
                    error: new Error('replay page made no progress'),
                };
            }
            admitted = true;
            if (!prepareParser()) {
                this._hideReplayProgress(tabInfo);
                return { kind: 'cancelled', reason: 'stale' };
            }
            if (d.endCursor !== undefined) chained = d.endCursor;
            this._noteReplayDurability(tabInfo, d);
            if (d.bytes?.byteLength || d.resizes?.length) {
                // A false here is a stale intent: the parser stopped because
                // this attempt no longer owns the pane.
                if (
                    !(await this._parseRecordingRange(
                        tabInfo,
                        d,
                        current,
                        undefined,
                        ws,
                        historical,
                    ))
                ) {
                    this._hideReplayProgress(tabInfo);
                    return { kind: 'cancelled', reason: 'stale' };
                }
            }
            if (!current()) {
                this._hideReplayProgress(tabInfo);
                return { kind: 'cancelled', reason: 'stale' };
            }
            if (ws?.mode === 'hot' && ws.decoder)
                tabInfo._streamDecoder = ws.decoder;
            if ((tabInfo.queuedSeq ?? 0) <= d.end) {
                tabInfo.queuedSeq = d.end;
                tabInfo.drainedSeq = d.end;
            }
            cursor = d.end;
            if (chained !== undefined) tabInfo._replayCursor = chained;
            this._showReplayProgress(tabInfo, cursor, target);
            // Yield between pages so typing, scrolling, tab switching,
            // and touch stay responsive during a long replay.
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        this._hideReplayProgress(tabInfo);
        // An empty, geometry-free attach is already a complete baseline.
        if (!prepareParser()) return { kind: 'cancelled', reason: 'stale' };
        tabInfo.queuedSeq = tabInfo.drainedSeq = cursor;
        tabInfo._replayCursor = chained;
        ws?.adoptState?.(cursor);
        // Finish replay writes before fitting and releasing live output.
        await this._drainSettled(tabInfo);
        if (!current()) return { kind: 'cancelled', reason: 'stale' };
        // Restore visible panel geometry; hidden parsers keep the recorded
        // grid until activation provides measurable panel dimensions.
        this._fitVisibleTerminal(tabInfo);
        // The fit restores geometry, not necessarily the viewport's derived
        // scroll position; re-derive it now that the replay is painted.
        this._refreshTerminalScreen(tabInfo);
        // Every attachment needs a real resize, including equal-size and
        // zero-delta reconnects. Only the current socket may own this sizing.
        // A dead pane keeps its final grid: no resize to a gone process.
        const pendingRefresh =
            tabInfo._refreshRequest &&
            tabInfo._refreshRequest.socket === ws &&
            tabInfo._refreshRequest.gen === expectGen
                ? tabInfo._refreshRequest
                : null;
        const canSize =
            !tabInfo.isDead &&
            this._terminalPanelVisible?.(tabInfo) !== false &&
            tabInfo.ws === ws;
        const refreshSent =
            pendingRefresh !== null &&
            canSize &&
            typeof ws?.sendRefreshResize === 'function' &&
            ws.sendRefreshResize(
                tabInfo.term.cols,
                tabInfo.term.rows,
                pendingRefresh.id,
            );
        if (refreshSent) {
            // The refresh-marked resize is this attach's sizing, and the
            // repaint that follows paints the current screen at that grid.
            this._markBackendGrid(tabInfo);
            this._armRefreshDeadline(tabInfo);
        } else if (
            pendingRefresh !== null &&
            tabInfo._refreshRequest === pendingRefresh
        ) {
            // Nothing was sent for this request: never park a fresh viewer
            // at HEAD with an empty screen. Fall back inside the budget.
            if (pendingRefresh.timer) clearTimeout(pendingRefresh.timer);
            tabInfo._refreshRequest = null;
            this._fallbackAfterRefresh(tabInfo);
        } else if (
            canSize &&
            typeof ws?.sendResize === 'function' &&
            ws.sendResize(tabInfo.term.cols, tabInfo.term.rows) !== false
        ) {
            this._markBackendGrid(tabInfo);
        } else {
            tabInfo._pendingPanelFit = true;
            tabInfo._pendingForceResize = true;
        }
        onReady?.();
        // Client uploads stay for local previews; replay always reads
        // the raw prefix regardless of any stored checkpoint.
        tabInfo._freshReplay = false;
        tabInfo._replayHistorical = false;
        tabInfo._historicalReplayFence = null;
        if (redrawKey) {
            tabInfo._redrawnKey = redrawKey;
            tabInfo._redraws = (tabInfo._redraws ?? 0) + 1;
            this._debugRedraw(tabInfo, 'painted', redrawKey);
        }
        this._scheduleCheckpointUpload(tabInfo);
        return { kind: 'applied', through: cursor };
    }

    /** Tells the user once per attach that older output is no longer held. */
    _noteReplayTruncated(tabInfo: TabInfo, floor: number) {
        if (tabInfo._truncationShown === floor) return;
        tabInfo._truncationShown = floor;
        this.app?.showToast?.(
            'Older output is no longer retained on the server.',
            { type: 'info', title: 'Terminal' },
        );
    }

    /** Records one redraw decision so a test can count repaints exactly. */
    _debugRedraw(
        tabInfo: TabInfo,
        outcome: 'painted' | 'suppressed',
        key: string,
    ) {
        if (!tabInfo._redrawLog) tabInfo._redrawLog = [];
        const log = tabInfo._redrawLog;
        log.push({ outcome, key });
        if (log.length > 16) log.shift();
    }

    async _onLiveGap(tabInfo: TabInfo, from: number, to: number) {
        const pty = tabInfo.ws;
        if (pty?.mode !== 'hot') return;
        // Order with an in-flight bootstrap: the delta must enqueue first,
        // or the patch (newer bytes) lands below it. Stale when the socket
        // swapped mid-fetch: verify identity before touching watermarks.
        // Superseded when a newer bootstrap generation began mid-fetch:
        // the new head owns the stream now, so this patch dissolves.
        while (tabInfo._bootstrapGate) {
            const gate = tabInfo._bootstrapGate;
            await gate.catch(() => {});
            if (tabInfo.isDead || tabInfo.ws !== pty) return;
            // A parse-drain gate can hand off to a recording bootstrap.
            // Wait for the successor too, rather than patch ahead of it.
            if (tabInfo._bootstrapGate === gate) break;
        }
        // The wait may have outlived the hole: a flush-stop re-fire (or
        // another patch) can advance past `from` while this event waits.
        // liveSeq only moves forward, so from < liveSeq means this range
        // is covered — the remainder, if any, re-fires on its own.
        if (from < (pty.liveSeq ?? 0)) return;
        const bootGen = tabInfo._bootstrapGen;
        // One gap fetch per tab at a time. Concurrent onGap events
        // describe overlapping ranges of the same hole; letting two
        // patches interleave would deliver stale bytes at the new head
        // (duplication plus loss). The in-flight patch's flush re-fires
        // onGap if a gap remains, so dropping concurrent events converges
        // instead of stalling.
        if (tabInfo._gapInFlight) return;
        const rec = this._beginRecoveryEpisode(tabInfo);
        rec.socket = pty;
        if (Date.now() >= rec.deadline) {
            this._enterLimitedRecovery(tabInfo);
            return;
        }
        const abort = new AbortController();
        tabInfo._replayAbort = abort;
        tabInfo._gapInFlight = true;
        pty.hold?.();
        const current = () =>
            !tabInfo.finalizing &&
            tabInfo.ws === pty &&
            pty.mode === 'hot' &&
            tabInfo._bootstrapGen === bootGen;
        let recovered = false;
        try {
            const ordinal = tabInfo._replayCursor?.split('.').at(-1) ?? '0';
            let chained = `v1.${tabInfo.paneEpoch}.${from}.${ordinal}`;
            let targetThrough: number | undefined;
            let targetCursor: string | undefined;
            for (let cursor = from; cursor < to; ) {
                if (Date.now() >= rec.deadline) {
                    this._enterLimitedRecovery(tabInfo);
                    return;
                }
                let d: ReplayPage | null;
                try {
                    // Resolve latest once, then keep that finite fence
                    // even if the process continues producing output.
                    d = await this._fetchReplayPages(
                        tabInfo.paneId,
                        cursor,
                        to,
                        tabInfo.paneEpoch,
                        {
                            latest: targetCursor === undefined,
                            requestThrough: targetThrough,
                            throughCursor: targetCursor,
                            afterCursor: chained,
                            signal: abort.signal,
                            deadline: rec.deadline,
                        },
                    );
                    if (d && targetCursor === undefined) {
                        targetThrough = d.through;
                        targetCursor = d.throughCursor;
                    }
                } catch (error) {
                    // Only an atomic attach can certify a replacement
                    // floor after expiry. Do not patch around lost bytes.
                    if (
                        (error as { historyPermanent?: boolean })
                            ?.historyPermanent
                    ) {
                        try {
                            pty.ws?.close?.();
                        } catch (_e) {}
                        return;
                    }
                    throw error;
                }
                if (
                    tabInfo.finalizing ||
                    tabInfo.ws !== pty ||
                    tabInfo._bootstrapGen !== bootGen
                )
                    return;
                if (
                    !d ||
                    d.start !== cursor ||
                    d.end < cursor ||
                    d.end > to ||
                    d.byteLength !== d.end - cursor ||
                    d.bytes?.byteLength !== d.byteLength ||
                    (d.end === cursor && d.endCursor === chained)
                ) {
                    // Retry through a new atomic attach. Do not discard the
                    // hole, reset the decoder, or inject text into its stream.
                    try {
                        pty.ws?.close?.();
                    } catch (_e) {}
                    return;
                }
                if (d.endCursor !== undefined) chained = d.endCursor;
                this._noteReplayDurability(tabInfo, d);
                const patch = (bytes: Uint8Array) => pty.applyGapPatch?.(bytes);
                if (
                    !(await this._parseRecordingRange(
                        tabInfo,
                        d,
                        current,
                        patch,
                        pty,
                        false,
                    ))
                )
                    return;
                tabInfo.queuedSeq = pty.lastFrameEnd;
                tabInfo.drainedSeq = d.end;
                tabInfo._replayCursor = chained;
                cursor = d.end;
            }
            this._fitVisibleTerminal(tabInfo);
            recovered = true;
        } finally {
            if (tabInfo._bootstrapGen === bootGen) tabInfo._gapInFlight = false;
            if (tabInfo._replayAbort === abort) tabInfo._replayAbort = null;
            if (recovered && !tabInfo._refreshRequest)
                this._finishRecoveryEpisode(tabInfo);
            // applyGapPatch may encounter the next hole while this handler
            // owns the gate. Re-fire after relinquishing it, not before.
            if (recovered && tabInfo.ws === pty && !tabInfo.finalizing)
                pty.release?.();
        }
    }

    // Exit carries no head. Finish the already-admitted bootstrap, then
    // capture one finite tail fence and parse through both bytes and events.
    async _drainReplayTail(
        tabInfo: TabInfo,
        socket: TabSocket | undefined = tabInfo.ws ?? undefined,
    ) {
        if (!socket) return;
        const gate = tabInfo._bootstrapGate;
        if (gate) await gate;
        const epoch = tabInfo.paneEpoch;
        const current = () =>
            tabInfo.ws === socket &&
            tabInfo.paneEpoch === epoch &&
            !tabInfo.finalizing;
        await this._drainSettled(tabInfo);
        if (!current()) return;
        socket.hold?.();
        let from = tabInfo.drainedSeq ?? 0;
        const ordinal = tabInfo._replayCursor?.split('.').at(-1) ?? '0';
        let after = `v1.${epoch}.${from}.${ordinal}`;
        let through = Number.MAX_SAFE_INTEGER;
        let throughCursor: string | undefined;
        const deadline = Date.now() + REPLAY_RECOVERY_BUDGET_MS;
        do {
            if (Date.now() >= deadline)
                throw new Error('final output replay timed out');
            const page = await this._fetchReplayPages(
                tabInfo.paneId,
                from,
                through,
                epoch,
                {
                    latest: throughCursor === undefined,
                    throughCursor,
                    afterCursor: after,
                    deadline,
                },
            );
            if (!current()) return;
            if (!page)
                throw new Error(
                    'final output replay unavailable; the tail was not skipped',
                );
            if (throughCursor === undefined) {
                through = page.through;
                throughCursor = page.throughCursor;
            }
            if (
                page.end === from &&
                page.endCursor === after &&
                after !== throughCursor
            )
                throw new Error('final output replay made no progress');
            if (
                !(await this._parseRecordingRange(
                    tabInfo,
                    page,
                    current,
                    undefined,
                    socket,
                    false,
                ))
            )
                return;
            from = page.end;
            after = page.endCursor ?? after;
            tabInfo.queuedSeq = tabInfo.drainedSeq = from;
            tabInfo._replayCursor = after;
            this._noteReplayDurability(tabInfo, page);
        } while (from < through || after !== throughCursor);
    }

    _scheduleCheckpointUpload(tabInfo: TabInfo) {
        if (!tabInfo.serializeAddon || !tabInfo._ckptEnabled) return;
        clearTimeout(tabInfo._ckptTimer ?? undefined);
        tabInfo._ckptTimer = null;
        // A hidden page already left its snapshot behind in
        // _checkpointOnLeave and must not serialize its scrollback on a timer.
        if (document.visibilityState === 'hidden') return;
        tabInfo._ckptTimer = setTimeout(() => {
            tabInfo._ckptTimer = null;
            this._uploadCheckpoint(tabInfo);
        }, CHECKPOINT_QUIET_MS);
    }

    /**
     * Leaves one last snapshot behind when the page is going away or hiding.
     * Queued quiet-timer uploads are cancelled first: the hide beacon already
     * covers the restore point, and a hidden page must not keep serializing
     * its scrollback on a timer. `unloading` mirrors the trigger: pagehide
     * has no time for a fetch, visibilitychange does.
     */
    _checkpointOnLeave(unloading = true) {
        this.saveActiveDraft();
        for (const tab of this.tabs.values()) {
            if (tab._ckptTimer) {
                clearTimeout(tab._ckptTimer);
                tab._ckptTimer = null;
            }
            if (tab.serializeAddon && !tab.isDead) {
                this._uploadCheckpoint(tab, { unload: unloading });
            }
        }
    }

    _uploadCheckpoint(tabInfo: TabInfo, options: { unload?: boolean } = {}) {
        const pty = tabInfo.ws;
        if (
            !tabInfo.serializeAddon ||
            !pty ||
            pty.mode !== 'hot' ||
            tabInfo.isDead ||
            tabInfo.writePending ||
            tabInfo.writeBuffer?.length ||
            !tabInfo.term ||
            tabInfo.paneEpoch === undefined ||
            tabInfo.drainedSeq === undefined
        )
            return;
        // SerializeAddon restores mouse tracking but omits its encoding.
        // A restored Pi pane would then emit X10 instead of the SGR reports
        // the running TUI expects. Preserve the actual encoding, not a
        // coder-specific guess or a forced global mouse mode.
        const encoding = internals(tabInfo.term)._core?.mouseStateService
            ?.activeEncoding;
        const mouseMode =
            encoding === 'SGR'
                ? '\x1b[?1006h'
                : encoding === 'SGR_PIXELS'
                  ? '\x1b[?1016h'
                  : '';
        let ansi = '';
        // The beacon carries the JSON body, where every ESC becomes a 6-byte
        // escape, so the budget applies to the serialized envelope, not the
        // raw snapshot.
        const envelope = {
            epoch: tabInfo.paneEpoch,
            // Pixels omit an incomplete UTF-8 prefix held by the decoder.
            // Replay those bytes on restore rather than claiming they rendered.
            through: Math.max(
                0,
                tabInfo.drainedSeq - (pty.pendingUTF8Bytes ?? 0),
            ),
            cols: tabInfo.term.cols,
            rows: tabInfo.term.rows,
        };
        try {
            let scrollback = isCoarseViewport()
                ? PHONE_CHECKPOINT_ROWS
                : CHECKPOINT_SCROLLBACK_ROWS;
            for (let attempt = 0; ; attempt++) {
                const snapshot = terminalSnapshot(
                    tabInfo.term,
                    tabInfo.serializeAddon,
                    { scrollback },
                );
                if (!snapshot && !mouseMode) return;
                // Pending parser bytes must remain last, including after the
                // mouse encoding that SerializeAddon does not carry.
                ansi = mouseMode + snapshot;
                const bytes = new TextEncoder().encode(
                    JSON.stringify({ ...envelope, ansi }),
                ).byteLength;
                if (bytes <= CHECKPOINT_BYTES) break;
                // Never post a snapshot the server cannot accept. The cold
                // recording, not a truncated string, owns omitted history.
                if (scrollback === 0) return;
                const lines =
                    Math.min(
                        scrollback,
                        tabInfo.term.buffer?.active?.baseY ?? scrollback,
                    ) + tabInfo.term.rows;
                const target = Math.max(
                    0,
                    Math.floor((CHECKPOINT_BYTES * lines) / bytes) -
                        tabInfo.term.rows,
                );
                scrollback = Math.min(
                    scrollback - 1,
                    target,
                    attempt ? Math.floor(scrollback / 2) : scrollback,
                );
            }
        } catch (e) {
            console.error('[term] serialize failed:', e);
            return;
        }
        const payload = { ...envelope, ansi };
        // Fire-and-forget: a failed upload only means the next attach uses
        // the bounded-delta fallback instead of the snapshot. A beacon is the
        // right primitive here: the network service owns the body, so a page
        // navigation or close cannot abort it into a failed request. An
        // unload upload has no time to retry, so a refused beacon is simply
        // lost; while the page is still alive a refusal falls back to fetch.
        const url = `/api/terminals/${encodeURIComponent(tabInfo.paneId)}/checkpoint`;
        const json = JSON.stringify(payload);
        const beacon = () =>
            navigator.sendBeacon?.(
                url,
                new Blob([json], { type: 'application/json' }),
            );
        if (options.unload) {
            beacon();
            return;
        }
        if (beacon()) return;
        // keepalive lets the fallback outlive a navigation or a freeze, the
        // property the beacon would have provided. CHECKPOINT_BYTES keeps the
        // body inside the browser's 64 KiB keepalive limit.
        fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: json,
            keepalive: true,
        })
            .then((res) => {
                if (res.ok) termPerfMark('ckpt-uploaded');
            })
            .catch(() => {});
    }

    _openTermAndViewport(tabInfo: TabInfo) {
        if (tabInfo._termOpened) {
            tabInfo._pendingViewport?.();
            return;
        }
        clearTimeout(tabInfo._openFallbackTimer ?? undefined);
        tabInfo._termOpened = true;
        // The start spinner hides the pane; once the terminal surface is up,
        // an opaque overlay would block input for as long as history takes.
        this._dismissTabLoader(tabInfo);
        try {
            tabInfo.term.open(tabInfo.termContainer);
        } catch (e) {
            console.error('[term] open failed:', e);
        }
        // xterm builds its render services inside open(), so the shared cell
        // measurement only exists from here on.
        pinCharMetrics(tabInfo.term);
        // Prevent browser viewport jump when xterm focuses its hidden
        // textarea (moved out of createTab so hot tabs can open late).
        const textarea =
            tabInfo.termContainer.querySelector<HTMLTextAreaElement>(
                'textarea.xterm-helper-textarea',
            );
        if (textarea) {
            const originalFocus = textarea.focus.bind(textarea);
            textarea.focus = (options) => {
                originalFocus({ preventScroll: true, ...options });
            };
        }
        // xterm's synthetic click after a touch can be consumed by its
        // viewport. Focus on a short tap, never a swipe or long selection.
        let tap: { x: number; y: number; at: number } | null = null;
        const surface = tabInfo.term.element;
        surface?.addEventListener(
            'touchstart',
            (event) => {
                const t = event.touches.length === 1 ? event.touches[0] : null;
                tap = t
                    ? { x: t.clientX, y: t.clientY, at: event.timeStamp }
                    : null;
            },
            { passive: true },
        );
        surface?.addEventListener(
            'touchend',
            (event) => {
                const start = tap;
                tap = null;
                const t = event.changedTouches[0];
                if (
                    start &&
                    t &&
                    event.touches.length === 0 &&
                    event.timeStamp - start.at < 400 &&
                    Math.abs(t.clientX - start.x) < 10 &&
                    Math.abs(t.clientY - start.y) < 10 &&
                    !tabInfo.term.hasSelection()
                )
                    tabInfo.term.focus();
            },
            { passive: true },
        );
        surface?.addEventListener(
            'touchcancel',
            () => {
                tap = null;
            },
            { passive: true },
        );
        // Hooks that need the open terminal's DOM (xterm viewport etc.).
        for (const hook of tabInfo._postOpenHooks || []) {
            try {
                hook(tabInfo.term);
            } catch (e) {
                console.error('[term] post-open hook failed:', e);
            }
        }
        tabInfo._postOpenHooks = [];
        this._observeTerminalPanel(tabInfo);
        tabInfo._pendingViewport?.();
    }

    // FitAddon does not observe its container. Watch the actual panel so
    // drawers, splitters, input bars and CSS changes share one resize path.
    _observeTerminalPanel(tabInfo: TabInfo) {
        if (
            typeof ResizeObserver !== 'function' ||
            tabInfo._panelObserver ||
            !tabInfo.termContainer
        )
            return;
        tabInfo._panelObserver = new ResizeObserver((entries) => {
            const rect = (entries || []).find(
                (entry) => entry.target === tabInfo.termContainer,
            )?.contentRect;
            const rootHeight = tabInfo.termContainer
                ?.closest('.app-container')
                ?.getBoundingClientRect().height;
            const keyboardResize =
                rect &&
                this._isKeyboardViewportResize(tabInfo, rect, rootHeight);
            if (rect) {
                tabInfo._panelBox = { width: rect.width, height: rect.height };
                tabInfo._panelRootHeight = rootHeight;
            }
            // A keyboard viewport change shrinks or grows the root and this
            // panel by the same delta. The NEVER contract freezes the grid;
            // a composer, attachment, drawer, or splitter change moves the
            // panel alone and still takes the ordinary fit path. Ordinary
            // observation never forces a repaint; explicit force requests
            // keep their pending bit in _queuePanelFit.
            if (keyboardResize) return;
            this._queuePanelFit(tabInfo, { trace: 'panel' });
        });
        tabInfo._panelObserver.observe(tabInfo.termContainer);
    }

    _isKeyboardViewportResize(
        tabInfo: TabInfo,
        rect: { width: number; height: number },
        rootHeight: number | undefined,
    ) {
        const previous = tabInfo._panelBox;
        if (
            !previous ||
            rootHeight === undefined ||
            tabInfo._panelRootHeight === undefined ||
            !isCoarseViewport() ||
            rect.width !== previous.width
        )
            return false;
        const panelDelta = rect.height - previous.height;
        const rootDelta = rootHeight - tabInfo._panelRootHeight;
        if (panelDelta === 0 || rootDelta === 0) return false;
        // Fractional layout rounding can differ by a subpixel.
        return Math.abs(panelDelta - rootDelta) <= 1;
    }

    _terminalPanelVisible(tabInfo: TabInfo) {
        if (typeof document === 'undefined' || document.hidden) return false;
        const rect = tabInfo.termContainer?.getBoundingClientRect?.();
        return !rect || (rect.width > 0 && rect.height > 0);
    }

    _fitVisibleTerminal(tabInfo: TabInfo) {
        this._beginRedrawTrace(tabInfo, 'fit-visible');
        if (!this._terminalPanelVisible(tabInfo)) {
            tabInfo._pendingPanelFit = true;
            tabInfo._pendingForceResize = true;
            return;
        }
        if (tabInfo.writePending) {
            tabInfo._pendingPanelFit = true;
            return;
        }
        this._restartRedrawTrace(tabInfo);
        this._resizeWithReaderAnchor(tabInfo, () => tabInfo.fitAddon?.fit?.());
    }

    // A resize emits onScroll before the reader's marker has been restored.
    // Do not replace that marker with the resize's temporary viewport row.
    _resizeWithReaderAnchor(tabInfo: TabInfo, resize: () => void) {
        const term = tabInfo.term;
        const anchor = internals(term)._phiReaderAnchor;
        if (!anchor) {
            resize();
            return;
        }
        const restoring = this._restoringReaderAnchor;
        this._restoringReaderAnchor = true;
        try {
            resize();
            if (
                !anchor.marker.isDisposed &&
                anchor.marker.line >= 0 &&
                term.buffer.active.type === 'normal' &&
                this._terminalPanelVisible(tabInfo)
            ) {
                // Browser xterm can still have its pre-resize pixel offset.
                // Re-sync it before scrollToLine computes a relative move.
                this._resyncViewportScroll(tabInfo, true);
                term.scrollToLine(anchor.marker.line);
            }
        } finally {
            this._restoringReaderAnchor = restoring;
        }
    }

    _queueActiveRefresh() {
        const tab = this.getActiveTab();
        if (tab) this._queuePanelFit(tab, { forceResize: true });
    }

    // A redraw tracepoint spans the paint work: from the fit or the refresh
    // that runs to the frame that paints. The first request of a coalesced
    // redraw owns the reason — one resize can queue a fit, a refresh and a
    // backend resize — and _restartRedrawTrace re-bases the clock when work
    // parked behind a gate finally executes, so the wait is not charged to the
    // paint.
    //
    // Only the pane being painted has a redraw to measure. The panel observer
    // fires for every open tab and a hidden pane paints nothing, so a span
    // started there would surface on a later reveal as a stall that never
    // happened.
    _beginRedrawTrace(tabInfo: TabInfo, reason: string) {
        if (tabInfo._redrawTraceAt !== undefined) return;
        if (tabInfo !== this.getActiveTab()) return;
        tabInfo._redrawTraceAt = performance.now();
        tabInfo._redrawTraceReason = reason;
    }

    // The clock starts when the redraw actually runs. A request parked behind a
    // bootstrap gate, a pending write or a hidden panel would otherwise report
    // the wait as paint time, which on a slow link is the whole bar.
    _restartRedrawTrace(tabInfo: TabInfo) {
        if (tabInfo._redrawTraceAt === undefined) return;
        tabInfo._redrawTraceAt = performance.now();
    }

    // A pane that stops painting (deactivated, closed) must not carry its
    // request into a later frame.
    _dropRedrawTrace(tabInfo: TabInfo) {
        tabInfo._redrawTraceAt = undefined;
        tabInfo._redrawTraceReason = undefined;
    }

    // xterm fires onRender once a frame has painted. A pane that never paints
    // (hidden, renderer paused) keeps its span pending until a real paint; a
    // span older than the cap is dropped instead of reported as a stall that
    // never happened.
    _endRedrawTrace(tabInfo: TabInfo) {
        const start = tabInfo._redrawTraceAt;
        if (start === undefined) return;
        const reason = tabInfo._redrawTraceReason ?? 'redraw';
        tabInfo._redrawTraceAt = undefined;
        tabInfo._redrawTraceReason = undefined;
        const now = performance.now();
        if (now - start > REDRAW_TRACE_MAX_MS) return;
        redrawTraceEmit(reason, start, now);
    }

    _refreshTerminalScreen(tabInfo: TabInfo, { resync = true } = {}) {
        this._beginRedrawTrace(tabInfo, 'refresh');
        internals(tabInfo.term)._core?.viewport?.syncScrollArea(true);
        if (resync) this._resyncViewportScroll(tabInfo);
        try {
            tabInfo.term?.refresh?.(0, Math.max(0, tabInfo.term.rows - 1));
        } catch (error) {
            console.warn('[term] renderer refresh deferred:', error);
        }
    }

    _queuePanelFit(
        tabInfo: TabInfo,
        { forceResize = false, trace = 'fit' } = {},
    ) {
        this._beginRedrawTrace(tabInfo, trace);
        tabInfo._pendingForceResize = Boolean(
            tabInfo._pendingForceResize || forceResize,
        );
        if (tabInfo._panelFitRAF !== undefined && tabInfo._panelFitRAF !== null)
            return;
        const fit = () => {
            tabInfo._panelFitRAF = null;
            if (
                tabInfo.finalizing ||
                tabInfo.isDead ||
                tabInfo !== this.getActiveTab()
            )
                return;
            if (
                tabInfo._bootstrapGate ||
                tabInfo.writePending ||
                !this._terminalPanelVisible(tabInfo)
            ) {
                tabInfo._pendingPanelFit = true;
                return;
            }
            tabInfo._pendingPanelFit = false;
            const force = tabInfo._pendingForceResize;
            tabInfo._pendingForceResize = false;
            this.fitActiveTerminal({ forceResize: force });
        };
        if (typeof requestAnimationFrame === 'function')
            tabInfo._panelFitRAF = requestAnimationFrame(fit);
        else fit();
    }

    // Called from each socket's onOpen. Hot tabs wait briefly for
    // ATTACH_HEAD (so the checkpoint can be written pre-open); everything
    // else opens immediately.
    _paneOpened(tabInfo: TabInfo) {
        if (tabInfo._termOpened) {
            tabInfo._pendingViewport?.();
            return;
        }
        clearTimeout(tabInfo._openFallbackTimer ?? undefined);
        tabInfo._openFallbackTimer = setTimeout(
            () => this._openTermAndViewport(tabInfo),
            300,
        );
    }

    writeToTerminal(tabInfo: TabInfo, data: string, frontier?: number) {
        // Disconnection and process exit do not dispose xterm. Already
        // received output still belongs to its history, including exit
        // sequences that leave the alternate screen. Only teardown cancels.
        if (tabInfo.finalizing) return;

        // First live/replay byte of an attach. Measured against
        // the socket-open mark so attach latency is attributable end-to-end.
        if (!tabInfo._perfWrote) {
            tabInfo._perfWrote = true;
            termPerfMark('first-write');
            if (tabInfo._perfAttachAt) {
                const attachMs = termPerfMeasureBetween(
                    'attach-to-first-write',
                    tabInfo._perfAttachAt,
                );
                console.info(
                    `[phi-perf] attach-to-first-write: ${attachMs.toFixed(0)}ms`,
                );
            }
        }

        if (tabInfo.loaderEl && !tabInfo.hasStarted) {
            tabInfo.hasStarted = true;
            const loader = tabInfo.loaderEl;
            loader.style.opacity = '0';
            setTimeout(() => {
                if (loader.parentNode) {
                    loader.remove();
                }
            }, 300);
            tabInfo.loaderEl = null;
        }

        // Track PTY activity on output.
        tabInfo.lastOutputAt = Date.now();
        if (!tabInfo.isBusy) {
            tabInfo.isBusy = true;
            tabInfo.busyStartTime = Date.now();
            // If not manually pinned by the user, dynamically pin on the backend while busy.
            if (!tabInfo.pinned) {
                this.syncBackendPin(tabInfo.paneId, true);
            }
            // First byte after quiet is the only transition we need to render.
            // Subsequent writes stay in the same live-output state.
            this.updateDocumentTitle();
        }

        // Only socket output can be a burst: a cached-screen restore or a
        // banner is local, bounded, and already covered by the attach path.
        this._noteBurstBytes(tabInfo, data.length);
        this._enqueueTerminalWrite(tabInfo, data, frontier);
    }

    // Local screen text shares the parser FIFO without representing PTY
    // activity or advancing source-sequence accounting.
    _enqueueTerminalWrite(tabInfo: TabInfo, data: string, frontier?: number) {
        if (tabInfo.finalizing) return;
        this._cancelBurstSettle(tabInfo);
        this._pushWriteRun(tabInfo, data.length, frontier);
        tabInfo.writeBuffer += data;
        if (!tabInfo.writePending) this._flushTerminalWrite(tabInfo);
    }

    // Each queued span records the source frontier it completes. Text with no
    // frontier (a banner, a recorded replay) can never advance the painted
    // frontier, so P cannot inherit bytes that were only received.
    _pushWriteRun(tabInfo: TabInfo, length: number, frontier?: number) {
        if (!tabInfo.writeRuns) tabInfo.writeRuns = [];
        const runs = tabInfo.writeRuns;
        const last = runs[runs.length - 1];
        const end = (last ? last.end : 0) + length;
        if (last && last.frontier === frontier) last.end = end;
        else runs.push({ end, frontier });
    }

    // Advance the painted frontier. Only source spans that were parsed may
    // move it, and it never moves backwards.
    _advanceDrained(tabInfo: TabInfo, frontier: number) {
        if (!Number.isSafeInteger(frontier)) return;
        if (frontier <= (tabInfo.drainedSeq ?? 0)) return;
        tabInfo.drainedSeq = frontier;
        // A repaint episode ends only after DISPATCHED and a drained frame
        // that passes the captured head; output alone never ends it either.
        const pending = tabInfo._refreshRequest;
        if (pending?.dispatched && frontier > pending.head)
            this._finishRecoveryEpisode(tabInfo);
        if (
            tabInfo._limitedRecovery &&
            frontier > (tabInfo._attachHead?.head ?? frontier)
        )
            tabInfo._limitedRecovery = false;
    }

    // Splits the run list at the batch boundary without mutating it: the
    // caller commits `rest` only when the batch is admitted.
    _splitWriteRuns(tabInfo: TabInfo, length: number) {
        const runs = tabInfo.writeRuns;
        if (!runs || runs.length === 0) return { painted: undefined, rest: [] };
        let painted: number | undefined;
        let index = 0;
        while (index < runs.length && runs[index].end <= length) {
            const run = runs[index++];
            if (run.frontier !== undefined) painted = run.frontier;
        }
        const rest = runs.slice(index).map((run) => ({
            end: run.end - length,
            frontier: run.frontier,
        }));
        return { painted, rest };
    }

    // Resolves bootstrap watermark waiters. Called wherever the pump
    // reaches quiescence (callback tail with an empty buffer, early
    // returns); resolving is always safe because every waiter owner
    // re-verifies socket, generation, and death before touching state.
    _runDrainWaiters(tabInfo: TabInfo) {
        const waiters = tabInfo._drainWaiters;
        if (!waiters || waiters.length === 0) return;
        tabInfo._drainWaiters = [];
        for (const resolve of waiters) {
            try {
                resolve();
            } catch (_e) {}
        }
    }

    // Resolves once the write queue drains past everything enqueued so
    // far — proving xterm parsed it — or immediately when already
    // quiescent or finalized. A disconnected pane must finish parsing.
    _drainSettled(tabInfo: TabInfo): Promise<void> {
        return new Promise((resolve) => {
            if (
                tabInfo.finalizing ||
                (!tabInfo.writePending && !tabInfo.writeBuffer?.length)
            ) {
                resolve();
            } else {
                if (!tabInfo._drainWaiters) tabInfo._drainWaiters = [];
                tabInfo._drainWaiters.push(resolve);
            }
        });
    }

    // Paint-skip for replay bursts. A resumed pi session reprints its whole
    // transcript (measured: 6.3 MB over 4.7 s), and a resumed pane replays its
    // journal; following the tail frame by frame shows the reader the entire
    // buffer scrolling past before they can read any of it. While a burst
    // owns the pane it paints once, when the output settles, and lands on the
    // tail in a single step. History is never dropped, only intermediate
    // paints.
    //
    // Queue depth cannot detect this: the pump drains a 64 KB batch in about a
    // millisecond, so a 6 MB repaint never leaves a deep queue behind. Arrival
    // rate is the signal — live output does not deliver 256 KB inside 400 ms.
    _noteBurstBytes(tabInfo: TabInfo, bytes: number) {
        const now = performance.now();
        const start = tabInfo._burstWindowStart;
        if (start === undefined || now - start > BURST_PAINT_SKIP_WINDOW_MS) {
            tabInfo._burstWindowStart = now;
            tabInfo._burstWindowBytes = 0;
        }
        tabInfo._burstWindowBytes = (tabInfo._burstWindowBytes ?? 0) + bytes;
        if (tabInfo._burstWindowBytes < BURST_PAINT_SKIP_BYTES) return;
        tabInfo._burstWindowBytes = 0;
        tabInfo._burstWindowStart = now;
        this._beginBurstPaintSkip(tabInfo);
    }

    _beginBurstPaintSkip(tabInfo: TabInfo): boolean {
        if (tabInfo._burstPaintSkip !== undefined) return true;
        // Muted until the output settles (see _settleBurst): an expiry must
        // not let one long stream flash the pane every window.
        if (tabInfo._burstPaintSkipCooldown) return false;
        // A chunked stream is not a new burst just because it paused once.
        const revealedAt = tabInfo._burstRevealedAt;
        if (
            revealedAt !== undefined &&
            performance.now() - revealedAt < BURST_PAINT_SKIP_MIN_VISIBLE_MS
        )
            return false;
        // A replay already owns the pane: it lands on the tail in one jump and
        // shows its own progress pill, so a second skip would only fight it.
        if (tabInfo._bootstrapGate) return false;
        // Only a reader on the live tail is watching the burst. A scrolled-up
        // reader keeps their anchored row and the normal paint path.
        const buffer = tabInfo.term?.buffer?.active;
        if (
            !buffer ||
            buffer.type === 'alternate' ||
            buffer.viewportY < buffer.baseY
        )
            return false;
        if (tabInfo.userFollowBottom === false) return false;
        tabInfo._burstPaintSkip = performance.now();
        tabInfo._burstMaxTimer = setTimeout(() => {
            tabInfo._burstPaintSkipCooldown = true;
            this._endBurstPaintSkip(tabInfo, true);
            if (!tabInfo.writePending && !tabInfo.writeBuffer.length)
                this._settleBurst(tabInfo);
        }, BURST_PAINT_SKIP_MAX_MS);
        tabInfo.termContainer?.classList?.add('burst-paint-skip');
        // Same pill the replay path uses: the pane is busy, not broken. A
        // replay that still owns the pane keeps its own pill and cancel
        // button; the burst only adds one when the pane is otherwise quiet.
        if (!tabInfo._replayProgressEl?.isConnected) {
            const hint = document.createElement('div');
            hint.className = 'replay-progress';
            hint.setAttribute('role', 'status');
            hint.innerHTML =
                '<span class="replay-progress-text">Loading output…</span>';
            tabInfo.termContainer?.appendChild(hint);
            tabInfo._burstPaintSkipEl = hint;
        }
        return true;
    }

    // The parser caught up and nothing has arrived since: the burst is over.
    // Reveal it, and let a later burst engage again. Arrival gaps alone cannot
    // decide this — a slow client makes a running stream look quiet.
    _settleBurst(tabInfo: TabInfo) {
        if (
            tabInfo._burstPaintSkip === undefined &&
            !tabInfo._burstPaintSkipCooldown
        )
            return;
        if (
            tabInfo.finalizing ||
            tabInfo.writePending ||
            tabInfo.writeBuffer.length ||
            tabInfo._burstRevealTimer
        )
            return;
        tabInfo._burstRevealTimer = setTimeout(() => {
            tabInfo._burstRevealTimer = null;
            tabInfo._burstPaintSkipCooldown = false;
            this._endBurstPaintSkip(tabInfo, true);
        }, BURST_PAINT_SKIP_SETTLE_MS);
    }

    _cancelBurstSettle(tabInfo: TabInfo) {
        if (!tabInfo._burstRevealTimer) return;
        clearTimeout(tabInfo._burstRevealTimer);
        tabInfo._burstRevealTimer = null;
    }

    // Reveal: one paint, then follow the tail if the reader still wants it.
    _endBurstPaintSkip(tabInfo: TabInfo, follow: boolean) {
        this._cancelBurstSettle(tabInfo);
        clearTimeout(tabInfo._burstMaxTimer ?? undefined);
        tabInfo._burstMaxTimer = null;
        if (tabInfo._burstPaintSkip === undefined) return;
        tabInfo._burstPaintSkip = undefined;
        tabInfo._burstRevealedAt = performance.now();
        tabInfo.termContainer?.classList?.remove('burst-paint-skip');
        tabInfo._burstPaintSkipEl?.remove();
        tabInfo._burstPaintSkipEl = undefined;
        if (tabInfo.finalizing) return;
        if (follow && tabInfo.userFollowBottom !== false) {
            tabInfo.term?.scrollToBottom?.();
            this._clearReaderAnchor(tabInfo);
        }
        // The resync's top/bottom round trip emits onScroll, which would
        // otherwise re-enable follow immediately after a reader's gesture.
        this._refreshTerminalScreen(tabInfo, {
            resync: tabInfo.userFollowBottom !== false,
        });
    }

    _flushTerminalWrite(tabInfo: TabInfo) {
        if (tabInfo.writePending || tabInfo._writeRetryTimer) return;
        // Quiescence runs drain waiters (bootstrap watermarks): every
        // byte enqueued so far is parsed at this point — the pump is
        // strictly FIFO and a pending batch would still be flagged above.
        // Owners re-verify state after awaiting, so resolving here is
        // always safe, including on dead tabs.
        if (tabInfo.finalizing || tabInfo.writeBuffer.length === 0) {
            this._runDrainWaiters(tabInfo);
            return;
        }

        // Capture follow state before xterm grows the buffer. This is the same
        // strict predicate used by the scroll-to-bottom button.
        const buffer = tabInfo.term?.buffer?.active;
        const followBottom =
            buffer &&
            buffer.viewportY >= buffer.baseY &&
            tabInfo.userFollowBottom !== false;
        let length = Math.min(MAX_WRITE_CHARS, tabInfo.writeBuffer.length);
        // Do not split an astral character at a UTF-16 boundary.
        const last = tabInfo.writeBuffer.charCodeAt(length - 1);
        if (
            length < tabInfo.writeBuffer.length &&
            last >= 0xd800 &&
            last <= 0xdbff
        )
            length--;
        const data = tabInfo.writeBuffer.slice(0, length);
        tabInfo.writeBuffer = tabInfo.writeBuffer.slice(length);
        // Runs this batch fully covers are parsed once its callback fires; a
        // run cut in two keeps its frontier for a later batch. The split is
        // computed here, captured by the callback, and committed only if the
        // batch is admitted, so a refused write keeps its provenance intact.
        const consumed = this._splitWriteRuns(tabInfo, length);
        const painted = consumed.painted;
        tabInfo.writePending = true;
        let parsed = false;

        // Measures xterm parse+render time for each batch (slow
        // ones only). Recorded from buffer swap to write callback.
        const _writeT0 = performance.now();

        // Keep one bounded parse in flight. A refused write is retryable;
        // it must not remove bytes or let the drain watermark pass them.
        try {
            tabInfo.term.write(data, () => {
                parsed = true;
                // xterm advances its retained-buffer offset after this callback.
                // Keep the pump and geometry gates closed until that stack ends.
                Promise.resolve().then(() => {
                    try {
                        termPerfMeasureSince('write-batch', _writeT0);
                        tabInfo.writePending = false;
                        // Quiescence resolves watermark waiters only after xterm
                        // has advanced its parser offset past this callback.
                        if (tabInfo.writeBuffer.length === 0)
                            this._runDrainWaiters(tabInfo);
                        if (tabInfo.finalizing) {
                            tabInfo.writeBuffer = '';
                            this._endBurstPaintSkip(tabInfo, false);
                            this._runDrainWaiters(tabInfo);
                            return;
                        }

                        // A burst reveals once the output settles; until
                        // then the pane paints nothing a reader could read.
                        // The check runs whatever the follow state: a burst
                        // that engaged must always end, or the pane stays
                        // blank.
                        const skipping = tabInfo._burstPaintSkip !== undefined;
                        if (!skipping) {
                            if (
                                followBottom &&
                                tabInfo.userFollowBottom !== false
                            ) {
                                tabInfo.term.scrollToBottom();
                                this._clearReaderAnchor(tabInfo);
                            } else if (
                                internals(tabInfo.term)._phiReaderAnchor
                            ) {
                                this._restoreReaderAnchor(tabInfo);
                            }
                        }
                        // The queue is empty and stays empty for a moment: the
                        // burst is over. This also lifts the mute after an
                        // expiry or a gesture, so a later burst can engage.
                        if (tabInfo.writeBuffer.length === 0)
                            this._settleBurst(tabInfo);
                        internals(tabInfo.term)._core?.viewport?.syncScrollArea(
                            true,
                        );

                        // The parsed frontier is safe to publish only outside xterm's
                        // callback, and never while a bootstrap delta is pending.
                        // The painted front may advance as soon as a source
                        // span is parsed; only the upload waits for quiescence.
                        if (
                            !tabInfo._bootstrapGate &&
                            (!tabInfo.ws || tabInfo.ws.mode === 'hot')
                        ) {
                            this._advanceDrained(tabInfo, painted ?? 0);
                            if (
                                tabInfo.writeBuffer.length === 0 &&
                                tabInfo.queuedSeq !== undefined
                            ) {
                                this._scheduleCheckpointUpload(tabInfo);
                            }
                        }

                        // Apply a deferred visible fit before admitting the next
                        // FIFO batch. Hidden/inactive panes keep their fit intent.
                        if (
                            tabInfo._pendingPanelFit &&
                            !tabInfo._bootstrapGate &&
                            tabInfo === this.getActiveTab() &&
                            this._terminalPanelVisible(tabInfo)
                        ) {
                            const forceResize = tabInfo._pendingForceResize;
                            tabInfo._pendingPanelFit = false;
                            tabInfo._pendingForceResize = false;
                            this.fitActiveTerminal({ forceResize });
                        }
                    } catch (e) {
                        console.error('[term] write failed:', e);
                        tabInfo.writePending = false;
                        if (tabInfo.finalizing) {
                            this._runDrainWaiters(tabInfo);
                            return;
                        }
                        tabInfo._writeRetryTimer = setTimeout(() => {
                            tabInfo._writeRetryTimer = null;
                            this._flushTerminalWrite(tabInfo);
                        }, 50);
                        return;
                    }
                    this._flushTerminalWrite(tabInfo);
                });
            });
            // Admitted: the batch now owns those runs.
            tabInfo.writeRuns = consumed.rest;
        } catch (e) {
            console.error('[term] write failed:', e);
            tabInfo.writePending = false;
            if (tabInfo.finalizing) {
                this._runDrainWaiters(tabInfo);
                return;
            }
            // A synchronous post-parse callback error must not duplicate
            // admitted bytes. A pre-admission refusal keeps the exact FIFO.
            if (!parsed) tabInfo.writeBuffer = data + tabInfo.writeBuffer;
            tabInfo._writeRetryTimer = setTimeout(() => {
                tabInfo._writeRetryTimer = null;
                this._flushTerminalWrite(tabInfo);
            }, 50);
        }
    }

    updateDirectModeUI(tab: TabInfo, skipFit = false) {
        this._setPiRpcActionVisibility(tab);
        // The input row is absent on tabs whose chrome is not mounted yet;
        // there is nothing to paint and nothing to measure in that case.
        const toggle = this.directModeToggle;
        const bar = this.inputBarContainer;
        const terminalComposer =
            tab.coder !== 'pi-rpc' &&
            tab.coder !== 'review' &&
            tab.coder !== 'kanban';
        const wasTerminalComposer = bar.classList.contains('terminal-composer');
        bar.classList.toggle('terminal-composer', terminalComposer);
        if (terminalComposer) {
            // The fixed CSS height owns the terminal composer. Drop any
            // inline autosize height left by a Pi RPC tab.
            this.inputTextArea?.style.removeProperty('height');
        } else if (wasTerminalComposer) {
            this.adjustInputHeight?.();
        }
        const modeLabel = tab.directMode
            ? 'Switch to staged text input and expand the text bar'
            : 'Switch to direct terminal input and collapse the text bar';
        toggle.textContent = tab.directMode ? '⌃' : '⌄';
        toggle.title = modeLabel;
        toggle.setAttribute('aria-label', modeLabel);

        // Save scroll state before DOM changes alter the terminal height
        if (tab && !tab.isDead && tab.isAtBottom === undefined) {
            const buffer = tab.term.buffer.active;
            tab.isAtBottom = buffer.viewportY >= buffer.baseY;
            tab.lastScrollY = buffer.viewportY;
        }

        if (tab.coder === 'pi-rpc') {
            tab.directMode = false;
            toggle.classList.remove('active');
            bar.classList.remove('direct-mode-active');
            bar.classList.remove('hidden');
            this.renderPresets('pi-rpc');
        } else if (tab.directMode) {
            toggle.classList.add('active');
            bar.classList.add('direct-mode-active');
            bar.classList.remove('hidden');
            this.presetsContainer.classList.add('hidden');
            this._placeCompactQuickChips([]);
        } else {
            toggle.classList.remove('active');
            bar.classList.remove('direct-mode-active');
            bar.classList.remove('hidden');
            this.presetsContainer.classList.remove('hidden');
            // Make sure presets exist and are populated
            this.renderPresets(tab.coder);
        }

        // Keep the same interrupt and search buttons, with their handlers, in
        // the collapsed row; restore them beside Send when staged input returns.
        // Auto-Enter placement is synchronized right below in updateAgyAutoEnterUI.
        if (this.cancelInputBtn) {
            if (tab.directMode) {
                toggle.before(this.cancelInputBtn);
                if (this.sessionSearchBtn)
                    this.cancelInputBtn.before(this.sessionSearchBtn);
            } else {
                if (
                    this.agyAutoEnterBtn &&
                    this.sendInputBtn &&
                    this.agyAutoEnterBtn.parentElement !==
                        this.sendInputBtn.parentElement
                ) {
                    this.sendInputBtn.before(this.agyAutoEnterBtn);
                }
                this.sendInputBtn?.parentElement?.append(this.cancelInputBtn);
                if (this.sessionSearchBtn)
                    (this.agyAutoEnterBtn ?? this.sendInputBtn)?.before(
                        this.sessionSearchBtn,
                    );
            }
        }
        toggle.setAttribute('aria-expanded', String(!tab.directMode));
        toggle.setAttribute('aria-controls', 'input-bar-container');
        this.updateAgyAutoEnterUI(tab);

        // Toggle Ctrl+T button visibility based on backend
        if (this.ctrlTBtn) {
            if (['opencode', 'pi'].includes(tab.coder)) {
                // Pi binds Ctrl+T to the thinking blocks, not a prompt
                // shortcut (docs/keybindings.md: app.thinking.toggle).
                this.ctrlTBtn.title =
                    tab.coder === 'pi'
                        ? 'Show or hide thinking blocks (Ctrl+T)'
                        : 'Send Ctrl+T (Explain/Analyze)';
                this.ctrlTBtn.setAttribute('aria-label', this.ctrlTBtn.title);
                this.ctrlTBtn.classList.remove('hidden');
            } else {
                this.ctrlTBtn.classList.add('hidden');
            }
        }

        // skipFit is the NEVER-keyboard contract: the focus-driven
        // direct-mode exit toggles chrome whose layout shift must not
        // refit, resend, or scroll while the keyboard is moving.
        if (!skipFit) this.fitActiveTerminal();
    }

    // Mobile-only scrollback lane. Desktop always keeps the full
    // LIVE_SCROLLBACK_ROWS; under the fast-mode gate (forced on for
    // mobile viewports, or user fast_mode) a valid mobileScrollbackRows
    // setting shrinks new tabs. 0/unset/garbage = full: the fail-safe
    // direction is always toward visible history, never away.
    // Pure over (fastMode, setting) except reading the DOM gate, so it
    // is unit-testable with a stubbed body class.
    _liveScrollbackRows() {
        try {
            if (document?.body?.classList?.contains('fast-mode')) {
                const n = Number(this.app?.mobileScrollbackRows) || 0;
                if (n >= 500 && n <= LIVE_SCROLLBACK_ROWS) {
                    return Math.floor(n);
                }
            }
        } catch (_e) {
            /* fail-safe below */
        }
        return LIVE_SCROLLBACK_ROWS;
    }

    _connectTabSocket(tabInfo: TabInfo, initialCmd = '') {
        if (
            !tabInfo ||
            tabInfo.isReview ||
            tabInfo.isKanban ||
            tabInfo.coder === 'pi-rpc'
        )
            return;
        // A restart owns its tab until the new pane is provisioned.
        if (tabInfo._restartInFlight) return;
        if (this._serverProtocolBlocked()) {
            this._showProtocolBlockedOverlay(tabInfo);
            return;
        }
        tabInfo._protocolBlocked = false;
        tabInfo._cachedScreen = null;
        // A direct dial supersedes any pending reconnect wait: a refresh that
        // resolves later must not open a second socket beside this one.
        tabInfo._dialGen = (tabInfo._dialGen ?? 0) + 1;
        tabInfo._credentialWait = false;
        if (tabInfo._slowReconnectTimer) {
            clearTimeout(tabInfo._slowReconnectTimer);
            tabInfo._slowReconnectTimer = null;
        }
        if (tabInfo.pinned) {
            const fetchFn =
                this.app?.scope && typeof this.app.scope.fetch === 'function'
                    ? (url: string, opts?: RequestInit) =>
                          this.app.scope.fetch(url, opts)
                    : fetch;
            fetchFn(`/api/terminals/${tabInfo.paneId}/pin`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pinned: true }),
            })
                .then((response: Response) => response.text())
                .catch((err: unknown) =>
                    console.error('[term] Failed to sync pin on backend:', err),
                );
        }

        const ws = new PTYWebSocket(
            tabInfo.paneId,
            (data) => {
                if (
                    this.tabs.get(tabInfo.paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo.ws !== ws
                )
                    return;
                this._paneData(tabInfo, data);
            },
            (control) => {
                if (
                    this.tabs.get(tabInfo.paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo.ws !== ws
                )
                    return;
                this.handleControlMessage(tabInfo, control, ws);
            },
            () => {
                if (
                    this.tabs.get(tabInfo.paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo.ws !== ws
                )
                    return;
                this._handleTerminalDisconnect(tabInfo);
            },
            () => {
                if (
                    this.tabs.get(tabInfo.paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo.exitCode != null ||
                    tabInfo.ws !== ws
                )
                    return;
                tabInfo._perfAttachAt = performance.now();
                tabInfo._perfWrote = false;
                termPerfMark('ws-open');
                // A direct dial (initial attach or a restored tab) is also a
                // recovery: no dead marker, overlay, or banner may outlive a
                // socket that is now open. The reconnect path has its own
                // richer reset; this covers every other caller.
                if (tabInfo.isDead) {
                    this._clearReconnectTimers(tabInfo);
                    tabInfo.isDead = false;
                    tabInfo.isBusy = false;
                    tabInfo.lastOutputAt = undefined;
                    tabInfo.busyStartTime = null;
                    tabInfo.userTaskActive = false;
                    tabInfo.userTaskStartTime = null;
                    tabInfo.tabEl?.classList?.remove('dead');
                    tabInfo.termContainer
                        ?.querySelector('.reconnect-overlay')
                        ?.remove();
                    this.updateDocumentTitle();
                    this.updateDisconnectBanner();
                }
                // Viewport activation waits for the hot bootstrap (or the
                // 300ms fallback) — _openTermAndViewport runs it after open.
                tabInfo._pendingViewport = () => {
                    try {
                        if (tabInfo === this.getActiveTab()) {
                            this.activateTabViewport(tabInfo, {
                                scrollToBottom: true,
                                autoReconnect: false,
                            });
                        } else {
                            this._fitVisibleTerminal(tabInfo);
                            if (
                                !this._backendHasGrid(tabInfo) &&
                                this.sendResizeToBackend(tabInfo)
                            )
                                this._markBackendGrid(tabInfo);
                        }
                    } catch (e) {
                        console.error(
                            '[term] Fit/resize error on initial socket open:',
                            e,
                        );
                    }
                };
                this._paneOpened(tabInfo);
                if (initialCmd) {
                    // Deliver startup command after terminal settles
                    setTimeout(() => {
                        if (
                            initialCmd.length > 16 ||
                            initialCmd.includes('\n')
                        ) {
                            this.sendInput(
                                tabInfo,
                                `\x1b[200~${initialCmd}\x1b[201~\r`,
                            );
                        } else {
                            this.sendInput(tabInfo, `${initialCmd}\r`);
                        }
                    }, 1000);
                }
            },
            this._hotOptions(tabInfo),
        );

        this._setCurrentTabSocket(tabInfo, ws);
    }

    createTab(
        paneId: string,
        sessionId: string | null,
        title: string,
        coder: string,
        workspace = '',
        cwd = '',
        pinned = true,
        marked = false,
        initialCmd = '',
        piRpcSessionPath: string | null = null,
        opencodeMode: 'tui' | 'mini' | 'legacy' | null = null,
        initialPiBridge: PiBridgeView | null = null,
        options: CreateTabOptions | null = null,
    ) {
        // If tab already exists, just switch to it
        if (this.tabs.has(paneId)) {
            // A reattach still carries the current HTTP bridge
            // baseline: seed it through ordering before switching.
            const existing = this.tabs.get(paneId);
            if (initialPiBridge != null && existing)
                this._seedHttpPiBridge(existing, initialPiBridge);
            this.switchTab(paneId, { userInitiated: true });
            return;
        }

        const savedDraft = this.loadTabDraft(paneId);
        // Resolve the coder favicon: registry first (covers built-
        // ins and custom backends), then the legacy fallback map
        // for UI pseudo-tabs the registry doesn't advertise.
        let faviconUrl = CODER_FAVICONS[coder];
        // Resolve the coder favicon: registry first (covers built-
        // ins and custom backends), then the legacy fallback map
        // for UI pseudo-tabs the registry doesn't advertise.
        faviconUrl = logoFor(coder) || CODER_FAVICONS[coder];
        if (!faviconUrl) faviconUrl = 'vendor/logos/bash.jpg';

        // Create elements
        const tabEl = document.createElement('div');
        tabEl.className = 'tab';
        if (pinned) tabEl.classList.add('pinned');
        tabEl.setAttribute('data-pane-id', paneId);
        // Tabs default to pinned (server keeps the PTY alive across WS
        // disconnects / reloads). Pinning is a session-protection concept,
        // not a position-lock - all tabs get drag-reorder regardless of
        // pin state (moveTabTo / applyTabOrder / saveTabOrder).
        tabEl.draggable = true;
        tabEl.addEventListener('dragstart', (e) =>
            this.handleTabDragStart(e, paneId),
        );
        tabEl.addEventListener('dragend', (e) => this.handleTabDragEnd(e));
        tabEl.addEventListener('dragover', (e) =>
            this.handleTabDragOver(e, paneId),
        );
        tabEl.addEventListener('dragleave', (e) => this.handleTabDragLeave(e));
        tabEl.addEventListener('drop', (e) => this.handleTabDrop(e, paneId));

        // Stash the worktree glyph + cwd on the tab DOM so the legend, the
        // tab-list dropdown, and the hover preview can read them without a tabs
        // Map lookup (the Map entry lands ~300 lines later - see NOTE below).
        // No native title attribute: the hiero hover card is the tooltip,
        // and a title attr set here would go stale on rename anyway.
        const glyph = worktreeGlyph(cwd);
        tabEl.dataset.worktreeGlyph = glyph;
        tabEl.dataset.cwd = cwd;
        tabEl.innerHTML = `
            <button class="tab-pin" title="Pin session (Keep alive overnight)"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path></svg></button>
            <img class="tab-favicon" src="${faviconUrl}" alt="${coder}">
            <span class="tab-worktree-icon" aria-hidden="true">${glyph}</span>
            <span class="tab-shortcut-badge" aria-hidden="true"></span>
            <span class="tab-title ${marked ? 'marked' : ''}">${escapeHtml(title)}</span>
            <button class="tab-close">×</button>
        `;

        const termContainer = document.createElement('div');
        termContainer.className = 'term-container';
        termContainer.id = `term-${paneId}`;

        let loaderEl = null;
        if (coder !== 'review' && coder !== 'kanban' && coder !== 'pi-rpc') {
            loaderEl = document.createElement('div');
            loaderEl.className = 'tab-loader';
            loaderEl.innerHTML = `
                <div class="spinner-ring"></div>
                <div class="loader-text">Starting ${escapeHtml(title)}...</div>
            `;
            termContainer.appendChild(loaderEl);
        }

        this.tabsContainer.appendChild(tabEl);
        this.terminalsWrapper.appendChild(termContainer);

        // Hide empty state landing page on tab creation
        this.hideEmptyState();

        // NOTE: tab-list selector refresh is intentionally
        // NOT done here. createTab() still has 300+ lines to go (PTY
        // spawn, WS attach, xterm.js fit, etc.) before this.tabs.set()
        // runs at line ~1247. Calling these here would render against
        // a tabs Map that's one tab behind, so the newest tab would be
        // missing from the legend and overflow count until the next
        // event happened to trigger a refresh. Both are called below
        // immediately after the tabs.set instead.

        tabEl.addEventListener('click', (e) => {
            const target = e.target as Element | null;
            const currentPaneId = tabEl.getAttribute('data-pane-id') ?? '';
            if (target?.closest('.tab-close')) {
                e.stopPropagation();
                this.closeTab(currentPaneId);
            } else if (target?.closest('.tab-pin')) {
                e.stopPropagation();
                this.togglePinTab(currentPaneId);
            } else {
                this.switchTab(currentPaneId, { userInitiated: true });
            }
        });

        tabEl.addEventListener('dblclick', (e) => {
            const titleEl = (
                e.target as Element | null
            )?.closest?.<HTMLElement>('.tab-title');
            if (!titleEl) return;
            e.preventDefault();
            e.stopPropagation();
            const currentPaneId = tabEl.getAttribute('data-pane-id') ?? '';
            this.openTabRenamer(currentPaneId, titleEl);
        });

        this._bindTabContextMenu(tabEl);

        if (coder === 'review' || coder === 'kanban' || coder === 'pi-rpc') {
            if (coder === 'review' || coder === 'pi-rpc') {
                termContainer.classList.add('review-panel');
            } else if (coder === 'kanban') {
                termContainer.classList.add('kanban-panel');
            }
            const tabInfo = {
                paneId,
                sessionId,
                title,
                coder,
                workspace,
                cwd,
                tabEl,
                termContainer,
                isDead: true,
                isReview: coder === 'review',
                isKanban: coder === 'kanban',
                isChatRpc: coder === 'pi-rpc',
                pinned: !!pinned,
                marked: !!marked,
            } as TabInfo;
            if (coder === 'pi-rpc') {
                // Durable resume identity: the exact Pi session path for a
                // resumed tab, null for a fresh tab (Clear also sets null).
                tabInfo.sessionPath = piRpcSessionPath || null;
                tabInfo.piMode = options?.piMode === 'psi' ? 'psi' : 'pi';
                tabInfo.draft = savedDraft.draft || '';
                tabInfo.psiSend = savedDraft.psiSend;
                tabInfo.draftAttachments =
                    tabInfo.piMode === 'psi'
                        ? []
                        : savedDraft.draftAttachments || [];
            }
            this._slashMenu?.armCatalog(tabInfo);
            this.tabs.set(paneId, tabInfo);
            this._placeNewTabByWorkspace(paneId);
            this.switchTab(paneId);
            if (coder === 'pi-rpc') this.savePiRpcTabs();
            return;
        }

        // Initialize xterm.js instance. The preferred size is resolved
        // against FitAddon's measured grid on the first fit below.
        const term = new window.Terminal({
            allowTransparency: true,
            cursorBlink: true,
            cursorStyle: 'bar',
            fontSize: terminalPreferredFontSize(this.app?.terminalFontSize),
            fontFamily:
                this.app?.terminalFontFamily || 'JetBrains Mono, monospace',
            // Resident output scrolls locally. Older output remains in the
            // recording and loads through the manual history button; the
            // hot-v1 state attach stays bounded.
            // Mobile may shrink via _liveScrollbackRows (fast-mode gate);
            // desktop always keeps LIVE_SCROLLBACK_ROWS.
            scrollback: this._liveScrollbackRows(),
            // Enter-only follow: xterm's default follows on ANY data event, so a
            // keystroke or a paste would drag a scrolled-up reader to the bottom.
            // Follow is re-applied per send path, only for an accepted submit.
            scrollOnUserInput: false,
            theme: this.getTerminalTheme(coder),
            linkHandler: {
                activate: (_event: MouseEvent | undefined, text: string) => {
                    openExternalLink(text);
                },
            },
        });

        const fitAddon = new window.FitAddon.FitAddon();
        term.loadAddon(fitAddon);

        const searchAddon = new window.SearchAddon.SearchAddon();
        term.loadAddon(searchAddon);

        this._installTerminalLinkProvider(term);

        // Screen-checkpoint serializer; loaded when the vendor
        // addon is present; its absence only disables client checkpoints
        // (attach then falls back to the bounded delta).
        let serializeAddon = null;
        if (window.SerializeAddon?.SerializeAddon) {
            serializeAddon = new window.SerializeAddon.SerializeAddon();
            term.loadAddon(serializeAddon);
        }

        // Open in DOM — deferred. Hot-v1 tabs wait for ATTACH_HEAD so the
        // screen checkpoint + bounded delta are written pre-open (one
        // render); legacy/fallback opens run via _paneOpened's 300ms guard.
        // _openTermAndViewport performs the actual open + textarea patch.

        // Register OSC 52 clipboard handler
        if (term.parser?.registerOscHandler) {
            term.parser.registerOscHandler(52, (data: string) => {
                // A replayed copy is history, not the agent copying now:
                // painting an old window must not overwrite the clipboard.
                // Every replayed byte is parsed while the load that owns it is
                // still open, and that load drains each chunk before it
                // continues, so no replay sequence can straddle the flag.
                if (tabInfo._historyParsing) {
                    return true;
                }
                const parts = data.split(';');
                if (parts.length < 2) return true;
                const base64Text = parts[1].replace(/[^A-Za-z0-9+/=]/g, '');
                if (base64Text === '?') return true;
                try {
                    const binaryString = atob(base64Text);
                    const bytes = new Uint8Array(binaryString.length);
                    for (let i = 0; i < binaryString.length; i++) {
                        bytes[i] = binaryString.charCodeAt(i);
                    }
                    const text = new TextDecoder('utf-8').decode(bytes);
                    this._agentClipboardCopy(text);
                } catch (e) {
                    console.error('OSC 52 decode error:', e);
                }
                return true;
            });
        }

        // (textarea focus patch moved into _openTermAndViewport — the
        // textarea does not exist until term.open runs)

        // Right-click on terminal → copy xterm selection.
        // Uses capture phase on termContainer so we fire BEFORE xterm's own
        // contextmenu handler (which calls stopPropagation and blocks bubble-phase listeners).
        termContainer.addEventListener(
            'contextmenu',
            (e) => {
                const sel = term.getSelection();
                if (!sel) return;
                e.preventDefault();
                e.stopPropagation();
                this.copyTextRobustly(sel);
            },
            { capture: true },
        );

        term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
            // Let the document handler open the bar exactly once. Returning
            // false keeps either find chord out of the PTY in both modes.
            if (isTerminalFindShortcut(e)) return false;
            if (
                e.type === 'keydown' &&
                this.app?.handlePanelResizeShortcut?.(e)
            ) {
                return false;
            }
            if (e.type === 'keydown' && this.handleInputToggleShortcut?.(e)) {
                return false;
            }
            const isMac = isMacPlatform();
            if (e.type === 'keydown') {
                const isCopy =
                    (isMac && e.metaKey && e.key.toLowerCase() === 'c') ||
                    (!isMac &&
                        e.ctrlKey &&
                        e.shiftKey &&
                        e.key.toLowerCase() === 'c');
                if (isCopy) {
                    const sel = term.getSelection();
                    if (sel) {
                        this.copyTextRobustly(sel);
                        e.preventDefault();
                        return false;
                    }
                }
            }
            // Support Ctrl/Cmd + (+/- / 0) zoom shortcuts inside xterm (pass through to browser/desktop)
            if (e.type === 'keydown' && (e.ctrlKey || e.metaKey) && !e.altKey) {
                const k = e.key;
                if (
                    k === '+' ||
                    k === '=' ||
                    k === '-' ||
                    k === '_' ||
                    k === '0' ||
                    k === 'Add' ||
                    k === 'Subtract'
                ) {
                    return false;
                }
            }
            // Support F5 reload (pass through to browser/desktop) or Shift+F5 / Ctrl+Shift+R (Reconnect all tabs)
            if (e.type === 'keydown' && (e.key === 'F5' || e.code === 'F5')) {
                if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    this.handleGlobalTabShortcuts(e);
                }
                return false;
            }
            if (
                e.type === 'keydown' &&
                (e.ctrlKey || e.metaKey) &&
                e.shiftKey &&
                !e.altKey &&
                (e.key === 'r' || e.key === 'R')
            ) {
                this.handleGlobalTabShortcuts(e);
                return false;
            }
            // Support Alt+1..9 (and Cmd+1..9 / Option+1..9 on macOS) tab switching inside xterm
            const isTabSwitchModifier =
                !e.ctrlKey && !e.shiftKey && (e.altKey || (isMac && e.metaKey));
            if (isTabSwitchModifier && tabShortcutDigit(e) !== null) {
                if (e.type === 'keydown') {
                    this.handleGlobalTabShortcuts(e);
                }
                return false;
            }
            if (e.key === 'Alt') {
                this.updateTabShortcutHints(e.type === 'keydown');
            }
            // In non-direct mode: forward control keys (Enter, arrows, Esc,
            // ...) straight to the PTY — the same map the empty staged-input
            // bar uses, but with no emptiness gate: a draft in the input bar
            // must not change what Enter means on a focused terminal
            // (answering a TUI prompt mid-draft keeps the draft staged).
            if (
                !tabInfo.directMode &&
                e.type === 'keydown' &&
                this._forwardKeyToPty(e, tabInfo)
            ) {
                return false;
            }
            // In non-direct mode: redirect printable keystrokes to the input textarea
            if (
                !tabInfo.directMode &&
                e.type === 'keydown' &&
                e.key.length === 1 &&
                !e.ctrlKey &&
                !e.altKey &&
                !e.metaKey
            ) {
                // preventDefault: focus moves to the textarea mid-keydown, so
                // without it the browser's default insertion lands there too
                // and doubles the character.
                e.preventDefault();
                this.inputTextArea.value += e.key;
                this.inputTextArea.focus({ preventScroll: true });
                const len = this.inputTextArea.value.length;
                this.inputTextArea.setSelectionRange(len, len);
                // Synthetic 'input': preventDefault suppresses the native one,
                // but the textarea's input listeners (spam-scroll,
                // lastInputValue, autosize, prompt-history cursor reset)
                // still need to run.
                this.inputTextArea.dispatchEvent(
                    new Event('input', { bubbles: true }),
                );
                return false;
            }
            // Prevent browser default for standard CLI shortcuts in direct mode
            if (tabInfo.directMode && e.ctrlKey && !e.altKey && !e.shiftKey) {
                const key = e.key.toLowerCase();
                if (['o', 's', 'p', 'f', 'r', 'g'].includes(key))
                    e.preventDefault();
            }
            return true;
        });

        // Search selects matches, including during delayed live-output
        // refreshes. Those are not copy gestures: the HTTP clipboard fallback
        // focuses a hidden textarea and would take focus from the find bar.
        let selectingSearchMatch = false;
        searchAddon.onBeforeSearch?.(() => {
            selectingSearchMatch = true;
        });
        searchAddon.onAfterSearch?.(() => {
            selectingSearchMatch = false;
        });
        term.onSelectionChange(() => {
            if (selectingSearchMatch) return;
            const sel = term.getSelection();
            if (sel) {
                this.copyTextRobustly(sel, true);
            }
        });

        // Legacy OpenCode's full-screen TUI needs keyboard scroll events.
        // Mini uses normal xterm scrollback: never intercept its wheel or
        // touch gestures and never inject TUI navigation keys into it.
        termContainer.addEventListener(
            'wheel',
            (e) => {
                if (isFindBarTarget(e.target)) return;
                if (tabInfo.coder !== 'opencode' || isOpenCodeMini(tabInfo))
                    return;

                const isUp = e.deltaY < 0;

                // Scale scroll amount from the wheel delta for natural-feeling speed
                // Math.abs(deltaY) is typically ~100 for a single notch; clamp to a sane range
                const lines = Math.max(
                    1,
                    Math.min(Math.round(Math.abs(e.deltaY) / 40), 8),
                );

                e.preventDefault();
                e.stopPropagation();
                const seq = isUp ? '\x1b\x19' : '\x1b\x05';
                const payload = seq.repeat(lines);
                if (tabInfo.ws && !tabInfo.isDead) {
                    tabInfo.ws.sendInput(payload);
                }
            },
            { capture: true, passive: false },
        );

        // Touch scrolling for OpenCode alt screen (TUI) on mobile viewports
        let termTouchStartY = 0;
        let termTouchRemainder = 0;
        termContainer.addEventListener(
            'touchstart',
            (e) => {
                if (isFindBarTarget(e.target)) return;
                if (tabInfo.coder !== 'opencode' || isOpenCodeMini(tabInfo))
                    return;
                if (e.touches.length === 1) {
                    termTouchStartY = e.touches[0].clientY;
                    termTouchRemainder = 0;
                }
            },
            { capture: true, passive: false },
        );

        termContainer.addEventListener(
            'touchmove',
            (e) => {
                if (isFindBarTarget(e.target)) return;
                if (tabInfo.coder !== 'opencode' || isOpenCodeMini(tabInfo))
                    return;
                if (e.touches.length === 1 && termTouchStartY !== null) {
                    const currentY = e.touches[0].clientY;
                    const rawDelta = currentY - termTouchStartY;
                    const totalDelta = rawDelta + termTouchRemainder;
                    const cellHeight = 16;

                    const lines = Math.floor(Math.abs(totalDelta) / cellHeight);
                    if (lines > 0) {
                        e.preventDefault();
                        e.stopPropagation();

                        const isUp = totalDelta > 0; // swipe down -> scroll up
                        const seq = isUp ? '\x1b\x19' : '\x1b\x05';
                        const payload = seq.repeat(lines);

                        if (tabInfo.ws && !tabInfo.isDead) {
                            tabInfo.ws.sendInput(payload);
                        }

                        const consumed =
                            lines * cellHeight * (totalDelta > 0 ? 1 : -1);
                        termTouchRemainder = totalDelta - consumed;
                        termTouchStartY = currentY;
                    }
                }
            },
            { capture: true, passive: false },
        );

        // Setup terminal bell notification sound.
        const bellAudio = new Audio('vendor/bell.wav');
        bellAudio.volume = 0.3;
        term.onBell(() => {
            bellAudio.currentTime = 0;
            bellAudio.play().catch(() => {});
        });

        // Graceful WebGL/Canvas renderer. The addon is attached on first
        // activation, not here: see _attachTermWebgl for why one GL context
        // per open tab is too expensive to hold for hidden tabs.

        // Load Unicode 11 Addon for correct emoji cell width measurements
        try {
            const unicode11 = new window.Unicode11Addon.Unicode11Addon();
            term.loadAddon(unicode11);
            term.unicode.activeVersion = '11';
            console.log('[term] Loaded Unicode 11 character width addon');
        } catch (e) {
            console.warn('[term] Failed to load Unicode 11 addon:', e);
        }

        const activeWS =
            workspace ||
            (this.app.sessionsManager
                ? this.app.sessionsManager.activeWorkspace
                : '');
        const activeCWD =
            cwd ||
            (this.app.sessionsManager
                ? this.app.sessionsManager.activeCWD
                : '');

        const tabInfo = {
            paneId,
            sessionId,
            title,
            coder,
            _freshReplay: options?.fresh === true,
            workspace: activeWS,
            cwd: activeCWD,
            // Pin the server's launch mode to this pane. Older servers and
            // profiles with no advertised mode retain legacy behavior.
            opencodeMode:
                coder === 'opencode'
                    ? opencodeMode || getCoder(coder)?.opencode_mode || 'legacy'
                    : null,
            piMode: coder === 'pi' ? options?.piMode || null : null,
            term,
            fitAddon,
            searchAddon,
            tabEl,
            termContainer,
            // Per-coder default focus mode. Shell tabs (is_shell: true
            // in the registry) and btop open in focused/direct mode —
            // keyboard goes straight to the terminal, no input bar
            // visible. AI-coder tabs keep the staged-input flow as
            // default because that's the whole phi workflow: queue
            // prompts, attach files, Ctrl+Shift+X chip. DirectMode is
            // not persisted — restored tabs pick this up via createTab()
            // on each load. Custom profiles can opt into direct mode.
            directMode: inputMode(coder) === 'direct',
            isDead: false,
            isAtBottom: true,
            isBtop: title === 'btop',
            pinned: !!pinned,
            marked: !!marked,
            // Per-tab staged input. The DOM textarea + stagedAttachments
            // hold the ACTIVE tab's draft; these fields park it while the
            // tab is inactive (written on switch-away, read on switch-in).
            draft: savedDraft.draft || '',
            draftAttachments: savedDraft.draftAttachments || [],
            ...(savedDraft.pasteRecovery
                ? { pasteRecovery: savedDraft.pasteRecovery }
                : {}),
            lastOutputAt: undefined,
            isBusy: false,
            isAttention: false,
            userTaskActive: false,
            userTaskStartTime: null,
            busyStartTime: null,
            // Keep one xterm parse in flight; later output accumulates here.
            writeBuffer: '',
            writePending: false,
            loaderEl: loaderEl,
            hasStarted: false,
            // hot-v1 bookkeeping.
            serializeAddon,
            _termOpened: false,
            _ckptEnabled: true,
            paneEpoch: undefined,
            paneOldest: undefined,
            queuedSeq: undefined,
            drainedSeq: undefined,
            // Scrollbar follow mode. xterm's native syncScrollArea leaves
            // the scrollbar stale when PTY output grows without a layout
            // reflow (e.g., the input bar auto-resize that fires when the
            // user types). Tracking this flag separately lets us:
            //   - Snap to bottom on PTY output when at bottom (real follow)
            //   - Stop overriding xterm's scroll position when user wheels up
            //   - Re-engage follow if user scrolls back to bottom
            // Without it, the scrollbar shows the line from N minutes ago
            // while content scrolls past, then snaps when the user wheels.
            userFollowBottom: true,
            _piTitleRevision: -1,
        } as TabInfo;

        if (options?.live === false) {
            tabInfo._detachedCache = true;
            tabInfo.ws = null;
            if (options?.cachedScreen) {
                tabInfo._cachedScreen = options.cachedScreen;
                this._openTermAndViewport(tabInfo);
                const { ansi, cols, rows } = options.cachedScreen;
                if (cols > 0 && rows > 0) {
                    try {
                        tabInfo.term.resize(cols, rows);
                    } catch {}
                }
                if (ansi) {
                    if (tabInfo.loaderEl) {
                        try {
                            tabInfo.loaderEl.remove();
                        } catch {}
                        tabInfo.loaderEl = null;
                    }
                    try {
                        this._enqueueTerminalWrite(tabInfo, ansi);
                    } catch (e) {
                        console.error(
                            '[term] failed to write cached screen:',
                            e,
                        );
                    }
                }
            }
        } else {
            this._connectTabSocket(tabInfo, initialCmd);
        }

        if (tabInfo.pasteRecovery) {
            tabInfo.directMode = false;
            tabInfo._inputRestriction = this._pasteRecoveryStatusText(tabInfo);
        }
        this._slashMenu?.armCatalog(tabInfo);
        this.tabs.set(paneId, tabInfo);
        this._placeNewTabByWorkspace(paneId);
        // Seed the spawn/resume/restore HTTP bridge baseline before
        // any socket callback can arrive; the fresh attach confirms
        // or advances it through the same ordering check.
        if (initialPiBridge != null)
            this._seedHttpPiBridge(tabInfo, initialPiBridge);

        // A real scroll gesture takes ownership away from any in-flight
        // fit/reflow restore. Do not use term.onScroll for this: xterm emits
        // it for our own programmatic scrolls too, which would weaken the
        // proven 10ms/300ms stabilization loop. DOM input events identify
        // user intent without changing that loop's timing or behavior.
        const cancelFollowForUserScroll = () =>
            this._cancelScrollFollowForUserScroll(tabInfo);
        termContainer.addEventListener('wheel', cancelFollowForUserScroll, {
            capture: true,
            passive: true,
        });
        termContainer.addEventListener(
            'touchstart',
            cancelFollowForUserScroll,
            { capture: true, passive: true },
        );
        // Pointerdown needs the xterm viewport, which only exists after the
        // deferred open — install it post-open instead.
        tabInfo._postOpenHooks = tabInfo._postOpenHooks || [];
        tabInfo._postOpenHooks.push((openedTerm: Terminal) => {
            openedTerm.element
                ?.querySelector('.xterm-viewport')
                ?.addEventListener('pointerdown', cancelFollowForUserScroll, {
                    capture: true,
                    passive: true,
                });
        });
        // Redraw tracepoint end. xterm fires onRender after a frame paints, so
        // the span closes on the pixels, not on the resize call.
        tabInfo._postOpenHooks.push((openedTerm: Terminal) => {
            openedTerm.onRender(() => this._endRedrawTrace(tabInfo));
        });

        // Escape hatch: when the DOM scroll area is stale, wheel-down clamps
        // at a fake bottom while real output sits below (viewportY < baseY).
        // Detect the clamp and scroll the buffer directly — reaching the true
        // bottom re-engages follow via the scroll listeners in the button
        // block below. Registered bubble-phase so the opencode capture
        // handler's stopPropagation keeps opencode tabs out of this path.
        termContainer.addEventListener(
            'wheel',
            (e) => {
                if (e.deltaY <= 0) return;
                const buf = tabInfo.term?.buffer?.active;
                if (!buf || buf.viewportY >= buf.baseY) return;
                const vp =
                    tabInfo.term.element?.querySelector('.xterm-viewport');
                if (!vp) return;
                if (vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 1) {
                    // Same wheel→lines scaling as the opencode handler above.
                    const lines = Math.max(
                        1,
                        Math.min(Math.round(e.deltaY / 40), 8),
                    );
                    tabInfo.term.scrollLines(lines);
                }
            },
            { passive: true },
        );

        // Scroll-to-bottom affordance: a small floating button that
        // fades in when the user scrolls up into scrollback, fades out
        // when they return to the live bottom. Click jumps to the
        // bottom. Pattern is universal in TUI/web-terminal apps (iTerm,
        // VS Code terminal, Hyper, etc.) and removes the daily friction
        // of "I scrolled up to read something, now I can't find my way
        // back to live output."
        //
        // MUST come AFTER `const tabInfo = { ... }`. The TDZ scope for
        // a `const` starts at the top of the enclosing block, so any
        // `tabInfo.X = ...` assignment above the declaration throws
        // "Cannot access 'tabInfo' before initialization" at runtime.
        // Earlier revisions put this block right after `term.open()`
        // which is BEFORE the tabInfo declaration and broke every
        // spawn-new-session. Keep it after this.tabs.set().
        const scrollToBottomBtn = document.createElement('button');
        scrollToBottomBtn.className = 'scroll-to-bottom-btn hidden';
        scrollToBottomBtn.setAttribute('type', 'button');
        scrollToBottomBtn.setAttribute(
            'aria-label',
            'Jump to bottom of output',
        );
        scrollToBottomBtn.title = 'Jump to bottom';
        scrollToBottomBtn.innerHTML = '\u2193'; // ↓
        scrollToBottomBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            tabInfo.term.scrollToBottom();
            this._spamScrollToBottom(tabInfo);
            // Explicit jump-to-bottom click re-engages follow mode.
            tabInfo.userFollowBottom = true;
            this._clearReaderAnchor(tabInfo);
            scrollToBottomBtn.classList.add('hidden');
        });
        termContainer.appendChild(scrollToBottomBtn);
        tabInfo.scrollToBottomBtn = scrollToBottomBtn;

        const updateScrollBtn = () => {
            if (
                tabInfo.isDead ||
                tabInfo.coder === 'review' ||
                tabInfo.coder === 'kanban' ||
                tabInfo.coder === 'pi-rpc'
            ) {
                scrollToBottomBtn.classList.add('hidden');
                return;
            }
            const buf = tabInfo.term?.buffer?.active;
            if (!buf) return;
            const atBottom = buf.viewportY >= buf.baseY;
            if (atBottom) {
                scrollToBottomBtn.classList.add('hidden');
            } else {
                scrollToBottomBtn.classList.remove('hidden');
            }
        };
        if (term.onScroll) {
            term.onScroll(updateScrollBtn);
            // Re-engage follow mode when the user scrolls back to bottom.
            // Wheel/touch inputs disabled follow by setting
            // userFollowBottom = false; this reverses it once they return
            // to the live tail. Lets the user "release" and re-follow
            // without needing to click Jump-to-bottom.
            term.onScroll(() => {
                if (this._restoringReaderAnchor) return;
                const b = tabInfo.term?.buffer?.active;
                if (b && b.viewportY >= b.baseY) {
                    tabInfo.userFollowBottom = true;
                    this._clearReaderAnchor(tabInfo);
                }
            });
            // Re-anchor on the buffer scroll rather than the DOM event: the
            // event fires before xterm applies the notch, so it would pin the
            // row the reader just left. `_readerAnchorScroll` holds the rule for
            // which scrolls count.
            term.onScroll(() => this._readerAnchorScroll(tabInfo));
        }
        term.onResize?.(updateScrollBtn);
        term.buffer?.onBufferChange?.(updateScrollBtn);
        // Decision: the alternate screen owns the view. Leaving it lands at the
        // bottom and forgets the reading position instead of restoring a row
        // from before the TUI took over.
        term.buffer?.onBufferChange?.((buffer: { type: string }) => {
            if (buffer.type !== 'normal') return;
            // The app exiting its full-screen TUI lands at the bottom. A pane
            // repainting its own buffer is not the app leaving: the loader
            // places that view itself, and following here would undo it.
            if (tabInfo._ownBufferReset || tabInfo._historyParsing) return;
            this._clearReaderAnchor(tabInfo);
            tabInfo.userFollowBottom = true;
            requestAnimationFrame(() => {
                if (tabInfo.isDead || tabInfo.finalizing) return;
                this._spamScrollToBottom(tabInfo);
            });
        });
        // A wheel notch does fire public onScroll (Viewport._handleScroll ->
        // onRequestScrollLines -> CoreBrowserTerminal.scrollLines(diff, false)),
        // which is what the anchor subscription above relies on. This DOM
        // listener covers the gestures that never take that path (native touch
        // momentum, scrollbar drags) and only drives follow state. It does not
        // bubble — listen in the capture phase on termContainer. The capture
        // listener fires BEFORE xterm's own scroll handler updates the buffer,
        // so defer one frame (house rAF-coalesce pattern) to read fresh
        // coordinates.
        let viewportScrollRafPending = false;
        termContainer.addEventListener(
            'scroll',
            () => {
                if (viewportScrollRafPending) return;
                viewportScrollRafPending = true;
                requestAnimationFrame(() => {
                    viewportScrollRafPending = false;
                    updateScrollBtn();
                    const b = tabInfo.term?.buffer?.active;
                    if (b) {
                        if (b.viewportY >= b.baseY) {
                            tabInfo.userFollowBottom = true;
                            this._clearReaderAnchor(tabInfo);
                        } else {
                            this._cancelScrollFollowForUserScroll(tabInfo);
                        }
                    }
                });
            },
            { capture: true, passive: true },
        );
        termContainer.addEventListener(
            'keydown',
            (e) => {
                if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
                    this._cancelScrollFollowForUserScroll(tabInfo);
                }
            },
            { capture: true, passive: true },
        );
        // Read coordinates after the parser completes, not before the write.
        // Checkpoint restores and buffer switches can change button visibility.
        const origWrite = tabInfo.term.write.bind(tabInfo.term);
        tabInfo.term.write = (data: string | Uint8Array, cb?: () => void) =>
            origWrite(data, () => {
                cb?.();
                updateScrollBtn();
            });

        // Refresh the tab-list selector NOW that the tab is registered in
        // this.tabs. Previously this was called much earlier in
        // createTab (line ~899) which left the selector one tab
        // behind until something else triggered a re-render. Now it
        // always reflects the full tab set.
        this.updateTabOverflow();

        // Staged mode only gates typing, not terminal protocol replies.
        // Full-screen Pi scrolls its own transcript via SGR mouse reports;
        // dropping these leaves a perfectly drawn but unscrollable screen.
        // Route through tabInfo.ws so a reconnect swaps the destination.
        // Terminal paste also bypasses the typing gate: a captured DOM paste
        // carries its own context through term.paste's synchronous onData.
        let terminalUserInput = false;
        internals(term)._core?.coreService?.onUserInput?.(() => {
            terminalUserInput = true;
        });
        termContainer.addEventListener(
            'paste',
            (e) => {
                const dt = e.clipboardData;
                if (!dt) return;
                let hasText = false;
                try {
                    const types = dt.types ? Array.from(dt.types) : [];
                    hasText =
                        types.includes('text/plain') || types.includes('text');
                } catch {
                    hasText = true;
                }
                if (!hasText) return;
                let text = '';
                try {
                    text = dt.getData('text/plain') ?? '';
                } catch {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (!text) return;
                this._routeTerminalPaste(tabInfo, term, text);
            },
            { capture: true },
        );
        term.onData((data: string) => {
            const fromUser = terminalUserInput;
            terminalUserInput = false;
            const pasteCtx = tabInfo._terminalPaste;
            if (
                pasteCtx &&
                (tabInfo.finalizing ||
                    this.tabs?.get(tabInfo.paneId) !== tabInfo ||
                    !tabInfo.ws ||
                    tabInfo.isDead ||
                    tabInfo.ws.ws?.readyState !== 1)
            )
                return;
            // Replayed bytes can carry old DSR/OSC/DCS queries: xterm answers
            // them, but those replies must not reach the live app. Keep real
            // keyboard/IME/paste input distinguishable.
            if (tabInfo._historyParsing && !fromUser) return;
            const protocolReply =
                // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI control-sequence reply
                /^(?:\x1b\[<\d+;\d+;\d+[Mm])+$/.test(data) ||
                // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI control-sequence reply
                /^\x1b\[\??[\d;:]*[cnRu]$/.test(data);
            if (tabInfo.directMode || protocolReply || pasteCtx) {
                if (pasteCtx) pasteCtx.outcome = 'unconfirmed';
                const accepted = this.sendInput(tabInfo, data);
                if (pasteCtx && accepted) pasteCtx.outcome = 'accepted';
                // Enter-only follow: a bare physical Enter that the pane
                // accepted is a submit; a printable key, a protocol reply, a
                // paste carrying newlines, or a refused send is not.
                if (
                    tabInfo.directMode &&
                    !pasteCtx &&
                    accepted &&
                    fromUser &&
                    data === '\r'
                ) {
                    this._resumeFollowOnSubmit(tabInfo);
                }
            }
        });

        // X10 mouse reports use byte-valued strings, not UTF-8 text.
        // Forwarding through sendInput would corrupt non-ASCII coordinates.
        term.onBinary?.((data: string) => {
            if (!tabInfo.isDead) tabInfo.ws?.sendBinaryInput?.(data);
        });

        // Double click terminal → toggle direct focus mode
        termContainer.addEventListener('dblclick', (e) => {
            e.preventDefault();
            const tab = tabInfo;
            if (tab) {
                // 1. Capture scroll state BEFORE any focus or UI changes
                const buffer = tab.term.buffer.active;
                tab.isAtBottom = buffer.viewportY >= buffer.baseY;
                tab.lastScrollY = buffer.viewportY;

                // 2. Toggle mode
                tab.directMode = !tab.directMode;

                // 3. Focus first so focus-induced browser scroll resets are captured
                if (tab.directMode) {
                    term.focus();
                } else {
                    this.inputTextArea.focus({ preventScroll: true });
                }

                // 4. Update UI and fit (which will restore the scroll perfectly)
                this.updateDirectModeUI(tab);
            }
        });

        // Switch to the newly created tab
        this.switchTab(paneId);
        this.saveTabsState();
        if (document.body.classList.contains('show-tab-shortcuts')) {
            this.updateTabShortcutHints(true);
        }

        // Initial fit delay to let rendering engine draw
        setTimeout(() => {
            if (tabInfo === this.getActiveTab()) {
                this.activateTabViewport(tabInfo, {
                    scrollToBottom: true,
                    autoReconnect: true,
                });
            }
        }, 100);
    }

    // A user-initiated finalization closes the PTY WebSocket too. Its
    // onclose callback is asynchronous, so it can arrive after the tab
    // teardown starts; that expected close must not masquerade as a lost
    // terminal or offer to reconnect a tab the user just closed.
    _handleTerminalDisconnect(tabInfo: TabInfo, message = 'Connection lost') {
        if (this.tabs.get(tabInfo.paneId) !== tabInfo || tabInfo.finalizing)
            return;
        this._slashMenu?.onSocketLost(tabInfo);
        for (const timer of [
            'reconnectWatchdogTimer',
            'reconnectStableTimer',
        ] as const) {
            clearTimeout(tabInfo[timer] ?? undefined);
            tabInfo[timer] = null;
        }
        tabInfo.reconnectInFlight = false;
        tabInfo._credentialWait = false;
        tabInfo._replayAbort?.abort();
        if (tabInfo._refreshRequest) {
            if (tabInfo._refreshRequest.timer)
                clearTimeout(tabInfo._refreshRequest.timer);
            tabInfo._refreshRequest = null;
            if (tabInfo._recovery) tabInfo._recovery.suppressFastPath = true;
        }

        // Deliberately not written into the terminal buffer: the overlay
        // and disconnect banner already report the lost connection,
        // and unlike them a buffer write is permanent scrollback that
        // survives every later reconnect.
        tabInfo.isDead = true;
        this._refreshPiBridgeModels(tabInfo);
        // A dead socket orphans the pending native Compact waiter:
        // drop it and report unknown once for the still-current tab.
        this._invalidatePiBridgeCompact?.(tabInfo, true);
        tabInfo.tabEl.classList.add('dead');
        this.updateDocumentTitle();
        this._showReconnectOverlay(tabInfo);
        const msg =
            tabInfo.termContainer?.querySelector<HTMLElement>('.reconnect-msg');
        if (msg && tabInfo.exitCode == null) msg.innerText = message;
        this.maybeAutoReconnect(tabInfo);
        this.updateDisconnectBanner();
    }

    renderPiRpcStatusBar() {
        const bar = this.piRpcStatusBar;
        if (!bar) return;
        const activeTab = this.getActiveTab();
        let raw = null;
        if (activeTab?.coder === 'pi-rpc') {
            raw = getPiRpcStatus(activeTab.paneId);
        } else if (
            activeTab?.coder === 'pi' &&
            this._piBridgeContextEligible(activeTab)
        ) {
            // Capable Pi PTY tabs reuse the same meter, formatting,
            // thresholds, and progressbar semantics; only real
            // cwd/model/tokens/window are adapted in.
            raw = this._piBridgeStatusFor(activeTab);
        } else {
            bar.classList.add('hidden');
            bar.replaceChildren();
            return;
        }
        const display = formatPiRpcStatus(raw);
        // CWD: ~/code/ae style — replace home with ~, truncate gracefully
        let cwdDisplay = display.cwd;
        if (cwdDisplay && cwdDisplay !== '—') {
            cwdDisplay = cwdDisplay
                .replace(/^\/Users\/[^/]+/, '~')
                .replace(/^\/home\/[^/]+/, '~');
        }
        const tokens = [];
        if (display.input !== '—') tokens.push(`↑${display.input}`);
        if (display.output !== '—') tokens.push(`↓${display.output}`);
        if (display.cacheRead !== '—' && display.cacheRead !== '0')
            tokens.push(`R${display.cacheRead}`);
        if (
            display.cacheWrite !== '—' &&
            display.cacheWrite !== '0' &&
            display.cacheWrite !== '0.0'
        )
            tokens.push(`W${display.cacheWrite}`);
        // Pi's footer appends the running cost after the token counts
        // (footer.js: $0.123), so the same slot carries it here.
        if (display.cost !== '—') tokens.push(display.cost);
        const leftText = tokens.join('  ');
        const modelRight =
            display.model !== '—'
                ? `${display.model}${display.thinking !== '—' ? ` • ${display.thinking}` : ''}`
                : display.thinking !== '—'
                  ? display.thinking
                  : '';

        // Thin context meter — replaces the 203.5K / 1M text, lives in statusbar
        const usedTokens = raw?.contextUsedTokens;
        const windowTokens = raw?.contextWindowTokens;
        const ratioKnown =
            typeof usedTokens === 'number' &&
            Number.isFinite(usedTokens) &&
            typeof windowTokens === 'number' &&
            Number.isFinite(windowTokens) &&
            windowTokens > 0;
        const ratioExact = ratioKnown
            ? Math.min(100, Math.max(0, (usedTokens / windowTokens) * 100))
            : null;
        const ratioPercent =
            ratioExact !== null ? Math.round(ratioExact * 10) / 10 : null;
        let fillTheme = '';
        if (ratioExact !== null) {
            if (ratioExact < 40) fillTheme = ' pi-rpc-context-meter-fill--low';
            else if (ratioExact <= 70)
                fillTheme = ' pi-rpc-context-meter-fill--mid';
            else fillTheme = ' pi-rpc-context-meter-fill--high';
        }
        const meterEl = document.createElement('span');
        meterEl.className = 'pi-rpc-context-meter pi-rpc-status-meter';
        meterEl.setAttribute('role', 'progressbar');
        meterEl.setAttribute('aria-valuemin', '0');
        meterEl.setAttribute('aria-valuemax', '100');
        if (ratioPercent !== null)
            meterEl.setAttribute('aria-valuenow', String(ratioPercent));
        meterEl.setAttribute('aria-label', `Context: ${display.context}`);
        const fill = document.createElement('span');
        // Keep legacy green/yellow/red for backward compat but primary is low/mid/high theme
        let legacy = '';
        if (ratioExact !== null) {
            if (ratioExact < 40) legacy = ' pi-rpc-context-meter-fill--green';
            else if (ratioExact <= 70)
                legacy = ' pi-rpc-context-meter-fill--yellow';
            else legacy = ' pi-rpc-context-meter-fill--red';
        }
        fill.className =
            `pi-rpc-context-meter-fill${fillTheme}${legacy}`.trim();
        fill.style.width = ratioPercent === null ? '0%' : `${ratioPercent}%`;
        const meterText = document.createElement('span');
        meterText.className = 'pi-rpc-context-meter-text';
        meterText.textContent = display.context;
        meterEl.append(fill, meterText);

        bar.classList.remove('hidden');
        // The Pi TUI prints its own status line, so the PTY tab needs no
        // second meter. The chat surface has no TUI and keeps its own.
        if (activeTab?.coder === 'pi') bar.classList.add('hidden');
        const cwdEl = document.createElement('div');
        cwdEl.className = 'pi-rpc-status-cwd';
        // Pi's footer line is `cwd (branch) • session-name`; the RPC state
        // has no branch, so the title joins the cwd with the same separator.
        cwdEl.textContent = display.title
            ? `${cwdDisplay} • ${display.title}`
            : cwdDisplay;
        cwdEl.title = raw?.cwd || display.cwd;

        const mainRow = document.createElement('div');
        mainRow.className = 'pi-rpc-status-main';

        const leftEl = document.createElement('span');
        leftEl.className = 'pi-rpc-status-tokens';
        leftEl.textContent = leftText;

        const rightEl = document.createElement('span');
        rightEl.className = 'pi-rpc-status-model';
        rightEl.textContent = modelRight;
        if (modelRight) rightEl.title = modelRight;

        if (meterEl) mainRow.append(leftEl, meterEl, rightEl);
        else mainRow.append(leftEl, rightEl);
        bar.replaceChildren(cwdEl, mainRow);
    }

    // A pane can be searched whenever it renders output in this browser:
    // live or disconnected, bridged or not. Never gate on a request.
    _sessionSearchEligible(tab: TabInfo | null | undefined) {
        return Boolean(
            tab?.termContainer && (tab.term || tab.coder === 'pi-rpc'),
        );
    }

    _setPiRpcActionVisibility(tab: TabInfo | null | undefined) {
        const hidden = tab?.coder === 'pi-rpc';
        for (const element of [this.copyInputBtn, this.directModeToggle]) {
            element?.classList.toggle('hidden', hidden);
        }
        this.thinkingVisibilityBtn?.classList.toggle('hidden', !hidden);
        if (hidden) this.directModeToggle?.classList.remove('active');
        if (this.sessionSearchBtn) {
            this.sessionSearchBtn.disabled = !this._sessionSearchEligible(tab);
        }
    }

    _closePiSubagentViewerIfOpen() {
        const tab = this.getActiveTab();
        if (tab?.coder !== 'pi-rpc') return false;
        return closePiSubagentViewer(tab.paneId);
    }

    _togglePiRpcThinkingVisibility(tab: TabInfo | undefined) {
        if (tab?.coder !== 'pi-rpc') return;
        const paneId = tab.paneId;
        if (!this._thinkingAllVisible) this._thinkingAllVisible = new Map();
        const next = !(this._thinkingAllVisible.get(paneId) === true);
        this._thinkingAllVisible.set(paneId, next);
        const container = this.tabs.get(paneId)?.termContainer;
        if (container) {
            container.querySelectorAll('.thinking-block').forEach((el) => {
                el.classList.toggle('collapsed', !next);
                const toggle = el.querySelector('.thinking-toggle');
                if (toggle) toggle.textContent = next ? '▼' : '▶';
            });
        }
        this.renderPresets('pi-rpc');
    }

    _closePiRpcDropups(clear = false) {
        let changed = false;
        for (const id of [
            'pi-rpc-model-dropup',
            'pi-rpc-thinking-dropup',
            'pi-rpc-skills-dropup',
        ]) {
            const dropup = document.getElementById(id);
            if (!dropup) continue;
            if (!dropup.classList.contains('hidden')) changed = true;
            dropup.classList.add('hidden');
            if (clear) dropup.replaceChildren();
        }
        return changed;
    }

    // Draft recovery for a queue item cancelled or copied on the server. The
    // chat pane owns the ledger, the terminal owns the composer, so the pane
    // reports recovery as a document event instead of writing input state.
    _listenQueueRecovery() {
        if (this._queueRecoveryListening) return;
        this._queueRecoveryListening = true;
        document.addEventListener('phi:pi-queue-recovery', (event) =>
            this._restoreQueueRecovery(
                (event as CustomEvent<QueueRecoveryDetail>).detail,
            ),
        );
    }

    // _restoreQueueRecovery puts one queue item's text back into the composer,
    // mirroring pi's TUI restoreQueuedMessagesToEditor: the restored text goes
    // before whatever the user has typed, and an inactive pane parks it on the
    // tab draft instead of touching the shared textarea.
    _restoreQueueRecovery(detail: QueueRecoveryDetail | undefined) {
        const paneId = detail?.paneId;
        const item = detail?.recovery?.item;
        if (!paneId || !item) return;
        const tab = this.tabs.get(paneId);
        if (!tab) return;
        // Text only: the browser never holds the bytes behind a queued
        // attachment, so staging a chip here would send a path that does not
        // exist. Pi's TUI restores queued text into the editor the same way.
        const text = typeof item.message === 'string' ? item.message : '';
        if (text === '') return;
        if (this.getActiveTab()?.paneId !== paneId) {
            tab.draft = tab.draft?.trim() ? `${text}\n\n${tab.draft}` : text;
            return;
        }
        const draft = this.inputTextArea.value;
        this.inputTextArea.value = draft.trim() ? `${text}\n\n${draft}` : text;
        this.lastInputValue = this.inputTextArea.value;
        // Keep the tab's parked draft in step with the composer, the same
        // way saveActiveDraft() does.
        tab.draft = this.inputTextArea.value;
        this._historyCursor = -1;
        this._historyPreCycleValue = undefined;
        this._resetPiRecall({ flush: true });
        tab.chatHistoryCursor = -1;
        tab.chatHistoryPreCycleValue = undefined;
        this.adjustInputHeight();
        this.inputTextArea.focus({ preventScroll: true });
        this._placeCursorAtEnd();
    }

    _interruptActivePiRpc() {
        const tab = this.getActiveTab();
        if (tab?.coder !== 'pi-rpc') return false;
        const controls = this._piRpcControlsFor(tab);
        if (!controls.ready || controls.exited || !controls.busy) return false;
        void rpcChatInterrupt(tab.paneId)
            .then((result) => this._restoreInterruptedPrompt(tab, result))
            .catch((error) => this._piRpcError(error, 'Pi interrupt'));
        return true;
    }

    // _restoreInterruptedPrompt puts the interrupted turn's prompt texts back
    // into the composer after a successful abort, mirroring pi's TUI
    // restoreQueuedMessagesToEditor. `result.restored` is captured by the
    // chat controller before the abort request (its optimistic state is
    // cleared by the busy=false event first). The user may have switched
    // tabs while the abort was in flight: park the text on the tab's draft
    // instead of touching the shared textarea.
    _restoreInterruptedPrompt(
        tab: TabInfo,
        result: { restored?: unknown[] } | null | undefined,
    ) {
        const texts = Array.isArray(result?.restored)
            ? result.restored.filter(
                  (text): text is string =>
                      typeof text === 'string' && text.trim() !== '',
              )
            : [];
        if (texts.length === 0) return;
        const restored = texts.join('\n\n');
        if (this.getActiveTab()?.paneId !== tab.paneId) {
            tab.draft = tab.draft?.trim()
                ? `${restored}\n\n${tab.draft}`
                : restored;
            return;
        }
        const draft = this.inputTextArea.value;
        this.inputTextArea.value = draft.trim()
            ? `${restored}\n\n${draft}`
            : restored;
        this.lastInputValue = this.inputTextArea.value;
        this._historyCursor = -1;
        this._historyPreCycleValue = undefined;
        this._resetPiRecall({ flush: true });
        tab.chatHistoryCursor = -1;
        tab.chatHistoryPreCycleValue = undefined;
        this.adjustInputHeight();
        this.inputTextArea.focus({ preventScroll: true });
        this._placeCursorAtEnd();
        if (texts.length > 1) {
            // Pi keeps its own steering queue across aborts (no RPC clear op
            // exists), so a verbatim resend would deliver the steers twice.
            this.app.showToast(
                `Pi kept ${texts.length - 1} queued steering message${
                    texts.length > 2 ? 's' : ''
                }; edit before resending to avoid duplicates`,
                { type: 'info', title: 'Pi interrupt' },
            );
        }
    }

    _handlePiRpcEscape(e: KeyboardEvent) {
        if (e.isComposing) return true;
        if (this._closePiSubagentViewerIfOpen()) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }
        if (this._closePiRpcDropups()) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }
        if (this._interruptActivePiRpc()) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }
        return false;
    }

    _handlePiRpcKeydown(e: KeyboardEvent) {
        if (e.isComposing) return;
        if (e.key !== '/') return;
        if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        const dropup = document.getElementById('pi-rpc-model-dropup');
        if (!dropup || dropup.classList.contains('hidden')) return;
        if (
            e.target instanceof Element &&
            e.target.closest('input, textarea, select, [contenteditable]')
        )
            return;
        e.preventDefault();
        dropup.querySelector<HTMLInputElement>('.pi-rpc-model-search')?.focus();
    }

    _piRpcControlsFor(tab: TabInfo) {
        const state = tab ? getPiRpcControls(tab.paneId) : null;
        return {
            ready: state?.ready === true,
            exited: state?.exited === true,
            busy: state?.busy === true,
            queueDepth:
                Number.isFinite(state?.queueDepth) &&
                (state?.queueDepth ?? 0) >= 0
                    ? Math.trunc(state?.queueDepth ?? 0)
                    : 0,
            hasTranscript: state?.hasTranscript === true,
            model: typeof state?.model === 'string' ? state.model : '',
            thinking: typeof state?.thinking === 'string' ? state.thinking : '',
            skills: Array.isArray(state?.skills)
                ? state.skills.filter(
                      (item) => typeof item === 'string' && item !== '',
                  )
                : [],
            commands: Array.isArray(state?.commands) ? state!.commands : null,
        };
    }

    // Pi PTY tabs share the Pi RPC model picker: their current model is
    // the bridge snapshot, not RPC controls. Pi RPC tabs are unchanged.
    _piModelStateFor(tab: TabInfo) {
        if (tab?.coder === 'pi') return { model: tab.piBridge?.model || '' };
        return this._piRpcControlsFor(tab);
    }

    // A cancelled or rejected Clear keeps the existing resume path; only
    // an accepted reset drops it, together with the per-chat history.
    _onPiRpcResetResult(paneId: string, data: { cancelled?: boolean } | null) {
        if (data?.cancelled === true) return;
        // A fresh session has no per-chat history.
        const resetTab = this.tabs.get(paneId);
        if (resetTab) {
            resetTab.promptHistory = [];
            resetTab.chatHistoryCursor = -1;
            resetTab.chatHistoryPreCycleValue = undefined;
            resetTab.sessionPath = null;
        }
        this.savePiRpcTabs();
    }

    _piRpcError(error: unknown, title = 'Pi RPC') {
        const message =
            error instanceof Error
                ? error.message
                : String(error ?? 'Control failed');
        if (this.app && typeof this.app.showToast === 'function') {
            this.app.showToast(message, { type: 'error', title });
        } else {
            console.error(`[${title}]`, message);
        }
    }

    _setPiRpcDropupButtonsDisabled(dropup: HTMLElement, disabled: boolean) {
        for (const button of dropup.querySelectorAll('button'))
            button.disabled = disabled;
    }

    _piModelPickerHeader(
        header: HTMLElement,
        model: string | null | undefined,
        fastActive = false,
    ) {
        const makeBadge = () => {
            const badge = document.createElement('span');
            badge.className = 'pi-fast-badge';
            badge.textContent = 'fast';
            return badge;
        };
        const full = document.createElement('span');
        full.className = 'pi-model-name-full';
        if (fastActive && model) {
            full.replaceChildren(
                document.createTextNode(`Model · ${model} `),
                makeBadge(),
            );
        } else {
            full.textContent = `Model · ${model || '—'}`;
        }
        const compact = document.createElement('span');
        compact.className = 'pi-model-name-compact';
        const shortName = model?.split('/').pop() || '—';
        if (fastActive && model) {
            compact.replaceChildren(
                document.createTextNode(`Model · ${shortName} `),
                makeBadge(),
            );
        } else {
            compact.textContent = `Model · ${shortName}`;
        }
        header.title = fastActive && model ? `${model} fast` : model || '';
        header.replaceChildren(full, compact);
    }

    // _syncPiFastModeBar renders or updates psi's optional Fast mode switch
    // inside the Model picker sticky header. Absent for real Pi and any peer
    // without psi.fast-mode.v1; patches in place so keyboard focus survives
    // live snapshot updates.
    _syncPiFastModeBar(sticky: HTMLElement, tab: TabInfo) {
        const existing = sticky.querySelector<HTMLElement>('.pi-fast-mode-bar');
        if (tab.coder !== 'pi' || !this._piBridgeFastModeEligible(tab)) {
            existing?.remove();
            return;
        }
        const fast = this._piBridgeFastModeState(tab);
        const pending = this._piBridgeFastModePending?.has(tab.paneId) === true;
        const bar = existing ?? document.createElement('div');
        bar.className = 'pi-fast-mode-bar';
        bar.classList.toggle('is-on', fast.enabled);
        bar.classList.toggle('is-active', fast.active);
        bar.classList.toggle('is-non-applicable', !fast.applies);

        let info = bar.querySelector<HTMLElement>('.pi-fast-mode-info');
        let titleEl = bar.querySelector<HTMLElement>('.pi-fast-mode-label');
        let metaEl = bar.querySelector<HTMLElement>('.pi-fast-mode-meta');
        let switchBtn = bar.querySelector<HTMLButtonElement>(
            '.pi-fast-mode-switch',
        );
        if (!info || !titleEl || !metaEl || !switchBtn) {
            info = document.createElement('div');
            info.className = 'pi-fast-mode-info';
            titleEl = document.createElement('span');
            titleEl.className = 'pi-fast-mode-label';
            titleEl.textContent = 'Fast mode';
            metaEl = document.createElement('span');
            metaEl.className = 'pi-fast-mode-meta';
            info.append(titleEl, metaEl);

            switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'pi-fast-mode-switch';
            switchBtn.setAttribute('role', 'switch');
            const dot = document.createElement('span');
            dot.className = 'pi-fast-mode-switch-dot';
            dot.setAttribute('aria-hidden', 'true');
            const stateText = document.createElement('span');
            stateText.className = 'pi-fast-mode-switch-text';
            switchBtn.append(dot, stateText);
            switchBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                const current = this.getActiveTab();
                if (!current || current.coder !== 'pi') return;
                void this._togglePiBridgeFastMode(current);
            });
            bar.replaceChildren(info, switchBtn);
        }

        if (fast.active) {
            metaEl.textContent = '2× cost · priority tier';
        } else if (fast.enabled && !fast.applies) {
            metaEl.textContent = 'Saved · GPT models only';
        } else if (!fast.applies) {
            metaEl.textContent = 'GPT models only';
        } else {
            metaEl.textContent = 'Priority tier (2× cost)';
        }

        switchBtn.setAttribute('aria-checked', String(fast.enabled));
        switchBtn.setAttribute(
            'aria-label',
            `Fast mode${fast.enabled ? ' on' : ' off'}${!fast.applies ? ' (GPT models only)' : ''}`,
        );
        switchBtn.classList.toggle('is-on', fast.enabled);
        switchBtn.classList.toggle('is-active', fast.active);
        switchBtn.disabled = pending;
        const textEl = switchBtn.querySelector<HTMLElement>(
            '.pi-fast-mode-switch-text',
        );
        if (textEl) {
            textEl.textContent = pending ? '…' : fast.enabled ? 'On' : 'Off';
        }

        if (!existing) {
            const search = sticky.querySelector('.pi-rpc-model-search');
            if (search) sticky.insertBefore(bar, search);
            else sticky.appendChild(bar);
        }
    }

    async _togglePiBridgeFastMode(tab: TabInfo) {
        if (!this._piBridgeFastModeEligible(tab)) return;
        const paneId = tab.paneId;
        if (this._piBridgeFastModePending.has(paneId)) return;
        const bridge = tab.piBridge;
        const processId = bridge?.process_id;
        const generation = bridge?.generation;
        if (!processId || !generation) return;

        const nextOn = !this._piBridgeFastModeState(tab).enabled;
        const socket = tab.ws;
        this._piBridgeFastModePending.add(paneId);
        const refreshBar = () => {
            if (this.getActiveTab() !== tab) return;
            const sticky = document.querySelector<HTMLElement>(
                '#pi-rpc-model-dropup .pi-rpc-model-sticky',
            );
            if (sticky) this._syncPiFastModeBar(sticky, tab);
        };
        refreshBar();

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
            const response = await fetch('/api/pi-bridge/fast-mode', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pane: paneId,
                    on: nextOn,
                    process_id: processId,
                    generation,
                }),
                signal: controller.signal,
            });
            if (!response.ok) {
                throw new Error(`Fast mode unavailable (${response.status})`);
            }
            const body = jsonBody(await response.json());
            if (body.ok !== true) {
                throw new Error('Fast mode toggle was refused');
            }
            // psi publishes an updated StateSnapshot with the new service_tier
            // and service_tier_applies; keep tab.piBridge strictly server-owned
            // so equal-revision ordering checks never see a mutated view.
        } catch (error) {
            if (this.tabs?.get(paneId) === tab && tab.ws === socket) {
                const message = isAbortError(error)
                    ? new Error('Fast mode request timed out')
                    : error;
                this._piRpcError(message, 'Fast mode');
            }
        } finally {
            clearTimeout(timer);
            this._piBridgeFastModePending.delete(paneId);
            refreshBar();
        }
    }

    _renderPiRpcModelsDropup(preserve = false) {
        const dropup = document.getElementById('pi-rpc-model-dropup');
        const activeTab = this.getActiveTab();
        if (
            !dropup ||
            !activeTab ||
            (activeTab.coder !== 'pi-rpc' && activeTab.coder !== 'pi')
        )
            return;
        if (
            activeTab.coder === 'pi' &&
            !this._piBridgeModelsEligible(activeTab)
        ) {
            this._closePiRpcDropups(true);
            return;
        }
        const paneId = activeTab.paneId;
        const request = ++this._piRpcMenuRequest;
        const state = this._piModelStateFor(activeTab);
        const fastActive =
            activeTab.coder === 'pi' &&
            this._piBridgeFastModeState(activeTab).active;
        if (!preserve) {
            this._piRpcModelQuery = '';
            this._piRpcModels = null;
            this._piRpcModelExpandedGroup = null;
            this._piRpcModelAutoOpened = false;
            this._piBridgeModelsTruncated = false;
            this._piBridgeModelsUnavailable = false;
            const sticky = document.createElement('div');
            sticky.className = 'pi-rpc-model-sticky';
            const header = document.createElement('div');
            header.className = 'dropup-header';
            this._piModelPickerHeader(header, state.model, fastActive);
            const search = document.createElement('input');
            search.type = 'search';
            search.className = 'pi-rpc-model-search';
            search.setAttribute('aria-label', 'Filter Pi models');
            search.placeholder = 'Filter models…';
            search.addEventListener('input', (event) => {
                if (event.isComposing) return;
                if (
                    typeof event.inputType === 'string' &&
                    event.inputType.startsWith('insertComposition')
                )
                    return;
                this._piRpcModelQuery = search.value.toLowerCase();
                this._buildPiRpcModelList();
            });
            search.addEventListener('compositionend', () => {
                this._piRpcModelQuery = search.value.toLowerCase();
                this._buildPiRpcModelList();
            });
            search.addEventListener('keydown', (event) => {
                if (event.isComposing) return;
                if (event.key === 'Escape' && search.value !== '') {
                    search.value = '';
                    this._piRpcModelQuery = '';
                    this._buildPiRpcModelList();
                    event.stopPropagation();
                }
            });
            sticky.append(header, search);
            this._syncPiFastModeBar(sticky, activeTab);
            const listContainer = document.createElement('div');
            listContainer.className = 'pi-rpc-model-list-container';
            dropup.replaceChildren(sticky, listContainer);
        } else {
            const sticky = dropup.querySelector<HTMLElement>(
                '.pi-rpc-model-sticky',
            );
            const header = sticky?.querySelector<HTMLElement>('.dropup-header');
            if (header)
                this._piModelPickerHeader(header, state.model, fastActive);
            if (sticky) this._syncPiFastModeBar(sticky, activeTab);
        }
        const listContainer = dropup.querySelector<HTMLElement>(
            '.pi-rpc-model-list-container',
        );
        if (!listContainer) return;
        // Cache first: the menu never waits for the catalog. A cached list
        // renders immediately and the refresh replaces it in place.
        this._piRpcModelsNote = null;
        const cached = this._loadPiRpcModelCache(activeTab.coder, paneId);
        const loading = document.createElement('div');
        loading.className = 'dropup-row pi-rpc-dropup-message';
        if (cached) {
            this._piRpcModels = cached?.models ?? [];
            this._piBridgeModelsTruncated = cached?.truncated === true;
            this._buildPiRpcModelList();
        } else {
            loading.textContent = 'Loading Pi models…';
            listContainer.replaceChildren(loading);
        }

        let requestResult: any;
        try {
            // Opening during a pick would read a catalog from before that
            // pick and move the active row backwards, so the retained rows
            // stand until the pick settles and repaints the presets.
            requestResult = this._piRpcModelInflight?.has(paneId)
                ? null
                : activeTab.coder === 'pi'
                  ? this._piBridgeModelsFetch(paneId)
                  : rpcChatModels(paneId);
        } catch (error) {
            this._piRpcModelsNote = `Could not refresh: ${
                error instanceof Error ? error.message : String(error)
            }`;
            this._buildPiRpcModelList();
            return;
        }
        if (requestResult === null) return;
        Promise.resolve(requestResult)
            .then((result) => {
                if (
                    request !== this._piRpcMenuRequest ||
                    this.getActiveTab()?.paneId !== paneId ||
                    (activeTab.coder === 'pi' &&
                        !this._piBridgeModelsEligible(activeTab))
                )
                    return;
                if (activeTab.coder === 'pi') {
                    const bridge =
                        result && typeof result === 'object' ? result : {};
                    const unavailable = bridge.unavailable === true;
                    const rows = Array.isArray(bridge.models)
                        ? bridge.models
                        : [];
                    // `unavailable` means the registry read failed or the
                    // answer was too large: that is not proof the last good
                    // catalog is empty, so the retained rows stay. A
                    // successful empty answer is proof, and clears them.
                    if (unavailable && this._piRpcModels?.length) {
                        this._piBridgeModelsTruncated =
                            bridge.truncated === true;
                        this._piBridgeModelsUnavailable = true;
                        this._piRpcModelsNote = 'Pi model list unavailable';
                        this._buildPiRpcModelList();
                        return;
                    }
                    this._piBridgeModelsTruncated = bridge.truncated === true;
                    this._piBridgeModelsUnavailable = unavailable;
                    this._piRpcModels = rows;
                } else {
                    this._piRpcModels = Array.isArray(result) ? result : [];
                }
                this._piRpcModelsNote = null;
                this._savePiRpcModelCache(
                    activeTab.coder,
                    paneId,
                    this._piRpcModels ?? [],
                );
                this._buildPiRpcModelList();
            })
            .catch((error) => {
                if (
                    request !== this._piRpcMenuRequest ||
                    this.getActiveTab()?.paneId !== paneId ||
                    (activeTab.coder === 'pi' &&
                        !this._piBridgeModelsEligible(activeTab))
                )
                    return;
                // Keep whatever is rendered. A failed refresh is a note,
                // never a menu that empties itself.
                this._piRpcModelsNote = `Could not refresh: ${
                    error instanceof Error ? error.message : String(error)
                }`;
                this._buildPiRpcModelList();
                this._piRpcError(error, 'Pi models');
            });
    }

    // One setter per pane at a time. A pick made while one is in flight is
    // kept per pane as the newest and runs after it, so the last click is the
    // one that lands last instead of two requests racing each other. Picks in
    // one pane never block or displace another pane's.
    _setPiRpcModel(
        paneId: string,
        coder: string,
        provider: string,
        modelId: string,
    ) {
        if (!this._piRpcModelInflight) this._piRpcModelInflight = new Map();
        if (!this._piRpcModelNextByPane) this._piRpcModelNextByPane = new Map();
        if (this._piRpcModelInflight.has(paneId)) {
            this._piRpcModelNextByPane.set(paneId, {
                paneId,
                coder,
                provider,
                modelId,
            });
            return;
        }
        const tab = this.tabs?.get(paneId);
        const operation = { paneId, provider, modelId };
        this._piRpcModelInflight.set(paneId, operation);
        this._piRpcModelPending = operation;
        let setterResult: any;
        try {
            setterResult =
                coder === 'pi'
                    ? this._piBridgeModelSwitch(
                          paneId,
                          provider,
                          modelId,
                          () =>
                              this._piRpcModelInflight?.get(paneId) ===
                                  operation && this.tabs?.get(paneId) === tab,
                      )
                    : rpcChatSetModel(paneId, provider, modelId);
        } catch (error) {
            setterResult = Promise.reject(error);
        }
        const settle = (error: unknown) => {
            // A disconnect or a newer owner cleared this pane's slot: this
            // reply is stale, so it reports nothing and starts nobody.
            if (this._piRpcModelInflight?.get(paneId) !== operation) return;
            this._piRpcModelInflight.delete(paneId);
            if (this._piRpcModelPending === operation)
                this._piRpcModelPending = null;
            if (error) {
                this._piRpcError(error, 'Pi model');
            } else {
                if (this.getActiveTab()?.paneId === paneId)
                    this.renderPresets(coder);
            }
            this._flushPiRpcModelNext(paneId);
        };
        Promise.resolve(setterResult).then(
            () => settle(null),
            (error) => settle(error),
        );
    }

    // A pick that never left the browser is still the user's latest choice, so
    // it waits here until its pane can accept it again instead of being
    // deleted with the failed request.
    _flushPiRpcModelNext(paneId: string) {
        if (this._piRpcModelInflight?.has(paneId)) return;
        const next = this._piRpcModelNextByPane?.get(paneId);
        if (!next) return;
        const tab = this.tabs?.get(paneId);
        if (!tab) {
            this._piRpcModelNextByPane.delete(paneId);
            return;
        }
        if (tab.coder === 'pi') {
            if (!this._piBridgeModelsEligible(tab)) return;
        } else if (tab.coder !== 'pi-rpc') {
            this._piRpcModelNextByPane.delete(paneId);
            return;
        }
        this._piRpcModelNextByPane.delete(paneId);
        this._setPiRpcModel(
            next.paneId,
            next.coder,
            next.provider,
            next.modelId,
        );
    }

    // The outcome of a written request is unknown once its pane loses the
    // bridge: drop the slot so a late reply cannot speak for a dead pane. The
    // never-sent queue is untouched and flushes when the pane returns.
    _dropPiRpcModelInflight(paneId: string) {
        this._piRpcModelInflight?.delete(paneId);
        if (this._piRpcModelPending?.paneId === paneId)
            this._piRpcModelPending = null;
    }

    // Full teardown: the pane is gone, so its queued pick has no future owner.
    _clearPiRpcModelPending(paneId: string) {
        this._dropPiRpcModelInflight(paneId);
        this._piRpcModelNextByPane?.delete(paneId);
    }

    _piRpcModelCacheKey(coder: string, paneId: string) {
        // Catalogs are session-scoped (a scoped model list belongs to one
        // pane), so the key carries the pane or another pane's rows would
        // render as this one's.
        return `phi.piRpc.models.${coder}:${paneId ?? ''}`;
    }

    // Only plain rows leave here: a corrupt cached entry must not reach the
    // DOM as an object that throws on string conversion.
    _cleanPiRpcModelRows(models: unknown): PiModelEntry[] {
        if (!Array.isArray(models)) return [];
        const rows = [];
        for (const model of models) {
            if (!model || typeof model.provider !== 'string' || !model.provider)
                continue;
            if (typeof model.id !== 'string' || !model.id) continue;
            const row: PiModelEntry = {
                provider: model.provider,
                id: model.id,
            };
            if (typeof model.name === 'string' && model.name)
                row.name = model.name;
            rows.push(row);
        }
        return rows;
    }

    // The last good catalog lives in memory first: localStorage can refuse a
    // write (quota, private mode) and the menu must still open from it. A
    // stored empty list is a real answer and is kept as one.
    _loadPiRpcModelCache(
        coder: string,
        paneId: string,
    ): { models: PiModelEntry[]; truncated: boolean } | null {
        const key = this._piRpcModelCacheKey(coder, paneId);
        const memory = this._piRpcModelMemory?.get(key);
        if (memory) return memory;
        try {
            const raw = window.localStorage?.getItem(key);
            if (typeof raw !== 'string' || !raw) return null;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed?.models)) return null;
            const entry = {
                models: this._cleanPiRpcModelRows(parsed.models),
                truncated: parsed.truncated === true,
            };
            if (!this._piRpcModelMemory) this._piRpcModelMemory = new Map();
            this._piRpcModelMemory.set(key, entry);
            return entry;
        } catch (_error) {
            return null;
        }
    }

    // Catalogs are session-scoped, so a deleted pane's entry has no future
    // owner and is not kept alive by the memory copy or by storage.
    _forgetPiRpcModelCache(coder: string, paneId: string) {
        const key = this._piRpcModelCacheKey(coder, paneId);
        this._piRpcModelMemory?.delete(key);
        try {
            window.localStorage?.removeItem(key);
        } catch (_error) {
            /* storage unavailable */
        }
    }

    // A pane id changes when its session is replaced, so persisted catalogs
    // would otherwise accumulate until they use up the quota every other
    // write needs. The oldest are dropped first.
    _prunePiRpcModelCaches(keep = 20) {
        try {
            const storage = window.localStorage;
            if (!storage) return;
            const entries = [];
            for (let index = 0; index < storage.length; index++) {
                const key = storage.key(index);
                if (
                    typeof key !== 'string' ||
                    !key.startsWith('phi.piRpc.models.')
                )
                    continue;
                let at = 0;
                try {
                    at =
                        Number(JSON.parse(storage.getItem(key) ?? '')?.at) || 0;
                } catch (_error) {
                    at = 0;
                }
                entries.push({ key, at });
            }
            if (entries.length <= keep) return;
            entries.sort((left, right) => left.at - right.at);
            for (const entry of entries.slice(0, entries.length - keep)) {
                storage.removeItem(entry.key);
            }
        } catch (_error) {
            // Storage that throws on access (restricted browsing, quota
            // probing) must not turn a successful refresh into an error: the
            // memory copy already serves this session.
        }
    }

    _savePiRpcModelCache(
        coder: string,
        paneId: string,
        models: PiModelEntry[],
    ) {
        const entry = {
            models: this._cleanPiRpcModelRows(models),
            truncated: this._piBridgeModelsTruncated === true,
        };
        const key = this._piRpcModelCacheKey(coder, paneId);
        if (!this._piRpcModelMemory) this._piRpcModelMemory = new Map();
        this._piRpcModelMemory.set(key, entry);
        try {
            window.localStorage?.setItem(
                key,
                JSON.stringify({
                    at: Date.now(),
                    truncated: entry.truncated,
                    models: entry.models,
                }),
            );
        } catch (_error) {
            // localStorage may be unavailable; the memory copy still serves
            // this session.
        }
        this._prunePiRpcModelCaches();
    }

    _buildPiRpcModelList() {
        const dropup = document.getElementById('pi-rpc-model-dropup');
        const activeTab = this.getActiveTab();
        if (
            !dropup ||
            !activeTab ||
            (activeTab.coder !== 'pi-rpc' && activeTab.coder !== 'pi') ||
            (activeTab.coder === 'pi' &&
                !this._piBridgeModelsEligible(activeTab))
        )
            return;
        const listContainer = dropup.querySelector<HTMLElement>(
            '.pi-rpc-model-list-container',
        );
        if (!listContainer) return;
        if (!Array.isArray(this._piRpcModels)) {
            // No list yet: a failed load still says so instead of leaving the
            // loading row up forever.
            if (!this._piRpcModelsNote) return;
            const note = document.createElement('div');
            note.className = 'dropup-row pi-rpc-dropup-message';
            note.textContent = this._piRpcModelsNote;
            listContainer.replaceChildren(note);
            return;
        }
        const state = this._piModelStateFor(activeTab);
        const paneId = activeTab.paneId;
        const query = this._piRpcModelQuery;
        const models = this._cleanPiRpcModelRows(this._piRpcModels);
        if (models.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'dropup-row pi-rpc-dropup-message';
            empty.textContent =
                activeTab.coder === 'pi' && this._piBridgeModelsUnavailable
                    ? 'Pi model list unavailable'
                    : 'No Pi models available';
            listContainer.replaceChildren(empty);
            return;
        }
        this._loadPiRpcFavoritesIfNeeded();
        const favoriteKey = (model: PiModelEntry) =>
            `${model.provider}/${model.id}`;
        const favorites = this._piRpcFavorites || new Set();
        const favoriteRows = models.filter((m) =>
            favorites.has(favoriteKey(m)),
        );
        const restRows = models.filter((m) => !favorites.has(favoriteKey(m)));
        const matches = (model: PiModelEntry) => {
            const haystack = (
                model.provider +
                ' ' +
                model.id +
                ' ' +
                (model.name || '')
            ).toLowerCase();
            return query === '' || haystack.includes(query);
        };
        let activeModel = null;
        for (const model of models) {
            // Bridge snapshots name provider/id; RPC controls name id.
            if (
                activeTab.coder === 'pi'
                    ? `${model.provider}/${model.id}` === state.model
                    : model.id === state.model
            ) {
                activeModel = model;
                break;
            }
        }
        if (!activeModel && activeTab.coder === 'pi-rpc') {
            for (const model of models) {
                if (model.name === state.model) {
                    activeModel = model;
                    break;
                }
            }
        }
        const renderRow = (model: PiModelEntry) => {
            const row = document.createElement('li');
            row.className = 'dropup-row pi-rpc-model-row';
            if (model === activeModel) row.classList.add('is-active');
            const isFavorite = favorites.has(favoriteKey(model));
            const star = document.createElement('button');
            star.type = 'button';
            star.className = `pi-rpc-model-star${
                isFavorite ? ' is-favorite' : ''
            }`;
            star.textContent = isFavorite ? '★' : '☆';
            star.setAttribute(
                'aria-label',
                isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
            );
            star.setAttribute('aria-pressed', String(isFavorite));
            star.title = isFavorite
                ? 'Remove from Favorites'
                : 'Add to Favorites';
            star.addEventListener('click', (event) => {
                event.stopPropagation();
                this._togglePiRpcFavorite(model);
            });
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'dropup-model-btn';
            const name = document.createElement('span');
            name.className = 'pi-model-name-full';
            name.textContent = model.name || model.id || '';
            const compactName = document.createElement('span');
            compactName.className = 'pi-model-name-compact';
            compactName.textContent =
                (model.name || model.id || '').split('/').pop() || '';
            button.append(name, compactName);
            button.title = `${model.provider}/${model.id}`;
            // A pick is local feedback: the row stays enabled while its
            // request is in flight, and the newest pick wins.
            button.disabled = false;
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                if (
                    activeTab.coder === 'pi' &&
                    (this.getActiveTab() !== activeTab ||
                        !this._piBridgeModelsEligible(activeTab) ||
                        !dropup.contains(button))
                )
                    return;
                // The pick is local feedback: close the menu now and let the
                // state event (or the error toast) reconcile it. A slow link
                // must not freeze the menu for the length of a round trip.
                this._closePiRpcDropups(true);
                this._setPiRpcModel(
                    paneId,
                    activeTab.coder,
                    model.provider ?? '',
                    model.id ?? '',
                );
            });
            const meta = document.createElement('span');
            meta.className = 'pi-rpc-dropup-meta';
            meta.textContent = `${model.provider}/${model.id}`;
            // Keep the identity inside the selection button: the entire row
            // except the independent favorite control is a single tap target.
            button.append(meta);
            row.append(star, button);
            return row;
        };
        const renderGroup = (
            group: {
                id: string;
                label?: string;
                models?: PiModelEntry[];
                rows: PiModelEntry[];
                alwaysExpanded?: boolean;
            },
            firstMatchGroup: string,
        ) => {
            const groupMatches = group.rows.filter(matches);
            const groupEl = document.createElement('div');
            groupEl.className = 'pi-rpc-model-group';
            if (groupMatches.length === 0) {
                groupEl.classList.add('is-empty');
            }
            const listId = `pi-rpc-model-list-${group.id}`;
            const expanded =
                group.alwaysExpanded ||
                (query !== '' && group.id === firstMatchGroup) ||
                (!group.alwaysExpanded &&
                    this._piRpcModelExpandedGroup === group.id);
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'pi-rpc-model-group-toggle';
            toggle.setAttribute('aria-controls', listId);
            toggle.setAttribute('aria-expanded', String(expanded));
            if (group.alwaysExpanded) {
                toggle.disabled = true;
                toggle.setAttribute('aria-disabled', 'true');
            } else {
                toggle.disabled = false;
                toggle.addEventListener('click', (event) => {
                    event.stopPropagation();
                    this._piRpcModelExpandedGroup =
                        this._piRpcModelExpandedGroup === group.id
                            ? null
                            : group.id;
                    this._buildPiRpcModelList();
                });
            }
            const label = document.createElement('span');
            label.className = 'pi-rpc-model-group-label';
            label.textContent = `${group.label} (${group.rows.length})`;
            toggle.appendChild(label);
            const list = document.createElement('ul');
            list.id = listId;
            list.className = 'pi-rpc-model-list';
            if (!expanded) list.classList.add('is-collapsed');
            for (const model of groupMatches) {
                list.appendChild(renderRow(model));
            }
            groupEl.append(toggle, list);
            return { node: groupEl, matchCount: groupMatches.length };
        };
        const sections = [];
        if (favoriteRows.length > 0) {
            sections.push({
                id: 'favorites',
                label: 'Favorites',
                rows: favoriteRows,
                alwaysExpanded: true,
            });
        }
        // Group the remaining models by provider in first-seen order, so
        // the first screen shows provider sections instead of a flat list.
        const providerSource = favoriteRows.length > 0 ? restRows : models;
        const groupByProvider = new Map();
        for (const model of providerSource) {
            let rows = groupByProvider.get(model.provider);
            if (!rows) {
                rows = [];
                groupByProvider.set(model.provider, rows);
            }
            rows.push(model);
        }
        for (const [provider, rows] of groupByProvider) {
            sections.push({
                id: `provider:${provider.replace(/\s+/g, '-')}`,
                label: provider,
                rows,
                alwaysExpanded: false,
            });
        }
        // Auto-open the active model's provider group the first time the
        // picker renders with no favorites (first provider otherwise), so
        // the user does not have to click to see anything.
        if (
            favoriteRows.length === 0 &&
            !this._piRpcModelAutoOpened &&
            sections.length > 0
        ) {
            this._piRpcModelAutoOpened = true;
            let openId = sections[0].id;
            if (activeModel) {
                const hit = sections.find(
                    (section) => section.label === activeModel.provider,
                );
                if (hit) openId = hit.id;
            }
            this._piRpcModelExpandedGroup = openId;
        }
        // Auto-expand the first section with a hit while the user is
        // searching. The user's manual expansion choice is overridden;
        // manual state returns when the query clears because
        // _piRpcModelExpandedGroup is never mutated here.
        const firstMatchGroup =
            query !== ''
                ? (sections.find((g) => g.rows.some(matches))?.id ?? null)
                : null;
        const nodes = [];
        let totalMatches = 0;
        const notes = [];
        for (const section of sections) {
            const { node, matchCount } = renderGroup(
                section,
                firstMatchGroup ?? '',
            );
            totalMatches += matchCount;
            nodes.push(node);
        }
        if (query !== '' && totalMatches === 0) {
            const noMatch = document.createElement('div');
            noMatch.className = 'dropup-row pi-rpc-model-no-match';
            noMatch.textContent = 'No matches';
            listContainer.replaceChildren(...nodes, noMatch);
            return;
        }
        if (activeTab.coder === 'pi' && this._piBridgeModelsTruncated)
            notes.push('Partial model list');
        if (this._piRpcModelsNote) notes.push(this._piRpcModelsNote);
        for (const text of notes) {
            const note = document.createElement('div');
            note.className = 'dropup-row pi-rpc-dropup-message';
            note.textContent = text;
            nodes.push(note);
        }
        listContainer.replaceChildren(...nodes);
    }

    _loadPiRpcFavoritesIfNeeded() {
        if (this._piRpcFavoritesLoaded) return;
        this._piRpcFavoritesLoaded = true;
        let parsed = null;
        try {
            const raw = window.localStorage?.getItem('phi.piRpc.favorites');
            if (typeof raw === 'string' && raw) {
                const v = JSON.parse(raw);
                if (Array.isArray(v))
                    parsed = v.filter((s) => typeof s === 'string');
            }
        } catch (_error) {
            // ignore — fall through to seed from config
        }
        if (parsed && parsed.length > 0) {
            this._piRpcFavorites = new Set(parsed);
            return;
        }
        // One-time seed from model_presets.pi (legacy config). After this,
        // localStorage is the source of truth.
        const configured = this.app?.modelPresets?.pi;
        if (Array.isArray(configured) && configured.length > 0) {
            const seeded = configured
                .map((s) => String(s).trim())
                .filter(Boolean);
            this._piRpcFavorites = new Set(seeded);
            try {
                window.localStorage?.setItem(
                    'phi.piRpc.favorites',
                    JSON.stringify(seeded),
                );
            } catch (_error) {
                // localStorage may be unavailable; in-memory copy is enough
                // for this session.
            }
            return;
        }
        this._piRpcFavorites = new Set();
    }

    _togglePiRpcFavorite(model: PiModelEntry) {
        this._loadPiRpcFavoritesIfNeeded();
        const key = `${model.provider}/${model.id}`;
        if (this._piRpcFavorites.has(key)) {
            this._piRpcFavorites.delete(key);
        } else {
            this._piRpcFavorites.add(key);
        }
        try {
            window.localStorage?.setItem(
                'phi.piRpc.favorites',
                JSON.stringify([...this._piRpcFavorites]),
            );
        } catch (_error) {
            // localStorage may be unavailable; UI still updates this session.
        }
        this._buildPiRpcModelList();
    }

    // Bridge catalog fetch for Pi PTY tabs. Rows arrive mapped to
    // {provider, id} so rendering, favorites, and search stay shared
    // with Pi RPC. Flags ride along so the caller assigns them inside
    // the staleness fence; they drive the empty copy and the footer.
    async _piBridgeModelsFetch(paneId: string) {
        try {
            const body = await modelRequestJson<{
                models?: unknown[];
                truncated?: unknown;
                unavailable?: unknown;
            }>(`/api/pi-bridge/models?pane=${encodeURIComponent(paneId)}`);
            return {
                models: Array.isArray(body?.models) ? body.models : [],
                truncated: body?.truncated === true,
                unavailable: body?.unavailable === true,
            };
        } catch (error) {
            if (isAbortError(error))
                throw new Error('Pi models unavailable (request timed out)');
            throw error;
        }
    }

    // Bridge model switch for Pi PTY tabs. A refused switch surfaces
    // its reason; a failed round trip is explicitly unknown, never a
    // guessed failure, since the switch may still have landed.
    async _piBridgeModelSwitch(
        paneId: string,
        provider: string,
        modelId: string,
        canSend: () => boolean,
    ) {
        let body: any;
        let dispatched = false;
        try {
            body = await modelRequestJson(
                '/api/pi-bridge/model',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        pane: paneId,
                        provider,
                        model: modelId,
                    }),
                },
                {
                    canSend,
                    // A pick made offline is held, never silently dropped.
                    // The menu is already closed: say so once.
                    onQueued: () =>
                        this.app?.showToast?.(
                            'Offline — model change queued; waiting for connection…',
                            { type: 'info', title: 'Pi model' },
                        ),
                    onDispatch: () => {
                        dispatched = true;
                    },
                },
            );
        } catch {
            throw new Error(
                dispatched
                    ? 'unknown — reopen the picker'
                    : 'Model change not sent — check your connection and try again',
            );
        }
        if (body?.ok === true) return;
        if (body?.reason === 'no-auth')
            throw new Error(
                'Switch refused: provider has no credentials (no-auth)',
            );
        if (body?.reason === 'unknown-model')
            throw new Error(
                'Switch refused: model is not selectable (unknown-model)',
            );
        // ok=false with an empty reason means the attempt errored
        // and its outcome is unknown, like a failed round trip;
        // anything else is an unexpected refusal shape.
        if (!body || body.reason === '')
            throw new Error('unknown — reopen the picker');
        throw new Error('Switch failed');
    }

    // Bridge skill list for Pi PTY tabs. The list is fetched when the
    // picker opens, like the model catalog: no per-pane cache, so a
    // session that gained or lost a skill shows the current set.
    async _piBridgeSkillsFetch(paneId: string) {
        const controller = new AbortController();
        // Bound the browser too: an HTTP request can stall before reaching Phi.
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(
                `/api/pi-bridge/skills?pane=${encodeURIComponent(paneId)}`,
                { signal: controller.signal },
            );
            if (!res.ok)
                throw new Error(`Pi skills unavailable (${res.status})`);
            const body = await res.json();
            return {
                skills: Array.isArray(body.skills) ? body.skills : [],
                truncated: body.truncated === true,
                unavailable: body.unavailable === true,
                // The origin of the answer: the peer that served the
                // list. A click must carry it, so the skill can never
                // reach a runtime that replaced this one.
                processId:
                    typeof body.process_id === 'string' ? body.process_id : '',
                generation:
                    typeof body.generation === 'string' ? body.generation : '',
            };
        } catch (error) {
            if (isAbortError(error))
                throw new Error('Pi skills unavailable (request timed out)');
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    // Bridge skill invocation for Pi PTY tabs. The ack means the
    // request was dispatched to Pi, never that the agent accepted or
    // completed it. A failed round trip is explicitly unknown and is
    // never retried automatically: the skill may still have landed.
    // The origin of the list that produced the row travels with the
    // request, so the bridge can refuse a stale runtime.
    async _piBridgeSkillInvoke(
        paneId: string,
        name: string,
        origin: PiBridgeOrigin | null,
    ) {
        const controller = new AbortController();
        // Bound the browser too: an HTTP request can stall before reaching Phi.
        const timer = setTimeout(() => controller.abort(), 10000);
        let body: any;
        try {
            const res = await fetch('/api/pi-bridge/skill', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pane: paneId,
                    name,
                    process_id: origin?.processId ?? null,
                    generation: origin?.generation ?? null,
                }),
                signal: controller.signal,
            });
            if (!res.ok) throw new Error('unknown');
            body = await res.json();
        } catch {
            throw new Error('Skill send outcome unknown — open Pi to check');
        } finally {
            clearTimeout(timer);
        }
        if (!body || typeof body !== 'object' || typeof body.ok !== 'boolean')
            // An ack without a verdict does not say whether the skill
            // landed, so the outcome is unknown.
            throw new Error('Skill send outcome unknown — open Pi to check');
        if (body.ok === true) return;
        const reason = typeof body.reason === 'string' ? body.reason : '';
        if (reason === 'unknown-skill')
            throw new Error('Skill refused: unknown skill (unknown-skill)');
        if (reason === 'unavailable')
            throw new Error('Skill refused: Pi is unavailable (unavailable)');
        if (reason === '')
            throw new Error('Skill send outcome unknown — open Pi to check');
        throw new Error('Skill send failed');
    }

    // Pi RPC skills: the control state already carries the skill command
    // names the session published, so the picker renders locally and a pick
    // sends the /name command through the ordinary prompt path (Pi executes
    // commands on session.prompt, the same way the TUI does).
    _renderPiRpcLocalSkills(
        dropup: HTMLElement,
        activeTab: TabInfo,
        preserve: boolean,
    ) {
        const state = this._piRpcControlsFor(activeTab);
        const skills = state.skills;
        if (skills.length === 0) {
            this._closePiRpcDropups(true);
            return;
        }
        if (!preserve) {
            this._piRpcSkillQuery = '';
            const sticky = document.createElement('div');
            sticky.className = 'pi-rpc-model-sticky';
            const header = document.createElement('div');
            header.className = 'dropup-header';
            header.textContent = 'Skills';
            const search = document.createElement('input');
            search.type = 'search';
            search.className = 'pi-rpc-model-search';
            search.setAttribute('aria-label', 'Filter Pi skills');
            search.placeholder = 'Filter skills…';
            search.addEventListener('input', (event) => {
                if (event.isComposing) return;
                if (
                    typeof event.inputType === 'string' &&
                    event.inputType.startsWith('insertComposition')
                )
                    return;
                this._piRpcSkillQuery = search.value.toLowerCase();
                this._buildPiRpcSkillsRows(dropup, activeTab, skills);
            });
            search.addEventListener('compositionend', () => {
                this._piRpcSkillQuery = search.value.toLowerCase();
                this._buildPiRpcSkillsRows(dropup, activeTab, skills);
            });
            sticky.append(header, search);
            const listContainer = document.createElement('div');
            listContainer.className = 'pi-rpc-model-list-container';
            dropup.replaceChildren(sticky, listContainer);
        }
        this._buildPiRpcSkillsRows(dropup, activeTab, skills);
    }

    _buildPiRpcSkillsRows(
        dropup: HTMLElement,
        activeTab: TabInfo,
        skills: string[],
    ) {
        const listContainer = dropup.querySelector(
            '.pi-rpc-model-list-container',
        );
        if (!listContainer) return;
        const query = this._piRpcSkillQuery || '';
        const visible = query
            ? skills.filter((name: string) =>
                  name.toLowerCase().includes(query),
              )
            : skills;
        listContainer.replaceChildren();
        if (visible.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'pi-rpc-model-empty';
            empty.textContent = 'No matching skills';
            listContainer.appendChild(empty);
            return;
        }
        for (const name of visible) {
            const row = document.createElement('div');
            row.className = 'dropup-row';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'dropup-model-btn';
            btn.textContent = name;
            btn.title = `Run /${name} in this Pi session`;
            btn.addEventListener('click', () => {
                this._closePiRpcDropups(true);
                if (this.getActiveTab()?.paneId !== activeTab.paneId) return;
                const sent = rpcChatSend(activeTab.paneId, `/${name}`);
                if (!sent)
                    this.app?.showToast?.('pi chat: not ready', {
                        type: 'error',
                    });
            });
            row.appendChild(btn);
            listContainer.appendChild(row);
        }
    }

    _renderPiRpcSkillsDropup(preserve = false) {
        const dropup = document.getElementById('pi-rpc-skills-dropup');
        const activeTab = this.getActiveTab();
        if (!dropup || !activeTab) return;
        if (activeTab.coder === 'pi-rpc') {
            this._renderPiRpcLocalSkills(dropup, activeTab, preserve);
            return;
        }
        if (activeTab.coder !== 'pi') return;
        if (!this._piBridgeSkillsEligible(activeTab)) {
            this._closePiRpcDropups(true);
            return;
        }
        const paneId = activeTab.paneId;
        // The list belongs to the runtime that answers it: a replaced
        // peer invalidates the whole picker session.
        const context = this._piBridgeSkillsContextFor(activeTab);
        // The last good answer stays on screen while the picker
        // refreshes: a slow or failed refresh never empties the list.
        const reused = this._piBridgeSkillsReusable(context);
        this._piBridgeSkillsContext = context;
        const request = ++this._piBridgeSkillsRequest;
        if (!preserve) {
            this._piBridgeSkillQuery = '';
            if (!reused) {
                this._piBridgeSkills = null;
                this._piBridgeSkillsTruncated = false;
                this._piBridgeSkillsUnavailable = false;
                // The stale flag belongs to the retained catalog. A
                // catalog that was never loaded has no last known
                // answer, so it is never stale.
                this._piBridgeSkillsStale = false;
            }
            const sticky = document.createElement('div');
            sticky.className = 'pi-rpc-model-sticky';
            const header = document.createElement('div');
            header.className = 'dropup-header';
            header.textContent = 'Skills';
            const search = document.createElement('input');
            search.type = 'search';
            search.className = 'pi-rpc-model-search';
            search.setAttribute('aria-label', 'Filter Pi skills');
            search.placeholder = 'Filter skills…';
            search.addEventListener('input', (event) => {
                if (event.isComposing) return;
                if (
                    typeof event.inputType === 'string' &&
                    event.inputType.startsWith('insertComposition')
                )
                    return;
                this._piBridgeSkillQuery = search.value.toLowerCase();
                this._buildPiRpcSkillsList();
            });
            search.addEventListener('compositionend', () => {
                this._piBridgeSkillQuery = search.value.toLowerCase();
                this._buildPiRpcSkillsList();
            });
            search.addEventListener('keydown', (event) => {
                if (event.isComposing) return;
                if (event.key === 'Escape' && search.value !== '') {
                    search.value = '';
                    this._piBridgeSkillQuery = '';
                    this._buildPiRpcSkillsList();
                    event.stopPropagation();
                }
            });
            sticky.append(header, search);
            const listContainer = document.createElement('div');
            listContainer.className = 'pi-rpc-model-list-container';
            dropup.replaceChildren(sticky, listContainer);
        }
        const listContainer = dropup.querySelector<HTMLElement>(
            '.pi-rpc-model-list-container',
        );
        if (!listContainer) return;
        const loading = document.createElement('div');
        loading.className = 'dropup-row pi-rpc-dropup-message';
        loading.textContent = 'Loading Pi skills…';
        if (reused) {
            // The retained rows are shown at once; the refresh below
            // replaces them in place.
            this._buildPiRpcSkillsList();
        } else {
            listContainer.replaceChildren(loading);
        }

        let requestResult: any;
        try {
            requestResult = this._piBridgeSkillsFetch(paneId);
        } catch (error) {
            this._piRpcError(error, 'Pi skills');
            loading.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
            return;
        }
        Promise.resolve(requestResult)
            .then((result) => {
                if (
                    request !== this._piBridgeSkillsRequest ||
                    this.getActiveTab()?.paneId !== paneId
                )
                    return;
                const bridge =
                    result && typeof result === 'object' ? result : {};
                // The origin belongs to the runtime that answered.
                if (!context) return;
                context.origin = {
                    processId: bridge.processId || '',
                    generation: bridge.generation || '',
                };
                // The answer is checked against the browser's view: a
                // list from a runtime the browser already left is stale.
                if (!this._piBridgeSkillsContextValid(context)) {
                    this._showPiRpcSkillsMessage(
                        listContainer,
                        'Pi skill list unavailable',
                    );
                    return;
                }
                this._piBridgeSkillsTruncated = bridge.truncated === true;
                this._piBridgeSkillsUnavailable = bridge.unavailable === true;
                // A fresh answer replaces the retained one: the rows are
                // current again.
                this._piBridgeSkillsStale = false;
                this._piBridgeSkills = Array.isArray(bridge.skills)
                    ? bridge.skills
                    : [];
                this._buildPiRpcSkillsList();
            })
            .catch((error) => {
                if (
                    request !== this._piBridgeSkillsRequest ||
                    this.getActiveTab()?.paneId !== paneId ||
                    !this._piBridgeSkillsContextBound(context)
                )
                    return;
                if (!this._piBridgeSkillsContextValid(context)) {
                    // The runtime moved on: the failure belongs to a
                    // runtime the user already left.
                    this._showPiRpcSkillsMessage(
                        listContainer,
                        'Pi skill list unavailable',
                    );
                    return;
                }
                if (reused) {
                    // The list stays: a failed refresh never empties
                    // it. The note says the list may be out of date.
                    // The rows are not rebuilt, so a row that holds the
                    // keyboard focus keeps it. The note is state, so a
                    // later filter rebuild keeps it too.
                    const wasStale = this._piBridgeSkillsStale;
                    this._piBridgeSkillsStale = true;
                    if (!wasStale) {
                        this._showPiRpcSkillsNote(
                            listContainer,
                            'Refresh failed — showing the last known skills',
                        );
                    }
                    return;
                }
                loading.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
                this._piRpcError(error, 'Pi skills');
            });
    }

    // _showPiRpcSkillsNote keeps the rendered list and adds one short
    // status line. A failed refresh must not empty the list.
    _showPiRpcSkillsNote(listContainer: HTMLElement, text: string) {
        if (!listContainer) return;
        const note = document.createElement('div');
        note.className = 'dropup-row pi-rpc-dropup-message';
        note.textContent = text;
        listContainer.append(note);
    }

    // _piBridgeSkillsReusable reports whether the retained answer can
    // be shown again for this runtime, and hands its origin to the new
    // context. The last good answer stays on screen while the picker
    // refreshes, so a slow or failed refresh never empties the list.
    // A replaced peer, a swapped socket, or a moved generation drops
    // it.
    _piBridgeSkillsReusable(context: PiBridgeSkillsContext | null) {
        const retained = this._piBridgeSkillsContext;
        if (
            !retained ||
            retained.paneId !== context?.paneId ||
            !Array.isArray(this._piBridgeSkills) ||
            !this._piBridgeSkillsContextValid(retained)
        )
            return false;
        if (!context) return false;
        context.origin = retained.origin;
        return true;
    }

    // _showPiRpcSkillsMessage replaces the picker list with one message
    // row. A stale answer or a failure for a runtime the user already
    // left must not leave the picker on "Loading".
    _showPiRpcSkillsMessage(listContainer: HTMLElement, text: string) {
        if (!listContainer) return;
        const message = document.createElement('div');
        message.className = 'dropup-row pi-rpc-dropup-message';
        message.textContent = text;
        listContainer.replaceChildren(message);
    }

    _buildPiRpcSkillsList() {
        const dropup = document.getElementById('pi-rpc-skills-dropup');
        const activeTab = this.getActiveTab();
        if (!dropup || !activeTab || activeTab.coder !== 'pi') return;
        if (!this._piBridgeSkillsEligible(activeTab)) return;
        const listContainer = dropup.querySelector<HTMLElement>(
            '.pi-rpc-model-list-container',
        );
        if (!listContainer) return;
        const paneId = activeTab.paneId;
        const query = this._piBridgeSkillQuery;
        // The rows belong to the runtime that produced the list.
        const context = this._piBridgeSkillsContext;
        if (!this._piBridgeSkillsContextValid(context)) return;
        // Only a dispatch that belongs to the runtime which produced
        // this list may lock the rows: an older runtime's request must
        // not disable the current picker.
        const pendingOp = this._piBridgeSkillPending?.get(paneId);
        const pending =
            !!pendingOp &&
            this._piBridgeSkillsOriginMatches(pendingOp, context);
        const skills = (this._piBridgeSkills || []).filter(
            (skill) =>
                skill && typeof skill.name === 'string' && skill.name !== '',
        );
        // Without the answering origin a row cannot be dispatched
        // safely, so the list is unusable rather than dead.
        const origin = context?.origin;
        const usable =
            !!origin && origin.processId !== '' && origin.generation !== '';
        if (skills.length === 0 || !usable) {
            const empty = document.createElement('div');
            empty.className = 'dropup-row pi-rpc-dropup-message';
            empty.textContent =
                this._piBridgeSkillsUnavailable || !usable
                    ? 'Pi skill list unavailable'
                    : 'No Pi skills available';
            listContainer.replaceChildren(empty);
            // An empty retained list is stale too: the warning belongs
            // to the state, so it is shown here as well.
            if (this._piBridgeSkillsStale) {
                this._showPiRpcSkillsNote(
                    listContainer,
                    'Refresh failed — showing the last known skills',
                );
            }
            return;
        }
        const matches = (skill: PiSkillRow) => {
            const haystack =
                (skill.name ?? '') +
                ' ' +
                (skill.description ?? '').toLowerCase();
            return query === '' || haystack.toLowerCase().includes(query);
        };
        const rows = skills.filter(matches).map((skill) => {
            const row = document.createElement('div');
            row.className = 'dropup-row pi-rpc-model-row';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'dropup-model-btn';
            button.textContent = skill.name ?? '';
            button.title = skill.description || skill.name || '';
            button.disabled = pending;
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                // Re-check at the point of use: the peer, the socket, the
                // runtime, or the capability can be gone while the row
                // is on screen.
                if (
                    this.getActiveTab() !== activeTab ||
                    !this._piBridgeSkillsContextValid(context) ||
                    !dropup.contains(button)
                )
                    return;
                const operation = {
                    paneId,
                    name: skill.name,
                    tab: activeTab,
                    socket: activeTab.ws,
                    // The answering runtime owns this dispatch, not the
                    // browser's view of the generation: the view can
                    // lag behind the runtime that served the list.
                    origin: { ...origin },
                };
                this._piBridgeSkillPending.set(paneId, operation);
                this._setPiRpcDropupButtonsDisabled(dropup, true);
                let invokeResult: any;
                try {
                    invokeResult = this._piBridgeSkillInvoke(
                        paneId,
                        skill.name ?? '',
                        origin,
                    );
                } catch (error) {
                    invokeResult = Promise.reject(error);
                }
                Promise.resolve(invokeResult)
                    .then(() => {
                        // A newer dispatch for the same pane keeps the
                        // slot; the settled one never touches it.
                        if (
                            this._piBridgeSkillPending?.get(paneId) ===
                            operation
                        )
                            this._piBridgeSkillPending.delete(paneId);
                        // A closed pane reports nothing.
                        if (this.tabs?.get(operation.paneId) !== operation.tab)
                            return;
                        // The dispatch is confirmed whatever happened to
                        // the socket or the runtime meanwhile.
                        if (this.getActiveTab()?.paneId === paneId) {
                            this.app?.showToast?.(`Sent ${skill.name} to Pi`, {
                                type: 'success',
                                title: 'Pi skill',
                            });
                        }
                        // Only the runtime that received the dispatch
                        // may close the picker; a replacement runtime
                        // keeps its own state.
                        if (
                            this._piBridgeSkillsRuntimeCurrent(operation) &&
                            this.getActiveTab()?.paneId === paneId
                        )
                            this._closePiRpcDropups(true);
                    })
                    .catch((error) => {
                        if (
                            this._piBridgeSkillPending?.get(paneId) ===
                            operation
                        )
                            this._piBridgeSkillPending.delete(paneId);
                        // A closed pane reports nothing.
                        if (this.tabs?.get(operation.paneId) !== operation.tab)
                            return;
                        // The dispatch may still have landed: the
                        // outcome is unknown whatever happened to the
                        // socket or the runtime meanwhile, so the user
                        // learns it exactly once and it is never resent.
                        this._piRpcError(error, 'Pi skill');
                        // Only the runtime that received the dispatch
                        // may re-open the picker; a replacement runtime
                        // keeps its own state.
                        const current = this.getActiveTab();
                        if (
                            this._piBridgeSkillsRuntimeCurrent(operation) &&
                            current?.paneId === paneId &&
                            this._piBridgeSkillsEligible(current)
                        )
                            this._renderPiRpcSkillsDropup(true);
                    });
            });
            const meta = document.createElement('span');
            meta.className = 'pi-rpc-dropup-meta';
            meta.textContent = skill.description || '';
            row.append(button, meta);
            return row;
        });
        listContainer.replaceChildren(...rows);
        if (this._piBridgeSkillsTruncated) {
            const footer = document.createElement('div');
            footer.className = 'dropup-row pi-rpc-dropup-message';
            footer.textContent = 'Partial skill list';
            listContainer.append(footer);
        }
        if (this._piBridgeSkillsStale) {
            // The rows are the last known ones. The note belongs to the
            // state, so a filter rebuild keeps it.
            this._showPiRpcSkillsNote(
                listContainer,
                'Refresh failed — showing the last known skills',
            );
        }
    }

    _renderPiRpcThinkingDropup() {
        const dropup = document.getElementById('pi-rpc-thinking-dropup');
        const tab = this.getActiveTab();
        const bridgeTab = tab?.coder === 'pi';
        if (!dropup || (!bridgeTab && tab?.coder !== 'pi-rpc')) return;

        const paneId = tab.paneId;
        const context = bridgeTab ? this._piBridgeThinkingContext(tab) : null;
        if (bridgeTab && (!context || !this._piBridgeThinkingEligible(tab))) {
            this._renderPiPtyThinkingFallback(dropup, tab);
            return;
        }
        delete dropup.dataset.thinkingFallbackPaneId;
        const socket = bridgeTab ? tab.ws : null;
        const request = bridgeTab
            ? (this._piBridgeThinkingMenuRequest || 0) + 1
            : ++this._piRpcMenuRequest;
        if (bridgeTab) this._piBridgeThinkingMenuRequest = request;
        const state = bridgeTab ? null : this._piRpcControlsFor(tab);
        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.textContent = `Thinking · ${
            bridgeTab
                ? tab.piBridge?.thinking_level || '—'
                : state?.thinking || '—'
        }`;
        const loading = document.createElement('div');
        loading.className = 'dropup-row pi-rpc-dropup-message';
        loading.textContent = 'Loading Pi thinking levels…';
        dropup.replaceChildren(header, loading);

        const current = () =>
            bridgeTab
                ? request === this._piBridgeThinkingMenuRequest &&
                  !dropup.classList.contains('hidden') &&
                  this.getActiveTab() === tab &&
                  this.tabs?.get(paneId) === tab &&
                  tab.ws === socket &&
                  this._piBridgeThinkingEligible(tab) &&
                  (!context || this._piBridgeThinkingContextValid(context))
                : request === this._piRpcMenuRequest &&
                  this.getActiveTab()?.paneId === paneId;
        const offerNativePicker = () => {
            loading.textContent = 'Pi thinking levels unavailable';
            const native = document.createElement('button');
            native.type = 'button';
            native.className = 'dropup-model-btn';
            native.textContent = 'Open native Thinking picker';
            native.addEventListener('click', (event) => {
                event.stopPropagation();
                if (current()) this.sendSlashCommand(tab, '/thinking');
            });
            loading.appendChild(native);
        };
        const showRpcError = (error: unknown) => {
            loading.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
            this._piRpcError(error, 'Pi thinking');
        };

        if (bridgeTab && !context) {
            offerNativePicker();
            return;
        }

        let requestResult: any;
        try {
            requestResult = bridgeTab
                ? this._piBridgeThinkingLevels(paneId)
                : rpcChatThinkingLevels(paneId);
        } catch (error) {
            if (bridgeTab) {
                if (current()) offerNativePicker();
            } else {
                showRpcError(error);
            }
            return;
        }
        Promise.resolve(requestResult)
            .then((result) => {
                if (!current()) return;
                let levels = result;
                if (bridgeTab) {
                    if (!this._piBridgeThinkingOriginMatches(context, result)) {
                        offerNativePicker();
                        return;
                    }
                    levels = result.levels;
                }
                if (!Array.isArray(levels) || levels.length === 0) {
                    if (bridgeTab) {
                        offerNativePicker();
                    } else {
                        loading.textContent = 'No Pi thinking levels available';
                    }
                    return;
                }

                dropup.replaceChildren(header);
                const pending = this._piRpcThinkingPending?.paneId === paneId;
                for (const level of levels) {
                    if (typeof level !== 'string') continue;
                    const row = document.createElement('div');
                    row.className = 'dropup-row';
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'dropup-model-btn';
                    button.textContent = level;
                    button.disabled = pending;
                    button.addEventListener('click', (event) => {
                        event.stopPropagation();
                        if (bridgeTab && !current()) return;
                        const operation = bridgeTab
                            ? { paneId, context, level }
                            : { paneId, level };
                        this._piRpcThinkingPending = operation;
                        this._setPiRpcDropupButtonsDisabled(dropup, true);
                        let setterResult: any;
                        try {
                            setterResult = bridgeTab
                                ? this._piBridgeThinkingSet(
                                      context,
                                      level,
                                      result,
                                  )
                                : rpcChatSetThinking(paneId, level);
                        } catch (error) {
                            setterResult = Promise.reject(error);
                        }
                        Promise.resolve(setterResult)
                            .then(() => {
                                // A superseded operation owns nothing, so it
                                // cannot close or re-render a newer picker.
                                if (
                                    bridgeTab &&
                                    this._piRpcThinkingPending !== operation
                                )
                                    return;
                                if (this._piRpcThinkingPending === operation)
                                    this._piRpcThinkingPending = null;
                                if (bridgeTab) {
                                    if (
                                        !this._piBridgeThinkingContextValid(
                                            context,
                                        )
                                    )
                                        return;
                                    if (!dropup.classList.contains('hidden')) {
                                        this._closePiRpcDropups(true);
                                    }
                                } else if (
                                    this.getActiveTab()?.paneId === paneId
                                ) {
                                    this.renderPresets('pi-rpc');
                                    this._closePiRpcDropups(true);
                                }
                            })
                            .catch((error) => {
                                if (
                                    bridgeTab &&
                                    this._piRpcThinkingPending !== operation
                                )
                                    return;
                                if (this._piRpcThinkingPending === operation)
                                    this._piRpcThinkingPending = null;
                                if (bridgeTab) {
                                    if (
                                        !this._piBridgeThinkingContextValid(
                                            context,
                                        )
                                    )
                                        return;
                                    this._piRpcError(error, 'Pi thinking');
                                    this._renderPiRpcThinkingDropup();
                                } else {
                                    this._piRpcError(error, 'Pi thinking');
                                    if (this.getActiveTab()?.paneId === paneId)
                                        this._renderPiRpcThinkingDropup();
                                }
                            });
                    });
                    row.appendChild(button);
                    dropup.appendChild(row);
                }
            })
            .catch((error) => {
                if (!current()) return;
                if (bridgeTab) offerNativePicker();
                else showRpcError(error);
            });
    }

    _bindThinkingPresetStore(scope = this.app?.scope) {
        this.thinkingPresetStore?.bind?.(scope);
    }

    _bindAttachmentStore(scope = this.app?.scope) {
        this.attachmentStore?.bind?.(scope);
        const active = this.getActiveTab();
        if (active?.coder === 'pi')
            void this._restoreAttachmentDraft(active, scope);
    }

    _attachmentNetworkOffline() {
        return typeof navigator !== 'undefined' && navigator.onLine === false;
    }

    _scheduleAttachmentRecovery(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
    ) {
        if (
            !tab ||
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(owner) ||
            this._attachmentNetworkOffline() ||
            tab._attachmentRecoveryTimer
        )
            return;
        const delays = [1000, 2000, 4000, 8000, 16000, 30000];
        const attempt = tab._attachmentRecoveryAttempt || 0;
        const base = delays[Math.min(attempt, delays.length - 1)];
        const delay = Math.round(base * (0.8 + Math.random() * 0.4));
        tab._attachmentRecoveryAttempt = attempt + 1;
        tab._attachmentRecoveryTimer = setTimeout(() => {
            tab._attachmentRecoveryTimer = null;
            if (
                this.getActiveTab() !== tab ||
                !this.attachmentStore.isActive(owner) ||
                this._attachmentNetworkOffline()
            )
                return;
            void this._refreshAttachmentContext(tab, owner, scope);
            for (const item of tab.draftAttachments || []) {
                if (
                    item.uploadState === 'attempted' ||
                    item.uploadState === 'unknown'
                )
                    void this._checkAttachmentItemStatus(tab, item, scope);
            }
            if (
                tab._attachmentPendingSnapshot &&
                tab._attachmentPendingSnapshot.state === 'unknown'
            )
                void this._checkAttachmentSendStatus(
                    tab,
                    tab._attachmentPendingSnapshot,
                );
        }, delay);
    }

    _cancelAttachmentRecovery(tab: TabInfo) {
        if (!tab?._attachmentRecoveryTimer) return;
        clearTimeout(tab._attachmentRecoveryTimer);
        tab._attachmentRecoveryTimer = null;
    }

    _wakeAttachmentRecovery(tab = this.getActiveTab()) {
        if (!tab || tab.coder !== 'pi') return;
        this._cancelAttachmentRecovery(tab);
        tab._attachmentRecoveryAttempt = 0;
        void this._restoreAttachmentDraft(tab, this.app?.scope);
        const owner = this._captureAttachmentOwner(tab, this.app?.scope);
        void this._refreshAttachmentContext(tab, owner, this.app?.scope);
    }

    async _restoreAttachmentDraft(tab: TabInfo, scope = this.app?.scope) {
        if (!tab || tab.coder !== 'pi' || tab.isDead === true) return;
        const owner = this._captureAttachmentOwner(tab, scope);
        const key = this._attachmentOwnerKey(owner);
        if (
            tab._attachmentRestoredOwnerKey === key ||
            tab._attachmentRestorePending === key
        )
            return;
        if (tab._attachmentPendingPersists?.get(key)) return;
        const editVersion = tab._attachmentEditVersion || 0;
        tab._attachmentRestorePending = key;
        try {
            const loaded = await this.attachmentStore.loadDraft(owner);
            if (
                this.tabs?.get(tab.paneId) !== tab ||
                this._attachmentOwnerKey(
                    this._captureAttachmentOwner(tab, this.app?.scope),
                ) !== key ||
                (tab._attachmentEditVersion || 0) !== editVersion ||
                tab._attachmentPendingPersists?.get(key)
            )
                return;
            tab._attachmentDraftOwner = owner;
            tab._attachmentRestoredOwnerKey = key;
            tab._attachmentDurable = loaded.durable;
            if (loaded.draft) {
                tab._attachmentRevision = loaded.draft.revision;
                tab.draft = loaded.draft.text;
                tab.draftAttachments = loaded.draft.items.map((saved) => {
                    const blob = loaded.blobs.get(saved.id);
                    let file = null;
                    try {
                        if (blob && typeof File === 'function')
                            file = new File([blob], saved.name, {
                                type: saved.type,
                            });
                    } catch {
                        /* Keep metadata; the lost blob is shown as a retained error. */
                    }
                    return {
                        ...saved,
                        path: saved.path || '',
                        source: saved.source || 'device',
                        phiAttachment: true,
                        owner,
                        file,
                        uploadState:
                            saved.uploadState === 'attempted'
                                ? 'unknown'
                                : saved.uploadState,
                        errorReason:
                            blob ||
                            saved.source === 'server' ||
                            saved.uploadState === 'ready'
                                ? saved.errorReason
                                : 'storage',
                    };
                });
                for (const item of tab.draftAttachments) {
                    if (
                        !item.file &&
                        item.source !== 'server' &&
                        item.uploadState !== 'ready'
                    ) {
                        item.uploadState = 'error';
                        item.errorReason = 'storage';
                    }
                    this._attachmentRequestScopes.set(item.id, {
                        scope,
                        controller: new AbortController(),
                    });
                }
                if (
                    this.getActiveTab() === tab &&
                    this.attachmentStore.isActive(owner)
                ) {
                    for (const item of tab.draftAttachments) {
                        if (item.uploadState === 'waiting' && item.file)
                            void this._startAttachmentUpload(
                                tab,
                                item,
                                scope,
                                false,
                            );
                        else if (
                            item.uploadState === 'attempted' ||
                            item.uploadState === 'unknown'
                        )
                            void this._checkAttachmentItemStatus(
                                tab,
                                item,
                                scope,
                            );
                    }
                }
                if (this.getActiveTab() === tab) {
                    this.inputTextArea.value = tab.draft || '';
                    this.lastInputValue = this.inputTextArea.value;
                    this.stagedAttachments = tab.draftAttachments;
                    this._renderAttachmentStrip();
                    this.adjustInputHeight();
                }
            } else {
                tab._attachmentRevision = 0;
                tab.draftAttachments = tab.draftAttachments || [];
            }
            if (!loaded.durable)
                tab._attachmentNotice =
                    this.attachmentStore.storageWarning ||
                    'Not saved on this device; keep this tab open.';
            this._renderAttachmentStatus(tab);
            const outbox = await this.attachmentStore.outboxForOwner(owner);
            if (
                this.tabs?.get(tab.paneId) !== tab ||
                this._attachmentOwnerKey(
                    this._captureAttachmentOwner(tab, this.app?.scope),
                ) !== key
            )
                return;
            const orderedOutbox = [...outbox].sort(
                (a, b) => b.updatedAt - a.updatedAt,
            );
            const lastSubmitted = orderedOutbox.find(
                (record) => record.state === 'dispatched',
            );
            if (lastSubmitted && !tab._attachmentLastSubmitted) {
                tab._attachmentLastSubmitted = {
                    ...lastSubmitted,
                    owner,
                    scope,
                    pane: lastSubmitted.paneId,
                    draftRevision: lastSubmitted.revision,
                    context: lastSubmitted.context as AttachmentContextView,
                    outboxState: lastSubmitted.state,
                    items: lastSubmitted.items as StagedAttachment[],
                    state: 'dispatched',
                };
            }
            const pending = orderedOutbox.find(
                (record) =>
                    record.state === 'waiting' ||
                    record.state === 'attempted' ||
                    record.state === 'unknown' ||
                    record.state === 'refused' ||
                    record.state === 'cancelled',
            );
            if (!pending || tab._attachmentPendingSnapshot) {
                this._renderAttachmentStatus(tab);
                return;
            }
            const blobs = await this.attachmentStore.loadBlobs(
                owner,
                pending.items.map((item) => item.id),
            );
            const items = pending.items.map((saved) => {
                const blob = blobs.get(saved.id);
                let file = null;
                try {
                    if (blob && typeof File === 'function')
                        file = new File([blob], saved.name, {
                            type: saved.type,
                        });
                } catch {
                    /* The status remains recoverable as metadata. */
                }
                return {
                    ...saved,
                    source: saved.source || 'device',
                    phiAttachment: true,
                    owner,
                    file,
                    uploadState: saved.uploadState,
                    errorReason: saved.errorReason,
                };
            });
            const snapshot: AttachmentSnapshot = {
                id: pending.id,
                pane: pending.paneId,
                owner,
                ownerKey: key,
                draftRevision: pending.revision,
                scope: scope as BackendScope,
                context: pending.context as AttachmentContextView,
                text: pending.text,
                items,
                state: pending.state === 'waiting' ? 'sending' : pending.state,
                outboxState: pending.state,
                reason: pending.reason,
            };
            tab._attachmentPendingSnapshot = snapshot;
            tab._attachmentNotice =
                pending.state === 'waiting'
                    ? 'Waiting to submit the saved attachment snapshot.'
                    : pending.state === 'refused'
                      ? attachmentRefusalNotice(pending.reason)
                      : pending.state === 'cancelled'
                        ? 'Waiting send canceled. Restore it to edit or forget the local copy.'
                        : 'Submission not confirmed. Check Pi before resending.';
            this._renderAttachmentStripForTab(tab);
            this._renderAttachmentStatus(tab);
            if (pending.state === 'waiting')
                void this._recoverAttachmentOutbox(tab, snapshot);
            else if (
                pending.state === 'attempted' ||
                pending.state === 'unknown'
            )
                void this._checkAttachmentSendStatus(tab, snapshot);
        } catch {
            if (
                this.tabs?.get(tab.paneId) === tab &&
                (tab._attachmentEditVersion || 0) === editVersion
            ) {
                tab._attachmentNotice =
                    'Not saved on this device; keep this tab open.';
                this._renderAttachmentStatus(tab);
            }
        } finally {
            if (tab._attachmentRestorePending === key)
                tab._attachmentRestorePending = null;
        }
    }

    _thinkingFallbackContext(tab: TabInfo) {
        return {
            tab,
            paneId: tab.paneId,
            socket: tab.ws,
            ownerId: this.thinkingPresetStore?.ownerId,
            capable: !!this._piBridgeThinkingContext(tab),
        };
    }

    _thinkingFallbackContextCurrent(context: ThinkingFallbackContext | null) {
        if (!context) return false;
        return (
            this.getActiveTab() === context.tab &&
            this.tabs?.get(context.paneId) === context.tab &&
            context.tab.paneId === context.paneId &&
            context.tab.ws === context.socket &&
            this.thinkingPresetStore?.ownerId === context.ownerId
        );
    }

    _thinkingFallbackContextValid(context: ThinkingFallbackContext | null) {
        if (!context) return false;
        return (
            this._thinkingFallbackContextCurrent(context) &&
            context.capable === false &&
            !this._piBridgeThinkingContext(context.tab)
        );
    }

    _piThinkingPtyLive(tab: TabInfo) {
        const socket = (tab?.ws?.ws ?? tab?.ws) as
            | { readyState?: number }
            | null
            | undefined;
        return (
            this.getActiveTab() === tab &&
            this.tabs?.get(tab.paneId) === tab &&
            tab.isDead !== true &&
            socket?.readyState === 1
        );
    }

    // Pi PTY tabs without a usable Thinking bridge still get the bottom-bar
    // menu. Management works offline; PTY dispatch revalidates a live socket.
    _renderPiPtyThinkingFallback(dropup: HTMLElement, tab: TabInfo) {
        const store = this.thinkingPresetStore;
        if (!store) return;
        const state = store.getState();
        const context = this._thinkingFallbackContext(tab);
        const paneId = context.paneId;
        dropup.dataset.thinkingFallbackPaneId = paneId;
        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.textContent = 'Thinking · saved options';
        dropup.replaceChildren(header);

        const current = () =>
            !dropup.classList.contains('hidden') &&
            this._thinkingFallbackContextValid(context);
        const send = (command: string, saved = false) => {
            if (!this._thinkingFallbackContextCurrent(context)) return;
            if (!this._piThinkingPtyLive(tab)) return;
            if (saved && this._piBridgeThinkingContext(tab)) {
                this._renderPiRpcThinkingDropup();
                return;
            }
            if (this.sendSlashCommand(tab, command))
                dropup.classList.add('hidden');
        };

        for (const level of state.desired) {
            const row = document.createElement('div');
            row.className = 'dropup-row';

            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'dropup-model-btn pi-thinking-saved-level';
            button.textContent = level;
            button.disabled = !this._piThinkingPtyLive(tab);
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                if (!this._thinkingFallbackContextCurrent(context)) return;
                if (this._piBridgeThinkingContext(tab)) {
                    this._renderPiRpcThinkingDropup();
                    return;
                }
                send(`/thinking ${level}`, true);
            });
            row.appendChild(button);

            const actions = document.createElement('div');
            actions.className = 'dropup-row-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'dropup-action-btn dropup-edit-btn';
            editBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`;
            editBtn.title = `Edit Thinking option ${level}`;
            editBtn.setAttribute('aria-label', `Edit Thinking option ${level}`);
            editBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (current()) void this._editThinkingPreset(tab, level);
            });
            actions.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'dropup-action-btn dropup-del-btn';
            delBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;
            delBtn.title = `Delete Thinking option ${level}`;
            delBtn.setAttribute(
                'aria-label',
                `Delete Thinking option ${level}`,
            );
            delBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (!current()) return;
                const desired = store.getState().desired;
                store.setLevels(desired.filter((item) => item !== level));
            });
            actions.appendChild(delBtn);

            row.appendChild(actions);
            dropup.appendChild(row);
        }

        if (state.desired.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'dropup-row pi-rpc-dropup-message';
            empty.textContent = 'No saved Thinking options yet';
            dropup.appendChild(empty);
        }

        const nativeRow = document.createElement('div');
        nativeRow.className = 'dropup-row';
        const native = document.createElement('button');
        native.type = 'button';
        native.className = 'dropup-model-btn pi-thinking-native-picker';
        native.textContent = 'Open native Thinking picker';
        native.disabled = !this._piThinkingPtyLive(tab);
        native.addEventListener('click', (event) => {
            event.stopPropagation();
            send('/thinking');
        });
        nativeRow.appendChild(native);
        dropup.appendChild(nativeRow);

        const refreshRow = document.createElement('div');
        refreshRow.className = 'dropup-row pi-thinking-refresh-row';
        const refresh = document.createElement('button');
        refresh.type = 'button';
        refresh.className = 'dropup-model-btn pi-thinking-refresh';
        refresh.textContent = 'Refresh';
        refresh.addEventListener('click', (event) => {
            event.stopPropagation();
            if (current()) void store.refresh();
        });
        refreshRow.appendChild(refresh);
        dropup.appendChild(refreshRow);

        for (const message of [state.storageWarning, state.error]) {
            if (!message) continue;
            const note = document.createElement('div');
            note.className =
                'dropup-row pi-rpc-dropup-message pi-thinking-status';
            note.textContent = message;
            dropup.appendChild(note);
        }

        // Sent snapshots need a deliberate reconciliation; blind local edits
        // need confirmation before replacing an unseen server list.
        if (state.attempt || state.saveRequired) {
            const recovery = document.createElement('div');
            recovery.className = 'dropup-row pi-thinking-recovery';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'dropup-model-btn pi-thinking-save-again';
            retry.textContent = 'Save again';
            retry.disabled = state.writing;
            retry.addEventListener('click', (event) => {
                event.stopPropagation();
                if (retry.disabled) return;
                void store.saveAgain();
            });
            recovery.appendChild(retry);
            if (state.confirmed !== null) {
                const useServer = document.createElement('button');
                useServer.type = 'button';
                useServer.className = 'dropup-model-btn pi-thinking-use-server';
                useServer.textContent = 'Use server list';
                useServer.disabled = state.writing;
                useServer.addEventListener('click', (event) => {
                    event.stopPropagation();
                    if (
                        useServer.disabled ||
                        !current() ||
                        !confirm(
                            'Discard your Thinking changes and use the server list?',
                        )
                    )
                        return;
                    void store.refresh().then((refreshed) => {
                        if (
                            refreshed &&
                            this._thinkingFallbackContextValid(context)
                        )
                            store.useServerList();
                    });
                });
                recovery.appendChild(useServer);
            }
            dropup.appendChild(recovery);
        }

        if (state.confirmed === null) void store.ensureLoaded();

        const addRow = document.createElement('div');
        addRow.className = 'dropup-add-row';
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'dropup-add-btn';
        addBtn.textContent = '+ Add Thinking Option';
        addBtn.disabled = thinkingPresetTokens(state.desired).length === 0;
        addBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (addBtn.disabled || !current()) return;
            void this._addThinkingPreset(tab);
        });
        addRow.appendChild(addBtn);
        dropup.appendChild(addRow);
    }

    // Pi validates the chosen level against the active model, so the editor
    // only guarantees vocabulary here, not model support.
    async _addThinkingPreset(tab: TabInfo) {
        const context = this._thinkingFallbackContext(tab);
        if (!this._thinkingFallbackContextValid(context)) return;
        const store = this.thinkingPresetStore;
        if (!store) return;
        const available = thinkingPresetTokens(store.getState().desired);
        if (available.length === 0) return;
        const values = await this.app.openConfigEditor({
            title: 'Add Thinking option',
            subtitle:
                'Saved levels appear in the Pi Thinking menu when the bridge is unavailable. Pi validates whether the selected level is supported by the active model.',
            fields: [
                {
                    id: 'level',
                    label: 'Thinking level',
                    placeholder: available[0],
                    pattern: `\\s*(?:${available.join('|')})\\s*`,
                },
            ],
            submitLabel: 'Add Option',
        });
        if (!values || !this._thinkingFallbackContextValid(context)) return;
        const level = values.level;
        if (
            !level ||
            !(THINKING_PRESET_LEVELS as readonly string[]).includes(level)
        )
            return;
        const desired = store.getState().desired;
        if (desired.includes(level)) return;
        store.setLevels([...desired, level]);
    }

    async _editThinkingPreset(tab: TabInfo, existingLevel: string | null) {
        const context = this._thinkingFallbackContext(tab);
        if (!this._thinkingFallbackContextValid(context)) return;
        const store = this.thinkingPresetStore;
        if (!store) return;
        const desired = store.getState().desired;
        if (!existingLevel || !desired.includes(existingLevel)) return;
        const allowed = thinkingPresetTokens(
            desired.filter((level) => level !== existingLevel),
        );
        const values = await this.app.openConfigEditor({
            title: 'Edit Thinking option',
            subtitle:
                'Saved levels appear in the Pi Thinking menu when the bridge is unavailable. Pi validates whether the selected level is supported by the active model.',
            fields: [
                {
                    id: 'level',
                    label: 'Thinking level',
                    value: existingLevel,
                    pattern: `\\s*(?:${[existingLevel, ...allowed].join('|')})\\s*`,
                },
            ],
            submitLabel: 'Save Option',
        });
        if (!values || !this._thinkingFallbackContextValid(context)) return;
        const level = values.level;
        if (
            !level ||
            !(THINKING_PRESET_LEVELS as readonly string[]).includes(level)
        )
            return;
        const current = store.getState().desired;
        if (!existingLevel || !current.includes(existingLevel)) return;
        if (level !== existingLevel && current.includes(level)) return;
        if (level === existingLevel) return;
        store.setLevels(
            current.map((item) => (item === existingLevel ? level : item)),
        );
    }

    // _sendPiRpcCompact runs the RPC Compact action from either the
    // button or a queued press. A run in progress queues the explicit
    // action for that run instead of aborting it; a second press
    // cancels. Never dispatch while messages are queued: the user has
    // not seen the context those messages will add.
    _sendPiRpcCompact(tabInfo: TabInfo) {
        const paneId = tabInfo.paneId;
        if (this._piRpcCompactPending?.has(paneId)) return;
        if (tabInfo._piRpcCompactQueued) {
            tabInfo._piRpcCompactQueued = false;
            this._piCompactToast('Queued compaction cancelled');
            if (this.getActiveTab() === tabInfo) this.renderPresets('pi-rpc');
            return;
        }
        const state = this._piRpcControlsFor(tabInfo);
        if (!state.ready || state.exited) return;
        if (tabInfo.piMode === 'psi' && state.busy) return;
        if (state.busy && state.queueDepth === 0) {
            tabInfo._piRpcCompactQueued = true;
            this._piCompactToast('Compact queued — runs when Pi is idle');
            if (this.getActiveTab() === tabInfo) this.renderPresets('pi-rpc');
            return;
        }
        if (state.queueDepth > 0) {
            this._piCompactToast('Pi has queued messages');
            return;
        }
        if (!this._piRpcCompactPending) this._piRpcCompactPending = new Set();
        this._piRpcCompactPending.add(paneId);
        if (this.getActiveTab() === tabInfo) this.renderPresets('pi-rpc');
        let compactResult: any;
        try {
            compactResult = rpcChatCompact(paneId);
        } catch (error) {
            compactResult = Promise.reject(error);
        }
        Promise.resolve(compactResult ?? null)
            .catch((error) => {
                if (this.tabs.has(paneId)) this._piRpcError(error, 'Compact');
            })
            .finally(() => {
                this._piRpcCompactPending.delete(paneId);
                if (this.getActiveTab()?.paneId === paneId)
                    this.renderPresets('pi-rpc');
            });
    }

    // _flushPiRpcCompactQueue runs one held press on the idle status
    // edge. The queue is scoped to the turn it was pressed in; a
    // queued user message cancels it because compacting afterwards
    // would include context the user did not intend.
    _flushPiRpcCompactQueue(tabInfo: TabInfo) {
        if (!tabInfo?._piRpcCompactQueued) return;
        if (
            tabInfo.coder !== 'pi-rpc' ||
            this.tabs.get(tabInfo.paneId) !== tabInfo
        ) {
            tabInfo._piRpcCompactQueued = false;
            return;
        }
        const state = this._piRpcControlsFor(tabInfo);
        if (!state.ready || state.exited) {
            tabInfo._piRpcCompactQueued = false;
            return;
        }
        if (state.queueDepth > 0) {
            tabInfo._piRpcCompactQueued = false;
            this._piCompactToast(
                'Queued compaction cancelled — Pi has queued messages',
            );
            if (this.getActiveTab() === tabInfo) this.renderPresets('pi-rpc');
            return;
        }
        if (state.busy || this._piRpcCompactPending?.has(tabInfo.paneId))
            return;
        tabInfo._piRpcCompactQueued = false;
        this._sendPiRpcCompact(tabInfo);
    }

    _renderPiRpcPresets() {
        if (!this.presetsContainer) return;
        const activeTab = this.getActiveTab();
        const presetFocus = this._presetFocusKey();
        this.presetsContainer.replaceChildren();
        if (activeTab?.coder !== 'pi-rpc') {
            this.presetsContainer.classList.add('hidden');
            this.thinkingVisibilityBtn?.classList.add('hidden');
            return;
        }
        this._setPiRpcActionVisibility(activeTab);
        this.presetsContainer.classList.remove('hidden');
        const state = this._piRpcControlsFor(activeTab);
        const compact = isCompactViewport();
        const paneId = activeTab.paneId;
        const menuDisabled = !state.ready || state.exited;

        const compactButton = document.createElement('button');
        compactButton.type = 'button';
        compactButton.className = 'preset-btn pi-rpc-compact-btn';
        const compactPending = this._piRpcCompactPending?.has(paneId) === true;
        const compactQueued = activeTab._piRpcCompactQueued === true;
        let compactLabel = 'Compact';
        let compactTitle = 'Compact the conversation to free context';
        // A running turn is a deferred action, not a dead control: the
        // press is held until the RPC status turns idle. Queued messages
        // and an unknown runtime still explain themselves on press.
        if (compactPending) {
            compactLabel = 'Compacting…';
            compactTitle = 'Compacting…';
        } else if (compactQueued) {
            compactLabel = 'Compact queued';
            compactTitle = 'Compact queued — press to cancel';
        } else if (menuDisabled) {
            compactTitle = 'Compact unavailable: Pi is not ready';
        } else if (state.busy && state.queueDepth === 0) {
            compactTitle = 'Compact after this turn';
        } else if (state.queueDepth > 0) {
            compactTitle = 'Compact unavailable: messages queued';
        }
        compactButton.textContent = compactLabel;
        compactButton.title = compactTitle;
        const psi = activeTab.piMode === 'psi';
        if (psi && state.busy) compactButton.title = 'Wait for Psi to finish';
        compactButton.disabled =
            menuDisabled || compactPending || (psi && state.busy);
        compactButton.addEventListener('click', (event) => {
            event.stopPropagation();
            if (compactButton.disabled) return;
            this._sendPiRpcCompact(activeTab);
        });

        const resetButton = document.createElement('button');
        resetButton.type = 'button';
        resetButton.className = 'preset-btn pi-rpc-reset-btn';
        resetButton.textContent = 'Clear';
        resetButton.title = 'Reset Chat — fresh conversation';
        const resetPending = this._piRpcResetPending?.has(paneId) === true;
        resetButton.disabled =
            menuDisabled || state.busy || state.queueDepth > 0 || resetPending;
        resetButton.addEventListener('click', (event) => {
            event.stopPropagation();
            if (resetButton.disabled) return;
            if (
                state.hasTranscript &&
                !confirm(
                    'Reset Chat starts a fresh conversation and cannot be undone. Continue?',
                )
            )
                return;
            if (!this._piRpcResetPending) this._piRpcResetPending = new Set();
            this._piRpcResetPending.add(paneId);
            this.renderPresets('pi-rpc');
            let resetResult: any;
            try {
                resetResult = rpcChatReset(paneId);
            } catch (error) {
                resetResult = Promise.reject(error);
            }
            Promise.resolve(resetResult)
                .then((data) => {
                    this._onPiRpcResetResult(paneId, data);
                })
                .catch((error) => this._piRpcError(error, 'Reset Chat'))
                .finally(() => {
                    this._piRpcResetPending.delete(paneId);
                    if (this.getActiveTab()?.paneId === paneId)
                        this.renderPresets('pi-rpc');
                });
        });
        const thinkingVisibilityBtn = this.thinkingVisibilityBtn;
        if (thinkingVisibilityBtn) {
            if (!this._thinkingAllVisible) this._thinkingAllVisible = new Map();
            const allVisible = this._thinkingAllVisible.get(paneId) === true;
            thinkingVisibilityBtn.textContent = allVisible
                ? 'Hide thinking'
                : 'Show thinking';
            thinkingVisibilityBtn.title = 'Toggle all thinking blocks';
            thinkingVisibilityBtn.setAttribute(
                'aria-label',
                thinkingVisibilityBtn.textContent,
            );
            // Visibility is local: keep it usable while Pi is disconnected.
            thinkingVisibilityBtn.disabled = false;
        }

        const divider = document.createElement('div');
        divider.className = 'presets-divider';

        const quickCmdsButton = document.createElement('button');
        quickCmdsButton.type = 'button';
        quickCmdsButton.className = 'preset-btn model-trigger-btn';
        quickCmdsButton.textContent = 'Cmds ▾';
        quickCmdsButton.title = 'Open quick commands';
        quickCmdsButton.disabled = menuDisabled;
        quickCmdsButton.addEventListener('click', (event) => {
            event.stopPropagation();
            this._toggleDropup('quick-commands-dropup', quickCmdsButton, () =>
                this.renderQuickCmdsDropup(),
            );
        });

        const modelButton = document.createElement('button');
        modelButton.type = 'button';
        modelButton.className =
            'preset-btn model-trigger-btn pi-rpc-model-trigger';
        modelButton.textContent = compact
            ? '🤖 Models ▾'
            : `Model: ${state.model || '—'} ▾`;
        modelButton.title = 'Change the model for this session';
        modelButton.disabled = menuDisabled;
        modelButton.addEventListener('click', (event) => {
            event.stopPropagation();
            this._toggleDropup('pi-rpc-model-dropup', modelButton, () =>
                this._renderPiRpcModelsDropup(),
            );
        });

        const thinkingButton = document.createElement('button');
        thinkingButton.type = 'button';
        thinkingButton.className =
            'preset-btn model-trigger-btn pi-rpc-thinking-trigger';
        thinkingButton.textContent = compact
            ? '🧠 ▾'
            : `Thinking: ${state.thinking || '—'} ▾`;
        thinkingButton.title = 'Change the thinking level';
        thinkingButton.setAttribute('aria-label', 'Change the thinking level');
        thinkingButton.disabled =
            menuDisabled || this._piRpcThinkingPending?.paneId === paneId;
        thinkingButton.addEventListener('click', (event) => {
            event.stopPropagation();
            this._toggleDropup('pi-rpc-thinking-dropup', thinkingButton, () =>
                this._renderPiRpcThinkingDropup(),
            );
        });

        if (compact) {
            this._applyCompactModelMark(modelButton, state.model);
            this._applyCompactThinkingMark(thinkingButton, state.thinking);
        }

        // Same knob the bridge gives the Pi (term) tab: no list, no button,
        // so a session without skills never shows a dead control.
        let skillsButton: HTMLButtonElement | null = null;
        if (!psi && state.skills.length > 0) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className =
                'preset-btn model-trigger-btn pi-rpc-skills-trigger';
            button.textContent = 'Skills ▾';
            button.title = 'Send a Pi skill to the session';
            button.setAttribute('aria-label', 'Send a Pi skill');
            button.disabled = menuDisabled;
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                if (button.disabled) return;
                this._toggleDropup('pi-rpc-skills-dropup', button, () =>
                    this._renderPiRpcSkillsDropup(),
                );
            });
            skillsButton = button;
        }

        this.presetsContainer.append(
            compactButton,
            ...(psi ? [] : [resetButton, divider, quickCmdsButton]),
            modelButton,
            thinkingButton,
        );
        if (skillsButton) this.presetsContainer.appendChild(skillsButton);
        const qcDropup = document.getElementById('quick-commands-dropup');
        if (qcDropup && !qcDropup.classList.contains('hidden'))
            this.renderQuickCmdsDropup();
        const mDropup = document.getElementById('pi-rpc-model-dropup');
        if (mDropup && !mDropup.classList.contains('hidden'))
            this._renderPiRpcModelsDropup(true);
        const tDropup = document.getElementById('pi-rpc-thinking-dropup');
        if (tDropup && !tDropup.classList.contains('hidden'))
            this._renderPiRpcThinkingDropup();
        const sDropup = document.getElementById('pi-rpc-skills-dropup');
        if (sDropup && !sDropup.classList.contains('hidden'))
            this._renderPiRpcSkillsDropup(true);
        // Keep open pickers on top of the rebuit row's current height.
        document
            .querySelectorAll('.model-presets-dropup:not(.hidden)')
            .forEach((d) => {
                this._syncDropupOffset(d as HTMLElement);
            });
        this._restorePresetFocus(presetFocus);
    }

    switchTab(
        paneId: string,
        { userInitiated = false }: { userInitiated?: boolean } = {},
    ) {
        this._closePiRpcDropups();
        this._slashMenu?.onPaneSwitch();
        if (this.tabs?.has?.(paneId)) this.app?.removeReadyPane?.(paneId);
        if (this.activePaneId === paneId) {
            const activeTab = this.getActiveTab();
            if (activeTab) {
                if (
                    activeTab._detachedCache &&
                    (userInitiated || !this.restoringTabs)
                ) {
                    activeTab._detachedCache = false;
                    if (
                        !activeTab.ws &&
                        activeTab.coder !== 'review' &&
                        activeTab.coder !== 'kanban' &&
                        activeTab.coder !== 'pi-rpc'
                    ) {
                        this._connectTabSocket(activeTab);
                    }
                }
                // Already on this tab - the user just clicked the active tab to
                // refocus. Don't scroll the terminal to bottom (loses their
                // scrollback position), but still run fit + reconnect so the
                // tab gets a chance to revive itself on explicit click.
                // Use scrollToBottom:false so a user mid-scrollback reading
                // old output doesn't get yanked to the bottom line.
                this.activateTabViewport(activeTab, {
                    scrollToBottom: false,
                    autoReconnect: true,
                    force: userInitiated,
                });
                const cwdChanged =
                    Boolean(this.app?.sessionsManager) &&
                    normalizePath(this.app.sessionsManager.activeCWD || '') !==
                        normalizePath(activeTab.cwd || '');
                // Only resync when the sidebar really disagrees with the tab's
                // cwd; _resyncNeeded alone caused redundant refreshDiff
                // (see cfe03040).
                if (cwdChanged && this.app?.sessionsManager) {
                    activeTab._resyncNeeded = false;
                    this._syncProjectForTab(activeTab);
                } else {
                    activeTab._resyncNeeded = false;
                }
            }
            this.renderPiRpcStatusBar();
            this.updateAgyAutoEnterUI(activeTab);
            return;
        }

        this._resetPiRecall({ flush: true });
        // Deactivate current active tab
        const prevTab = this.getActiveTab();
        if (prevTab) {
            this._cancelAttachmentRecovery(prevTab);
            if (prevTab._attachmentContextController)
                prevTab._attachmentContextController.abort();
            for (const item of prevTab.draftAttachments || []) {
                if (item.uploadState === 'uploading')
                    this._attachmentRequestScopes
                        .get(item.id)
                        ?.controller?.abort();
            }
            if (prevTab.term) {
                prevTab.isAtBottom =
                    prevTab.term.buffer.active.viewportY >=
                    prevTab.term.buffer.active.baseY;
                prevTab.lastScrollY = prevTab.term.buffer.active.viewportY;
            }
            // Park the draft on the outgoing tab, mirroring the scroll save
            // above. review/kanban tabs hide the input bar and never carry
            // one. Guard inputTextArea: test harnesses build partial managers.
            if (
                this.inputTextArea &&
                prevTab.coder !== 'review' &&
                prevTab.coder !== 'kanban'
            ) {
                const changed =
                    prevTab.draft !== this.inputTextArea.value ||
                    prevTab.draftAttachments !== this.stagedAttachments;
                prevTab.draft = this.inputTextArea.value;
                prevTab.draftAttachments = this.stagedAttachments;
                // Startup briefly switches through each tab. An unchanged
                // parked draft must not invalidate its pending IDB restore.
                if (changed || !prevTab._attachmentRestorePending)
                    this.saveTabDraft(prevTab);
            }
            prevTab.tabEl.classList.remove('active');
            prevTab.termContainer.classList.remove('active');
            this._detachTermWebgl(prevTab);
            this._dropRedrawTrace(prevTab);
            // Leaving a Pi tab revokes its pending Thinking operation so a
            // late reply cannot act after the user navigates back.
            if (prevTab.coder === 'pi')
                this._invalidatePiBridgeThinking(prevTab);
        }

        // Set new active tab
        this.activePaneId = paneId;
        const newTab = this.getActiveTab();
        if (!newTab) return;

        if (newTab._detachedCache && (userInitiated || !this.restoringTabs)) {
            newTab._detachedCache = false;
            if (
                !newTab.ws &&
                newTab.coder !== 'review' &&
                newTab.coder !== 'kanban' &&
                newTab.coder !== 'pi-rpc'
            ) {
                this._connectTabSocket(newTab);
            }
        }
        this._setPiRpcActionVisibility(newTab);
        this._updateAttachmentControl(newTab);

        newTab.tabEl.classList.add('active');
        newTab.termContainer.classList.add('active');
        if (newTab.isAttention) {
            this._setTabAttention(newTab, false);
            this.updateDocumentTitle();
        }
        this.renderPiRpcStatusBar();
        // Fleet strip follows the active tab: replay the pi-rpc pane's
        // last snapshot, or hide the strip for tabs without a chat pane.
        syncPiSubagentStrip(newTab.paneId);

        // Show/hide staged input & direct mode based on tab settings
        if (newTab.coder === 'review' || newTab.coder === 'kanban') {
            this.inputBarContainer.classList.add('hidden');
            this.updateAgyAutoEnterUI(newTab);
        } else {
            this.inputBarContainer.classList.remove('hidden');
            this.updateDirectModeUI(newTab);
            // Restore the incoming tab's parked draft. Reset the prompt-
            // history cycle too: _historyPreCycleValue belongs to the
            // outgoing tab's draft and Alt+Down would paste it here.
            if (this.inputTextArea) {
                this.inputTextArea.value = newTab.draft || '';
                this.lastInputValue = this.inputTextArea.value;
                this.stagedAttachments = newTab.draftAttachments || [];
                this._renderAttachmentStrip();
                this.adjustInputHeight();
                this._historyCursor = -1;
                this._historyPreCycleValue = undefined;
                if (newTab.coder === 'pi-rpc') {
                    newTab.chatHistoryCursor = -1;
                    newTab.chatHistoryPreCycleValue = undefined;
                }
            }
        }

        // Scroll tabs bar to active tab
        newTab.tabEl.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
            inline: 'nearest',
        });
        this.saveTabsState();
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();

        // Close-triggered selections use the same project synchronization as
        // any other tab selection so the sidebar matches the active tab.
        // Preserve scroll position if user had scrolled up in newTab; only snap to
        // bottom if newTab is following bottom or already at bottom.
        const shouldScrollToBottom = newTab.term
            ? newTab.userFollowBottom !== false &&
              (newTab.term.buffer?.active?.viewportY ?? 0) >=
                  (newTab.term.buffer?.active?.baseY ?? 0)
            : true;

        const projectSyncStart = globalThis.performance?.now?.();
        let projectSynced: any;
        try {
            projectSynced = this._syncProjectForTab(newTab);
        } finally {
            termPerfMeasureBetween('switch-sync-project', projectSyncStart);
        }
        // Refresh recovery messages before independent views return early.
        this._renderInputRestriction();
        if (projectSynced) {
            this.activateTabViewport(newTab, {
                scrollToBottom: shouldScrollToBottom,
                autoReconnect: true,
                force: userInitiated,
            });
            return;
        }

        this.activateTabViewport(newTab, {
            scrollToBottom: shouldScrollToBottom,
            autoReconnect: true,
            force: userInitiated,
        });
        this.updateDocumentTitle();
    }

    // Update sidebar state for an explicit tab selection. Returns true for
    // independent views whose viewport activation is handled by switchTab.
    _syncProjectForTab(newTab: TabInfo) {
        newTab._resyncNeeded = false;
        // pi-rpc is a chat tab opened via the eye icon — it must NOT hijack
        // the left Pi tab's activeCoder or trigger a worktree reload.
        const prevCoder = this.app.sessionsManager.activeCoder;
        if (newTab.coder !== 'pi-rpc') {
            this.app.sessionsManager.switchCoder(newTab.coder, true);
        }

        // Kanban and review are independent views. They do not track the
        // user's terminal project context, so never apply their snapshot.
        if (
            newTab.coder === 'kanban' ||
            newTab.coder === 'review' ||
            newTab.coder === 'pi-rpc'
        ) {
            this.app.sessionsManager.highlightActiveSession(newTab.sessionId);
            return true;
        }

        const selectedWorkspace =
            newTab.workspace || this.app.sessionsManager.activeWorkspace;
        const selectedCoder = newTab.coder;
        const selectedCwd = newTab.cwd;
        const isCurrentProjectContext = () => {
            const sessionsManager = this.app.sessionsManager;
            return (
                sessionsManager.activeCoder === selectedCoder &&
                (!selectedWorkspace ||
                    (sessionsManager.activeWorkspace &&
                        normalizePath(sessionsManager.activeWorkspace) ===
                            normalizePath(selectedWorkspace))) &&
                (!selectedCwd ||
                    (sessionsManager.activeCWD &&
                        normalizePath(sessionsManager.activeCWD) ===
                            normalizePath(selectedCwd)))
            );
        };

        // Sync project / workspace context from the tab using normalized paths.
        const workspaceChanged =
            newTab.workspace &&
            normalizePath(this.app.sessionsManager.activeWorkspace) !==
                normalizePath(newTab.workspace);
        const coderChanged = prevCoder !== newTab.coder;
        const cwdChanged =
            normalizePath(this.app.sessionsManager.activeCWD || '') !==
            normalizePath(newTab.cwd || '');

        if (newTab._detachedCache) {
            if (workspaceChanged) {
                this.app.sessionsManager.workspaceSelect.value =
                    newTab.workspace;
                this.app.sessionsManager.activeWorkspace = newTab.workspace;
                this.app.sessionsManager.activeCWD = newTab.cwd || '';
                this.app.sessionsManager.updateWorkspaceSelectWidth();
                const store = (this.app as any)?.getActiveStore?.();
                const url = `/api/git/worktrees?cwd=${encodeURIComponent(newTab.workspace)}`;
                const cached = this.app.sessionsManager.readCachedWorktrees?.(
                    store,
                    url,
                );
                if (cached) {
                    this.app.sessionsManager.renderWorktreesList?.(
                        cached,
                        newTab.workspace,
                        newTab.cwd || null,
                        { loadSessions: false, syncDiff: false },
                    );
                }
                if (newTab.cwd) {
                    this.app.sessionsManager.highlightActiveWorktree?.(
                        newTab.cwd,
                    );
                } else {
                    this.app.sessionsManager.clearActiveWorktree?.();
                }
            } else if (coderChanged) {
                this.app.sessionsManager.activeCWD = newTab.cwd || '';
                if (newTab.cwd) {
                    this.app.sessionsManager.highlightActiveWorktree?.(
                        newTab.cwd,
                    );
                } else {
                    this.app.sessionsManager.clearActiveWorktree?.();
                }
            } else if (cwdChanged) {
                this.app.sessionsManager.activeCWD = newTab.cwd || '';
                if (newTab.cwd) {
                    this.app.sessionsManager.highlightActiveWorktree?.(
                        newTab.cwd,
                    );
                } else {
                    this.app.sessionsManager.clearActiveWorktree?.();
                }
                this.app.diffController?.refreshDiff?.();
            }
            return false;
        }

        if (workspaceChanged) {
            this.app.sessionsManager.workspaceSelect.value = newTab.workspace;
            this.app.sessionsManager.activeWorkspace = newTab.workspace;
            this.app.sessionsManager.activeCWD = newTab.cwd || '';
            this.app.sessionsManager.updateWorkspaceSelectWidth();

            this.app.sessionsManager
                .loadWorktrees(newTab.cwd || null)
                .then(() => {
                    if (!isCurrentProjectContext()) return;
                    const activeTab = this.getActiveTab();
                    if (activeTab) {
                        this.app.sessionsManager.highlightActiveSession(
                            activeTab.sessionId,
                        );
                    }
                    if (newTab.cwd) {
                        this.app.sessionsManager.highlightActiveWorktree?.(
                            newTab.cwd,
                        );
                    } else {
                        this.app.sessionsManager.clearActiveWorktree?.();
                    }
                    this.app.diffController.refreshDiff();
                    if (this.app.markdownManager) {
                        this.app.markdownManager.refreshFiles({ force: false });
                    }
                });
        } else if (coderChanged) {
            // Workspace is the same, but coder changed. Rebuild worktrees for
            // the new coder.
            this.app.sessionsManager.activeCWD = newTab.cwd || '';
            this.app.sessionsManager
                .loadWorktrees(newTab.cwd || null)
                .then(() => {
                    if (!isCurrentProjectContext()) return;
                    const activeTab = this.getActiveTab();
                    if (activeTab) {
                        this.app.sessionsManager.highlightActiveSession(
                            activeTab.sessionId,
                        );
                    }
                    if (newTab.cwd) {
                        this.app.sessionsManager.highlightActiveWorktree?.(
                            newTab.cwd,
                        );
                    } else {
                        this.app.sessionsManager.clearActiveWorktree?.();
                    }
                    this.app.diffController.refreshDiff();
                    if (this.app.markdownManager) {
                        this.app.markdownManager.refreshFiles({ force: false });
                    }
                });
        } else if (cwdChanged) {
            // Workspace and coder are the same, only CWD changed.
            this.app.sessionsManager.activeCWD = newTab.cwd || '';
            if (newTab.cwd) {
                this.app.sessionsManager.highlightActiveWorktree(newTab.cwd);
            } else {
                this.app.sessionsManager.clearActiveWorktree?.();
            }
            this.app.sessionsManager.highlightActiveSession(newTab.sessionId);
            this.app.diffController.refreshDiff();
            if (this.app.markdownManager) {
                this.app.markdownManager.refreshFiles({ force: false });
            }
        } else {
            // Workspace, coder, and CWD are all the same; only the session
            // may have changed.
            this.app.sessionsManager.highlightActiveSession(newTab.sessionId);
            if (this.app.markdownManager) {
                this.app.markdownManager.refreshFiles({
                    force: false,
                    silent: true,
                });
            }
        }
        return false;
    }

    togglePinTab(paneId: string) {
        const tab = this.tabs.get(paneId);
        if (!tab) return;

        tab.pinned = !tab.pinned;
        if (tab.pinned) {
            tab.tabEl.classList.add('pinned');
        } else {
            tab.tabEl.classList.remove('pinned');
        }

        // Sync with backend API.
        this.syncBackendPin(paneId, tab.pinned);

        this.saveTabsState();
    }

    syncBackendPin(paneId: string, pinned: boolean) {
        fetch(`/api/terminals/${paneId}/pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pinned: pinned }),
        })
            .then((response) => response.text())
            .catch((err) =>
                console.error('[term] Failed to sync pin on backend:', err),
            );
    }

    syncBackendMark(paneId: string, marked: boolean) {
        fetch(`/api/terminals/${paneId}/mark`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ marked: marked }),
        }).catch((err) =>
            console.error('[term] Failed to sync mark on backend:', err),
        );
    }

    _setTabTitle(tabInfo: TabInfo, title: string) {
        if (!tabInfo || typeof title !== 'string') return false;
        const changed = tabInfo.title !== title;
        tabInfo.title = title;
        const titleEl = tabInfo.tabEl?.querySelector('.tab-title');
        // A native update changes stored state while the editor owns the
        // label node; never replace or overwrite that draft.
        if (titleEl && titleEl.tagName !== 'INPUT') {
            titleEl.textContent = title;
            titleEl.classList.toggle('marked', !!tabInfo.marked);
        }
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();
        if (
            this._hieroPreview?.classList.contains('visible') &&
            this._hieroPreviewSourceEl === tabInfo.tabEl
        ) {
            this._showHieroPreview(tabInfo.tabEl);
        }
        return changed;
    }

    openTabRenamer(paneId: string, titleEl: HTMLElement) {
        const tab = this.tabs.get(paneId);
        if (!tab || (tab.isChatRpc && tab.piMode === 'psi')) return;
        const openingTitle = tab.title || '';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'rename-input tab-title';
        input.value = openingTitle;
        titleEl.replaceWith(input);
        input.focus({ preventScroll: true });
        input.select();

        const restoreLatestTitle = () => {
            const span = document.createElement('span');
            span.className = `tab-title ${tab.marked ? 'marked' : ''}`;
            input.replaceWith(span);
            this._setTabTitle(tab, tab.title || '');
        };
        let done = false;
        const commit = () => {
            if (done) return;
            done = true;
            const next = input.value.trim();
            const latestTitle = tab.title || '';
            if (next && next !== openingTitle && next !== latestTitle) {
                if (tab.isReview || tab.isKanban) {
                    // Review and Kanban tabs own their own titles; no
                    // backend sync.
                    this._setTabTitle(tab, next);
                } else if (tab.isChatRpc) {
                    // Pi RPC keeps the current label until Pi's native
                    // session_info_changed event reaches the backend.
                    rpcChatSetName(paneId, next).catch((error) =>
                        console.error(
                            '[term] Failed to rename Pi RPC session:',
                            error,
                        ),
                    );
                    this.app?.sessionsManager?.loadSessions?.();
                } else if (tab.coder === 'pi') {
                    // The backend sends one native /name command. Keep the
                    // current label until file-backed native state confirms it.
                    this.syncBackendTitle(paneId, next).catch(() => {});
                    setTimeout(() => {
                        this.app?.sessionsManager?.loadSessions?.();
                    }, 600);
                } else {
                    this._setTabTitle(tab, next);
                    this.syncBackendTitle(paneId, next).catch(() => {});
                }
            }
            restoreLatestTitle();
        };
        const cancel = () => {
            if (done) return;
            done = true;
            restoreLatestTitle();
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commit();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                cancel();
            }
        });
        input.addEventListener('blur', commit);
    }

    syncBackendTitle(paneId: string, title: string) {
        return fetch(`/api/terminals/${paneId}/title`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title }),
        })
            .then((response) => {
                if (!response.ok) {
                    throw new Error(
                        `HTTP ${response.status} renaming terminal`,
                    );
                }
                return response;
            })
            .catch((err) => {
                console.error('[term] Failed to sync title on backend:', err);
                throw err;
            });
    }

    // Soft-close: when the user clicks × on a tab, the tab leaves the
    // visible strip for SOFT_CLOSE_GRACE_MS and appears in the tab-list
    // dropdown with an Undo action. The PTY stays alive until the grace
    // expires, so an accidental close remains recoverable without making
    // the real tab bar noisy.
    //
    // Closing the active tab selects the nearest surviving tab, but that
    // programmatic selection preserves the current project/worktree. Only
    // an explicit user tab selection is allowed to change the sidebar.
    //
    // MAX_SOFT_CLOSED_TABS bounds the grace memory footprint. Past that,
    // the oldest closing tab is finalized immediately.
    static SOFT_CLOSE_GRACE_MS = 3000;
    static MAX_SOFT_CLOSED_TABS = 3;

    closeTab(paneId: string) {
        const tab = this.tabs.get(paneId);
        if (!tab) return;

        // If already soft-closing, the user clicked × again - treat it as
        // "I really mean it" and finalize immediately. They can still
        // click Undo in the toast within the grace window if it changed
        // their mind, but normally this just shortens the grace.
        if (tab.softClosing) {
            this.finalizeCloseTab(paneId);
            return;
        }

        this.softCloseTab(paneId);
    }

    // Mark tab as soft-closing: strip entry fades, × swaps to ↻, a tiny
    // countdown pill appears on the strip so the user can see how long
    // they have to undo. The PTY is NOT killed yet — if the user clicks
    // ↻, or the "Undo" button in the toast, the tab is restored.
    //
    // A closing tab is hidden from the strip while it remains recoverable
    // during the undo grace. An active close selects a visible survivor;
    // undo restores the tab through ordinary selection. After the 3s grace
    // (or × twice), the closing tab is finalized.
    softCloseTab(paneId: string) {
        const tab = this.tabs.get(paneId);
        if (!tab || tab.softClosing) return;
        this.app?.removeReadyPane?.(paneId);

        const wasActive = this.activePaneId === paneId;
        tab.softClosing = true;
        tab.softCloseStartedAt = Date.now();
        tab.tabEl.classList.add('soft-closed');

        // Cap: if too many closing tabs exist, finalize the oldest. This
        // keeps the dropdown bounded and the grace memory footprint small.
        const softTabs = Array.from(this.tabs.values()).filter(
            (t) => t.softClosing,
        );
        if (softTabs.length > TabManager.MAX_SOFT_CLOSED_TABS) {
            softTabs.sort(
                (a, b) =>
                    (a.softCloseStartedAt || 0) - (b.softCloseStartedAt || 0),
            );
            this.finalizeCloseTab(softTabs[0].paneId);
            if (!this.tabs.has(paneId)) return;
        }

        this._startSoftCloseCountdown(tab);

        // Closing the active tab selects and synchronizes a visible survivor.
        if (wasActive) this._selectTabAfterClose(paneId);

        // Undo toast for all soft-closes. The dropdown is the durable
        // recovery affordance; the toast remains a quick shortcut.
        if (this.app?.showToast) {
            const toastEl = this.app.showToast(
                `Closed "${tab.title || tab.coder || 'tab'}"`,
                {
                    type: 'info',
                    title: 'Tab closed',
                    duration: TabManager.SOFT_CLOSE_GRACE_MS,
                    action: {
                        text: 'Undo',
                        callback: () => this.undoCloseTab(paneId),
                    },
                },
            );
            tab.softCloseToast = toastEl;
        }

        tab.softCloseTimer = setTimeout(() => {
            this.finalizeCloseTab(paneId);
        }, TabManager.SOFT_CLOSE_GRACE_MS);
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();
        // An open hostname list stays open across strip-× soft-close:
        // closing rows must lose their cues and unread priority at once.
        this._refreshHostnameTabsDropdown?.();
    }

    _selectTabAfterClose(paneId: string) {
        if (this.activePaneId !== paneId) return;
        const ordered = Array.from(this.tabs.values());
        const currentIndex = ordered.findIndex((tab) => tab.paneId === paneId);
        let nextTab = null;
        for (let offset = 1; offset < ordered.length; offset += 1) {
            const candidate = ordered[(currentIndex + offset) % ordered.length];
            if (candidate && !candidate.softClosing) {
                nextTab = candidate;
                break;
            }
        }
        if (nextTab) {
            this.hideEmptyState?.();
            this.switchTab(nextTab.paneId);
            return;
        }

        // No visible survivor remains. Leave the closing tabs recoverable in
        // the dropdown, but show the normal empty state during the grace.
        const tab = this.tabs.get(paneId);
        // Soft-close keeps socket and bridge state alive for Undo, so revoke
        // the pending Thinking operation or it still owns the restored context.
        if (tab?.coder === 'pi') this._invalidatePiBridgeThinking(tab, false);
        tab?.tabEl?.classList.remove('active');
        tab?.termContainer?.classList.remove('active');
        this.activePaneId = null;
        this._closePiRpcDropups?.(true);
        this._setPiRpcActionVisibility?.(null);
        this.inputBarContainer?.classList.add('hidden');
        this.presetsContainer?.replaceChildren();
        this.presetsContainer?.classList.add('hidden');
        syncPiSubagentStrip('');
        this.renderPiRpcStatusBar?.();
        this.showEmptyState?.();
        this.updateDocumentTitle?.();
        this.saveTabsState?.();
    }

    _softCloseRemainingSeconds(tab: TabInfo) {
        const startedAt = tab.softCloseStartedAt || Date.now();
        return Math.max(
            0,
            Math.ceil(
                (TabManager.SOFT_CLOSE_GRACE_MS - (Date.now() - startedAt)) /
                    1000,
            ),
        );
    }

    _updateClosingTabCountdown(tab: TabInfo) {
        const dropdown = document.getElementById('tab-overflow-dropdown');
        if (!dropdown || dropdown.classList.contains('hidden')) return;
        for (const row of dropdown.querySelectorAll(
            '.tab-overflow-closing-row',
        )) {
            if ((row as HTMLElement).dataset.paneId !== tab.paneId) continue;
            const countdown = row.querySelector(
                '.tab-overflow-closing-countdown',
            );
            if (countdown) {
                countdown.textContent = `Closing in ${this._softCloseRemainingSeconds(tab)}s`;
            }
            break;
        }
    }

    // Keep the closing-tab row current while its dropdown is open. When the
    // dropdown is closed, its next render computes the remaining time fresh.
    _startSoftCloseCountdown(tab: TabInfo) {
        const tick = () => {
            this._updateClosingTabCountdown(tab);
            if (this._softCloseRemainingSeconds(tab) <= 0) {
                this._stopSoftCloseCountdown(tab);
            }
        };
        tick();
        tab.softCloseCountdownTimer = setInterval(tick, 250);
    }

    _stopSoftCloseCountdown(tab: TabInfo) {
        if (tab.softCloseCountdownTimer) {
            clearInterval(tab.softCloseCountdownTimer);
            tab.softCloseCountdownTimer = null;
        }
        this.updateTabOverflow?.();
    }

    // Reverse a soft-close: cancel the timer, restore the strip entry,
    // and explicitly select the tab. Explicit Undo is a normal user
    // selection, so it is allowed to restore that tab's project context.
    undoCloseTab(paneId: string) {
        const tab = this.tabs.get(paneId);
        if (!tab?.softClosing) return;

        if (tab.softCloseTimer) {
            clearTimeout(tab.softCloseTimer);
            tab.softCloseTimer = null;
        }
        if (tab.softCloseToast) {
            const toastEl = tab.softCloseToast;
            tab.softCloseToast = null;
            if (typeof this.app?.dismissToast === 'function') {
                this.app.dismissToast(toastEl);
            } else {
                toastEl.classList.remove('show');
                setTimeout(() => toastEl.remove?.(), 200);
            }
        }
        this._stopSoftCloseCountdown(tab);

        tab.softClosing = false;
        tab.softCloseStartedAt = null;
        tab.tabEl.classList.remove('soft-closed');
        if (this.activePaneId === null) this.hideEmptyState?.();

        this.switchTab(paneId, { userInitiated: true });
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();
    }

    disposeTabClient(paneId: string, { preserveStorage = false } = {}) {
        const tab = this.tabs.get(paneId);
        if (!tab) return;
        this._slashMenu?.onSocketLost(tab);
        if (!preserveStorage) this.app?.removeReadyPane?.(paneId);
        tab.finalizing = true;
        this._clearReaderAnchor(tab);

        // The pending native Compact waiter is pane-keyed, so a closed
        // pane must drop it here or a later tab on the same pane id
        // inherits "Compacting…" from this one.
        this._invalidatePiBridgeCompact?.(tab);
        // A closed pane drops the Reload waiter too; a stored
        // marker revalidates against the next press's target.
        this._invalidatePiBridgeReload?.(tab);
        // A pending repaint episode dies with the pane: its timer must
        // not reconnect or paint after the tab is gone.
        this._finishRecoveryEpisode(tab);
        tab._panelObserver?.disconnect();
        if (
            tab._panelFitRAF != null &&
            typeof cancelAnimationFrame === 'function'
        ) {
            cancelAnimationFrame(tab._panelFitRAF);
        }
        tab._panelFitRAF = null;

        if (tab._openFallbackTimer) {
            clearTimeout(tab._openFallbackTimer);
            tab._openFallbackTimer = null;
        }
        if (tab._ckptTimer) {
            clearTimeout(tab._ckptTimer);
            tab._ckptTimer = null;
        }
        if (tab._writeRetryTimer) {
            clearTimeout(tab._writeRetryTimer);
            tab._writeRetryTimer = null;
        }
        // A burst that is still open owns a reveal timer and a pill; both
        // have to go with the pane.
        if (
            tab._burstPaintSkip !== undefined ||
            tab._burstPaintSkipEl ||
            tab._burstRevealTimer ||
            tab._burstMaxTimer
        ) {
            this._endBurstPaintSkip(tab, false);
        }
        if (tab.spamInterval) {
            clearInterval(tab.spamInterval);
            tab.spamInterval = null;
        }
        if (tab.stopSpamTimeout) {
            clearTimeout(tab.stopSpamTimeout);
            tab.stopSpamTimeout = null;
        }

        if (tab.softCloseTimer) {
            clearTimeout(tab.softCloseTimer);
            tab.softCloseTimer = null;
        }
        if (tab.softCloseToast) {
            const toastEl = tab.softCloseToast;
            tab.softCloseToast = null;
            if (typeof this.app?.dismissToast === 'function') {
                this.app.dismissToast(toastEl);
            } else {
                toastEl.classList.remove('show');
                setTimeout(() => toastEl.remove?.(), 200);
            }
        }
        this._stopSoftCloseCountdown?.(tab);

        if (tab.coder === 'pi-rpc' && typeof destroyRpcChat === 'function') {
            destroyRpcChat(tab.paneId);
        }

        if (tab.autoReconnectTimer) {
            clearTimeout(tab.autoReconnectTimer);
            tab.autoReconnectTimer = null;
        }
        if (tab.reconnectStableTimer) {
            clearTimeout(tab.reconnectStableTimer);
            tab.reconnectStableTimer = null;
        }
        if (tab.reconnectWatchdogTimer) {
            clearTimeout(tab.reconnectWatchdogTimer);
            tab.reconnectWatchdogTimer = null;
        }
        if (tab._slowReconnectTimer) {
            clearTimeout(tab._slowReconnectTimer);
            tab._slowReconnectTimer = null;
        }
        tab._credentialWait = false;
        tab._paneProbe = null;
        tab._restartInFlight = false;

        try {
            if (tab.ws) tab.ws.close?.();
        } catch (e) {
            console.error('[tab] WS close error:', e);
        }

        try {
            if (tab.term) tab.term.dispose();
        } catch (e) {
            console.error('[tab] Term dispose error:', e);
        }
        this._dropRedrawTrace(tab);

        try {
            if (tab.tabEl) tab.tabEl.remove();
            if (tab.termContainer) tab.termContainer.remove();
        } catch (e) {
            console.error('[tab] DOM removal error:', e);
        }

        if (this.app?.kanbanManager && tab.isKanban) {
            // A detach that preserves storage is a backend switch, not a
            // closed tab: the board keeps its place.
            this.app.kanbanManager.cleanup?.({
                preserveOpenFlag: preserveStorage,
            });
        }
        if (this.app?.reviewManager && tab.isReview) {
            this.app.reviewManager.cleanup?.();
        }

        if (tab.coder === 'pi-rpc' && this.activePaneId === paneId) {
            this._piRpcResetPending?.delete(paneId);
            this._closePiRpcDropups?.(true);
        }

        const wasPiRpc = tab.coder === 'pi-rpc';
        // The pane is leaving the map, so bridge Thinking ownership goes with
        // it; a stuck pending would block the Thinking controls elsewhere.
        this._invalidatePiBridgeThinking(tab, false);
        this._clearPiRpcModelPending(tab.paneId);
        // A detach keeps the pane and its catalog for the reconnect; only a
        // real close drops the entry.
        if (!preserveStorage)
            this._forgetPiRpcModelCache(tab.coder, tab.paneId);
        this._stopTabAutoEnter(tab);
        this.tabs.delete(paneId);

        if (!preserveStorage) {
            try {
                if (!tab.psiSend)
                    localStorage.removeItem(
                        serverKey(`phi_tab_draft_${paneId}`),
                    );
            } catch {}
            this.updateDocumentTitle?.();
            this.updateDisconnectBanner?.();
            this.saveTabsState?.();
            if (wasPiRpc) this.savePiRpcTabs?.();

            this.updateTabOverflow?.();
            this._refreshOverflowDropdown?.();
            if (document.body?.classList?.contains('show-tab-shortcuts')) {
                this.updateTabShortcutHints?.(true);
            }

            if (this.tabs.size === 0) {
                this.activePaneId = null;
                this._setPiRpcActionVisibility?.(null);
                this._closePiRpcDropups?.(true);
                this.updateAgyAutoEnterUI(null);
                this.inputBarContainer?.classList?.add('hidden');
                this.presetsContainer?.replaceChildren?.();
                this.presetsContainer?.classList?.add('hidden');
                this.renderPiRpcStatusBar?.();
                this.showEmptyState?.();
                if (this.app?.markdownManager) {
                    this.app.markdownManager.refreshFiles?.({ force: true });
                }
            } else if (this.activePaneId === paneId) {
                const survivor = Array.from(this.tabs.values()).find(
                    (candidate) => !candidate.softClosing,
                );
                if (survivor) {
                    this.switchTab?.(survivor.paneId);
                }
            }
        }
    }

    // Actually kill the PTY, close WS, dispose term, drop from Map.
    // Called by the grace timer, by the cap-forced finalize, or by
    // closeTab's "user clicked × twice" path. Idempotent: a single
    // setTimeout + cap-forced-finalize-from-the-newest-close + a
    // double-× click can all race for the same pane; this is
    // guarded so DELETE fires exactly once per tab.
    finalizeCloseTab(
        paneId: string,
        { backendId }: { backendId?: string } = {},
    ) {
        const tab = this.tabs.get(paneId);
        if (!tab) return;
        // Re-entry guard: if finalization is already in progress (from
        // another entry point), don't fire a second DELETE or run the
        // cleanup twice. We use this flag instead of relying on
        // tabs.delete() as the gate, because the delete happens *after*
        // the fetch — the second caller would otherwise race the first.
        if (tab.finalizing) return;
        tab.finalizing = true;

        // Kill the server-side PTY process. We previously swallowed
        // failures with .catch(() => {}) — that hid the actual user
        // bug ("process never gets closed"). Now we surface non-2xx and
        // network errors as a toast so the user knows the PTY may still
        // be alive on the server (e.g. a race with another tab close,
        // network blip, or 5xx). The 30-min detach grace timer is the
        // server-side backstop either way.
        if (tab.coder !== 'pi-rpc' && !tab.isKanban && !tab.isReview) {
            const capturedToast = (
                typeof this.app?.captureToastContext === 'function'
                    ? this.app.captureToastContext()
                    : typeof this.app?.showToast === 'function'
                      ? (message: string, options: ToastOptions) =>
                            this.app.showToast(message, options)
                      : null
            ) as ((message: string, options?: ToastOptions) => unknown) | null;
            const targetBackend = backendId || getEmbeddedProfileId();
            const init = targetBackend
                ? {
                      method: 'DELETE',
                      headers: { 'X-Phi-Backend': targetBackend },
                  }
                : { method: 'DELETE' };
            fetch(`/api/terminals/${paneId}`, init)
                .then((res) => {
                    if (!res.ok && res.status !== 404) {
                        // 404 is fine — it just means another caller already
                        // killed the instance. Anything else (5xx, network,
                        // CORS) is worth telling the user about.
                        throw new Error(`DELETE returned ${res.status}`);
                    }
                })
                .catch((err) => {
                    console.error('[tab] failed to kill PTY for', paneId, err);
                    capturedToast?.(
                        `Could not close "${tab.title || paneId}" on the server — the underlying process may still be running. Try "Restart phi" if it persists.`,
                        { type: 'error', duration: 8000 },
                    );
                });
        }

        this.disposeTabClient(paneId, { preserveStorage: false });
    }

    flushPendingCloses(backendId: string | undefined) {
        for (const tab of Array.from(this.tabs.values())) {
            if (tab.softClosing) {
                this.finalizeCloseTab(tab.paneId, { backendId });
            }
        }
    }

    detachAll({ flushBackendId }: { flushBackendId?: string } = {}) {
        this.saveActiveDraft?.();
        this.flushPendingCloses(flushBackendId);
        for (const paneId of Array.from(this.tabs.keys())) {
            this.disposeTabClient(paneId, { preserveStorage: true });
        }
        this.activePaneId = null;
        this.updateAgyAutoEnterUI(null);
        this.inputBarContainer?.classList?.add('hidden');
        this.presetsContainer?.replaceChildren?.();
        this.presetsContainer?.classList?.add('hidden');
        this._closePiRpcDropups?.(true);
        syncPiSubagentStrip?.('');
        this.renderPiRpcStatusBar?.();
        this.updateDocumentTitle?.();
        this.updateDisconnectBanner?.();
        this.updateTabOverflow?.();
        this._refreshOverflowDropdown?.();
        this.showEmptyState?.();
    }

    // Closing-tab selection is handled immediately by _selectTabAfterClose;
    // the grace timer only finalizes the already-hidden tab.

    showEmptyState() {
        const el = document.getElementById('empty-state');
        if (el) {
            el.classList.remove('hidden');
            const hostDisplay = document.getElementById('empty-state-hostname');
            if (hostDisplay) {
                hostDisplay.innerText = this.app.hostname || 'Localhost';
            }
        }
    }

    hideEmptyState() {
        const el = document.getElementById('empty-state');
        if (el) el.classList.add('hidden');
    }

    // ---- Tab list selector + workspace grouping --------------------
    //
    // The tab-list button stays available for all open tabs and the
    // separate Closing tabs section; its tooltip reports clipping.

    updateTabOverflow() {
        const strip = document.getElementById('tabs-container');
        const btn = document.getElementById('tab-overflow-btn');
        if (!strip || !btn) return;

        const closingCount = Array.from(this.tabs?.values?.() || []).filter(
            (tab) => tab.softClosing,
        ).length;
        // Count live tabs whose right edge is clipped. Soft-closed tabs
        // remain in the DOM to preserve their order, but are not strip tabs.
        const stripRect = strip.getBoundingClientRect();
        let hiddenCount = 0;
        for (const tabEl of strip.querySelectorAll('.tab')) {
            if (tabEl.classList.contains('soft-closed')) continue;
            const tabRect = tabEl.getBoundingClientRect();
            if (tabRect.left >= stripRect.right - 1) hiddenCount += 1;
            else if (
                tabRect.right > stripRect.right + 1 &&
                tabRect.left > stripRect.left &&
                tabRect.right - stripRect.right > tabRect.width / 2
            ) {
                hiddenCount += 1;
            }
        }

        const details = [];
        if (hiddenCount > 0)
            details.push(
                `${hiddenCount} more tab${hiddenCount === 1 ? '' : 's'}`,
            );
        if (closingCount > 0)
            details.push(
                `${closingCount} closing tab${closingCount === 1 ? '' : 's'}`,
            );
        const label = details.length
            ? `Show tab list (${details.join(', ')})`
            : 'Show tab list';
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute(
            'aria-expanded',
            btn.getAttribute('aria-expanded') === 'true' ? 'true' : 'false',
        );
    }

    // ----- Hover preview card -------------------------------------------------
    //
    // A single shared element (#tab-hiero-preview, appended to <body>) shows
    // the hieroglyph large with the worktree label and full path when the
    // user mouses over a tab. Lets users identify which worktree a tab
    // belongs to without reading the path - especially useful after
    // we moved the pool from 12 generic glyphs to 96 distinct Egyptian
    // hieroglyphs, where each glyph is much more memorable.
    _initHieroPreview() {
        if (this._hieroPreview) return;
        const el = document.createElement('div');
        el.className = 'tab-hiero-preview';
        el.id = 'tab-hiero-preview';
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = `
            <div class="tab-hiero-preview-glyph"></div>
            <div class="tab-hiero-preview-title"></div>
            <div class="tab-hiero-preview-label"></div>
            <div class="tab-hiero-preview-path"></div>
            <div class="tab-hiero-preview-count"></div>
            <div class="tab-hiero-preview-status"></div>
        `;
        document.body.appendChild(el);
        this._hieroPreview = el;
        this._hieroPreviewSourceEl = null;
        this._hieroPreviewGlyph = el.querySelector(
            '.tab-hiero-preview-glyph',
        ) as HTMLElement;
        this._hieroPreviewTitle = el.querySelector(
            '.tab-hiero-preview-title',
        ) as HTMLElement;
        this._hieroPreviewLabel = el.querySelector(
            '.tab-hiero-preview-label',
        ) as HTMLElement;
        this._hieroPreviewPath = el.querySelector(
            '.tab-hiero-preview-path',
        ) as HTMLElement;
        this._hieroPreviewCount = el.querySelector(
            '.tab-hiero-preview-count',
        ) as HTMLElement;
        this._hieroPreviewStatus = el.querySelector(
            '.tab-hiero-preview-status',
        ) as HTMLElement;

        // Event delegation on the tabs container - one listener, works for
        // every tab and any tab created later (event bubbles up).
        if (this.tabsContainer) {
            // relatedTarget guard: mouseover/mouseout fire on every
            // child-boundary crossing inside a tab; only react when the
            // pointer actually enters/leaves the tab, so the preview
            // (and its shimmer) doesn't replay on intra-tab movement.
            this.tabsContainer.addEventListener('mouseover', (e) => {
                const target = e.target as Element | null;
                const tabEl = target?.closest<HTMLElement>('.tab');
                const related = e.relatedTarget as Node | null;
                if (tabEl && !tabEl.contains(related))
                    this._showHieroPreview(tabEl);
            });
            this.tabsContainer.addEventListener('mouseout', (e) => {
                const target = e.target as Element | null;
                const tabEl = target?.closest('.tab');
                const related = e.relatedTarget as Node | null;
                if (tabEl && !tabEl.contains(related)) this._hideHieroPreview();
            });
        }
        // Sidebar worktree headers also drive the preview: hovering a
        // worktree section in the left panel shows a medium-sized glyph
        // so users can verify the right worktree before clicking.
        const sessionList = document.getElementById('session-list');
        if (sessionList) {
            sessionList.addEventListener('mouseover', (e) => {
                const target = e.target as Element | null;
                const headerEl =
                    target?.closest<HTMLElement>('.worktree-header');
                const related = e.relatedTarget as Node | null;
                if (headerEl && !headerEl.contains(related))
                    this._showWorktreeHieroPreview(headerEl);
            });
            sessionList.addEventListener('mouseout', (e) => {
                const target = e.target as Element | null;
                const headerEl =
                    target?.closest<HTMLElement>('.worktree-header');
                const related = e.relatedTarget as Node | null;
                if (headerEl && !headerEl.contains(related))
                    this._hideHieroPreview();
            });
        }
        // Hide on scroll/resize so the preview never lags behind a moved tab.
        // Cheap idempotent hide; cheap idempotent show on next mouseover.
        window.addEventListener('scroll', () => this._hideHieroPreview(), true);
        window.addEventListener('resize', () => this._hideHieroPreview());
    }

    // Show the preview for a tab. Anchor: below the tab (default large size).
    _showHieroPreview(tabEl: HTMLElement) {
        const p = this._hieroPreview;
        if (!p) return;
        const paneId = tabEl.dataset.paneId ?? '';
        const tab = this.tabs.get(paneId);
        // Even if we don't have a tab record yet (mid-createTab), we can
        // still show what we know from the DOM data attributes.
        const glyph = tabEl.dataset.worktreeGlyph || '◆';
        const label = (tab && this.getProjectWorktreeLabel(tab.cwd)) || '—';
        const path = tab?.cwd || tabEl.dataset.cwd || '';

        // Title read at hover-time, never stashed, so renames and truncated
        // tab strips always resolve to the current full title. Mid-createTab
        // the Map entry doesn't exist yet - the .tab-title span does.
        const titleSpan = tabEl.querySelector('.tab-title');
        const titleText =
            tab?.title || (titleSpan ? titleSpan.textContent : '');

        // Live status line - coder-agnostic, from the client-side busy/idle
        // tracking every PTY tab gets (isBusy set on output frames, cleared
        // by the idle sweep). Review/kanban tabs have neither field, so the
        // row stays empty and :empty CSS hides it.
        let statusText = '';
        let busy = false;
        if (tab?.isBusy) {
            busy = true;
            statusText = `● busy ${formatDurationMin(Date.now() - (tab.busyStartTime || Date.now()))}`;
        } else if (tab && typeof tab.lastOutputAt === 'number') {
            statusText = `idle · last output ${formatDurationMin(Date.now() - tab.lastOutputAt)} ago`;
        }

        // Count tabs sharing this hieroglyph - lets users see "you have
        // 3 tabs in this worktree" at a glance from the preview.
        let count = 0;
        for (const t of this.tabs.values()) {
            if (t.tabEl && t.tabEl.dataset.worktreeGlyph === glyph) count++;
        }

        this._populateHieroPreview({
            glyph,
            titleText,
            label,
            path,
            sourceEl: tabEl,
            anchor: 'below',
            size: 'large',
            countText:
                count > 1
                    ? `${count} tabs in this worktree`
                    : count === 1
                      ? '1 tab in this worktree'
                      : '',
            statusText,
            busy,
        });
    }

    // Show the preview for a sidebar worktree header. Anchor: right of the
    // header (medium size so it doesn't compete with the tab preview for
    // visual weight).
    _showWorktreeHieroPreview(headerEl: HTMLElement) {
        const p = this._hieroPreview;
        if (!p) return;
        const section = headerEl.closest('.worktree-section');
        const path =
            (section ? section.getAttribute('data-worktree-path') : '') ?? '';
        const glyphEl = headerEl.querySelector('.worktree-section-glyph');
        const glyph = glyphEl ? glyphEl.textContent : '◆';
        const nameEl = headerEl.querySelector('.worktree-name');
        const label = nameEl
            ? nameEl.textContent
            : path
              ? path.split(/[/\\]/).pop()
              : '—';

        // How many tabs would land in this worktree if opened here? Lets
        // the user gauge whether the worktree already has a session
        // before clicking. Cheap: just count open tabs whose cwd matches.
        let count = 0;
        if (path) {
            for (const t of this.tabs.values()) {
                if (t.cwd === path) count++;
            }
        }
        this._populateHieroPreview({
            glyph,
            label,
            path,
            sourceEl: headerEl,
            anchor: 'right',
            size: 'medium',
            countText:
                count > 0
                    ? `${count} tab${count === 1 ? '' : 's'} open in this worktree`
                    : 'no tabs open in this worktree',
        });
    }

    // Common populate + show path. Sets the card text + position based
    // on anchor (below|right) and size (large|medium). titleText/statusText
    // are tab-hover-only; worktree headers leave them empty and the rows
    // collapse via :empty CSS.
    _populateHieroPreview({
        glyph,
        titleText,
        label,
        path,
        sourceEl,
        anchor,
        size,
        countText,
        statusText,
        busy,
    }: {
        glyph: string | null;
        titleText?: string;
        label: string | null | undefined;
        path: string;
        sourceEl: HTMLElement;
        anchor: string;
        size: string;
        countText?: string;
        statusText?: string;
        busy?: boolean;
    }) {
        const p = this._hieroPreview;
        if (!p) return;
        if (isCoarseViewport()) {
            this._hideHieroPreview();
            return;
        }

        // Toggle the size modifier. Only one size at a time so the
        // transition between sources is clean (e.g., user hovers a
        // tab then a worktree header).
        p.classList.toggle('tab-hiero-preview-medium', size === 'medium');
        p.classList.toggle('is-busy', !!busy);

        this._hieroPreviewSourceEl = sourceEl;
        this._hieroPreviewGlyph.textContent = glyph;
        this._hieroPreviewTitle.textContent = titleText || '';
        this._hieroPreviewLabel.textContent = label || '—';
        this._hieroPreviewPath.textContent = path || '';
        this._hieroPreviewCount.textContent = countText || '';
        this._hieroPreviewStatus.textContent = statusText || '';

        // Position. Fixed positioning uses viewport coords, so we don't
        // need to account for scroll. Both anchors clamp so the card
        // never leaves the viewport.
        const rect = sourceEl.getBoundingClientRect();
        if (anchor === 'right') {
            const left = rect.right + 8;
            const maxLeft = window.innerWidth - 260;
            p.style.left = `${Math.min(maxLeft, left)}px`;
            p.style.top = `${Math.max(8, rect.top)}px`;
            // Worktree side: card is medium so its width is mostly
            // content-driven; CSS caps at 260px.
            p.style.minWidth = '';
        } else {
            // below
            p.style.left = `${Math.max(8, Math.min(window.innerWidth - 200, rect.left))}px`;
            p.style.top = `${rect.bottom + 8}px`;
            // Tabs vary in width; widen the card a bit so the long
            // paths don't wrap awkwardly. CSS caps at 320px.
            p.style.minWidth = `${Math.max(180, rect.width)}px`;
        }

        // Re-trigger the shimmer keyframe by clearing and re-setting
        // animation - forces a reflow so the animation restarts each
        // hover instead of only playing on first show.
        const glyphEl = this._hieroPreviewGlyph as HTMLElement;
        glyphEl.style.animation = 'none';
        void glyphEl.offsetWidth;
        glyphEl.style.animation = '';

        p.classList.add('visible');
    }

    _hideHieroPreview() {
        if (this._hieroPreview) {
            this._hieroPreview.classList.remove('visible');
        }
        this._hieroPreviewSourceEl = null;
    }

    _refreshOverflowDropdown() {
        if (!this._overflowDropdownHidden()) {
            this._buildOverflowDropdown({ preserveState: true });
        }
        const drawer = document.getElementById('sidebar-panel');
        if (
            drawer?.classList.contains('drawer-open') &&
            drawer.dataset.panelMode === 'tabs'
        ) {
            this._buildDrawerTabsBody({ preserveState: true });
        }
    }

    // The mobile drawer renders the same grouped tree as the desktop
    // dropdown. One owner for the target and its close callback, so a row
    // tap can never fall through to _closeOverflowDropdown().
    _buildDrawerTabsBody({
        preserveState = false,
    }: {
        preserveState?: boolean;
    } = {}) {
        const body = document.getElementById('drawer-tabs-body');
        if (!body) return null;
        return this._buildOverflowDropdown({
            preserveState,
            target: body,
            onClose: () =>
                document
                    .getElementById('sidebar-panel')
                    ?.classList.remove('drawer-open'),
        });
    }

    // Builds the shared ● completion-attention marker for tab-list rows
    // and tree summaries. The strip indicator in _setTabAttention predates
    // this helper and keeps its own construction.
    _makeAttentionMarker(className: string, label: string) {
        const marker = document.createElement('span');
        marker.className = className;
        marker.textContent = '●';
        marker.setAttribute('role', 'img');
        marker.setAttribute('aria-label', label);
        return marker;
    }

    _buildOverflowDropdown({
        preserveState = false,
        target = null,
        onClose = null,
    }: {
        preserveState?: boolean;
        target?: HTMLElement | null;
        onClose?: (() => void) | null;
    } = {}) {
        const dropdown =
            target || document.getElementById('tab-overflow-dropdown');
        if (!dropdown) return null;
        const close = onClose || (() => this._closeOverflowDropdown());

        const collapsedKeys = new Set();
        let savedScrollTop = 0;
        let focusedKey = null;
        let focusedPopup = false;
        if (preserveState) {
            savedScrollTop = dropdown.scrollTop;
            for (const disclosure of dropdown.querySelectorAll<HTMLDetailsElement>(
                'details[data-overflow-group-key]',
            )) {
                if (!disclosure.open) {
                    collapsedKeys.add(
                        disclosure.dataset.overflowGroupKey ?? '',
                    );
                }
            }
            const active = document.activeElement;
            if (active && dropdown.contains(active)) {
                focusedPopup = active === dropdown;
                focusedKey =
                    (active as HTMLElement).dataset.overflowFocusKey || null;
            }
        }

        dropdown.replaceChildren();
        const entries = Array.from(this.tabs?.entries?.() || []);
        const faviconFor = (tab: TabInfo) =>
            (tab as TabInfo & { faviconUrl?: string }).faviconUrl ||
            tab.tabEl?.querySelector('.tab-favicon')?.getAttribute('src') ||
            '';
        const appendHeader = (
            iconText: string,
            labelText: string,
            itemCount: number,
            extra = '',
        ) => {
            const header = document.createElement('div');
            header.className = `tab-overflow-dropdown-group${extra}`;
            const icon = document.createElement('span');
            icon.className = 'tab-overflow-dropdown-group-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = iconText;
            const text = document.createElement('span');
            text.textContent = labelText;
            const count = document.createElement('span');
            count.className = 'tab-overflow-count';
            count.textContent = `${itemCount} tab${itemCount === 1 ? '' : 's'}`;
            header.append(icon, text, count);
            dropdown.appendChild(header);
        };
        const appendRow = (
            parent: HTMLElement,
            paneId: string,
            tab: TabInfo,
            { closing = false }: { closing?: boolean } = {},
        ) => {
            const row = document.createElement('div');
            row.className = `hostname-dropdown-row${closing ? ' tab-overflow-closing-row' : ''}`;
            row.dataset.paneId = paneId;
            if (!closing && paneId === this.activePaneId)
                row.classList.add('active');
            if (!closing && tab.isAttention) row.classList.add('has-attention');

            const selectBtn = document.createElement('button');
            selectBtn.type = 'button';
            selectBtn.className = 'hostname-dropdown-select-btn';
            selectBtn.dataset.overflowFocusKey = JSON.stringify([
                'select',
                paneId,
            ]);
            const faviconImg = document.createElement('img');
            faviconImg.className = 'hostname-dropdown-favicon';
            faviconImg.src = faviconFor(tab);
            faviconImg.alt = tab.coder || '';
            const titleSpan = document.createElement('span');
            titleSpan.className = 'hostname-dropdown-title';
            titleSpan.textContent = tab.title || 'Session';
            selectBtn.append(faviconImg, titleSpan);
            if (!closing && tab.isAttention) {
                selectBtn.appendChild(
                    this._makeAttentionMarker(
                        'hostname-dropdown-attention',
                        'Needs attention',
                    ),
                );
            }

            if (closing) {
                const countdown = document.createElement('span');
                countdown.className =
                    'hostname-dropdown-meta tab-overflow-closing-countdown';
                countdown.textContent = `Closing in ${this._softCloseRemainingSeconds(tab)}s`;
                selectBtn.appendChild(countdown);
                selectBtn.title = 'Undo close';
                selectBtn.addEventListener('click', () => {
                    this.undoCloseTab(paneId);
                    close();
                });
            } else {
                selectBtn.addEventListener('click', () => {
                    this.switchTab(paneId, { userInitiated: true });
                    close();
                });
            }
            row.appendChild(selectBtn);

            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'hostname-dropdown-close-btn';
            actionBtn.dataset.overflowFocusKey = JSON.stringify([
                'action',
                paneId,
            ]);
            actionBtn.textContent = closing ? '↻' : '×';
            actionBtn.title = closing ? 'Undo close' : 'Close session';
            actionBtn.setAttribute(
                'aria-label',
                closing
                    ? `Undo close ${tab.title || 'session'}`
                    : `Close ${tab.title || 'session'}`,
            );
            actionBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (closing) {
                    this.undoCloseTab(paneId);
                    close();
                } else {
                    this.closeTab(paneId);
                }
            });
            row.appendChild(actionBtn);
            parent.appendChild(row);
            return row;
        };

        const closingTabs = entries.filter(([, tab]) => tab.softClosing);
        if (closingTabs.length > 0) {
            appendHeader(
                '↻',
                'Closing tabs',
                closingTabs.length,
                ' tab-overflow-closing-group',
            );
            for (const [paneId, tab] of closingTabs) {
                appendRow(dropdown, paneId, tab, { closing: true });
            }
        }

        const liveEntries = entries.filter(([, tab]) => !tab.softClosing);
        const hasUnread = (items: Array<[string, TabInfo]>) =>
            items.some((entry) => entry[1].isAttention);
        // Unread-bearing groups first; the existing group order stays
        // secondary and each partition keeps its order (stable).
        const workspaceGroups = this._workspaceTabGroups(liveEntries).filter(
            (group) => group.entries.length > 0,
        );
        const orderedWorkspaceGroups = [
            ...workspaceGroups.filter((group) => hasUnread(group.entries)),
            ...workspaceGroups.filter((group) => !hasUnread(group.entries)),
        ];
        for (const workspaceGroup of orderedWorkspaceGroups) {
            const workspace = document.createElement('details');
            workspace.className = 'tab-overflow-workspace';
            workspace.dataset.workspace = workspaceGroup.workspace;
            workspace.dataset.overflowGroupKey = JSON.stringify([
                'workspace',
                workspaceGroup.workspace,
            ]);
            workspace.open = true;
            const workspaceSummary = document.createElement('summary');
            workspaceSummary.dataset.overflowFocusKey =
                workspace.dataset.overflowGroupKey;
            if (workspaceGroup.workspace) {
                workspaceSummary.title = workspaceGroup.workspace;
            }
            const workspaceChevron = document.createElement('span');
            workspaceChevron.className = 'tab-overflow-chevron';
            workspaceChevron.setAttribute('aria-hidden', 'true');
            workspaceChevron.textContent = '›';
            const workspaceLabel = document.createElement('span');
            workspaceLabel.className = 'tab-overflow-summary-label';
            workspaceLabel.textContent = workspaceGroup.label;
            const workspaceCount = document.createElement('span');
            workspaceCount.className = 'tab-overflow-count';
            workspaceCount.textContent = `${workspaceGroup.entries.length} tab${workspaceGroup.entries.length === 1 ? '' : 's'}`;
            workspaceSummary.append(
                workspaceChevron,
                workspaceLabel,
                workspaceCount,
            );
            if (hasUnread(workspaceGroup.entries)) {
                workspace.classList.add('has-attention');
                workspaceSummary.appendChild(
                    this._makeAttentionMarker(
                        'tab-overflow-attention',
                        'Contains tabs needing attention',
                    ),
                );
            }
            workspace.appendChild(workspaceSummary);
            dropdown.appendChild(workspace);

            const worktrees = new Map();
            for (const entry of workspaceGroup.entries) {
                const cwd = entry[1].cwd || '';
                if (!worktrees.has(cwd)) worktrees.set(cwd, []);
                worktrees.get(cwd).push(entry);
            }
            const worktreeGroups = Array.from(worktrees, ([cwd, items]) => ({
                cwd,
                items,
                label: cwd ? projectWorktreeLabel(cwd) : 'No directory',
            }));
            const worktreeLabelCounts = new Map();
            for (const group of worktreeGroups) {
                worktreeLabelCounts.set(
                    group.label,
                    (worktreeLabelCounts.get(group.label) || 0) + 1,
                );
            }

            const orderedWorktreeGroups = [
                ...worktreeGroups.filter((group) => hasUnread(group.items)),
                ...worktreeGroups.filter((group) => !hasUnread(group.items)),
            ];
            for (const worktreeGroup of orderedWorktreeGroups) {
                const cwd = worktreeGroup.cwd;
                const worktree = document.createElement('details');
                worktree.className = 'tab-overflow-worktree';
                worktree.dataset.workspace = workspaceGroup.workspace;
                worktree.dataset.cwd = cwd;
                worktree.dataset.overflowGroupKey = JSON.stringify([
                    'worktree',
                    workspaceGroup.workspace,
                    cwd,
                ]);
                worktree.open = true;
                const worktreeSummary = document.createElement('summary');
                worktreeSummary.dataset.overflowFocusKey =
                    worktree.dataset.overflowGroupKey;
                if (cwd) worktreeSummary.title = cwd;
                const chevron = document.createElement('span');
                chevron.className = 'tab-overflow-chevron';
                chevron.setAttribute('aria-hidden', 'true');
                chevron.textContent = '›';
                const glyph = document.createElement('span');
                glyph.className = 'tab-overflow-worktree-glyph';
                glyph.setAttribute('aria-hidden', 'true');
                glyph.textContent =
                    worktreeGroup.items[0][1].tabEl?.dataset.worktreeGlyph ||
                    worktreeGlyph(cwd);
                const worktreeLabel = document.createElement('span');
                worktreeLabel.className = 'tab-overflow-summary-label';
                worktreeLabel.textContent =
                    cwd && worktreeLabelCounts.get(worktreeGroup.label) > 1
                        ? cwd
                        : worktreeGroup.label;
                const worktreeCount = document.createElement('span');
                worktreeCount.className = 'tab-overflow-count';
                worktreeCount.textContent = `${worktreeGroup.items.length} tab${worktreeGroup.items.length === 1 ? '' : 's'}`;
                worktreeSummary.append(
                    chevron,
                    glyph,
                    worktreeLabel,
                    worktreeCount,
                );
                if (hasUnread(worktreeGroup.items)) {
                    worktree.classList.add('has-attention');
                    worktreeSummary.appendChild(
                        this._makeAttentionMarker(
                            'tab-overflow-attention',
                            'Contains tabs needing attention',
                        ),
                    );
                }
                worktree.appendChild(worktreeSummary);
                workspace.appendChild(worktree);
                const orderedItems = [
                    ...worktreeGroup.items.filter(
                        ([, entry]: [string, TabInfo]) => entry.isAttention,
                    ),
                    ...worktreeGroup.items.filter(
                        ([, entry]: [string, TabInfo]) => !entry.isAttention,
                    ),
                ];
                for (const [paneId, tab] of orderedItems) {
                    appendRow(worktree, paneId, tab);
                }
            }
        }

        if (entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'tab-overflow-empty';
            empty.textContent = 'No tabs open';
            dropdown.appendChild(empty);
        }

        if (preserveState) {
            for (const disclosure of dropdown.querySelectorAll<HTMLDetailsElement>(
                'details[data-overflow-group-key]',
            )) {
                disclosure.open = !collapsedKeys.has(
                    disclosure.dataset.overflowGroupKey ?? '',
                );
            }
            dropdown.scrollTop = savedScrollTop;
            if (focusedPopup) {
                dropdown.focus({ preventScroll: true });
            } else if (focusedKey) {
                const matching = Array.from(
                    dropdown.querySelectorAll<HTMLElement>(
                        '[data-overflow-focus-key]',
                    ),
                ).find(
                    (element) =>
                        element.dataset.overflowFocusKey === focusedKey,
                );
                const isVisible = (element: Element) => {
                    for (
                        let ancestor = element.parentElement;
                        ancestor && ancestor !== dropdown;
                        ancestor = ancestor.parentElement
                    ) {
                        if (
                            ancestor instanceof HTMLDetailsElement &&
                            !ancestor.open &&
                            !(
                                element instanceof HTMLElement &&
                                element.tagName === 'SUMMARY' &&
                                element.parentElement === ancestor
                            )
                        ) {
                            return false;
                        }
                    }
                    return true;
                };
                if (matching && isVisible(matching)) {
                    matching.focus({ preventScroll: true });
                } else {
                    const visible = (element: Element) => isVisible(element);
                    const liveRows = Array.from(
                        dropdown.querySelectorAll(
                            '.hostname-dropdown-row:not(.tab-overflow-closing-row)',
                        ),
                    ).filter(visible);
                    const activeRow = liveRows.find((row) =>
                        row.classList.contains('active'),
                    );
                    const fallback =
                        activeRow?.querySelector(
                            '.hostname-dropdown-select-btn',
                        ) ||
                        liveRows[0]?.querySelector(
                            '.hostname-dropdown-select-btn',
                        ) ||
                        Array.from(
                            dropdown.querySelectorAll<HTMLElement>(
                                '.tab-overflow-closing-row .hostname-dropdown-select-btn',
                            ),
                        ).find(visible) ||
                        dropdown;
                    (fallback as HTMLElement).focus({ preventScroll: true });
                }
            }
        }
        return dropdown;
    }

    _overflowDropdownHidden() {
        const dd = document.getElementById('tab-overflow-dropdown');
        return !dd || dd.classList.contains('hidden');
    }

    _focusOverflowDropdownOnOpen(dropdown: HTMLElement) {
        const activeRow = dropdown.querySelector(
            '.hostname-dropdown-row.active:not(.tab-overflow-closing-row)',
        );
        const firstLiveRow = dropdown.querySelector(
            '.hostname-dropdown-row:not(.tab-overflow-closing-row)',
        );
        const undoButton = dropdown.querySelector<HTMLElement>(
            '.tab-overflow-closing-row .hostname-dropdown-select-btn',
        );
        const row = activeRow || firstLiveRow;
        const target =
            row?.querySelector<HTMLElement>('.hostname-dropdown-select-btn') ||
            undoButton ||
            dropdown;
        target.focus({ preventScroll: true });
        const targetRow = target.closest('.hostname-dropdown-row');
        targetRow?.scrollIntoView?.({ block: 'nearest' });
    }

    _toggleOverflowDropdown() {
        const dd = document.getElementById('tab-overflow-dropdown');
        const btn = document.getElementById('tab-overflow-btn');
        if (!dd || !btn) return;
        const open = dd.classList.contains('hidden');
        if (open) {
            this._buildOverflowDropdown();
            dd.classList.remove('hidden');
            btn.setAttribute('aria-expanded', 'true');
            this._focusOverflowDropdownOnOpen(dd);
        } else {
            this._closeOverflowDropdown();
        }
    }

    _closeOverflowDropdown({ restoreFocus = false } = {}) {
        const dd = document.getElementById('tab-overflow-dropdown');
        const btn = document.getElementById('tab-overflow-btn');
        if (dd) dd.classList.add('hidden');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (restoreFocus) btn?.focus({ preventScroll: true });
    }

    sendInput(tabInfo: TabInfo, payload: string | Uint8Array) {
        // Every PTY writer passes here, including direct terminal typing.
        this._resetPiRecall({ flush: true });
        if (!tabInfo?.ws || tabInfo.isDead) {
            const reconnecting =
                Boolean(tabInfo?.isDead) &&
                Boolean(
                    tabInfo.reconnectInFlight ||
                        tabInfo.autoReconnectPending ||
                        tabInfo.autoReconnectTimer ||
                        tabInfo._slowReconnectTimer ||
                        tabInfo._credentialWait,
                ) &&
                this.app?.config?.auto_reconnect === 'visible';
            if (!reconnecting) {
                this.app.showToast('Tab is disconnected — input not sent', {
                    type: 'error',
                });
                if (tabInfo) this._showReconnectOverlay(tabInfo);
            } else if (
                tabInfo?.termContainer &&
                !tabInfo.termContainer.querySelector('.reconnect-overlay')
            ) {
                this._showReconnectOverlay(tabInfo);
            }
            return false;
        }

        // Track user-initiated commands and cancellation
        if (typeof payload === 'string') {
            if (payload === '\x03' || payload === '\x14') {
                tabInfo.userTaskActive = false;
                tabInfo.busyStartTime = null;
            } else if (payload.includes('\r') || payload.includes('\n')) {
                tabInfo.userTaskActive = true;
                tabInfo.userTaskStartTime = Date.now();
            }
        }

        const socket = tabInfo.ws;
        const ok =
            typeof payload === 'string'
                ? socket?.sendInput(payload)
                : socket?.sendBinaryInput?.(payload);
        if (!ok) {
            this.app.showToast(
                'Send failed — delivery not confirmed. Check the terminal before retrying.',
                {
                    type: 'error',
                },
            );
            this._showReconnectOverlay(tabInfo);
            return false;
        }
        return true;
    }

    _initAttachmentControl() {
        const dropup = this.attachmentSourceDropup;
        dropup?.addEventListener('keydown', (event) => {
            const items = Array.from(
                dropup.querySelectorAll('[role="menuitem"]'),
            );
            if (items.length === 0) return;
            const focused = document.activeElement;
            const currentIndex = focused ? items.indexOf(focused) : -1;
            let nextIndex: any;
            switch (event.key) {
                case 'ArrowDown':
                    nextIndex =
                        currentIndex < 0
                            ? 0
                            : (currentIndex + 1) % items.length;
                    break;
                case 'ArrowUp':
                    nextIndex =
                        currentIndex < 0
                            ? items.length - 1
                            : (currentIndex - 1 + items.length) % items.length;
                    break;
                case 'Home':
                    nextIndex = 0;
                    break;
                case 'End':
                    nextIndex = items.length - 1;
                    break;
                default:
                    return;
            }
            event.preventDefault();
            (items[nextIndex] as HTMLElement | undefined)?.focus({
                preventScroll: true,
            });
        });
        this.inputTextArea?.addEventListener('input', () => {
            const tab = this.getActiveTab();
            if (tab?._attachmentNotice === 'Submitted to Pi.') {
                tab._attachmentNotice = '';
                this._renderAttachmentStatus(tab);
            }
        });
        this.attachInputBtn?.addEventListener('click', () => {
            const tab = this.getActiveTab();
            if (!tab || tab.coder !== 'pi') return;
            if (tab.directMode) {
                tab.directMode = false;
                this.updateDirectModeUI(tab);
            }
            const scope = this.app?.scope || null;
            this._attachmentPickerOwner = {
                tab,
                scope,
                owner: this._captureAttachmentOwner(tab, scope),
            };
            this._toggleDropup(
                'attachment-source-dropup',
                this.attachInputBtn,
                () => this._renderAttachmentSourceDropup(),
            );
            const sourceDropup = this.attachmentSourceDropup;
            this.attachInputBtn?.setAttribute(
                'aria-expanded',
                String(
                    !!sourceDropup &&
                        !sourceDropup.classList.contains('hidden'),
                ),
            );
        });
        this.attachmentFileInput?.addEventListener('change', () => {
            this._takeAttachmentPickerFiles(this.attachmentFileInput);
        });
        this.attachmentPhotoInput?.addEventListener('change', () => {
            this._takeAttachmentPickerFiles(this.attachmentPhotoInput);
        });
        this.attachmentCameraInput?.addEventListener('change', () => {
            this._takeAttachmentPickerFiles(this.attachmentCameraInput);
        });
        document
            .getElementById('attach-server-modal-close')
            ?.addEventListener('click', () => {
                this._closeAttachmentServerModal();
            });
        document
            .getElementById('attach-server-modal-cancel-btn')
            ?.addEventListener('click', () => {
                this._closeAttachmentServerModal();
            });
        this.attachmentServerModal?.addEventListener('click', (event) => {
            if (event.target === this.attachmentServerModal)
                this._closeAttachmentServerModal();
        });
        this._updateAttachmentControl(this.getActiveTab());
    }

    _renderAttachmentSourceDropup() {
        const dropup = this.attachmentSourceDropup;
        const selection = this._attachmentPickerOwner;
        if (!dropup || !selection) return;
        const mobile = prefersInputBarFocus();
        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.textContent = 'Attach from';
        dropup.replaceChildren(header);
        const sources = mobile
            ? [
                  { label: 'Photos', input: this.attachmentPhotoInput },
                  { label: 'Take Photo', input: this.attachmentCameraInput },
                  { label: 'Files', input: this.attachmentFileInput },
              ]
            : [{ label: 'Device Files', input: this.attachmentFileInput }];
        for (const source of sources) {
            const row = document.createElement('div');
            row.className = 'dropup-row';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'dropup-model-btn';
            btn.textContent = source.label;
            btn.setAttribute('role', 'menuitem');
            btn.addEventListener('click', () => {
                // The native picker must open in this user activation.
                // Do not await bridge state or an upload before click().
                this._closeAttachmentSourceDropup();
                this.attachInputBtn?.focus({ preventScroll: true });
                if (!source.input) return;
                source.input.value = '';
                source.input.click();
            });
            row.appendChild(btn);
            dropup.appendChild(row);
        }
        if (!mobile) {
            const row = document.createElement('div');
            row.className = 'dropup-row';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'dropup-model-btn';
            btn.textContent = 'Server Files';
            btn.setAttribute('role', 'menuitem');
            btn.addEventListener('click', () => {
                this._closeAttachmentSourceDropup();
                this._openAttachmentServerModal(
                    selection.tab,
                    selection.owner,
                    selection.scope,
                );
            });
            row.appendChild(btn);
            dropup.appendChild(row);
        }
        const submitted = selection.tab._attachmentLastSubmitted;
        if (submitted) {
            const header = document.createElement('div');
            header.className = 'dropup-header';
            header.textContent = 'Last submitted attachment';
            dropup.appendChild(header);
            const actions: Array<[string, () => void]> = [
                [
                    'Restore last attachment',
                    () =>
                        this._restoreAttachmentSnapshot(
                            selection.tab,
                            submitted,
                            true,
                        ),
                ],
                [
                    'Forget local copy',
                    () =>
                        void this._forgetAttachmentSnapshot(
                            selection.tab,
                            submitted,
                        ),
                ],
            ];
            for (const [label, action] of actions) {
                const row = document.createElement('div');
                row.className = 'dropup-row';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'dropup-model-btn';
                btn.textContent = label;
                btn.setAttribute('role', 'menuitem');
                btn.addEventListener('click', () => {
                    this._closeAttachmentSourceDropup();
                    this.attachInputBtn?.focus({ preventScroll: true });
                    action();
                });
                row.appendChild(btn);
                dropup.appendChild(row);
            }
        }
        dropup.querySelector<HTMLElement>('[role="menuitem"]')?.focus({
            preventScroll: true,
        });
    }

    _takeAttachmentPickerFiles(input: HTMLInputElement | null) {
        const files = input?.files ? Array.from(input.files) : [];
        const selection = this._attachmentPickerOwner;
        this._attachmentPickerOwner = null;
        if (input) input.value = '';
        // Cancellation changes nothing: an empty selection keeps the draft.
        if (files.length === 0 || !selection) return;
        this._stageDeviceAttachments(
            selection.tab,
            selection.owner,
            selection.scope,
            files,
        );
    }

    _closeAttachmentSourceDropup() {
        const dropup = this.attachmentSourceDropup;
        if (!dropup) return false;
        const wasOpen = !dropup.classList.contains('hidden');
        dropup.classList.add('hidden');
        this.attachInputBtn?.setAttribute('aria-expanded', 'false');
        return wasOpen;
    }

    _closeAttachmentOverlays() {
        let changed = this._closeAttachmentSourceDropup();
        if (changed) this.attachInputBtn?.focus({ preventScroll: true });
        if (
            this.attachmentServerModal &&
            !this.attachmentServerModal.classList.contains('hidden')
        ) {
            this._closeAttachmentServerModal();
            changed = true;
        }
        return changed;
    }

    _openAttachmentServerModal(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
    ) {
        const modal = this.attachmentServerModal;
        const host = this.attachmentServerTree;
        if (!modal || !host || this.tabs?.get(owner.paneId) !== tab) return;
        const generation = (this._attachmentServerGeneration || 0) + 1;
        this._attachmentServerGeneration = generation;
        const selection = { tab, owner, scope, generation };
        this._attachmentServerSelection = selection;
        this._attachmentServerEntries = new Map();
        try {
            this._attachmentServerTree?.destroy?.();
        } catch {}
        this._attachmentServerTree = null;
        modal.classList.remove('hidden');
        this._setAttachmentServerStatus('');
        this._attachmentServerTree = mountDirectoryTree(host, {
            startPath: owner.cwd || tab.cwd || '~',
            files: true,
            browse: (path) => this._browseAttachmentServer(selection, path),
            onSelect: (path) =>
                this._selectAttachmentServerFile(selection, path),
        });
        document
            .getElementById('attach-server-modal-cancel-btn')
            ?.focus({ preventScroll: true });
    }

    _closeAttachmentServerModal() {
        this._attachmentServerGeneration =
            (this._attachmentServerGeneration || 0) + 1;
        this._attachmentServerSelection = null;
        try {
            this._attachmentServerTree?.destroy?.();
        } catch {}
        this._attachmentServerTree = null;
        this.attachmentServerModal?.classList.add('hidden');
        if (this.attachInputBtn?.isConnected)
            this.attachInputBtn.focus({ preventScroll: true });
    }

    _setAttachmentServerStatus(text: string) {
        if (this.attachmentServerStatus)
            this.attachmentServerStatus.textContent = text || '';
    }

    _attachmentServerCacheKey(owner: AttachmentOwnerRecord, path: string) {
        return `phi_attach_browse_${this._attachmentOwnerKey(owner)} ${path}`;
    }

    _readAttachmentServerCache(owner: AttachmentOwnerRecord, path: string) {
        const memoryKey = `${this._attachmentOwnerKey(owner)} ${path}`;
        const memory = this._attachmentServerMemory?.get(memoryKey);
        if (memory?.listing && Array.isArray(memory.listing.entries))
            return memory;
        try {
            const raw = localStorage.getItem(
                this._attachmentServerCacheKey(owner, path),
            );
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed?.listing || !Array.isArray(parsed.listing.entries))
                return null;
            return parsed;
        } catch {
            return null;
        }
    }

    async _browseAttachmentServer(
        selection: AttachmentServerSelection,
        path: string,
    ) {
        const current = () => this._attachmentServerSelection === selection;
        const record = (listing: AttachmentServerListing) => {
            if (!current()) return;
            for (const entry of listing.entries || []) {
                if (
                    entry &&
                    entry.kind === 'file' &&
                    typeof entry.path === 'string'
                ) {
                    this._attachmentServerEntries.set(entry.path, entry);
                }
            }
        };
        const serveCached = (why: string) => {
            const cached = this._readAttachmentServerCache(
                selection.owner,
                path,
            );
            if (!cached) return null;
            record(cached.listing);
            if (current())
                this._setAttachmentServerStatus(
                    `${why} Showing a cached listing.`,
                );
            return cached.listing;
        };
        const offline = this._attachmentNetworkOffline();
        const cached = serveCached(offline ? 'Offline.' : 'Refreshing.');
        if (offline) {
            if (cached) return cached;
            throw new Error('offline');
        }
        const refresh = (async () => {
            try {
                const listing = await browseServerFiles(
                    { ...selection.owner, scope: selection.scope },
                    path,
                );
                record(listing);
                const saved = { at: Date.now(), listing };
                if (!this._attachmentServerMemory)
                    this._attachmentServerMemory = new Map();
                this._attachmentServerMemory.set(
                    `${this._attachmentOwnerKey(selection.owner)} ${path}`,
                    saved,
                );
                try {
                    const raw = JSON.stringify(saved);
                    if (raw.length < 200000)
                        localStorage.setItem(
                            this._attachmentServerCacheKey(
                                selection.owner,
                                path,
                            ),
                            raw,
                        );
                } catch {}
                if (current()) {
                    if (cached)
                        this._attachmentServerTree?.updateListing(
                            listing as unknown as BrowseResponse,
                        );
                    this._setAttachmentServerStatus(
                        listing.truncated
                            ? 'Showing the first entries; the listing was truncated.'
                            : '',
                    );
                }
                return listing;
            } catch (error) {
                const fallback = serveCached('Refresh failed.');
                if (fallback) return fallback;
                throw error;
            }
        })();
        return cached || refresh;
    }

    _selectAttachmentServerFile(
        selection: AttachmentServerSelection,
        path: string,
    ) {
        if (this._attachmentServerSelection !== selection) return;
        const entry = this._attachmentServerEntries.get(path);
        if (!entry || entry.kind !== 'file' || !entry.fingerprint) return;
        this._closeAttachmentServerModal();
        this._stageServerAttachment(
            selection.tab,
            selection.owner,
            selection.scope,
            entry,
        );
    }

    _stageServerAttachment(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
        entry: AttachmentServerEntry,
    ) {
        if (this.tabs?.get(owner.paneId) !== tab || tab.isDead === true) {
            this.app?.showToast?.(
                'The original Pi pane is no longer available.',
                { type: 'error' },
            );
            return;
        }
        tab._attachmentDraftOwner = owner;
        const current = Array.isArray(tab.draftAttachments)
            ? tab.draftAttachments.slice()
            : [];
        const staged = current.filter(
            (attachment: StagedAttachment) => attachment.phiAttachment,
        );
        const stagedBytes = staged.reduce(
            (sum, attachment: StagedAttachment) =>
                sum + (attachment.sizeBytes || 0),
            0,
        );
        const size = Number.isFinite(entry.sizeBytes)
            ? (entry.sizeBytes ?? 0)
            : 0;
        const item: StagedAttachment = {
            id: newAttachmentID(),
            name: entry.name || 'attachment',
            path: '',
            type: 'application/octet-stream',
            sizeBytes: size,
            kind: 'file',
            sha256: '',
            source: 'server',
            phiAttachment: true,
            uploadState: 'waiting',
            errorReason: '',
            serverPath: entry.path,
            serverFingerprint: entry.fingerprint,
            owner,
        };
        if (
            size > 25 * 1024 * 1024 ||
            staged.length >= 8 ||
            stagedBytes + size > 50 * 1024 * 1024
        ) {
            item.uploadState = 'error';
            item.errorReason = 'limit';
        }
        current.push(item);
        tab.draftAttachments = current;
        if (this.getActiveTab() === tab) {
            this.stagedAttachments = current;
            if (this.inputTextArea) {
                tab.draft = this.inputTextArea.value;
            }
            this._renderAttachmentStrip();
        }
        tab._attachmentNotice =
            this._attachmentStorageWarning ||
            'Saving attachment to this device…';
        this._renderAttachmentStatus(tab);
        const save = this.saveTabDraft(tab);
        if (item.uploadState === 'error') {
            this._attachmentToast(
                'Each file is limited to 25 MiB, with at most 8 files and 50 MiB per send.',
            );
            return;
        }
        void this._refreshAttachmentContext(tab, owner, scope);
        void Promise.resolve(save).then(async (result) => {
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            if (result && typeof result === 'object' && result.conflict) {
                item.uploadState = 'error';
                item.errorReason = 'storage';
                this._saveAttachmentTab(tab);
                return;
            }
            void this._snapshotServerAttachment(tab, item, scope);
        });
    }

    async _snapshotServerAttachment(
        tab: TabInfo,
        item: StagedAttachment,
        scope: BackendScope | undefined,
    ) {
        if (
            !item?.owner ||
            !item.serverPath ||
            !item.serverFingerprint ||
            !this._attachmentItemIsCurrent(tab, item)
        )
            return;
        if (
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(item.owner) ||
            !this._attachmentOwnerCurrent(tab, item.owner, scope ?? null)
        ) {
            tab._attachmentNotice =
                'Upload is parked for its original Phi backend. Switch back to continue.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (this._attachmentNetworkOffline()) {
            item.uploadState = 'unknown';
            item.errorReason = 'uncertain';
            tab._attachmentNotice =
                'Upload is waiting for a network connection. Your draft is still here.';
            this._saveAttachmentTab(tab);
            return;
        }
        // Staging leaves the item waiting while the direct snapshot call
        // and a context-refresh recovery race to start it; the pending
        // flag serializes them like _attachmentUploadPending does.
        if (item._attachmentSnapshotPending) return;
        item._attachmentSnapshotPending = true;
        // The server admits two concurrent ingestions (device PUT or
        // server snapshot) per its store pool; extras stay waiting and
        // start as slots free, so a batch is never refused by its own
        // concurrency. The take is synchronous: starters run their guard
        // prefix without awaiting, so the pump loop sees each taken slot.
        if (!this._takeAttachmentIngestSlot(tab)) {
            item._attachmentSnapshotPending = false;
            item.uploadState = 'waiting';
            item.errorReason = '';
            this._saveAttachmentTab(tab);
            return;
        }
        const controller = new AbortController();
        if (scope)
            this._attachmentRequestScopes.set(item.id, { scope, controller });
        item.uploadState = 'uploading';
        item.errorReason = '';
        this._saveAttachmentTab(tab);
        try {
            const snap = await snapshotServerFile(
                { ...item.owner, scope },
                {
                    id: item.id,
                    path: item.serverPath,
                    fingerprint: item.serverFingerprint,
                },
                controller.signal,
            );
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            Object.assign(item, {
                name: snap.name || item.name,
                path: snap.path || '',
                type:
                    (snap as { mimeType?: string }).mimeType ||
                    snap.type ||
                    item.type,
                sizeBytes: snap.sizeBytes ?? item.sizeBytes,
                kind: snap.kind || 'file',
                sha256: snap.sha256 || '',
                uploadState: 'ready',
                errorReason: '',
            });
            this._saveAttachmentTab(tab);
        } catch (error) {
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            if (error instanceof AttachmentRequestError && error.uncertain) {
                item.uploadState = 'unknown';
                item.errorReason = 'uncertain';
            } else {
                item.uploadState = 'error';
                item.errorReason =
                    error instanceof AttachmentRequestError
                        ? error.reason
                        : 'unavailable';
            }
            this._saveAttachmentTab(tab);
        } finally {
            item._attachmentSnapshotPending = false;
            this._releaseAttachmentIngestSlot(tab, scope);
        }
    }

    _takeAttachmentIngestSlot(tab: TabInfo) {
        const active = tab._attachmentIngestActive || 0;
        if (active >= 2) return false;
        tab._attachmentIngestActive = active + 1;
        return true;
    }

    _releaseAttachmentIngestSlot(
        tab: TabInfo,
        scope: BackendScope | undefined,
    ) {
        tab._attachmentIngestActive = Math.max(
            0,
            (tab._attachmentIngestActive || 1) - 1,
        );
        this._pumpAttachmentIngest(tab, scope);
    }

    _pumpAttachmentIngest(tab: TabInfo, scope: BackendScope | undefined) {
        if (!tab || this.getActiveTab() !== tab) return;
        for (const item of tab.draftAttachments || []) {
            if (!item.phiAttachment || item.uploadState !== 'waiting') continue;
            if ((tab._attachmentIngestActive || 0) >= 2) return;
            if (item.file) {
                const queued = item._attachmentQueuedExplicit === true;
                item._attachmentQueuedExplicit = false;
                void this._startAttachmentUpload(tab, item, scope, queued);
            } else if (item.serverPath)
                void this._snapshotServerAttachment(tab, item, scope);
        }
    }

    async _retryServerAttachment(tab: TabInfo, item: StagedAttachment) {
        if (
            !item?.owner ||
            !item.serverPath ||
            !this._attachmentItemIsCurrent(tab, item)
        )
            return;
        const scope = this.app?.scope || null;
        if (!this._attachmentOwnerCurrent(tab, item.owner, scope)) {
            tab._attachmentNotice =
                'This upload belongs to another Phi backend. Switch back to check it.';
            this._renderAttachmentStatus(tab);
            return;
        }
        void this._snapshotServerAttachment(tab, item, scope);
    }

    _captureAttachmentOwner(tab: TabInfo, scope = this.app?.scope || null) {
        return {
            profileId: scope?.profileId || getEmbeddedProfileId() || '',
            origin:
                scope?.origin ||
                getEmbeddedBackendOrigin() ||
                (typeof window !== 'undefined' ? window.location.origin : ''),
            paneId: tab.paneId,
            cwd: tab.cwd || this.app?.sessionsManager?.activeCWD || '',
        };
    }

    _attachmentOwnerKey(owner: AttachmentOwnerRecord) {
        return JSON.stringify([
            owner.profileId,
            owner.origin,
            owner.paneId,
            owner.cwd,
        ]);
    }

    _attachmentOwnerCurrent(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | null | undefined,
    ) {
        if (
            !tab ||
            tab.isDead === true ||
            this.tabs?.get(owner.paneId) !== tab ||
            tab.paneId !== owner.paneId ||
            scope?.signal?.aborted
        )
            return false;
        const currentProfile =
            this.app?.scope?.profileId || getEmbeddedProfileId() || '';
        const currentOrigin =
            this.app?.scope?.origin ||
            getEmbeddedBackendOrigin() ||
            (typeof window !== 'undefined' ? window.location.origin : '');
        return (
            currentProfile === owner.profileId && currentOrigin === owner.origin
        );
    }

    _updateAttachmentControl(tab: TabInfo | undefined) {
        if (!this.attachInputBtn) return;
        this.attachInputBtn.classList.toggle(
            'hidden',
            tab?.coder !== 'pi' || tab?.piMode === 'psi',
        );
        if (tab?.coder === 'pi')
            void this._restoreAttachmentDraft(tab, this.app?.scope);
        if (
            tab?.coder === 'pi' &&
            tab.piBridge?.connected === true &&
            (tab.piBridge.capabilities || []).includes('pi.attachments.v3')
        ) {
            void this._refreshAttachmentContext(
                tab,
                this._captureAttachmentOwner(tab),
                this.app?.scope,
            );
        }
        this._renderAttachmentStatus(tab);
    }

    _renderAttachmentStatus(tab = this.getActiveTab()) {
        const el = this.attachmentStatus;
        if (!el || this.getActiveTab() !== tab) return;
        if (!tab || tab.coder !== 'pi') {
            el.replaceChildren();
            el.classList.add('hidden');
            return;
        }
        const snapshot = tab._attachmentPendingSnapshot;
        const message = snapshot
            ? snapshot.state === 'sending'
                ? snapshot.outboxState === 'waiting'
                    ? 'Waiting to send the saved attachment snapshot.'
                    : 'Submitting attachment to Pi…'
                : snapshot.state === 'unknown'
                  ? 'Submission not confirmed. Check Pi before resending.'
                  : snapshot.state === 'refused'
                    ? attachmentRefusalNotice(snapshot.reason)
                    : snapshot.state === 'cancelled'
                      ? 'Waiting send canceled. Restore it to edit or forget the local copy.'
                      : tab._attachmentNotice || ''
            : tab._attachmentNotice || '';
        const warning = this._attachmentStorageWarning || '';
        el.replaceChildren();
        if (!message && !warning) {
            el.classList.add('hidden');
            return;
        }
        el.classList.remove('hidden');
        const label = document.createElement('span');
        label.textContent = [message, message.includes(warning) ? '' : warning]
            .filter(Boolean)
            .join(' ');
        el.appendChild(label);
        if (snapshot?.outboxState === 'waiting') {
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'btn btn-primary attachment-status-action';
            cancel.textContent = 'Cancel waiting send';
            cancel.addEventListener(
                'click',
                () => void this._cancelWaitingAttachmentSnapshot(tab, snapshot),
            );
            el.appendChild(cancel);
        }
        if (snapshot?.state === 'unknown') {
            const check = document.createElement('button');
            check.type = 'button';
            check.className = 'btn btn-primary attachment-status-action';
            check.textContent = 'Check status';
            check.addEventListener(
                'click',
                () => void this._checkAttachmentSendStatus(tab, snapshot),
            );
            el.appendChild(check);
            const restore = document.createElement('button');
            restore.type = 'button';
            restore.className = 'btn btn-primary attachment-status-action';
            restore.textContent = 'Restore to draft';
            restore.addEventListener('click', () =>
                this._restoreAttachmentSnapshot(tab, snapshot, true),
            );
            el.appendChild(restore);
            this._appendForgetAttachmentButton(el, tab, snapshot);
        } else if (
            snapshot?.state === 'refused' ||
            snapshot?.state === 'cancelled'
        ) {
            const restore = document.createElement('button');
            restore.type = 'button';
            restore.className = 'btn btn-primary attachment-status-action';
            restore.textContent = 'Restore to draft';
            restore.addEventListener('click', () =>
                this._restoreAttachmentSnapshot(tab, snapshot, false),
            );
            el.appendChild(restore);
            this._appendForgetAttachmentButton(el, tab, snapshot);
        }
    }

    _appendForgetAttachmentButton(
        el: HTMLElement,
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        const forget = document.createElement('button');
        forget.type = 'button';
        forget.className = 'btn btn-primary attachment-status-action';
        forget.textContent = 'Forget local copy';
        forget.addEventListener(
            'click',
            () => void this._forgetAttachmentSnapshot(tab, snapshot),
        );
        el.appendChild(forget);
    }

    async _cancelWaitingAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        if (
            tab._attachmentPendingSnapshot !== snapshot ||
            snapshot.outboxState !== 'waiting'
        )
            return;
        if (
            snapshot.id &&
            !(await this.attachmentStore.cancelWaitingSend(snapshot.id))
        )
            return;
        snapshot.state = 'cancelled';
        snapshot.outboxState = 'cancelled';
        snapshot.reason = 'cancelled';
        tab._attachmentNotice =
            'Waiting send canceled. Restore it to edit or forget the local copy.';
        this._renderAttachmentStatus(tab);
    }

    async _forgetAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        if (
            (tab._attachmentPendingSnapshot !== snapshot &&
                tab._attachmentLastSubmitted !== snapshot) ||
            !window.confirm(
                'Forget the local attachment copy? This cannot be undone and does not delete the server file.',
            )
        )
            return;
        if (
            snapshot.id &&
            !(await this.attachmentStore.forgetOutbox(snapshot.id))
        ) {
            tab._attachmentNotice =
                this.attachmentStore.storageWarning ||
                'The local copy could not be forgotten.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (tab._attachmentPendingSnapshot === snapshot)
            tab._attachmentPendingSnapshot = null;
        if (tab._attachmentLastSubmitted === snapshot)
            tab._attachmentLastSubmitted = null;
        tab._attachmentNotice =
            'Local attachment copy forgotten. This does not delete the server-side file.';
        this._renderAttachmentStripForTab(tab);
        this._renderAttachmentStatus(tab);
    }

    _stageDeviceAttachments(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
        files: File[],
    ) {
        if (this.tabs?.get(owner.paneId) !== tab || tab.isDead === true) {
            this.app?.showToast?.(
                'The original Pi pane is no longer available.',
                { type: 'error' },
            );
            return;
        }
        tab._attachmentDraftOwner = owner;
        const current = Array.isArray(tab.draftAttachments)
            ? tab.draftAttachments.slice()
            : [];
        let stagedCount = current.filter(
            (attachment: StagedAttachment) => attachment.phiAttachment,
        ).length;
        let stagedBytes = current.reduce(
            (sum, attachment: StagedAttachment) =>
                attachment.phiAttachment
                    ? sum + (attachment.sizeBytes || 0)
                    : sum,
            0,
        );
        const staged: StagedAttachment[] = [];
        let limited = false;
        for (const file of files) {
            const item: StagedAttachment = {
                id: newAttachmentID(),
                name: file.name || 'attachment',
                path: '',
                type: file.type || 'application/octet-stream',
                sizeBytes: file.size,
                kind: 'file',
                sha256: '',
                source: 'device',
                phiAttachment: true,
                uploadState: 'waiting',
                errorReason: '',
                file,
                owner,
            };
            if (
                file.size > 25 * 1024 * 1024 ||
                stagedCount >= 8 ||
                stagedBytes + file.size > 50 * 1024 * 1024
            ) {
                item.uploadState = 'error';
                item.errorReason = 'limit';
                limited = true;
            } else {
                stagedCount += 1;
                stagedBytes += file.size;
                staged.push(item);
            }
            current.push(item);
        }
        tab.draftAttachments = current;
        if (this.getActiveTab() === tab) {
            this.stagedAttachments = current;
            if (this.inputTextArea) {
                tab.draft = this.inputTextArea.value;
            }
            this._renderAttachmentStrip();
        }
        tab._attachmentNotice =
            this._attachmentStorageWarning ||
            'Saving attachment to this device…';
        this._renderAttachmentStatus(tab);
        const save = this.saveTabDraft(tab);
        if (limited) {
            this._attachmentToast(
                'Each file is limited to 25 MiB, with at most 8 files and 50 MiB per send.',
            );
        }
        if (staged.length === 0) return;
        void this._refreshAttachmentContext(tab, owner, scope);
        void Promise.resolve(save).then(async (result) => {
            for (const item of staged) {
                if (!this._attachmentItemIsCurrent(tab, item)) continue;
                if (result && typeof result === 'object' && result.conflict) {
                    item.uploadState = 'error';
                    item.errorReason = 'storage';
                    this._saveAttachmentTab(tab);
                    continue;
                }
                void this._startAttachmentUpload(tab, item, scope, true);
            }
        });
    }

    async _startAttachmentUpload(
        tab: TabInfo,
        item: StagedAttachment,
        scope: BackendScope | undefined,
        explicit: boolean,
    ) {
        if (
            !item?.owner ||
            !item.file ||
            !this._attachmentItemIsCurrent(tab, item)
        )
            return;
        if (
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(item.owner) ||
            !this._attachmentOwnerCurrent(tab, item.owner, scope)
        ) {
            tab._attachmentNotice =
                'Upload is parked for its original Phi backend. Switch back to continue.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (this._attachmentNetworkOffline()) {
            tab._attachmentNotice =
                'Upload is waiting for a network connection. Your draft is still here.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (item._attachmentUploadPending) return;
        item._attachmentUploadPending = true;
        if (!this._takeAttachmentIngestSlot(tab)) {
            item._attachmentUploadPending = false;
            // A queued explicit request (picker selection, Retry) keeps
            // its explicit intent: deferral is a local slot limit, not a
            // background retry. Background starters stay non-explicit so
            // memory-only auto-flush still pauses per M2.
            if (explicit) item._attachmentQueuedExplicit = true;
            return;
        }
        item._attachmentQueuedExplicit = false;
        try {
            const claim = await this.attachmentStore.claimUpload(
                item.owner,
                item.id,
                explicit,
            );
            if (!claim.claimed) {
                void this._checkAttachmentItemStatus(tab, item, scope);
                return;
            }
            const controller = new AbortController();
            if (scope)
                this._attachmentRequestScopes.set(item.id, {
                    scope,
                    controller,
                });
            item.uploadState = 'uploading';
            item.errorReason = '';
            this._saveAttachmentTab(tab);
            await this._uploadDeviceAttachment(tab, item, scope, controller);
        } finally {
            item._attachmentUploadPending = false;
            this._releaseAttachmentIngestSlot(tab, scope);
        }
    }

    _attachmentItemIsCurrent(tab: TabInfo, item: StagedAttachment) {
        if (!item.owner) return false;
        return (
            this.tabs?.get(item.owner.paneId) === tab &&
            (tab.draftAttachments || []).some(
                (candidate) => candidate.id === item.id,
            )
        );
    }

    async _uploadDeviceAttachment(
        tab: TabInfo,
        item: StagedAttachment,
        scope: BackendScope | undefined,
        controller: AbortController,
    ) {
        if (!item.owner) return;
        const requestOwner = { ...item.owner, scope };
        try {
            const uploaded = await uploadAttachmentItem(
                item.file as File,
                item.id,
                requestOwner,
                controller.signal,
            );
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            Object.assign(item, uploaded, {
                phiAttachment: true,
                source: 'device',
                uploadState: 'ready',
                file: item.file,
                owner: item.owner,
            });
            this._saveAttachmentTab(tab);
        } catch (error) {
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            if (error instanceof AttachmentRequestError && error.uncertain) {
                if (
                    this.getActiveTab() === tab &&
                    this._attachmentOwnerCurrent(tab, item.owner, scope)
                ) {
                    await this._checkAttachmentItemStatus(tab, item, scope);
                } else {
                    item.uploadState = 'unknown';
                    item.errorReason = 'uncertain';
                    this._saveAttachmentTab(tab);
                }
                return;
            }
            item.uploadState = 'error';
            item.errorReason =
                error instanceof AttachmentRequestError
                    ? error.reason
                    : 'unavailable';
            this._saveAttachmentTab(tab);
        }
    }

    async _checkAttachmentItemStatus(
        tab: TabInfo,
        item: StagedAttachment,
        scope = this.app?.scope,
    ) {
        if (
            this.getActiveTab() !== tab ||
            this._attachmentNetworkOffline() ||
            !item?.owner ||
            !this._attachmentItemIsCurrent(tab, item)
        )
            return;
        if (!this._attachmentOwnerCurrent(tab, item.owner, scope)) {
            tab._attachmentNotice =
                'This upload belongs to another Phi backend. Switch back to check it.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (item._attachmentStatusPending) return;
        item._attachmentStatusPending = true;
        try {
            const status = await getAttachmentItemStatus(item.id, {
                ...item.owner,
                scope,
            });
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            if (status.state === 'ready' && status.item) {
                Object.assign(item, status.item, {
                    phiAttachment: true,
                    source: item.source,
                    uploadState: 'ready',
                    owner: item.owner,
                });
            } else if (status.state === 'receiving') {
                item.uploadState = 'attempted';
                item.errorReason = '';
                this._scheduleAttachmentRecovery(tab, item.owner, scope);
            } else {
                item.uploadState = 'unknown';
                item.errorReason = 'uncertain';
                this._scheduleAttachmentRecovery(tab, item.owner, scope);
            }
        } catch {
            if (!this._attachmentItemIsCurrent(tab, item)) return;
            item.uploadState = 'unknown';
            item.errorReason = 'uncertain';
            this._scheduleAttachmentRecovery(tab, item.owner, scope);
        } finally {
            item._attachmentStatusPending = false;
        }
        this._saveAttachmentTab(tab);
    }

    async _retryDeviceAttachment(tab: TabInfo, item: StagedAttachment) {
        if (item?.source === 'server') {
            void this._retryServerAttachment(tab, item);
            return;
        }
        if (
            !item?.owner ||
            !item.file ||
            !this._attachmentItemIsCurrent(tab, item)
        )
            return;
        const scope = this.app?.scope || null;
        if (!this._attachmentOwnerCurrent(tab, item.owner, scope)) {
            tab._attachmentNotice =
                'This upload belongs to another Phi backend. Switch back to check it.';
            this._renderAttachmentStatus(tab);
            return;
        }
        void this._startAttachmentUpload(tab, item, scope, true);
    }

    _saveAttachmentTab(tab: TabInfo) {
        this.saveTabDraft(tab);
        if (this.getActiveTab() === tab) {
            this.stagedAttachments = tab.draftAttachments || [];
            this._renderAttachmentStrip();
            this.adjustInputHeight();
        }
        this._renderAttachmentStatus(tab);
    }

    async _refreshAttachmentContext(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
    ) {
        const key = this._attachmentOwnerKey(owner);
        if (this._attachmentNetworkOffline()) {
            tab._attachmentContextNeedsRefresh = true;
            return;
        }
        if (
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(owner)
        ) {
            tab._attachmentContextNeedsRefresh = true;
            return;
        }
        // Tab restoration may briefly activate the first row before restoring
        // the saved active pane. Defer one microtask so that transient tab does
        // not start a request that switchTab would immediately abort.
        await Promise.resolve();
        if (
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(owner) ||
            !this._attachmentOwnerCurrent(tab, owner, scope) ||
            this._piReloadPending?.has(tab.paneId) ||
            tab.piBridge?.reload_pending === true
        ) {
            // Reload replaces the peer. Keep the cached context and draft;
            // its next readiness publication will trigger a fresh read.
            tab._attachmentContextNeedsRefresh = true;
            return;
        }
        if (tab._attachmentContextPending === key) return;
        const controller = new AbortController();
        tab._attachmentContextController = controller;
        tab._attachmentContextPending = key;
        tab._attachmentContextNeedsRefresh = false;
        try {
            const context = await getAttachmentPiContext(
                { ...owner, scope },
                controller.signal,
            );
            if (
                this.tabs?.get(owner.paneId) !== tab ||
                this._attachmentOwnerKey(this._captureAttachmentOwner(tab)) !==
                    key
            )
                return;
            tab._attachmentContext = context;
            tab._attachmentContextOwnerKey = key;
            if (context.available) {
                this._cancelAttachmentRecovery(tab);
                tab._attachmentRecoveryAttempt = 0;
            }
            const defaultNotice =
                !tab._attachmentNotice ||
                tab._attachmentNotice ===
                    'Native Pi attachments are unavailable for this pane.' ||
                tab._attachmentNotice ===
                    'Pi attachment status is unavailable. Your draft is still here.' ||
                tab._attachmentNotice ===
                    'Attachment drafts are kept in memory until durable recovery is added.' ||
                tab._attachmentNotice === 'Saving attachment to this device…';
            if (defaultNotice && !tab._attachmentPendingSnapshot) {
                tab._attachmentNotice = context.available
                    ? this.attachmentStore.storageWarning
                    : 'Native Pi attachments are unavailable for this pane.';
            }
            if (context.available)
                void this._recoverAttachmentWork(tab, owner, scope);
            else this._scheduleAttachmentRecovery(tab, owner, scope);
        } catch {
            if (
                !controller.signal.aborted &&
                this.tabs?.get(owner.paneId) === tab
            ) {
                tab._attachmentNotice =
                    'Pi attachment status is unavailable. Your draft is still here.';
                this._scheduleAttachmentRecovery(tab, owner, scope);
            }
        } finally {
            if (tab._attachmentContextPending === key)
                tab._attachmentContextPending = null;
            if (tab._attachmentContextController === controller)
                tab._attachmentContextController = null;
            if (this.getActiveTab() === tab) this._renderAttachmentStatus(tab);
        }
    }

    async _recoverAttachmentWork(
        tab: TabInfo,
        owner: AttachmentOwnerRecord,
        scope: BackendScope | undefined,
    ) {
        if (
            this.getActiveTab() !== tab ||
            this._attachmentNetworkOffline() ||
            !this.attachmentStore.isActive(owner) ||
            !this._attachmentOwnerCurrent(tab, owner, scope)
        )
            return;
        for (const item of tab.draftAttachments || []) {
            if (!item.phiAttachment) continue;
            if (
                item.uploadState === 'waiting' &&
                (item.file || item.serverPath)
            ) {
                if (item.file)
                    void this._startAttachmentUpload(tab, item, scope, false);
                else void this._snapshotServerAttachment(tab, item, scope);
            } else if (
                item.uploadState === 'attempted' ||
                item.uploadState === 'unknown'
            )
                void this._checkAttachmentItemStatus(tab, item, scope);
        }
        const snapshot = tab._attachmentPendingSnapshot;
        if (!snapshot || snapshot.ownerKey !== this._attachmentOwnerKey(owner))
            return;
        if (snapshot.state === 'unknown')
            void this._checkAttachmentSendStatus(tab, snapshot);
        else if (snapshot.outboxState === 'waiting')
            void this._recoverAttachmentOutbox(tab, snapshot);
    }

    async _recoverAttachmentOutbox(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
        explicit = false,
    ) {
        const owner = snapshot.owner as unknown as AttachmentOwnerRecord;
        if (this._attachmentNetworkOffline()) {
            snapshot.state = 'sending';
            snapshot.outboxState = 'waiting';
            tab._attachmentNotice =
                'Waiting to submit the saved attachment snapshot.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (
            tab._attachmentPendingSnapshot !== snapshot ||
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(owner) ||
            !this._attachmentOwnerCurrent(tab, owner, snapshot.scope)
        )
            return;
        if (
            snapshot.items.some(
                (item: StagedAttachment) => item.uploadState !== 'ready',
            )
        )
            return;
        try {
            const context = await getAttachmentPiContext({
                ...owner,
                scope: snapshot.scope,
            });
            if (tab._attachmentPendingSnapshot !== snapshot) return;
            if (
                !context.available ||
                !context.process_id ||
                !context.generation
            ) {
                tab._attachmentNotice =
                    'Waiting for the original Pi target to reconnect. The saved send has not been attempted.';
                this._renderAttachmentStatus(tab);
                this._scheduleAttachmentRecovery(tab, owner, snapshot.scope);
                return;
            }
            const sameModel =
                (context.model?.provider || '') ===
                    (snapshot.context.model?.provider || '') &&
                (context.model?.id || '') ===
                    (snapshot.context.model?.id || '');
            if (
                context.process_id !== snapshot.context.process_id ||
                context.generation !== snapshot.context.generation ||
                context.session_id !== snapshot.context.session_id ||
                context.leaf_id !== snapshot.context.leaf_id ||
                !sameModel
            ) {
                await this.attachmentStore.updateOutbox(
                    snapshot.id,
                    'refused',
                    'stale',
                );
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'refused',
                    'stale',
                );
                return;
            }
            // A busy turn is not a refusal: Pi queues the prompt as a steer
            // message and delivers it before the next model call.
            if (
                snapshot.items.some(
                    (item: StagedAttachment) => item.kind === 'image',
                ) &&
                context.image_available !== true
            ) {
                await this.attachmentStore.updateOutbox(
                    snapshot.id,
                    'refused',
                    'unsupported-model',
                );
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'refused',
                    'unsupported-model',
                );
                return;
            }
            tab._attachmentContext = context;
            tab._attachmentContextOwnerKey = this._attachmentOwnerKey(owner);
            await this._dispatchAttachmentSnapshot(tab, snapshot, explicit);
        } catch {
            tab._attachmentNotice =
                'Waiting for the original Pi target to reconnect. The saved send has not been attempted.';
            this._renderAttachmentStatus(tab);
            this._scheduleAttachmentRecovery(tab, owner, snapshot.scope);
        }
    }

    // _initAttachmentDropZone wires drag-and-drop file ingestion. The drop
    // zone is intentionally broader than just the input bar: users drop
    // where their cursor is, which is usually the terminal pane, not the
    // narrow input strip. The page-wide dragover handler gives visual
    // feedback (input bar glows) regardless of cursor position. The
    // drop handler routes file drops from anywhere except the tabs
    // strip (which has its own reorder handler) to the attachment
    // pipeline.
    //
    // Visual feedback: input bar glows via `.is-drop-target` whenever a
    // file is being dragged anywhere on the page. Uses existing --accent
    // tokens — no new colours per AGENTS.md.
    _initAttachmentDropZone() {
        if (!this.inputBarContainer) return;

        // Page-wide dragover: prevent default (required so drop fires)
        // and toggle the visual feedback class on the input bar.
        // Skip when the drag isn't a file (text/uri-list no-op cleanly).
        const isFileDrag = (e: DragEvent) => {
            const dt = e.dataTransfer;
            if (!dt?.types) return false;
            return Array.from(dt.types).includes('Files');
        };

        document.addEventListener('dragover', (e) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            try {
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            } catch (_) {}
            this.inputBarContainer.classList.add('is-drop-target');
        });

        // dragleave fires on every child boundary; gate by counter so
        // moving across the page keeps the glow on.
        let dragDepth = 0;
        document.addEventListener('dragenter', (e) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            dragDepth += 1;
            this.inputBarContainer.classList.add('is-drop-target');
        });
        document.addEventListener('dragleave', (_e) => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) {
                this.inputBarContainer.classList.remove('is-drop-target');
            }
        });
        document.addEventListener('drop', async (e) => {
            // Skip if the drop landed inside a tab — the per-tab drop
            // handler manages tab reordering. Use closest('.tab') rather
            // than a stored tabsContainer reference so this check stays
            // correct across TabManager instances and test resets.
            if ((e.target as Element | null)?.closest?.('.tab')) return;
            if (!isFileDrag(e)) return;
            e.preventDefault();
            dragDepth = 0;
            this.inputBarContainer.classList.remove('is-drop-target');
            const files = extractImageFiles(e.dataTransfer?.files ?? null);
            for (const file of files) {
                try {
                    const attachment = await uploadClipboardImage(
                        file,
                        file.name || 'dropped',
                    );
                    attachment.source = 'drop';
                    this._addAttachmentChip(attachment as StagedAttachment);
                } catch (err) {
                    this._attachmentToast(
                        `Drop failed: ${err instanceof Error ? err.message : String(err)}`,
                    );
                }
            }
        });
    }

    // _initAttachmentPasteHandler intercepts image-bearing pastes on the
    // textarea. Text-only pastes fall through to default behavior so
    // pasting a URL into the prompt still works normally.
    //
    // The handler is on the textarea, NOT document — if focus is on the
    // terminal pane, Cmd+V flows raw bytes into the PTY as before. This
    // is the only correct way to not break paste-in-terminal.
    _initAttachmentPasteHandler() {
        if (!this.inputTextArea) return;
        this.inputTextArea.addEventListener('paste', async (e) => {
            const items = extractImageItems(e.clipboardData);
            if (items.length === 0) return; // text paste → let browser handle
            e.preventDefault();
            for (const item of items) {
                const blob = item.getAsFile?.();
                if (!blob) continue;
                try {
                    const attachment = await uploadClipboardImage(
                        blob,
                        'clipboard.png',
                    );
                    this._addAttachmentChip(attachment as StagedAttachment);
                } catch (err) {
                    this._attachmentToast(
                        `Paste failed: ${err instanceof Error ? err.message : String(err)}`,
                    );
                }
            }
        });
    }

    // (Removed _initDocumentDropGuard: the page-wide dragover/drop handlers
    // in _initAttachmentDropZone now do both preventDefault AND the upload
    // in one place, so a separate "guard" listener is redundant.)

    // _initPromptHistoryKeydown wires Alt+Up / Alt+Down on the staged
    // input textarea to cycle through previously-sent prompts (see
    // _cyclePromptHistory). Kept as its own listener — separate from the
    // big Enter/Escape/arrows keydown handler — so it's easy to unit-test
    // in isolation, matching the _initAttachmentDropZone /
    // _initAttachmentPasteHandler pattern.
    _initPromptHistoryKeydown() {
        if (!this.inputTextArea) return;
        this.inputTextArea.addEventListener('keydown', (e) => {
            if (
                e.key === 'ArrowUp' &&
                e.altKey &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey
            ) {
                e.preventDefault();
                this._cyclePromptHistory('older');
                return;
            }
            if (
                e.key === 'ArrowDown' &&
                e.altKey &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey
            ) {
                e.preventDefault();
                this._cyclePromptHistory('newer');
                return;
            }
        });
        // Any user-typed character breaks the history-cycle: the
        // textarea is now the user's own draft, not a stored entry.
        // Cursor goes back to -1 so the next Alt+Up starts from the
        // most-recent stored entry.
        this.inputTextArea.addEventListener('input', () => {
            this._historyCursor = -1;
            // Typed input also abandons a Pi recall cycle: the draft is
            // the user's own now, and a deferred arrow flushes to the
            // PTY first so the keypress is never lost.
            this._resetPiRecall({ flush: true });
            // Typed input also breaks the per-chat cycle on Pi RPC tabs.
            const typedTab = this.getActiveTab();
            if (typedTab?.coder === 'pi-rpc') {
                typedTab.chatHistoryCursor = -1;
                typedTab.chatHistoryPreCycleValue = undefined;
            }
        });
    }

    // _addAttachmentChip stores the attachment and re-renders the strip.
    _addAttachmentChip(attachment: StagedAttachment) {
        // De-dupe by path: same file dropped twice shouldn't chip twice.
        if (this.stagedAttachments.some((a) => a.path === attachment.path))
            return;
        this.stagedAttachments.push(attachment);
        this.saveActiveDraft();
        this._renderAttachmentStrip();
    }

    // _removeAttachmentChip removes a single attachment by id.
    _removeAttachmentChip(id: string) {
        const attachment = this.stagedAttachments.find(
            (item) => item.id === id,
        );
        if (attachment?.phiAttachment) {
            if (
                typeof window.confirm !== 'function' ||
                !window.confirm(
                    'Remove this attachment and forget its local copy?',
                )
            )
                return;
        }
        const request = this._attachmentRequestScopes?.get(id);
        if (request) request.controller.abort();
        this._attachmentRequestScopes?.delete(id);
        this.stagedAttachments = this.stagedAttachments.filter(
            (a) => a.id !== id,
        );
        this.saveActiveDraft();
        this._renderAttachmentStrip();
    }

    // _renderAttachmentStrip repaints the chip strip from stagedAttachments.
    // Idempotent — called on add/remove/send.
    _renderAttachmentStrip() {
        if (!this.attachmentStrip) return;
        this.attachmentStrip.innerHTML = '';
        const activeTab = this.getActiveTab();
        const snapshot = activeTab?._attachmentPendingSnapshot;
        const visible = this.stagedAttachments.slice();
        for (const item of snapshot?.items || []) {
            if (!visible.some((a) => a.id === item.id)) visible.push(item);
        }
        if (visible.length === 0) {
            this.attachmentStrip.classList.add('hidden');
            return;
        }
        this.attachmentStrip.classList.remove('hidden');
        for (const a of visible) {
            const chip = document.createElement('span');
            chip.className = 'attachment-chip';
            if (a.phiAttachment && a.uploadState === 'error')
                chip.classList.add('is-error');
            if (a.phiAttachment && a.uploadState !== 'ready')
                chip.classList.add('is-pending');
            chip.setAttribute('data-id', a.id);
            chip.title = a.path || a.errorReason || a.name;

            const icon = document.createElement('span');
            icon.className = 'attachment-icon';
            icon.textContent = a.source === 'paste' ? '⎘' : '⎗';
            chip.appendChild(icon);

            const name = document.createElement('span');
            name.className = 'attachment-name';
            name.textContent = formatChipName(a.name, 40);
            chip.appendChild(name);

            const size = document.createElement('span');
            size.className = 'attachment-size';
            size.textContent = this._formatSize(a.sizeBytes);
            chip.appendChild(size);

            if (a.phiAttachment) {
                const state = document.createElement('span');
                state.className = 'attachment-state';
                state.textContent =
                    a.uploadState === 'ready'
                        ? 'Ready'
                        : a.uploadState === 'uploading' ||
                            a.uploadState === 'attempted'
                          ? 'Uploading'
                          : a.uploadState === 'waiting'
                            ? 'Waiting to upload'
                            : a.uploadState === 'unknown'
                              ? 'Unconfirmed'
                              : `Error: ${a.errorReason || 'unavailable'}`;
                chip.appendChild(state);
                if (
                    a.uploadState === 'unknown' ||
                    a.uploadState === 'attempted'
                ) {
                    const check = document.createElement('button');
                    check.type = 'button';
                    check.className = 'attachment-retry';
                    check.textContent = 'Check';
                    check.setAttribute(
                        'aria-label',
                        `Check upload status for ${a.name}`,
                    );
                    check.addEventListener(
                        'click',
                        () =>
                            void this._checkAttachmentItemStatus(
                                activeTab as TabInfo,
                                a,
                                this.app?.scope,
                            ),
                    );
                    chip.appendChild(check);
                    if (a.uploadState === 'unknown') {
                        const retry = document.createElement('button');
                        retry.type = 'button';
                        retry.className = 'attachment-retry';
                        retry.textContent = 'Retry';
                        retry.setAttribute(
                            'aria-label',
                            `Retry upload for ${a.name}`,
                        );
                        retry.addEventListener(
                            'click',
                            () =>
                                void this._retryDeviceAttachment(
                                    activeTab as TabInfo,
                                    a,
                                ),
                        );
                        chip.appendChild(retry);
                    }
                }
            }

            const remove = document.createElement('button');
            remove.className = 'attachment-remove';
            remove.setAttribute('aria-label', 'Remove attachment');
            remove.textContent = '✕';
            const isFrozen = snapshot?.items?.some(
                (item: StagedAttachment) => item.id === a.id,
            );
            if (isFrozen) {
                remove.disabled = true;
                remove.title =
                    'This attachment is part of a submitted snapshot';
            } else {
                remove.addEventListener('click', () =>
                    this._removeAttachmentChip(a.id),
                );
            }
            chip.appendChild(remove);

            this.attachmentStrip.appendChild(chip);
        }
    }

    _formatSize(bytes: number) {
        if (!Number.isFinite(bytes) || bytes < 0) return '';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    _attachmentToast(message: string) {
        if (this.app && typeof this.app.showToast === 'function') {
            this.app.showToast(message, {
                type: 'error',
                title: 'Attachments',
            });
        } else {
            console.warn('[attachments]', message);
        }
    }

    // _initBrandHud wires hover/focus on the top-left Φ logo to open the
    // self-state HUD popover. No fetch on open/close — every field is
    // computed from local state (hostname, version, tab map, CPU sample).
    //
    // The popover lives in index.html as a sibling of .brand inside
    // .app-header, but on init we reparent it to <body> so it escapes
    // .app-header's z-index:100 stacking context. Without that reparent,
    // .diff-panel (z-index:1200) and .modal-overlay (z-index:10000)
    // cover the popover and steal its hover events.
    _initBrandHud() {
        const brand = document.querySelector<HTMLElement>('.brand');
        if (!brand) return;
        this.brandEl = brand;
        // Make the brand discoverable as interactive for keyboard users.
        if (!brand.hasAttribute('tabindex'))
            brand.setAttribute('tabindex', '0');
        if (!brand.hasAttribute('role')) brand.setAttribute('role', 'button');
        if (!brand.getAttribute('aria-describedby')) {
            brand.setAttribute('aria-describedby', 'self-hud-popover');
        }

        // Reparent the popover to <body> so its z-index competes in the
        // root stacking context. Idempotent — no-op if already there.
        if (this.selfHudEl && this.selfHudEl.parentNode !== document.body) {
            document.body.appendChild(this.selfHudEl);
        }

        // Reopen cooldown: ignore open triggers (mouseenter / focus) for
        // this many ms after a close. Prevents the flicker race where the
        // HUD closes (e.g. on outside-click), the cursor happens to be
        // still over the brand, and the next mouseenter reopens it.
        let lastClosedAt = 0;
        const HUD_REOPEN_COOLDOWN_MS = 200;

        const open = () => {
            if (this.selfHudCloseTimer) {
                clearTimeout(this.selfHudCloseTimer);
                this.selfHudCloseTimer = null;
            }
            if (Date.now() - lastClosedAt < HUD_REOPEN_COOLDOWN_MS) return;
            // The sessions slide-out owns the left of the screen while
            // open, and the brand-anchored HUD floats above it (z-index
            // 9999). Refuse to open until the drawer closes — on touch
            // this is the tap path, on mouse the hover path; both funnel
            // here.
            const sidebar = document.getElementById('sidebar-panel');
            if (sidebar?.classList.contains('drawer-open')) return;
            this._renderSelfHud();
            this._openSelfHud();
        };
        const scheduleClose = (delay = 150) => {
            if (this.selfHudCloseTimer) clearTimeout(this.selfHudCloseTimer);
            // Stamp lastClosedAt immediately so any subsequent mouseenter
            // during the fade-out falls inside the cooldown window.
            lastClosedAt = Date.now();
            this.selfHudCloseTimer = setTimeout(() => {
                this.selfHudCloseTimer = null;
                this._closeSelfHud();
            }, delay);
        };
        // closeNow is the "no-grace" close path: clears any pending timer,
        // stamps the cooldown, and closes synchronously. Used by every
        // close trigger except the mouseleave scheduler.
        const closeNow = () => {
            if (this.selfHudCloseTimer) {
                clearTimeout(this.selfHudCloseTimer);
                this.selfHudCloseTimer = null;
            }
            lastClosedAt = Date.now();
            this._closeSelfHud();
        };
        // Expose closeNow so hostname-click and other consumers don't
        // need to duplicate the cooldown bookkeeping.
        this._closeSelfHudNow = closeNow;

        brand.addEventListener('mouseenter', open);
        brand.addEventListener('focus', open);
        brand.addEventListener('mouseleave', () => scheduleClose());
        brand.addEventListener('blur', () => scheduleClose(0));

        // Hovering the hostname area must NOT open the HUD — the hostname
        // has its own click behavior (toggles the tab-selector dropdown)
        // and a HUD + tab-selector both opening would clash visually.
        // Close any open HUD when the cursor enters the hostname wrapper,
        // whether via direct entry or lateral movement from the logo.
        const hostnameWrapper = brand.querySelector('.hostname-wrapper');
        if (hostnameWrapper) {
            hostnameWrapper.addEventListener('mouseenter', () => {
                if (this.selfHudOpen) closeNow();
            });
        }

        // Keep the popover open if the cursor moves onto it (grace period).
        if (this.selfHudEl) {
            this.selfHudEl.addEventListener('mouseenter', () => {
                if (this.selfHudCloseTimer) {
                    clearTimeout(this.selfHudCloseTimer);
                    this.selfHudCloseTimer = null;
                }
            });
            this.selfHudEl.addEventListener('mouseleave', () =>
                scheduleClose(),
            );
        }

        // Track scroll/resize while open so the popover follows the brand
        // when the layout shifts. capture:true ensures we catch scrolls on
        // any container (not just window). passive:true keeps it cheap.
        if (this.selfHudEl) {
            window.addEventListener(
                'scroll',
                () => {
                    if (this.selfHudOpen) this._positionSelfHud();
                },
                { capture: true, passive: true },
            );
            window.addEventListener('resize', () => {
                if (this.selfHudOpen) this._positionSelfHud();
            });
        }

        // Esc closes the popover if focus is on the brand. Listening on
        // brand (not document) keeps scope narrow and avoids leaking
        // listeners across test instances.
        brand.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key === 'Escape' && this.selfHudOpen) {
                e.preventDefault();
                closeNow();
                brand.focus({ preventScroll: true });
            }
        });

        // Touch-only click toggle: on devices without hover (phones,
        // tablets), tap brand to open, tap again to close. On
        // mouse-driven devices, hover owns opening/closing; clicks pass
        // through to the outside-click handler below.
        const isTouch =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(hover: none)').matches;
        if (isTouch) {
            brand.addEventListener('click', (e) => {
                const target = e.target as Element | null;
                if (target?.closest('button, .hostname-wrapper')) return;
                if (this.selfHudOpen) closeNow();
                else open();
            });
        }

        // Outside-click closes. Clicks inside the brand or the popover
        // are skipped (the brand's own click handler is responsible for
        // those, and we don't want to fight with it).
        document.addEventListener('click', (e) => {
            if (!this.selfHudOpen) return;
            const t = e.target as Element | null;
            if (t?.closest?.('.brand') || t?.closest?.('#self-hud-popover'))
                return;
            closeNow();
        });
    }

    _openSelfHud() {
        if (!this.selfHudEl) return;
        this._positionSelfHud();
        this.selfHudEl.classList.remove('hidden');
        this.selfHudEl.classList.add('is-open');
        this.selfHudEl.setAttribute('aria-hidden', 'false');
        this.selfHudOpen = true;
    }

    // _positionSelfHud anchors the popover to the brand's current
    // viewport rect. Called on every open and on scroll/resize while
    // open. Inline style.top/.left beat any CSS rule, which is what
    // we want for dynamic positioning.
    _positionSelfHud() {
        if (!this.selfHudEl || !this.brandEl) return;
        const rect = this.brandEl.getBoundingClientRect();
        this.selfHudEl.style.top = `${Math.round(rect.bottom + 10)}px`;
        this.selfHudEl.style.left = `${Math.round(rect.left)}px`;
    }

    _closeSelfHud() {
        if (!this.selfHudEl) return;
        this.selfHudEl?.classList.remove('is-open');
        this.selfHudEl?.setAttribute('aria-hidden', 'true');
        this.selfHudOpen = false;
        // Hide from layout after the fade-out so it doesn't intercept clicks.
        setTimeout(() => {
            if (!this.selfHudOpen) this.selfHudEl?.classList.add('hidden');
        }, 220);
    }

    // _renderSelfHud paints the popover from local state. Pure DOM
    // mutation — no network. Re-run on every open so the values are
    // current as of the most recent open event.
    _renderSelfHud() {
        if (!this.selfHudEl) return;
        const version = this.app?.versionInfo?.version || '';
        const hud = buildSelfHud({
            hostname: this.app?.hostname || '',
            version,
            cpuPercent: this._hudCpuPercent(),
            tabs: this.tabs.values(),
        });

        // CPU-driven emphasis class on the popover so the cpu line tints
        // when load climbs. Matches the brand-logo class names.
        const level =
            hud.cpuPercent == null ? 'cpu-idle' : cpuLevel(hud.cpuPercent);
        for (const cls of [
            'cpu-idle',
            'cpu-moderate',
            'cpu-high',
            'cpu-critical',
        ]) {
            this.selfHudEl.classList.remove(cls);
        }
        this.selfHudEl.classList.add(level);

        const workingGlyph =
            hud.busy > 0
                ? '<span class="glyph glyph-working" title="Working">ϕ</span>'
                : '<span class="glyph glyph-idle" title="Idle">Φ</span>';
        const attentionGlyph =
            hud.attention > 0
                ? '<span class="glyph glyph-attention" title="Needs attention">☥</span>'
                : '';

        const versionBit = hud.version
            ? `<span class="self-hud-version">v${escapeHtml(hud.version)}</span>`
            : '';
        const hostBit = hud.hostname
            ? `<span class="glyph">Φ</span><span class="self-hud-host-name">${escapeHtml(hud.hostname)}</span>`
            : '<span class="glyph">Φ</span><span class="self-hud-host-name">phi</span>';

        this.selfHudEl.innerHTML = `
            <div class="self-hud-header">
                <span class="self-hud-host">${hostBit}</span>
                ${versionBit}
            </div>
            <div class="self-hud-rule" aria-hidden="true"></div>
            <div class="self-hud-metrics">
                <span class="metric">
                    <span class="metric-count">${hud.sessions}</span>
                    <span class="metric-label">session${hud.sessions === 1 ? '' : 's'}</span>
                </span>
                <span class="metric glyph-working">
                    ${workingGlyph}
                    <span class="metric-count">${hud.busy}</span>
                    <span class="metric-label">working</span>
                </span>
                ${
                    hud.attention > 0
                        ? `
                <span class="metric glyph-attention">
                    ${attentionGlyph}
                    <span class="metric-count">${hud.attention}</span>
                    <span class="metric-label">attention</span>
                </span>`
                        : ''
                }
            </div>
            <div class="self-hud-footer">
                <span class="cpu">${escapeHtml(formatHudCpu(hud))}</span>
                <span class="dim">${escapeHtml(formatHudLine(hud))}</span>
            </div>
        `;
    }

    private async sendPsiDraft(tab: TabInfo, text: string) {
        const state = getPiRpcControls(tab.paneId);
        if (tab.psiSend) {
            this._renderInputRestriction();
            return;
        }
        if (!state?.ready || state.exited)
            return this._setInputRestriction(psiOffline);
        if (
            state.busy ||
            state.queueDepth ||
            this._piRpcCompactPending?.has(tab.paneId)
        )
            return this._setInputRestriction(psiBusy);
        if (
            this.stagedAttachments.length ||
            !text.trim() ||
            text.trimStart().startsWith('/')
        )
            return this._setInputRestriction(
                'Psi RPC accepts plain text only.',
            );
        const revision = tab.psiEdit;
        const id = newAttachmentID();
        tab.draft = text;
        tab.psiSend = { id, text, state: 'pending' };
        if (!this.saveTabDraft(tab)) {
            tab.psiSend = undefined;
            return this._setInputRestriction(
                'Not sent. Cannot save a recovery copy. Copy your draft before leaving.',
            );
        }
        this._setInputRestriction('');
        let accepted: boolean | undefined;
        try {
            accepted = await rpcChatSendPsi(tab.paneId, text);
        } catch (error) {
            if ((error as { notSent?: boolean })?.notSent) accepted = false;
        }
        if (this.tabs.get(tab.paneId) !== tab || tab.psiSend?.id !== id) return;
        const active = this.getActiveTab() === tab;
        const unchanged =
            tab.psiEdit === revision &&
            tab.draft === text &&
            (!active || this.inputTextArea.value === text);
        if (accepted) {
            tab.psiSend = undefined;
            this.rememberRpcPrompt(tab, text.trim());
            this.appendPromptHistory(text.trim(), tab.cwd || '');
            if (unchanged) {
                tab.draft = '';
                if (active) {
                    this.inputTextArea.value = '';
                    this.lastInputValue = '';
                    this._historyCursor = -1;
                    this.adjustInputHeight();
                }
            }
        } else if (accepted === false && unchanged) {
            tab.psiSend = undefined;
            tab._inputRestriction =
                'Psi did not accept this message. Draft kept.';
        } else {
            tab.psiSend.state = accepted === false ? 'refused' : 'uncertain';
        }
        if (!this.saveTabDraft(tab))
            tab._inputRestriction =
                'Cannot update saved draft. Check the conversation before resending.';
        if (active) this._renderInputRestriction();
    }

    private rememberRpcPrompt(tab: TabInfo, payload: string) {
        if (!Array.isArray(tab.promptHistory)) tab.promptHistory = [];
        if (tab.promptHistory[0] !== payload) {
            tab.promptHistory.unshift(payload);
            if (tab.promptHistory.length > 100) tab.promptHistory.length = 100;
        }
        tab.chatHistoryCursor = -1;
        tab.chatHistoryPreCycleValue = undefined;
    }

    private appendPromptHistory(text: string, cwd: string) {
        fetch('/api/prompt-history/append', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, cwd }),
        }).catch((err) => console.warn('[prompt_history] append failed', err));
    }

    sendStagedInput(options?: {
        focusInputOnMobile?: boolean;
        submit?: boolean;
        followUp?: boolean;
    }) {
        const activeTab = this.getActiveTab();
        if (!activeTab) return;
        this._slashMenu?.onSend();

        const val = this.inputTextArea.value;
        const attachments = this.stagedAttachments;
        // Empty guard now also allows attachments-only sends. Without
        // this, "drop a screenshot, hit Send with no text" silently
        // does nothing — a confusing dead end.
        if (!val && attachments.length === 0) return;
        if (activeTab.coder === 'pi-rpc' && activeTab.piMode === 'psi') {
            void this.sendPsiDraft(activeTab, val);
            return;
        }
        const itemAttachments = attachments.filter(
            (item) => item.phiAttachment,
        );
        if (itemAttachments.length > 0) {
            this._sendAttachmentSnapshot(
                activeTab,
                val,
                attachments,
                itemAttachments,
            );
            return;
        }

        // A send abandons Pi recall; a deferred arrow flushes first so
        // Pi sees the keys in the order they were pressed.
        this._resetPiRecall({ flush: true });

        // Compose payload: text first (if any), then one formatted
        // attachment path per line. Path formatting is per-active-tab
        // coder (claude → @path, bash → raw path).
        const coder = activeTab.coder;
        const lines = [];
        if (val?.trim()) lines.push(val.trim());
        for (const a of attachments) {
            lines.push(
                formatAttachment(
                    coder,
                    a as unknown as Parameters<typeof formatAttachment>[1],
                ),
            );
        }
        let payload = lines.join('\n');

        if (coder === 'pi-rpc') {
            if (!rpcChatSend(activeTab.paneId, payload, options)) {
                this.app.showToast('pi chat: not ready', { type: 'error' });
                return;
            }
            // Per-chat, in-memory, current-session history for plain Up/Down
            // recall. Newest-first, consecutive duplicates skipped, capped at
            // 100 like the server-side store. Lives on the tab, dies with it;
            // Reset Chat clears it (see the reset handler in _renderPiRpcPresets).
            this.rememberRpcPrompt(activeTab, payload);
        } else {
            // Wrap in bracketed paste markers for large prompts or multiline text
            // to prevent TUI trickle-rendering / autocomplete lagging.
            // Codex requires bracketed paste even for short prompts so that
            // inline autocomplete does not intercept keystrokes / Enter.
            if (
                coder === 'codex' ||
                payload.length > 16 ||
                payload.includes('\n')
            ) {
                // biome-ignore lint/suspicious/noControlCharactersInRegex: bracketed-paste markers
                payload = `\x1b[200~${payload.replace(/\x1b/g, '\u241b')}\x1b[201~`;
            }

            // Record uncertainty BEFORE invoking the writer: it can accept a
            // prefix and close the socket (or throw) before returning. A known
            // offline refusal stays not-sent. sendInput still owns its toast.
            if (
                activeTab.pasteRecovery &&
                activeTab.ws &&
                !activeTab.isDead &&
                activeTab.ws.ws?.readyState === 1
            ) {
                activeTab.pasteRecovery = 'unconfirmed';
                this.saveActiveDraft();
            }
            const sent = this.sendInput(activeTab, `${payload}\r`);
            if (!sent) return;
        }

        // Record this prompt into ~/.phi/prompt_history.json BEFORE
        // clearing the textarea. Fire-and-forget so a slow disk
        // doesn't hold up the send. The backend handles dedup / cap
        // (FIFO at 100 entries, per-cwd filter).
        const sentText = val?.trim() ? val.trim() : '';
        if (sentText) {
            const cwdForHistory = this.app.sessionsManager?.activeCWD || '';
            this.appendPromptHistory(sentText, cwdForHistory);
            // Reset history cursor — user just sent fresh text, cycling
            // should start back at the most-recent prior entry.
            this._historyCursor = -1;
        }

        this.inputTextArea.value = '';
        this.lastInputValue = '';
        this.stagedAttachments = [];
        this.saveActiveDraft();
        this._renderAttachmentStrip();
        this.adjustInputHeight();
        this._resumeFollowOnSubmit(activeTab);

        // Auto sync clipboard on /copy command
        if (val?.includes('/copy')) {
            setTimeout(() => {
                this.app.syncRemoteClipboard?.();
            }, 300);
        }

        this.inputTextArea.focus({ preventScroll: true });
    }

    _sendAttachmentSnapshot(
        tab: TabInfo,
        text: string,
        attachments: StagedAttachment[],
        items: StagedAttachment[],
    ) {
        const legacy = attachments.filter(
            (item: StagedAttachment) => !item.phiAttachment,
        );
        if (legacy.length > 0) {
            tab._attachmentNotice =
                'Send legacy path attachments separately from new attachments.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (tab.coder !== 'pi') {
            tab._attachmentNotice =
                'Native attachment sending is available only in regular Pi panes.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (items.length < 1 || items.length > 8) {
            tab._attachmentNotice =
                'Send between 1 and 8 attachments at a time.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (
            items.reduce(
                (sum, item: StagedAttachment) => sum + (item.sizeBytes || 0),
                0,
            ) >
            50 * 1024 * 1024
        ) {
            tab._attachmentNotice =
                'The attachment batch is over the 50 MiB send limit. Remove a file and send again.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (tab._attachmentConflict) {
            tab._attachmentNotice =
                'This draft changed in another tab. Keep this copy open; reload or resolve the conflict before sending.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (tab._attachmentPendingSnapshot) {
            tab._attachmentNotice =
                'Resolve the earlier attachment submission before sending another attachment.';
            this._renderAttachmentStatus(tab);
            return;
        }
        const notReady = items.find(
            (item: StagedAttachment) => item.uploadState !== 'ready',
        );
        if (notReady) {
            tab._attachmentNotice =
                notReady.uploadState === 'unknown'
                    ? 'Upload is not confirmed. Check its status before selecting it again.'
                    : 'Wait for the attachment upload to finish or remove the failed item.';
            this._renderAttachmentStatus(tab);
            return;
        }
        const owner = items[0].owner as AttachmentOwnerRecord;
        const scope =
            this._attachmentRequestScopes.get(items[0].id)?.scope || null;
        const foreign = items.find(
            (item: StagedAttachment) =>
                !item.owner ||
                item.owner.paneId !== tab.paneId ||
                this._attachmentOwnerKey(item.owner) !==
                    this._attachmentOwnerKey(owner) ||
                !this._attachmentOwnerCurrent(
                    tab,
                    item.owner,
                    this._attachmentRequestScopes.get(item.id)?.scope ?? null,
                ),
        );
        if (!owner || foreign) {
            tab._attachmentNotice =
                'This attachment belongs to another pane or Phi server. Select it again here.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (
            !tab.piBridge ||
            tab.piBridge.connected !== true ||
            !(tab.piBridge.capabilities || []).includes('pi.attachments.v3')
        ) {
            tab._attachmentNotice =
                'Pi attachment sending is unavailable for this pane. Existing text and paste/drop behavior is unchanged.';
            this._renderAttachmentStatus(tab);
            return;
        }
        const ownerKey = this._attachmentOwnerKey(owner);
        const context = tab._attachmentContext;
        if (!context || tab._attachmentContextOwnerKey !== ownerKey) {
            void this._refreshAttachmentContext(tab, owner, scope ?? undefined);
            tab._attachmentNotice =
                'Checking Pi state. Press Send again when the attachment control is ready.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (
            !context.available ||
            !context.process_id ||
            !context.generation ||
            context.session_id === null ||
            context.leaf_id === null
        ) {
            tab._attachmentNotice =
                'Pi attachment sending is unavailable or its target state is unknown. Keep this draft and press Send again after reconnect.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (
            items.some((item: StagedAttachment) => item.kind === 'image') &&
            context.image_available !== true
        ) {
            tab._attachmentNotice =
                'The current Pi model is not confirmed to support image input.';
            this._renderAttachmentStatus(tab);
            return;
        }
        const snapshot: AttachmentSnapshot = {
            id: '',
            pane: tab.paneId,
            owner: { ...owner },
            ownerKey,
            draftRevision: Number.isSafeInteger(tab._attachmentRevision)
                ? tab._attachmentRevision
                : 0,
            context: {
                process_id: context.process_id,
                generation: context.generation,
                session_id: context.session_id,
                leaf_id: context.leaf_id,
                model: context.model ? { ...context.model } : null,
            },
            scope: scope as BackendScope,
            refreshContextBeforeDispatch: this._attachmentNetworkOffline(),
            text: text.trim(),
            items: items.slice(),
            state: 'sending',
            outboxState: 'waiting',
            reason: '',
        };
        this._resetPiRecall({ flush: true });
        tab._attachmentPendingSnapshot = snapshot;
        tab.draft = '';
        tab.draftAttachments = [];
        this.inputTextArea.value = '';
        this.lastInputValue = '';
        this.stagedAttachments = [];
        tab._attachmentEditVersion = (tab._attachmentEditVersion || 0) + 1;
        this._writeLegacyTabDraft(tab);
        this._renderAttachmentStrip();
        tab._attachmentNotice = 'Saving an attachment snapshot before sending.';
        this._renderAttachmentStatus(tab);
        void this._freezeAndDispatchAttachmentSnapshot(tab, snapshot);
    }

    async _freezeAndDispatchAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        // Freeze shares the draft-write queue. New typing stays local at once,
        // then persists after this atomic snapshot, not with a future revision.
        // Only preparation is queued; dispatch must not delay the next save.
        const previous = tab._attachmentPersistChain;
        const freezing = (previous || Promise.resolve())
            .catch(() => {})
            .then(() => this._freezeAttachmentSnapshot(tab, snapshot));
        tab._attachmentPersistChain = freezing;
        try {
            const frozen = await freezing;
            if (!frozen || tab._attachmentPendingSnapshot !== snapshot) return;
            tab._attachmentNotice =
                frozen.warning || 'Submitting attachment to Pi…';
            this._renderAttachmentStatus(tab);
            if (
                ['dispatched', 'refused', 'cancelled'].includes(
                    frozen.outbox.state,
                )
            ) {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    frozen.outbox.state,
                    frozen.outbox.reason,
                );
            } else if (frozen.outbox.state === 'waiting') {
                if (snapshot.refreshContextBeforeDispatch) {
                    await this._recoverAttachmentOutbox(tab, snapshot, true);
                } else {
                    await this._dispatchAttachmentSnapshot(tab, snapshot, true);
                }
            } else if (
                frozen.outbox.state === 'attempted' ||
                frozen.outbox.state === 'unknown'
            ) {
                snapshot.state = 'unknown';
                tab._attachmentNotice =
                    'Submission not confirmed. Check Pi before resending.';
                this._renderAttachmentStatus(tab);
                await this._checkAttachmentSendStatus(tab, snapshot);
            }
        } catch {
            if (tab._attachmentPendingSnapshot === snapshot) {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'refused',
                    'storage',
                );
            }
        } finally {
            if (tab._attachmentPersistChain === freezing)
                tab._attachmentPersistChain = null;
        }
    }

    async _freezeAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        if (
            tab._attachmentPendingSnapshot !== snapshot ||
            snapshot.outboxState !== 'waiting'
        )
            return;
        snapshot.draftRevision = Number.isSafeInteger(tab._attachmentRevision)
            ? tab._attachmentRevision
            : 0;
        if (!snapshot.refreshContextBeforeDispatch) {
            // Bind a NEW online send to a live leaf, not an event-time
            // cache. Never change the origin or rebind a saved outbox.
            // The composer has already responded locally to this click.
            tab._attachmentNotice =
                'Checking Pi state before submitting the attachment.';
            this._renderAttachmentStatus(tab);
            try {
                const context = await getAttachmentPiContext({
                    ...snapshot.owner,
                    scope: snapshot.scope,
                });
                if (
                    tab._attachmentPendingSnapshot !== snapshot ||
                    snapshot.outboxState !== 'waiting'
                )
                    return;
                if (
                    !context.available ||
                    context.process_id !== snapshot.context.process_id ||
                    context.generation !== snapshot.context.generation ||
                    context.session_id !== snapshot.context.session_id ||
                    context.model?.provider !==
                        snapshot.context.model?.provider ||
                    context.model?.id !== snapshot.context.model?.id ||
                    context.leaf_id === null
                ) {
                    this._finishAttachmentSnapshot(
                        tab,
                        snapshot,
                        'refused',
                        context.available ? 'stale' : 'unavailable',
                    );
                    return;
                }
                snapshot.context = {
                    ...snapshot.context,
                    leaf_id: context.leaf_id,
                };
            } catch {
                // Keep the original target if this read fails. Save the
                // snapshot locally and use the existing strict recovery.
                snapshot.refreshContextBeforeDispatch = true;
            }
        }
        if (
            tab._attachmentPendingSnapshot !== snapshot ||
            snapshot.outboxState !== 'waiting'
        )
            return;
        const frozen = await this.attachmentStore.freezeDraft(
            snapshot.owner,
            snapshot.draftRevision,
            {
                text: snapshot.text,
                context: snapshot.context,
                items: snapshot.items as unknown as StoredAttachmentItem[],
            },
        );
        if ((snapshot.outboxState as string) === 'cancelled') {
            if (!frozen.conflict) {
                snapshot.id = frozen.outbox.id;
                await this.attachmentStore.cancelWaitingSend(snapshot.id);
            }
            return;
        }
        if (tab._attachmentPendingSnapshot !== snapshot) return;
        if (frozen.conflict) {
            this._finishAttachmentSnapshot(tab, snapshot, 'refused', 'stale');
            return;
        }
        snapshot.id = frozen.outbox.id;
        snapshot.outboxState = frozen.outbox.state;
        tab._attachmentRevision = Math.max(
            tab._attachmentRevision || 0,
            snapshot.draftRevision + 1,
        );
        return frozen;
    }

    async _dispatchAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
        explicit = false,
    ) {
        if (!snapshot.id || tab._attachmentPendingSnapshot !== snapshot) return;
        if (
            this.getActiveTab() !== tab ||
            !this.attachmentStore.isActive(snapshot.owner) ||
            !this._attachmentOwnerCurrent(tab, snapshot.owner, snapshot.scope)
        ) {
            snapshot.state = 'sending';
            snapshot.outboxState = 'waiting';
            tab._attachmentNotice =
                'Attachment send is parked for its original pane and backend.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (this._attachmentNetworkOffline()) {
            snapshot.state = 'sending';
            snapshot.outboxState = 'waiting';
            tab._attachmentNotice =
                'Waiting to submit the saved attachment snapshot.';
            this._renderAttachmentStatus(tab);
            return;
        }
        const claim = await this.attachmentStore.claimSend(
            snapshot.id,
            explicit,
        );
        if (tab._attachmentPendingSnapshot !== snapshot) return;
        const outbox = claim.outbox;
        if (!claim.claimed) {
            if (
                outbox &&
                ['dispatched', 'refused', 'cancelled'].includes(outbox.state)
            ) {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    outbox.state,
                    outbox.reason,
                );
            } else if (
                outbox?.state === 'attempted' ||
                outbox?.state === 'unknown'
            ) {
                snapshot.outboxState = outbox.state;
                snapshot.state = 'unknown';
                tab._attachmentNotice =
                    'Submission not confirmed. Check Pi before resending.';
                this._renderAttachmentStatus(tab);
                void this._checkAttachmentSendStatus(tab, snapshot);
            }
            return;
        }
        snapshot.outboxState = 'attempted';
        const body = {
            id: snapshot.id,
            pane: snapshot.pane,
            context: snapshot.context as AttachmentSendBody['context'],
            text: snapshot.text,
            attachment_ids: snapshot.items.map(
                (item: StagedAttachment) => item.id,
            ),
        };
        try {
            const result = await sendAttachmentPrompt(
                { ...snapshot.owner, scope: snapshot.scope },
                body,
            );
            if (result.state === 'dispatched') {
                this._finishAttachmentSnapshot(tab, snapshot, 'dispatched', '');
                return;
            }
            if (result.state === 'refused') {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'refused',
                    result.reason,
                );
                return;
            }
            this._finishAttachmentSnapshot(
                tab,
                snapshot,
                'unknown',
                'uncertain',
            );
            await this._checkAttachmentSendStatus(tab, snapshot);
        } catch (error) {
            if (error instanceof AttachmentRequestError && !error.uncertain) {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'refused',
                    error.reason,
                );
                return;
            }
            this._finishAttachmentSnapshot(
                tab,
                snapshot,
                'unknown',
                'uncertain',
            );
            await this._checkAttachmentSendStatus(tab, snapshot);
        }
    }

    _finishAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
        state: AttachmentSendState,
        reason: string,
    ) {
        if (tab._attachmentPendingSnapshot !== snapshot) return;
        snapshot.state = state;
        snapshot.outboxState = state;
        snapshot.reason = reason;
        if (snapshot.id)
            void this.attachmentStore.updateOutbox(snapshot.id, state, reason);
        if (state === 'dispatched') {
            tab._attachmentPendingSnapshot = null;
            tab._attachmentLastSubmitted = snapshot;
            for (const item of snapshot.items)
                this._attachmentRequestScopes.delete(item.id);
            tab._attachmentNotice = 'Submitted to Pi.';
        } else if (state === 'unknown') {
            tab._attachmentNotice =
                'Submission not confirmed. Check Pi before resending.';
        } else {
            tab._attachmentNotice = attachmentRefusalNotice(reason);
        }
        this._renderAttachmentStripForTab(tab);
        this._renderAttachmentStatus(tab);
    }

    _renderAttachmentStripForTab(tab: TabInfo) {
        if (this.getActiveTab() !== tab) return;
        this.stagedAttachments = tab.draftAttachments || [];
        this._renderAttachmentStrip();
    }

    async _checkAttachmentSendStatus(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
    ) {
        if (
            this.getActiveTab() !== tab ||
            this._attachmentNetworkOffline() ||
            snapshot._statusPending
        )
            return;
        snapshot._statusPending = true;
        try {
            const status = await getAttachmentSendStatus(
                { ...snapshot.owner, scope: snapshot.scope },
                snapshot.id,
            );
            if (tab._attachmentPendingSnapshot !== snapshot) return;
            if (status.state === 'dispatched' || status.state === 'refused') {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    status.state,
                    status.reason,
                );
            } else {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'unknown',
                    'uncertain',
                );
                this._scheduleAttachmentRecovery(
                    tab,
                    snapshot.owner,
                    snapshot.scope,
                );
            }
        } catch {
            if (tab._attachmentPendingSnapshot === snapshot) {
                this._finishAttachmentSnapshot(
                    tab,
                    snapshot,
                    'unknown',
                    'uncertain',
                );
                this._scheduleAttachmentRecovery(
                    tab,
                    snapshot.owner,
                    snapshot.scope,
                );
            }
        } finally {
            snapshot._statusPending = false;
        }
    }

    _restoreAttachmentSnapshot(
        tab: TabInfo,
        snapshot: AttachmentSnapshot,
        warnDuplicate: boolean,
    ) {
        if (
            tab._attachmentPendingSnapshot !== snapshot &&
            tab._attachmentLastSubmitted !== snapshot
        )
            return;
        if (
            warnDuplicate &&
            !window.confirm(
                'Pi may already have received this attachment. Restoring it and sending again can create a duplicate. Continue?',
            )
        )
            return;
        const currentText =
            this.getActiveTab() === tab
                ? this.inputTextArea.value
                : tab.draft || '';
        const currentAttachments =
            this.getActiveTab() === tab
                ? this.stagedAttachments
                : tab.draftAttachments || [];
        if (currentText || currentAttachments.length) {
            tab._attachmentNotice =
                'Clear the next draft before restoring this attachment snapshot.';
            this._renderAttachmentStatus(tab);
            return;
        }
        if (tab._attachmentPendingSnapshot === snapshot)
            tab._attachmentPendingSnapshot = null;
        if (tab._attachmentLastSubmitted === snapshot)
            tab._attachmentLastSubmitted = null;
        tab.draft = snapshot.text;
        tab.draftAttachments = snapshot.items.slice();
        if (this.getActiveTab() === tab) {
            this.inputTextArea.value = snapshot.text;
            this.lastInputValue = snapshot.text;
            this.stagedAttachments = tab.draftAttachments;
            this.saveActiveDraft();
            this._renderAttachmentStrip();
            this.adjustInputHeight();
            this.inputTextArea.focus({ preventScroll: true });
        } else {
            this.saveTabDraft(tab);
        }
        tab._attachmentNotice =
            'Snapshot restored. Review it and press Send to create a new submission.';
        this._renderAttachmentStatus(tab);
    }

    sendRawInput(
        bytes: string | Uint8Array,
        {
            focusInputOnMobile = true,
            submit = false,
        }: { focusInputOnMobile?: boolean; submit?: boolean } = {},
    ) {
        const activeTab = this.getActiveTab();
        if (!activeTab || activeTab.coder === 'pi-rpc') return;
        // The backend PTY layer handles the Windows ConPTY quirk where a \r
        // bundled with preceding text fails to register as Enter — see pkg/pty.
        const sent = this.sendInput(activeTab, bytes);
        if (!sent) return;

        const isMobile = prefersInputBarFocus();
        if (isMobile) {
            if (
                focusInputOnMobile &&
                !activeTab.directMode &&
                this.inputTextArea
            ) {
                this.inputTextArea.focus({ preventScroll: true });
            } else {
                this.inputTextArea?.blur();
            }
        } else {
            this.focusActiveTerminal();
        }

        // Sending bytes is not a submit unless the caller says so: Cancel,
        // Escape, Ctrl+T, and quick-nav arrows must leave a reader in place.
        if (submit) this._resumeFollowOnSubmit(activeTab);

        // Auto sync clipboard on /copy command
        if (typeof bytes === 'string' && bytes.includes('/copy')) {
            setTimeout(() => {
                this.app.syncRemoteClipboard?.();
            }, 300);
        }
    }

    /**
     * Send input to a SPECIFIC tab — does NOT re-resolve the active tab.
     * Thin wrapper over sendInput() (which owns the disconnect toast +
     * reconnect overlay) plus the scroll follow-up. Deliberately does NOT
     * steal focus — delayed callbacks must not refocus a tab the user has
     * switched away from. Use from setTimeout chains or anywhere the
     * active tab may have changed between scheduling and firing.
     */
    sendToTab(tabInfo: TabInfo, payload: string, { submit = false } = {}) {
        const sent = this.sendInput(tabInfo, payload);
        if (sent && submit) this._resumeFollowOnSubmit(tabInfo);
        return sent;
    }

    isAgyAutoEnterTab(tab?: TabInfo | null): boolean {
        return Boolean(tab && isAgyAutoEnterEligible(tab.coder));
    }

    isAgyAutoEnterConfigEnabled(): boolean {
        return this.app?.config?.agy_auto_enter !== false;
    }

    getAgyAutoEnterSeconds(): number {
        const raw = Number.parseInt(
            String(this.app?.config?.agy_auto_enter_seconds ?? ''),
            10,
        );
        if (!Number.isFinite(raw) || raw <= 0) return 3;
        return Math.min(60, Math.max(1, raw));
    }

    toggleTabAutoEnter(
        tab: TabInfo | null | undefined = this.getActiveTab(),
    ): boolean {
        if (
            !tab ||
            !this.isAgyAutoEnterTab(tab) ||
            !this.isAgyAutoEnterConfigEnabled()
        ) {
            this.updateAgyAutoEnterUI();
            return false;
        }
        if (tab.autoEnterActive) {
            this._stopTabAutoEnter(tab);
            this.updateAgyAutoEnterUI();
            return false;
        }
        this._startTabAutoEnter(tab, { immediate: true });
        this.updateAgyAutoEnterUI();
        return true;
    }

    _startTabAutoEnter(
        tab: TabInfo,
        { immediate = true }: { immediate?: boolean } = {},
    ) {
        if (!this.isAgyAutoEnterTab(tab) || !this.isAgyAutoEnterConfigEnabled())
            return;
        if (tab._autoEnterTimer != null) {
            this._autoEnterClock.clearInterval(tab._autoEnterTimer);
            tab._autoEnterTimer = null;
        }
        const intervalMs = this.getAgyAutoEnterSeconds() * 1000;
        tab.autoEnterActive = true;
        tab._autoEnterIntervalMs = intervalMs;
        this._syncTabAutoEnterBadge(tab);
        if (immediate) {
            this._fireTabAutoEnterTick(tab);
        }
        tab._autoEnterTimer = this._autoEnterClock.setInterval(() => {
            this._fireTabAutoEnterTick(tab);
        }, intervalMs);
    }

    _stopTabAutoEnter(tab?: TabInfo | null) {
        if (!tab) return;
        if (tab._autoEnterTimer != null) {
            this._autoEnterClock.clearInterval(tab._autoEnterTimer);
            tab._autoEnterTimer = null;
        }
        tab.autoEnterActive = false;
        tab._autoEnterIntervalMs = undefined;
        this._syncTabAutoEnterBadge(tab);
    }

    _fireTabAutoEnterTick(tab: TabInfo): boolean {
        if (
            !tab.autoEnterActive ||
            !this.isAgyAutoEnterTab(tab) ||
            !this.isAgyAutoEnterConfigEnabled() ||
            this.tabs.get(tab.paneId) !== tab
        ) {
            this._stopTabAutoEnter(tab);
            if (this.getActiveTab() === tab) this.updateAgyAutoEnterUI(tab);
            return false;
        }
        // Skip quietly while disconnected or reconnecting so background ticks
        // never spam error toasts or force reconnect overlays.
        if (!tab.ws || tab.isDead) return false;
        const ok = tab.ws.sendInput('\r');
        if (!ok) return false;
        tab.userTaskActive = true;
        tab.userTaskStartTime = Date.now();
        return true;
    }

    _syncTabAutoEnterBadge(tab: TabInfo) {
        const tabEl = tab.tabEl;
        if (!tabEl) return;
        const active = Boolean(
            tab.autoEnterActive && this.isAgyAutoEnterTab(tab),
        );
        tabEl.classList?.toggle?.('auto-enter-active', active);
        const existing = tabEl.querySelector?.('.tab-auto-enter-badge');
        if (active) {
            if (!existing && typeof document !== 'undefined') {
                const badge = document.createElement('span');
                badge.className = 'tab-auto-enter-badge';
                badge.setAttribute('aria-hidden', 'true');
                badge.title = `Auto-Enter active (every ${this.getAgyAutoEnterSeconds()}s)`;
                const closeBtn = tabEl.querySelector?.('.tab-close');
                if (closeBtn) closeBtn.before(badge);
                else tabEl.appendChild?.(badge);
            } else if (existing instanceof HTMLElement) {
                existing.title = `Auto-Enter active (every ${this.getAgyAutoEnterSeconds()}s)`;
            }
        } else {
            existing?.remove?.();
        }
    }

    syncAgyAutoEnterConfig() {
        const enabled = this.isAgyAutoEnterConfigEnabled();
        const intervalMs = this.getAgyAutoEnterSeconds() * 1000;
        for (const tab of this.tabs.values()) {
            if (!tab.autoEnterActive) continue;
            if (!enabled || !this.isAgyAutoEnterTab(tab)) {
                this._stopTabAutoEnter(tab);
            } else if (tab._autoEnterIntervalMs !== intervalMs) {
                this._startTabAutoEnter(tab, { immediate: false });
            } else {
                this._syncTabAutoEnterBadge(tab);
            }
        }
        this.updateAgyAutoEnterUI();
    }

    updateAgyAutoEnterUI(tab?: TabInfo | null) {
        const btn = this.agyAutoEnterBtn;
        if (!btn) return;
        const target = tab === undefined ? this.getActiveTab() : tab;
        const visible =
            Boolean(target) &&
            this.isAgyAutoEnterTab(target) &&
            this.isAgyAutoEnterConfigEnabled();
        if (!visible || !target) {
            if (
                this.sendInputBtn &&
                btn.parentElement !== this.sendInputBtn.parentElement
            ) {
                this.sendInputBtn.before(btn);
            }
            btn.classList.add('hidden');
            btn.hidden = true;
            btn.classList.remove('active');
            btn.setAttribute('aria-pressed', 'false');
            return;
        }
        // Keep Auto-Enter reachable in direct-input (collapsed composer) mode
        // right beside Interrupt/Expand, and restore it beside Send when expanded.
        if (target.directMode && this.directModeToggle) {
            const anchor =
                this.cancelInputBtn &&
                this.cancelInputBtn.parentElement ===
                    this.directModeToggle.parentElement
                    ? this.cancelInputBtn
                    : this.directModeToggle;
            if (
                btn.parentElement !== anchor.parentElement ||
                btn.nextElementSibling !== anchor
            ) {
                anchor.before(btn);
            }
        } else if (
            this.sendInputBtn &&
            (btn.parentElement !== this.sendInputBtn.parentElement ||
                btn.nextElementSibling !== this.sendInputBtn)
        ) {
            this.sendInputBtn.before(btn);
        }
        const seconds = this.getAgyAutoEnterSeconds();
        const active = Boolean(target.autoEnterActive);
        btn.classList.remove('hidden');
        btn.hidden = false;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
        const labelEl = btn.querySelector('.agy-auto-enter-label');
        if (labelEl) {
            labelEl.textContent = `↵ ${seconds}s`;
        } else {
            btn.textContent = `↵ ${seconds}s`;
        }
        const statusText = active
            ? `Auto-Enter every ${seconds}s: On — click to stop`
            : `Auto-Enter every ${seconds}s: Off — click to press Enter every ${seconds}s`;
        btn.title = statusText;
        btn.setAttribute(
            'aria-label',
            active
                ? `Auto-Enter every ${seconds}s (On)`
                : `Auto-Enter every ${seconds}s (Off)`,
        );
    }

    /**
     * Raw key→PTY forwarding shared by the staged-input bar (when empty),
     * the terminal's custom key handler (non-direct mode), and the mobile
     * document-level fallback. Maps a keydown to the bytes the PTY expects
     * and sends them via sendToTab (no focus steal — callers own focus).
     * Consumes a matched key (preventDefault) even without an active tab,
     * mirroring the original staged-input map. Returns true when consumed.
     * Emptiness/modifier gates are caller concerns, not decided here.
     */
    _forwardKeyToPty(e: KeyboardEvent, tab: TabInfo | undefined) {
        if (tab?.coder === 'pi-rpc') return false;
        if (e.isComposing) return false; // never emit bytes mid-IME composition
        let sendChar = null;
        // Shift+Tab (Backtab) — also prevents the browser focus shift.
        if (e.key === 'Tab' && e.shiftKey) {
            sendChar = '\x1b[Z';
        } else {
            const keys = {
                ArrowUp: '\u001b[A',
                ArrowDown: '\u001b[B',
                ArrowLeft: '\u001b[D',
                ArrowRight: '\u001b[C',
                PageUp: '\u001b[5~',
                PageDown: '\u001b[6~',
                Home: '\u001b[H',
                End: '\u001b[F',
                Delete: '\u001b[3~',
                Tab: '\t',
                Enter: '\r',
                Escape: '\x1b',
                Backspace: '\x7f',
            };
            if (keys[e.key as keyof typeof keys]) {
                sendChar = keys[e.key as keyof typeof keys];
            } else if (e.ctrlKey) {
                const ctrlKeys = {
                    c: '\x03',
                    o: '\x0f',
                    p: '\x10',
                    t: '\x14',
                };
                const lowerKey = e.key.toLowerCase() as keyof typeof ctrlKeys;
                if (ctrlKeys[lowerKey]) {
                    sendChar = ctrlKeys[lowerKey];
                }
            }
        }
        if (sendChar === null) return false;
        e.preventDefault();
        // Forwarding a key is not a submit except when the key is Enter.
        if (tab) {
            if (e.key === 'Enter')
                this.sendToTab(tab, sendChar, { submit: true });
            else this.sendToTab(tab, sendChar);
        }
        return true;
    }

    /**
     * Legacy OpenCode can discard Enter while updating a pasted command.
     * Keep its 200ms gap pinned to the clicked tab. V2 Mini queues Enter
     * behind a pending paste, so it uses the atomic form, like Pi.
     */
    sendSlashCommand(
        tabInfo: TabInfo,
        cmd: string,
        { focusInputOnMobile = true } = {},
    ) {
        if (tabInfo?.coder === 'pi-rpc') return false;
        // An obsolete exact-Compact target dispatches nowhere: the tab
        // object is no longer the pane's current session, so neither
        // the native API nor the legacy PTY paste may fire from it.
        // (sendInput never checks map membership, so merely failing
        // eligibility would still PTY-send.) Other commands and
        // backends keep legacy behavior.
        if (
            cmd === '/compact' &&
            tabInfo?.coder === 'pi' &&
            this.tabs &&
            this.tabs.get(tabInfo.paneId) !== tabInfo
        )
            return true;
        // Exact /compact on a capable ordinary Pi tab takes the native
        // bridge path; anything incapable keeps the legacy paste+Enter.
        // Eligibility precedes every native guard, so a later click
        // while disconnected still reaches the legacy PTY action even
        // when an old HTTP request is still pending.
        if (
            cmd === '/compact' &&
            tabInfo?.coder === 'pi' &&
            this._piBridgeCompactEligible(tabInfo)
        ) {
            return this._sendPiBridgeCompact(tabInfo, {
                focusInputOnMobile,
            });
        }
        // Exact /reload mirrors /compact: an obsolete target
        // dispatches nowhere, a capable tab takes the native bridge
        // path, and anything else keeps the legacy paste+Enter.
        // Unlike Compact, a possibly-sent native marker still blocks
        // the legacy path when capability is lost: an uncertain
        // dispatch never silently becomes a second reload. A waiting
        // press cancels and a review press dismisses on any path.
        if (cmd === '/reload' && tabInfo?.coder === 'pi') {
            if (this.tabs && this.tabs.get(tabInfo.paneId) !== tabInfo)
                return true;
            if (this._piReloadCancelOrDismiss(tabInfo, focusInputOnMobile))
                return true;
            if (this._piBridgeReloadEligible(tabInfo)) {
                return this._sendPiBridgeReload(tabInfo, {
                    focusInputOnMobile,
                });
            }
            if (this._piReloadBlocked(tabInfo)) {
                this._piReloadToast(
                    this._piReloadIntentText(
                        tabInfo._piReloadIntent as PiReloadIntent,
                    ),
                );
                this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
                return true;
            }
            if (this._piReloadQueueOffline(tabInfo, focusInputOnMobile))
                return true;
        }
        const paste = `\x1b[200~${cmd}\x1b[201~`;
        const legacyOpenCode =
            tabInfo.coder === 'opencode' && !isOpenCodeMini(tabInfo);
        const sent = this.sendToTab(
            tabInfo,
            legacyOpenCode ? paste : `${paste}\r`,
            { submit: true },
        );
        if (!sent) return false;
        if (legacyOpenCode) {
            // The command is already authorized; only a newer viewport intent
            // cancels the follow, never the send.
            const intent = tabInfo._viewportIntentSeq;
            setTimeout(() => {
                this.sendToTab(tabInfo, '\r', {
                    submit: intent === tabInfo._viewportIntentSeq,
                });
            }, 200);
        }
        this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
        return true;
    }

    // _focusAfterSlashCommand keeps one focus tail for the legacy and
    // native slash paths: mobile honors the caller's focus option and
    // desktop returns to the terminal.
    _focusAfterSlashCommand(tabInfo: TabInfo, focusInputOnMobile: boolean) {
        const isMobile = prefersInputBarFocus();
        if (isMobile) {
            if (
                focusInputOnMobile &&
                !tabInfo.directMode &&
                this.inputTextArea
            ) {
                this.inputTextArea.focus({ preventScroll: true });
            } else {
                this.inputTextArea?.blur();
            }
        } else {
            this.focusActiveTerminal();
        }
    }

    // _sendPiBridgeCompact runs the native bridge path for an exact
    // /compact on a capable Pi PTY tab. Always handled (true): a press
    // during a turn is held for that turn, an unqueueable press explains
    // itself, and a dispatch never replays on refusal, error, timeout,
    // or disconnect. Draft and attachments are never touched here;
    // focus matches the legacy slash path.
    _sendPiBridgeCompact(tabInfo: TabInfo, { focusInputOnMobile = true } = {}) {
        const paneId = tabInfo.paneId;
        // One native request per pane; a duplicate desktop/mobile
        // click while one is pending is swallowed, never replayed.
        if (this._piBridgeCompactPending?.get(paneId)) return true;
        const view = tabInfo.piBridge;
        // A second press cancels the turn-scoped queue instead of
        // dispatching or stacking another request.
        if (tabInfo._piCompactQueued) {
            tabInfo._piCompactQueued = null;
            this._piCompactToast('Queued compaction cancelled');
            this._refreshPiBridgeModels(tabInfo);
            return true;
        }
        const readiness = piBridgeCompactReady(view);
        if (!readiness.ready) {
            // Pi is already running a turn: remember the explicit
            // press and dispatch once that turn settles. Never queue
            // for queued messages, active/unknown compaction, or an
            // unknown Pi state. A press that cannot queue still gets
            // an explanation instead of a dead grey control.
            if (view && this._piBridgeCompactQueueable(tabInfo)) {
                tabInfo._piCompactQueued = {
                    ws: tabInfo.ws,
                    generation: view.generation,
                    lastRun:
                        typeof view.last_run === 'string' ? view.last_run : '',
                };
                this._piCompactToast('Compact queued — runs when Pi is idle');
                this._refreshPiBridgeModels(tabInfo);
            } else {
                this._piCompactToast(
                    piBridgeCompactReasonText(readiness.reason),
                );
            }
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        // Ready implies a view; the guard keeps that visible to the reader.
        if (!view) return true;
        const controller = new AbortController();
        const op: PiCompactOp = {
            tab: tabInfo,
            ws: tabInfo.ws,
            generation: view.generation,
            paneId,
            controller,
            timer: null,
        };
        if (!this._piBridgeCompactPending)
            this._piBridgeCompactPending = new Map();
        this._piBridgeCompactPending.set(paneId, op);
        // The timer finalizes directly: a dropped response still
        // reports unknown even when fetch ignores the abort signal.
        op.timer = setTimeout(() => {
            controller.abort();
            this._finalizePiBridgeCompact(op, { kind: 'unknown' });
        }, PI_BRIDGE_COMPACT_TIMEOUT_MS);
        let request: any;
        try {
            request = fetch('/api/pi-bridge/compact', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pane: paneId,
                    generation: view.generation,
                    telemetry_revision: view.telemetry_revision,
                }),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            request = Promise.reject(error);
        }
        Promise.resolve(request)
            .then(
                (res) => {
                    let parsed = null;
                    try {
                        parsed =
                            typeof res?.json === 'function' ? res.json() : null;
                    } catch {
                        parsed = null;
                    }
                    return Promise.resolve(parsed)
                        .catch(() => null)
                        .then((json) => ({ res, json }));
                },
                () => ({ res: null, json: null }),
            )
            .then(({ res, json }) =>
                this._finalizePiBridgeCompact(
                    op,
                    this._piBridgeCompactOutcome(res, json),
                ),
            );
        this._refreshPiBridgeModels(tabInfo);
        this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
        return true;
    }

    // _piBridgeCompactQueueable is true only when the one blocker is
    // the run currently in progress. Queued messages, an active or
    // pending compaction, and an unknown sample are never turned into
    // a deferred action: compacting after those would use context the
    // user did not mean to include.
    _piBridgeCompactQueueable(tab: TabInfo) {
        if (!this._piBridgeCompactEligible(tab)) return false;
        const view = tab?.piBridge;
        return (
            view?.running === true &&
            view.compact_queued === false &&
            view.compact_active === false &&
            view.compact_pending === false &&
            piBridgeCompactReady(view).reason ===
                'Compact unavailable: Pi is busy'
        );
    }

    // _flushPiBridgeCompactQueue dispatches one held press after the
    // turn it targeted settles. It never replays a dispatched op and
    // cancels if a new turn starts first, the runtime/socket moves,
    // messages queue, or another compaction starts.
    _flushPiBridgeCompactQueue(tabInfo: TabInfo) {
        const queued = tabInfo?._piCompactQueued;
        if (!queued) return;
        if (
            !this._piBridgeCompactEligible(tabInfo) ||
            tabInfo.ws !== queued.ws ||
            tabInfo.piBridge?.generation !== queued.generation
        ) {
            tabInfo._piCompactQueued = null;
            return;
        }
        const view = tabInfo.piBridge;
        // A vanished view means the deferred context is gone with it.
        if (!view) {
            tabInfo._piCompactQueued = null;
            return;
        }
        // Any of these means the deferred context is no longer the one
        // the user asked to compact, whether the turn is still running
        // or has just settled.
        if (
            view.compact_queued === true ||
            view.compact_active === true ||
            view.compact_pending === true
        ) {
            tabInfo._piCompactQueued = null;
            const reason =
                view.compact_queued === true
                    ? 'Pi has queued messages'
                    : view.compact_active === true
                      ? 'a compaction is already running'
                      : 'a compaction is already pending';
            this._piCompactToast(`Queued compaction cancelled — ${reason}`);
            this._refreshPiBridgeModels(tabInfo);
            return;
        }
        if (view.running === true) {
            const lastRun =
                typeof view.last_run === 'string' ? view.last_run : '';
            if (lastRun !== queued.lastRun) {
                tabInfo._piCompactQueued = null;
                this._piCompactToast(
                    'Queued compaction cancelled — a new turn started',
                );
                this._refreshPiBridgeModels(tabInfo);
            }
            return;
        }
        // The idle sample can lag the lifecycle edge by one frame;
        // keep the queue until readiness is authoritative.
        if (!piBridgeCompactReady(view).ready) return;
        tabInfo._piCompactQueued = null;
        this._sendPiBridgeCompact(tabInfo, { focusInputOnMobile: false });
    }

    _piCompactToast(message: string) {
        this.app?.showToast?.(message, { type: 'info', title: 'Compact' });
    }

    // _piBridgeCompactOutcome maps one Compact HTTP round trip to a
    // safe outcome. Only the exact server vocabulary passes: success
    // needs exactly HTTP 200 with completed (a 202 acceptance is
    // still unknown), refusal needs 409/503, failure 502. Anything
    // else — network failure, unparsable body, wrong status — is
    // unknown, never a silent success and never a PTY replay.
    _piBridgeCompactOutcome(res: Response | null, body: unknown) {
        const { outcome = null, reason = null } = jsonBody(body);
        if (res?.status === 200 && outcome === 'completed')
            return { kind: 'completed' };
        if (
            outcome === 'rejected-before-start' &&
            (res?.status === 409 || res?.status === 503)
        )
            return {
                kind: 'refused',
                unavailable: res.status === 503,
                reason,
            };
        if (outcome === 'failed' && res?.status === 502)
            return { kind: 'failed', reason };
        return { kind: 'unknown' };
    }

    // _finalizePiBridgeCompact settles one native Compact op. A late
    // response for a superseded op, a replaced tab, or a closed pane
    // changes nothing, and a same-tab socket swap or runtime
    // generation move since dispatch also settles silently: the
    // waiter no longer belongs to the live session. Telemetry
    // revision is deliberately NOT fenced — a successful compaction
    // advances it. Only the current op clears itself, and UI updates
    // land only on its live tab. Never PTY-falls back.
    _finalizePiBridgeCompact(op: PiCompactOp, result: BridgeOutcome) {
        if (op.timer) clearTimeout(op.timer);
        if (this._piBridgeCompactPending?.get(op.paneId) !== op) return;
        this._piBridgeCompactPending.delete(op.paneId);
        if (this.tabs?.get(op.paneId) !== op.tab) return;
        if (op.tab.ws !== op.ws) return;
        if (op.tab.piBridge?.generation !== op.generation) return;
        this._refreshPiBridgeModels(op.tab);
        if (!this.app || typeof this.app.showToast !== 'function') return;
        // The reason must be one fixed vocabulary word; an empty or
        // foreign reason renders the bare message. Word-shaped
        // provider text never reaches the toast.
        const reason =
            typeof result?.reason === 'string' &&
            PI_BRIDGE_COMPACT_REASONS.has(result.reason)
                ? result.reason
                : '';
        const suffix = reason ? `: ${reason}` : '';
        if (result?.kind === 'completed') {
            this.app.showToast('Compaction complete', {
                type: 'success',
                title: 'Compact',
            });
        } else if (result?.kind === 'refused') {
            this.app.showToast(
                result.unavailable
                    ? 'Compaction unavailable'
                    : `Compaction refused${suffix}`,
                { type: 'info', title: 'Compact' },
            );
        } else if (result?.kind === 'failed') {
            this.app.showToast(`Compaction failed${suffix}`, {
                type: 'error',
                title: 'Compact',
            });
        } else {
            this.app.showToast('Compaction outcome unknown', {
                type: 'error',
                title: 'Compact',
            });
        }
    }

    // _invalidatePiBridgeCompact drops the pane's pending native
    // Compact waiter when its dispatch identity no longer holds:
    // socket swapped, runtime generation moved, tab exited, lease
    // restarted, peer lost, or capability revoked. Only the matching
    // waiter is cleared — its timer is cancelled and the HTTP wait
    // aborted, which never cancels accepted server work and never
    // replays or touches a newer op; the aborted wait's late reply
    // finalizes silently. A still-current tab reports the outcome as
    // unknown exactly once when asked (the disconnect path); closed
    // or replaced identities stay silent.
    _invalidatePiBridgeCompact(tabInfo: TabInfo, reportUnknown = false) {
        const paneId = tabInfo?.paneId;
        if (paneId == null) return;
        const op = this._piBridgeCompactPending?.get(paneId);
        if (!op || op.tab !== tabInfo) return;
        if (op.timer) clearTimeout(op.timer);
        op.timer = null;
        this._piBridgeCompactPending.delete(paneId);
        try {
            op.controller?.abort();
        } catch (_abortError) {}
        if (!reportUnknown) {
            this._refreshPiBridgeModels(tabInfo);
            return;
        }
        if (this.tabs?.get(paneId) !== tabInfo) return;
        this._refreshPiBridgeModels(tabInfo);
        if (!this.app || typeof this.app.showToast !== 'function') return;
        this.app.showToast('Compaction outcome unknown', {
            type: 'error',
            title: 'Compact',
        });
    }

    // _sendPiBridgeReload runs the native bridge path for an exact
    // /reload on a capable Pi PTY tab. Always handled (true): a press
    // with a possibly-sent marker reports it instead of dispatching
    // or PTY-falling back, an unready press explains itself, and a
    // dispatch never replays on refusal, error, timeout, or
    // disconnect. Draft and attachments are never touched here;
    // focus matches the legacy slash path.
    _sendPiBridgeReload(tabInfo: TabInfo, { focusInputOnMobile = true } = {}) {
        const paneId = tabInfo.paneId;
        if (this._piReloadCancelOrDismiss(tabInfo, focusInputOnMobile))
            return true;
        // One native request per pane; a duplicate desktop/mobile
        // click while one is pending exposes the status, never
        // redispatches.
        if (this._piReloadPending?.get(paneId)) {
            this._piReloadToast(
                this._piReloadIntentText(tabInfo._piReloadIntent),
            );
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        // A possibly-sent marker blocks a fresh dispatch, whatever
        // the current capability says.
        if (this._piReloadBlocked(tabInfo)) {
            this._piReloadToast(
                this._piReloadIntentText(tabInfo._piReloadIntent),
            );
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        const view = tabInfo.piBridge;
        // An explicit offline signal holds the press even when the
        // retained view still looks eligible; dispatch always
        // revalidates on fresh reconnect state.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            if (this._piReloadQueueOffline(tabInfo, focusInputOnMobile))
                return true;
        }
        const readiness = piBridgeReloadReady(view);
        if (!readiness.ready) {
            // The current run is the only queueable blocker; any
            // other shape explains itself instead of deferring.
            if (view && this._piBridgeReloadQueueable(tabInfo)) {
                tabInfo._piReloadIntent = {
                    v: 1,
                    id: this._piReloadAllocId(),
                    phase: 'queued',
                    paneId,
                    processId: view.process_id,
                    generation: view.generation,
                    pubRev: view.telemetry_revision,
                    runId: view.run_id,
                    contextRevision: view.context_revision,
                    requestId: null,
                };
                this._piReloadPersist(tabInfo);
                this._piReloadToast('Reload queued — runs when Pi is idle');
                this._refreshPiReloadRow(tabInfo);
                this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
                return true;
            }
            this._piReloadToast(
                `Reload not sent — ${piBridgeReloadReasonText(readiness.reason)}`,
            );
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        // Ready implies a view; the guard keeps that visible to the reader.
        if (!view) return true;
        this._dispatchPiBridgeReload(tabInfo, view, {
            focusInputOnMobile,
        });
        return true;
    }

    // _dispatchPiBridgeReload sends one admitted Reload request. The
    // caller fences identity and readiness; the core marks the
    // intent possibly-sent before fetch, bounds the wait, parses
    // strictly, and never falls back. An automatic flush skips the
    // focus tail so background work never steals the keyboard.
    _dispatchPiBridgeReload(
        tabInfo: TabInfo,
        view: PiBridgeView,
        { focusInputOnMobile = true, focus = true } = {},
    ) {
        const paneId = tabInfo.paneId;
        const intent = {
            v: 1,
            id: this._piReloadAllocId(),
            phase: 'sending',
            paneId,
            processId: view.process_id,
            generation: view.generation,
            pubRev: view.telemetry_revision,
            runId: view.run_id,
            contextRevision: view.context_revision,
            requestId: null,
        };
        tabInfo._piReloadIntent = intent;
        this._piReloadPersist(tabInfo);
        const controller = new AbortController();
        const op: PiReloadOp = {
            tab: tabInfo,
            ws: tabInfo.ws,
            generation: view.generation,
            paneId,
            intentId: intent.id,
            controller,
            timer: null,
        };
        if (!this._piReloadPending) this._piReloadPending = new Map();
        this._piReloadPending.set(paneId, op);
        // The timer finalizes directly: a dropped response still
        // reports unconfirmed even when fetch ignores the abort.
        op.timer = setTimeout(() => {
            controller.abort();
            this._finalizePiBridgeReload(op, { kind: 'unknown' });
        }, PI_BRIDGE_RELOAD_TIMEOUT_MS);
        let request: any;
        try {
            request = fetch('/api/pi-bridge/reload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pane: paneId,
                    process_id: view.process_id,
                    generation: view.generation,
                    telemetry_revision: view.telemetry_revision,
                    run_id: view.run_id,
                    context_revision: view.context_revision,
                }),
                signal: controller.signal,
                cache: 'no-store',
            });
        } catch (error) {
            request = Promise.reject(error);
        }
        Promise.resolve(request)
            .then(
                (res) => {
                    let parsed = null;
                    try {
                        parsed =
                            typeof res?.json === 'function' ? res.json() : null;
                    } catch {
                        parsed = null;
                    }
                    return Promise.resolve(parsed)
                        .catch(() => null)
                        .then((json) => ({ res, json }));
                },
                () => ({ res: null, json: null }),
            )
            .then(({ res, json }) =>
                this._finalizePiBridgeReload(
                    op,
                    this._piBridgeReloadOutcome(res, json),
                ),
            );
        this._refreshPiReloadRow(tabInfo);
        if (focus) this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
    }

    // _piBridgeReloadOutcome maps one Reload HTTP round trip to a
    // safe outcome. Only the exact server vocabulary passes: a
    // receipt needs exactly HTTP 202 with dispatched plus the
    // opaque request ID, refusal needs 409/503, unknown needs 504.
    // Anything else — network failure, unparsable body, wrong
    // status — is unconfirmed, never a silent success and never a
    // PTY replay.
    _piBridgeReloadOutcome(res: Response | null, json: unknown) {
        const body = jsonBody(json);
        const outcome = body.outcome ?? null;
        const requestId =
            typeof body.request_id === 'string' && body.request_id
                ? body.request_id
                : null;
        if (res?.status === 202 && outcome === 'dispatched' && requestId)
            return { kind: 'dispatched', requestId };
        if (
            outcome === 'rejected-before-start' &&
            (res?.status === 409 || res?.status === 503)
        )
            return {
                kind: 'refused',
                unavailable: res.status === 503,
                reason: body.reason,
                requestId,
            };
        if (outcome === 'unknown' && res?.status === 504)
            return { kind: 'unknown', requestId };
        return { kind: 'unknown' };
    }

    // _piReloadCancelOrDismiss folds a waiting or review press into
    // its local terminal state. True means handled: a queued press
    // cancels, a review press dismisses, and neither dispatches.
    // Called on every path, eligible or not.
    _piReloadCancelOrDismiss(tabInfo: TabInfo, focusInputOnMobile = true) {
        if (!tabInfo) return false;
        if (!tabInfo._piReloadIntent)
            tabInfo._piReloadIntent = this._piReloadRestore(tabInfo);
        const phase = tabInfo._piReloadIntent?.phase;
        if (phase === 'queued') {
            this._piReloadClear(tabInfo);
            this._piReloadToast('Queued reload cancelled');
            this._refreshPiReloadRow(tabInfo);
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        if (phase === 'review') {
            this._piReloadClear(tabInfo);
            this._refreshPiReloadRow(tabInfo);
            this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
            return true;
        }
        return false;
    }

    // _piBridgeReloadQueueable is true only when the one blocker is
    // the run currently in progress. Queued messages, active or
    // pending operations, and an unknown sample are never turned
    // into a deferred action.
    _piBridgeReloadQueueable(tab: TabInfo) {
        if (!this._piBridgeReloadEligible(tab)) return false;
        const view = tab?.piBridge;
        return (
            view?.running === true &&
            view.reload_queued === false &&
            view.reload_active === false &&
            view.reload_compact_pending === false &&
            view.reload_pending === false &&
            piBridgeReloadReady(view).reason ===
                'Reload unavailable: Pi is busy'
        );
    }

    // _piReloadQueueOffline holds one press while the bridge is
    // away. Last-known support plus complete identity retains the
    // never-sent intent; dispatch always revalidates on fresh
    // reconnect state. True means held; anything else falls through
    // to the legacy path or an explanation.
    _piReloadQueueOffline(tabInfo: TabInfo, focusInputOnMobile = true) {
        if (tabInfo?.coder !== 'pi') return false;
        const view = tabInfo.piBridge;
        if (!view || view.state !== 'managed') return false;
        if (!(view.capabilities || []).includes('pi.reload.v1')) return false;
        const stamped = (value: unknown): value is string =>
            typeof value === 'string' && value !== '';
        if (
            !stamped(view.process_id) ||
            !stamped(view.generation) ||
            !stamped(view.telemetry_revision) ||
            !stamped(view.run_id) ||
            !stamped(view.context_revision)
        )
            return false;
        tabInfo._piReloadIntent = {
            v: 1,
            id: this._piReloadAllocId(),
            phase: 'queued',
            paneId: tabInfo.paneId,
            processId: view.process_id,
            generation: view.generation,
            pubRev: view.telemetry_revision,
            runId: view.run_id,
            contextRevision: view.context_revision,
            requestId: null,
        };
        this._piReloadPersist(tabInfo);
        this._piReloadToast('Reload queued — waiting for connection');
        this._refreshPiReloadRow(tabInfo);
        this._focusAfterSlashCommand(tabInfo, focusInputOnMobile);
        return true;
    }

    // _flushPiBridgeReloadQueue dispatches one held press once its
    // turn settles on the same process, runtime, run, and context.
    // It never replays a dispatched op and moves to review — never
    // to a later context — when identity or context moves, work
    // appears, or competing operations show up. Runs only from
    // accepted current-socket state; HTTP seeds never flush.
    _flushPiBridgeReloadQueue(tabInfo: TabInfo) {
        const intent = tabInfo?._piReloadIntent;
        if (!intent || intent.phase !== 'queued') return;
        if (!tabInfo.ws || tabInfo._piBridgeFresh !== tabInfo.ws) return;
        const view = tabInfo.piBridge;
        if (
            view?.process_id !== intent.processId ||
            view?.generation !== intent.generation ||
            view?.run_id !== intent.runId ||
            view?.context_revision !== intent.contextRevision
        ) {
            this._piReloadReview(tabInfo, intent);
            return;
        }
        if (
            view?.reload_queued === true ||
            view?.reload_active === true ||
            view?.reload_compact_pending === true ||
            view?.reload_pending === true
        ) {
            this._piReloadReview(tabInfo, intent);
            return;
        }
        if (view?.running === true) return;
        // The idle sample can lag the lifecycle edge by one frame;
        // keep the queue until readiness is authoritative.
        if (!piBridgeReloadReady(view).ready) return;
        if (!this._piBridgeReloadEligible(tabInfo)) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false)
            return;
        // Ready implies a view; the guard keeps that visible to the reader.
        if (!view) return;
        this._dispatchPiBridgeReload(tabInfo, view, { focus: false });
    }

    // _piReloadReview moves a waiting intent to its visible
    // not-sent state. The target moved or work appeared; a new user
    // decision is required. Never retargets, never PTY-falls back.
    _piReloadReview(tabInfo: TabInfo, intent: PiReloadIntent | null) {
        if (!intent || tabInfo?._piReloadIntent !== intent) return;
        intent.phase = 'review';
        this._piReloadPersist(tabInfo);
        this._piReloadToast('Reload not sent — review the current Pi session');
        this._refreshPiReloadRow(tabInfo);
    }

    // _finalizePiBridgeReload settles one native Reload op. A late
    // response for a superseded op, a replaced tab, or a superseded
    // intent changes nothing. The durable record is the intent, not
    // the op: a receipt weakens it to requested, a refusal clears
    // it for a new explicit decision, and anything uncertain keeps
    // it unconfirmed. Never PTY-falls back.
    _finalizePiBridgeReload(op: PiReloadOp, result: BridgeOutcome) {
        if (op.timer) clearTimeout(op.timer);
        if (this._piReloadPending?.get(op.paneId) !== op) return;
        this._piReloadPending.delete(op.paneId);
        if (this.tabs?.get(op.paneId) !== op.tab) return;
        // A dead tab keeps its marker but reports nothing: the next
        // press on a live target revalidates it.
        if (op.tab.isDead) return;
        const intent = op.tab._piReloadIntent;
        if (!intent || intent.id !== op.intentId) return;
        if (result?.kind === 'dispatched') {
            intent.phase = 'requested';
            intent.requestId = result.requestId;
            this._piReloadPersist(op.tab);
            // A slow HTTP receipt may follow the release snapshot.
            this._piReloadRetire(op.tab);
            this._refreshPiReloadRow(op.tab);
            this._piReloadToast('Reload requested — check Pi');
        } else if (result?.kind === 'refused') {
            this._piReloadClear(op.tab);
            this._refreshPiReloadRow(op.tab);
            // The reason must be one fixed vocabulary word; an
            // empty or foreign reason renders the bare message.
            // Word-shaped provider text never reaches the toast.
            const reason =
                typeof result?.reason === 'string' &&
                PI_BRIDGE_RELOAD_REASONS.has(result.reason)
                    ? result.reason
                    : '';
            const suffix = reason ? `: ${reason}` : '';
            this._piReloadToast(
                result.unavailable
                    ? 'Reload unavailable'
                    : `Reload refused${suffix}`,
            );
        } else {
            intent.phase = 'unconfirmed';
            if (result?.requestId) intent.requestId = result.requestId;
            this._piReloadPersist(op.tab);
            this._piReloadRetire(op.tab);
            this._refreshPiReloadRow(op.tab);
            this._piReloadToast(
                'Reload unconfirmed — check Pi. Not retried.',
                'error',
            );
        }
    }

    _piReloadToast(
        message: string,
        type: 'info' | 'error' | 'success' = 'info',
    ) {
        this.app?.showToast?.(message, { type, title: 'Reload' });
    }

    // _piReloadIntentText renders one blocking intent for the toast.
    // A receipt is entry evidence, never completion; anything else
    // uncertain stays explicitly unconfirmed.
    _piReloadIntentText(intent: PiReloadIntent | null | undefined) {
        if (intent?.phase === 'requested') return 'Reload requested — check Pi';
        if (intent?.phase === 'sending') return 'Reload sending…';
        return 'Reload unconfirmed — check Pi. Not retried.';
    }

    // _piReloadBlocked is true while a possibly-sent marker covers
    // the current target. A marker for a replaced process or runtime
    // is spent and clears for a new decision; an unverifiable target
    // keeps the marker rather than guessing.
    _piReloadBlocked(tabInfo: TabInfo) {
        if (!tabInfo) return false;
        if (!tabInfo._piReloadIntent)
            tabInfo._piReloadIntent = this._piReloadRestore(tabInfo);
        const intent = tabInfo._piReloadIntent;
        if (!intent) return false;
        // Waiting and review states cancel and dismiss; only a
        // possibly-sent marker blocks.
        if (intent.phase === 'queued' || intent.phase === 'review')
            return false;
        const view = tabInfo.piBridge;
        const proc = view?.process_id;
        const gen = view?.generation;
        if (
            typeof proc === 'string' &&
            proc &&
            typeof gen === 'string' &&
            gen
        ) {
            if (proc !== intent.processId || gen !== intent.generation) {
                this._piReloadClear(tabInfo);
                return false;
            }
            return true;
        }
        return true;
    }

    _piReloadAllocId() {
        this._piReloadSeq = (this._piReloadSeq || 0) + 1;
        return `r${Date.now().toString(36)}-${this._piReloadSeq.toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(36)}`;
    }

    _piReloadStoreKey(paneId: string) {
        return `${PI_BRIDGE_RELOAD_STORE_PREFIX}${paneId}`;
    }

    // _piReloadPersist stores the tab's small intent record when
    // storage is available. Memory stays authoritative: a storage
    // failure or an oversized record never blocks the session.
    _piReloadPersist(tabInfo: TabInfo) {
        const intent = tabInfo?._piReloadIntent;
        let storage = null;
        try {
            storage = typeof localStorage === 'undefined' ? null : localStorage;
        } catch {
            storage = null;
        }
        if (!storage || !tabInfo?.paneId) return;
        const key = this._piReloadStoreKey(tabInfo.paneId);
        try {
            if (!intent) {
                storage.removeItem(key);
                return;
            }
            const text = JSON.stringify(intent);
            if (text.length > 4096) return;
            storage.setItem(key, text);
        } catch {
            // Memory stays authoritative.
        }
    }

    // _piReloadRestore reads one persisted intent. Only the exact
    // versioned shape passes; malformed records are ignored without
    // executing anything. A restored sending marker weakens to
    // unconfirmed: its flight ended with the page.
    _piReloadRestore(tabInfo: TabInfo) {
        let storage = null;
        try {
            storage = typeof localStorage === 'undefined' ? null : localStorage;
        } catch {
            storage = null;
        }
        if (!storage || !tabInfo?.paneId) return null;
        let raw = null;
        try {
            raw = storage.getItem(this._piReloadStoreKey(tabInfo.paneId));
        } catch {
            return null;
        }
        if (typeof raw !== 'string' || !raw || raw.length > 4096) return null;
        let intent = null;
        try {
            intent = JSON.parse(raw);
        } catch {
            return null;
        }
        if (!intent || typeof intent !== 'object') return null;
        const positive = (s: unknown) =>
            typeof s === 'string' && /^[1-9][0-9]*$/.test(s) && s.length <= 20;
        const counter = (s: unknown) =>
            typeof s === 'string' &&
            /^(0|[1-9][0-9]*)$/.test(s) &&
            s.length <= 20;
        if (intent.v !== 1) return null;
        if (
            typeof intent.id !== 'string' ||
            !intent.id ||
            intent.id.length > 128
        )
            return null;
        if (
            ![
                'sending',
                'requested',
                'unconfirmed',
                'queued',
                'review',
            ].includes(intent.phase)
        )
            return null;
        if (intent.paneId !== tabInfo.paneId) return null;
        if (
            typeof intent.processId !== 'string' ||
            !intent.processId ||
            intent.processId.length > 256
        )
            return null;
        if (!positive(intent.generation) || !positive(intent.pubRev))
            return null;
        if (!counter(intent.runId) || !counter(intent.contextRevision))
            return null;
        if (intent.requestId !== null && !positive(intent.requestId))
            return null;
        if (intent.phase === 'sending') {
            intent.phase = 'unconfirmed';
            tabInfo._piReloadIntent = intent;
            this._piReloadPersist(tabInfo);
        }
        // A restored wait is review, never authorized work: the
        // turn may have settled while the browser was away.
        if (intent.phase === 'queued') {
            intent.phase = 'review';
            tabInfo._piReloadIntent = intent;
            this._piReloadPersist(tabInfo);
        }
        return intent;
    }

    _piReloadClear(tabInfo: TabInfo) {
        if (tabInfo) tabInfo._piReloadIntent = null;
        this._piReloadPersist(tabInfo);
    }

    // _piReloadRetire clears a blocking intent on release evidence:
    // the same process and runtime, no pending native Reload, and a
    // high-water mark covering the receipt's request ID. The ID
    // anchor is required: the extension advances its high-water mark
    // only when it processes that ID, so coverage proves the
    // operation released. A publication comparison cannot prove
    // this — queue-delayed pre-dispatch snapshots carry newer
    // revisions — and an ID-less marker can only clear through a
    // spent target or an explicit new decision. Retirement never
    // replays or resends.
    _piReloadRetire(tabInfo: TabInfo) {
        const intent = tabInfo?._piReloadIntent;
        if (!intent || tabInfo?.coder !== 'pi') return;
        if (!intent.requestId) return;
        const view = tabInfo.piBridge;
        if (
            view?.process_id !== intent.processId ||
            view?.generation !== intent.generation
        )
            return;
        if (!view || view.reload_pending !== false) return;
        const water = view.reload_high_water;
        if (typeof water !== 'string' || water === '') return;
        try {
            if (BigInt(water) < BigInt(intent.requestId)) return;
        } catch {
            return;
        }
        this._piReloadClear(tabInfo);
    }

    // _invalidatePiBridgeReload drops the pane's pending native
    // Reload waiter when its tab is gone: closed, exited, or
    // restarting. Only the matching waiter is cleared — its timer is
    // cancelled and the HTTP wait aborted, which never cancels
    // accepted server work and never replays; the aborted wait's
    // late reply finalizes silently. Peer-down, generation moves,
    // capability changes, and socket swaps never invalidate: the
    // receipt survives transport churn by design, and a reload
    // replaces its own runtime, so invalidating there would destroy
    // the expected answer. Unlike Compact, the possibly-sent marker
    // always survives: the next press reports it instead of
    // dispatching or PTY-falling back.
    _invalidatePiBridgeReload(tabInfo: TabInfo) {
        const paneId = tabInfo?.paneId;
        if (paneId == null) return;
        const op = this._piReloadPending?.get(paneId);
        if (!op || op.tab !== tabInfo) return;
        if (op.timer) clearTimeout(op.timer);
        op.timer = null;
        this._piReloadPending.delete(paneId);
        try {
            op.controller?.abort();
        } catch (_abortError) {}
        if (tabInfo._piReloadIntent?.id === op.intentId) {
            (tabInfo._piReloadIntent as PiReloadIntent).phase = 'unconfirmed';
            this._piReloadPersist(tabInfo);
        }
    }

    // Upgrade-or-block: a version response without terminal protocol 3
    // means an older server this client cannot replay. No response yet
    // means unknown, not old: connect, and let the late version close us.
    _serverProtocolBlocked() {
        const v = this.app?.versionInfo;
        return Boolean(
            v && typeof v === 'object' && v.terminal_protocol !== '3',
        );
    }

    onServerVersion(data: { terminal_protocol?: string } | null | undefined) {
        if (!data) return;
        if (data.terminal_protocol === '3') {
            if (!this._protocolBlockedTabs?.size) return;
            for (const tabInfo of this._protocolBlockedTabs) {
                tabInfo._protocolBlocked = false;
                tabInfo.termContainer
                    ?.querySelector('.reconnect-overlay')
                    ?.remove();
                this.reconnectTab(tabInfo);
            }
            this._protocolBlockedTabs.clear();
            return;
        }
        for (const tabInfo of this.tabs.values()) {
            if (
                tabInfo.isReview ||
                tabInfo.isKanban ||
                tabInfo.coder === 'pi-rpc'
            )
                continue;
            tabInfo._protocolBlocked = true;
            this._protocolBlockedTabs ??= new Set();
            this._protocolBlockedTabs.add(tabInfo);
            this._showProtocolBlockedOverlay(tabInfo);
            // Quiet close: no disconnect overlay, no auto-reconnect spin.
            // The blocked overlay owns this tab until the server upgrades.
            if (tabInfo.ws) {
                try {
                    tabInfo.ws.close?.();
                } catch (_e) {}
                tabInfo.ws = null;
            }
        }
    }

    _showProtocolBlockedOverlay(tabInfo: TabInfo) {
        const existing =
            tabInfo.termContainer?.querySelector('.reconnect-overlay');
        if (existing) existing.remove();
        const overlay = document.createElement('div');
        overlay.className = 'reconnect-overlay';
        overlay.innerHTML = `
            <div class="reconnect-box">
                <span class="reconnect-msg">Server speaks an older terminal protocol; this client needs v3. Update phi, then reload.</span>
                <div class="reconnect-buttons">
                    <button class="restart-btn">&#10227; Reload page</button>
                </div>
            </div>`;
        overlay
            .querySelector('.restart-btn')
            ?.addEventListener('click', () => window.location.reload());
        tabInfo.termContainer?.appendChild(overlay);
    }

    _showReconnectOverlay(tabInfo: TabInfo) {
        const existing =
            tabInfo.termContainer.querySelector('.reconnect-overlay');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.className = 'reconnect-overlay';

        let msg = 'Connection lost';
        let showReconnect = true;

        if (tabInfo.exitCode !== undefined && tabInfo.exitCode !== null) {
            if (tabInfo.exitCode === -1) {
                msg = 'Session expired (PTY gone)';
                showReconnect = false;
            } else {
                msg = `process exited (code ${tabInfo.exitCode})`;
                showReconnect = false;
            }
        }

        overlay.innerHTML = `
            <div class="reconnect-box">
                <span class="reconnect-msg">${msg}</span>
                <div class="reconnect-buttons">
                    ${showReconnect ? '<button class="reconnect-btn">⟳ Reconnect</button>' : ''}
                    <button class="restart-btn">⚡ Restart</button>
                </div>
            </div>`;

        if (showReconnect) {
            overlay
                .querySelector<HTMLButtonElement>('.reconnect-btn')
                ?.addEventListener('click', () => {
                    this.reconnectTab(tabInfo);
                });
        }
        overlay
            .querySelector<HTMLButtonElement>('.restart-btn')
            ?.addEventListener('click', () => {
                this.restartTab(tabInfo);
            });

        tabInfo.termContainer.appendChild(overlay);
    }

    _setCurrentTabSocket(tabInfo: TabInfo, socket: TabSocket | null) {
        if (tabInfo.ws !== socket) this._slashMenu?.onSocketLost(tabInfo);
        tabInfo._piTitleRevision = -1;
        tabInfo.ws = socket;
        // A new browser socket restarts bridge ordering: never carry
        // the old server's counter across, and drop freshness until
        // current-socket state re-confirms it.
        this._resetPiBridgeOrdered(tabInfo);
        // A swapped socket orphans the pending native Compact waiter:
        // drop it and report unknown once for the still-current tab.
        const pendingOp = this._piBridgeCompactPending?.get(tabInfo.paneId);
        if (
            pendingOp &&
            pendingOp.tab === tabInfo &&
            pendingOp.ws !== tabInfo.ws
        )
            this._invalidatePiBridgeCompact?.(tabInfo, true);
        // The pending Reload waiter survives a socket swap: its HTTP
        // receipt is transport-independent by design.
        this._refreshPiBridgeModels(tabInfo);
    }

    // _resetPiBridgeOrdered drops the per-tab publication floor and the
    // current-socket freshness mark. The next valid state re-baselines.
    _resetPiBridgeOrdered(tabInfo: TabInfo) {
        if (!tabInfo) return;
        tabInfo._piBridgeRev = null;
        tabInfo._piBridgeFresh = null;
    }

    // _piBridgeRevValue parses a telemetry revision: a valid positive
    // u64 decimal string yields a BigInt, anything else yields null.
    // Never compare revisions as floats: u64 exceeds safe integers.
    _piBridgeRevValue(raw: unknown) {
        if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
        try {
            const value = BigInt(raw);
            if (value <= 0n || value > 18446744073709551615n) return null;
            return value;
        } catch {
            return null;
        }
    }

    // _normalizePiBridgeView maps one HTTP or WS bridge view into the
    // stored shape. HTTP carries booleans/arrays, WS carries strings;
    // both land here so ordering compares one canonical form.
    _normalizePiBridgeView(raw: unknown) {
        if (!raw || typeof raw !== 'object') return null;
        const src = raw as Record<string, unknown>;
        const view: PiBridgeView = {
            state: typeof src.state === 'string' ? src.state : 'plain',
        };
        if (typeof src.reason === 'string' && src.reason)
            view.reason = src.reason;
        if (typeof src.generation === 'string' && src.generation)
            view.generation = src.generation;
        if (
            typeof src.telemetry_revision === 'string' &&
            src.telemetry_revision
        )
            view.telemetry_revision = src.telemetry_revision;
        if (typeof src.last_run === 'string' && src.last_run)
            view.last_run = src.last_run;
        if (typeof src.last_outcome === 'string' && src.last_outcome)
            view.last_outcome = src.last_outcome;
        if (src.running === true || src.running === 'true') view.running = true;
        else if (src.running === false || src.running === 'false')
            view.running = false;
        if (src.connected === true || src.connected === 'true')
            view.connected = true;
        else if (src.connected === false || src.connected === 'false')
            view.connected = false;
        if (typeof src.model === 'string' && src.model) view.model = src.model;
        view.thinking_level =
            typeof src.thinking_level === 'string' &&
            PI_BRIDGE_THINKING_LEVELS.includes(src.thinking_level)
                ? src.thinking_level
                : '';
        if (typeof src.service_tier === 'string' && src.service_tier)
            view.service_tier = src.service_tier;
        if (
            src.service_tier_applies === true ||
            src.service_tier_applies === 'true'
        )
            view.service_tier_applies = true;
        else if (
            src.service_tier_applies === false ||
            src.service_tier_applies === 'false'
        )
            view.service_tier_applies = false;
        const caps = src.capabilities;
        if (typeof caps === 'string' && caps)
            view.capabilities = caps.split(',').filter(Boolean);
        else if (Array.isArray(caps))
            view.capabilities = caps.filter((c) => typeof c === 'string' && c);
        // Context telemetry: finite nonnegative safe magnitudes, a
        // positive window, and percent only with known tokens. Absent
        // or invalid fields stay unknown; nothing coerces to zero.
        const contextTokens = piBridgeContextNumber(src.context_tokens);
        const contextWindow = piBridgeContextNumber(src.context_window);
        const contextPercent = piBridgeContextNumber(src.context_percent);
        const tokensKnown =
            contextTokens !== null &&
            contextTokens >= 0 &&
            contextTokens <= 9007199254740991;
        const windowKnown =
            contextWindow !== null &&
            contextWindow > 0 &&
            contextWindow <= 9007199254740991;
        if (tokensKnown) view.context_tokens = contextTokens;
        if (windowKnown) view.context_window = contextWindow;
        if (
            tokensKnown &&
            contextPercent !== null &&
            contextPercent >= 0 &&
            contextPercent <= 9007199254740991
        )
            view.context_percent = contextPercent;
        // The process nonce is nonsecret identity, fenced at dispatch.
        if (typeof src.process_id === 'string' && src.process_id)
            view.process_id = src.process_id;
        // Compaction readiness arrives as a group: any missing or
        // invalid member leaves the whole sample unknown.
        const compactIdle = piBridgeReadinessBool(src.compact_idle);
        const compactQueued = piBridgeReadinessBool(src.compact_queued);
        const compactActive = piBridgeReadinessBool(src.compact_active);
        const compactPending = piBridgeReadinessBool(src.compact_pending);
        if (
            compactIdle !== null &&
            compactQueued !== null &&
            compactActive !== null &&
            compactPending !== null
        ) {
            view.compact_idle = compactIdle;
            view.compact_queued = compactQueued;
            view.compact_active = compactActive;
            view.compact_pending = compactPending;
        }
        // Reload readiness arrives as a group with its run/context
        // fences: any missing or invalid member leaves the whole
        // sample unknown, never idle. The high-water mark is
        // optional inside a complete sample; absence means no
        // recognized request yet, never zero.
        const runId =
            typeof src.run_id === 'string' && src.run_id ? src.run_id : null;
        const contextRevision =
            typeof src.context_revision === 'string' && src.context_revision
                ? src.context_revision
                : null;
        const reloadIdle = piBridgeReadinessBool(src.reload_idle);
        const reloadQueued = piBridgeReadinessBool(src.reload_queued);
        const reloadActive = piBridgeReadinessBool(src.reload_active);
        const reloadCompactPending = piBridgeReadinessBool(
            src.reload_compact_pending,
        );
        const reloadPending = piBridgeReadinessBool(src.reload_pending);
        if (
            runId !== null &&
            contextRevision !== null &&
            reloadIdle !== null &&
            reloadQueued !== null &&
            reloadActive !== null &&
            reloadCompactPending !== null &&
            reloadPending !== null
        ) {
            view.run_id = runId;
            view.context_revision = contextRevision;
            view.reload_idle = reloadIdle;
            view.reload_queued = reloadQueued;
            view.reload_active = reloadActive;
            view.reload_compact_pending = reloadCompactPending;
            view.reload_pending = reloadPending;
            if (
                typeof src.reload_high_water === 'string' &&
                src.reload_high_water
            )
                view.reload_high_water = src.reload_high_water;
        }
        return view;
    }

    // _acceptOrderedBridgeView applies one HTTP (socket null) or WS
    // bridge view to the per-tab ordered state. A valid positive u64
    // baseline is accepted, then only newer revisions; an equal
    // revision agreeing on every retained identity/state field
    // confirms freshness on the current socket, while a conflicting
    // equal or any older revision is rejected. Unstamped managed
    // views never replace accepted state. Non-managed views apply only when no floor is
    // known. HTTP seeds set the floor but never freshness: the model
    // shows only after current-socket state confirms it.
    _acceptOrderedBridgeView(
        tabInfo: TabInfo,
        raw: unknown,
        socket: TabSocket | null | undefined,
    ) {
        if (!tabInfo || tabInfo.coder !== 'pi') return false;
        if (this.tabs?.get(tabInfo.paneId) !== tabInfo) return false;
        if (socket !== null && socket !== undefined) {
            if (!socket || tabInfo.ws !== socket) return false;
            if (
                raw &&
                typeof raw === 'object' &&
                (raw as Record<string, unknown>).pane_id !== undefined &&
                (raw as Record<string, unknown>).pane_id !== tabInfo.paneId
            )
                return false;
        }
        const view = this._normalizePiBridgeView(raw);
        if (!view) return false;
        if (view.state !== 'managed') {
            if (tabInfo._piBridgeRev != null) return false;
            tabInfo.piBridge = view;
            if (socket) tabInfo._piBridgeFresh = socket;
            return true;
        }
        const rev = this._piBridgeRevValue(view.telemetry_revision);
        if (rev === null) return false;
        const floor = tabInfo._piBridgeRev;
        if (floor == null) {
            tabInfo._piBridgeRev = rev;
            tabInfo.piBridge = view;
            if (socket) tabInfo._piBridgeFresh = socket;
            return true;
        }
        if (rev < floor) return false;
        if (rev === floor) {
            // An equal revision must agree on every retained
            // identity/state field, including the new telemetry; a
            // conflicting equal revision refreshes nothing.
            if (!piBridgeEqualRevAgrees(tabInfo.piBridge, view)) return false;
            const current = tabInfo.piBridge;
            // Availability rides the retained view without a new
            // revision: adopt a flipped connected at equal rev so
            // peer-down still lands.
            if (
                current &&
                view.connected !== undefined &&
                current.connected !== view.connected
            ) {
                current.connected = view.connected;
            }
            if (socket) tabInfo._piBridgeFresh = socket;
            return true;
        }
        tabInfo._piBridgeRev = rev;
        tabInfo.piBridge = view;
        if (socket) tabInfo._piBridgeFresh = socket;
        return true;
    }

    // _seedHttpPiBridge applies one spawn/resume/restore/restart HTTP
    // bridge baseline through the same ordering check as live frames,
    // so a late HTTP response can never overwrite newer WS state.
    _seedHttpPiBridge(tabInfo: TabInfo, httpView: PiBridgeView | null) {
        if (!tabInfo || tabInfo.coder !== 'pi') return false;
        const accepted = this._acceptOrderedBridgeView(
            tabInfo,
            httpView,
            undefined,
        );
        // A baseline can move model or availability like a live frame, but it
        // never reaches _acceptPiBridgeState, so clean up Thinking here.
        if (accepted) this._refreshPiBridgeModels(tabInfo);
        // A baseline can also carry release evidence for a
        // restored Reload marker.
        if (accepted) this._piReloadRetire?.(tabInfo);
        return accepted;
    }

    _acceptPiSessionTitle(
        tabInfo: TabInfo,
        control: PiBridgeControl,
        socket: TabSocket | null | undefined = tabInfo?.ws,
    ) {
        if (
            !tabInfo ||
            !socket ||
            tabInfo.ws !== socket ||
            this.tabs.get(tabInfo.paneId) !== tabInfo ||
            tabInfo.coder !== 'pi' ||
            typeof tabInfo.sessionId !== 'string' ||
            typeof control.session_id !== 'string' ||
            control.session_id.length === 0 ||
            control.pane_id !== tabInfo.paneId ||
            // An empty binding is a pane whose runtime chose its own
            // identity; the host frame is how it becomes known. A different
            // non-empty binding is still a mismatch and stays rejected.
            (tabInfo.sessionId.length > 0 &&
                control.session_id !== tabInfo.sessionId) ||
            typeof control.title !== 'string' ||
            control.title.length === 0 ||
            !Number.isSafeInteger(control.revision) ||
            (control.revision as number) < 0
        ) {
            return false;
        }
        if (
            Number.isSafeInteger(tabInfo._piTitleRevision) &&
            (control.revision as number) < tabInfo._piTitleRevision
        ) {
            return false;
        }
        tabInfo._piTitleRevision = control.revision as number;
        if (tabInfo.sessionId.length === 0) {
            tabInfo.sessionId = control.session_id;
        }
        this._setTabTitle(tabInfo, control.title);
        return true;
    }

    handleControlMessage(
        tabInfo: TabInfo,
        control: PiBridgeControl,
        socket: TabSocket | null | undefined = tabInfo?.ws,
    ) {
        if (!control) return;
        if (control.type === 'session-title') {
            this._acceptPiSessionTitle(tabInfo, control, socket);
        } else if (control.type === 'pi-bridge-state') {
            this._acceptPiBridgeState(tabInfo, control, socket);
        } else if (control.type === 'pi-bridge-settled') {
            this._acceptPiBridgeSettled(tabInfo, control);
        } else if (control.type === 'pi-bridge-fast-downgraded') {
            this._acceptPiBridgeFastDowngraded(tabInfo, control, socket);
        } else if (control.type === 'pty-exited') {
            if (
                this.tabs.get(tabInfo.paneId) !== tabInfo ||
                tabInfo.finalizing ||
                socket !== tabInfo.ws
            )
                return;
            for (const timer of [
                'autoReconnectTimer',
                'reconnectWatchdogTimer',
                'reconnectStableTimer',
            ] as const) {
                const handle = tabInfo[timer];
                if (handle) clearTimeout(handle);
                tabInfo[timer] = null;
            }
            tabInfo.autoReconnectPending = false;
            tabInfo.reconnectInFlight = false;
            this._finishRecoveryEpisode(tabInfo);
            tabInfo.exitCode =
                typeof control.code === 'number' ? control.code : null;
            tabInfo.isDead = true;
            if (socket?.mode === 'hot' && !tabInfo._exitDrain) {
                const drain = this._drainReplayTail(tabInfo, socket).catch(
                    (error) => {
                        if (tabInfo.ws !== socket || tabInfo.finalizing) return;
                        console.warn(
                            '[term] final output replay failed:',
                            error,
                        );
                        this.app?.showToast?.(
                            'Final terminal output could not be recovered. The missing tail was not skipped.',
                            { type: 'error', title: 'Terminal' },
                        );
                    },
                );
                tabInfo._exitDrain = drain;
                this._trackBootstrap(tabInfo, drain);
            }
            tabInfo.exitCode =
                typeof control.code === 'number' ? control.code : null;
            tabInfo.isDead = true;
            tabInfo.tabEl.classList.add('dead');
            this.updateDocumentTitle();
            this._showReconnectOverlay(tabInfo);
            // An exit revokes point-of-use eligibility: hide the meter
            // and restore the legacy Compact controls on this tab.
            this._refreshPiBridgeModels(tabInfo);
            // An exit also orphans the pending native Compact waiter:
            // like any other interrupted wait it reports unknown once
            // (PROTOCOL.md), never a silent drop and never a retry.
            this._invalidatePiBridgeCompact?.(tabInfo, true);
            this.updateDisconnectBanner();
            this._invalidatePiBridgeReload?.(tabInfo);
        } else if (control.type === 'replay-complete') {
            // An empty replay still ends here, so drop the pending reset or
            // the next live byte would clear the terminal underneath the user.
            tabInfo.awaitingReplay = false;
            if (localStorage.getItem('phi_replay_divider') === 'true') {
                this._enqueueTerminalWrite(
                    tabInfo,
                    '\r\n\x1b[33m─── live ───\x1b[0m\r\n',
                );
            }
        } else if (control.type === 'terminal-geometry') {
            this._adoptLiveGeometry(tabInfo, control as ReplayGeometry, socket);
        } else if (control.type === 'output-dropped') {
            // Hot-v2 slow-client warning. Rendered locally —
            // not part of the byte stream, so seq accounting is untouched.
            this.writeToTerminal(
                tabInfo,
                '\r\n\x1b[33m[phi: output dropped — slow client]\x1b[0m\r\n',
            );
        } else if (control.type === 'server-shutdown') {
            // Plan §3.1 / Phase 9: server announces restart/update/shutdown
            // and arms a client-side reload poller. The page reloads when
            // /api/version reports a different stamped version OR after 10s,
            // whichever comes first.
            this.handleServerShutdown(
                typeof control.reason === 'string'
                    ? control.reason
                    : 'shutdown',
            );
        } else if (control.type === 'md-changed') {
            // fsnotify push: a watched markdown dir changed on disk. Every
            // open pane WS receives the broadcast, so MarkdownManager
            // debounces client-side.
            if (this.app.markdownManager) {
                this.app.markdownManager.onExternalChange(control);
            }
        } else if (control.type === 'sync-changed') {
            // Real-time Sync Board push: a message was upserted or deleted.
            // Every open pane WS receives the broadcast; SyncManager
            // debounces client-side.
            if (this.app.syncManager?.onSyncChanged) {
                this.app.syncManager.onSyncChanged(control);
            }
        }
    }

    // _acceptPiBridgeState records the per-pane bridge view. The first
    // sight of a retained run establishes a silent baseline (a new browser
    // never bells for history); only a newer run after a baseline rings a
    // catch-up bell. Aborted runs never ring.
    _acceptPiBridgeState(
        tabInfo: TabInfo,
        control: PiBridgeControl,
        socket: TabSocket | null | undefined = tabInfo?.ws,
    ) {
        if (!tabInfo || tabInfo.coder !== 'pi') return;
        const prevKeys = this._piBridgeKeys(tabInfo);
        const accepted = this._acceptOrderedBridgeView(
            tabInfo,
            control,
            socket,
        );
        // The slash menu rides accepted views: it dispatches its one
        // startup lookup here and fences a pending one against
        // identity moves and capability loss. Rejected frames move
        // nothing.
        this._slashMenu?.onBridgeView(tabInfo, accepted);
        // A retained view that no longer supports the pending native
        // Compact waiter — runtime generation moved, peer lost, or
        // capability revoked — orphans it silently; the late HTTP
        // reply then finalizes silently too. Inline reads only, so
        // partial harnesses without the waiter surface still pass.
        const pendingOp = this._piBridgeCompactPending?.get(tabInfo.paneId);
        if (
            pendingOp &&
            pendingOp.tab === tabInfo &&
            (tabInfo.ws !== pendingOp.ws ||
                tabInfo.piBridge?.generation !== pendingOp.generation ||
                tabInfo.piBridge?.connected !== true ||
                !(tabInfo.piBridge?.capabilities || []).includes(
                    'pi.compact.v1',
                ))
        )
            // Peer-down or capability loss on the still-current
            // socket/runtime reports unknown once for the live
            // operation; a swapped socket or moved generation is a
            // stale waiter and stays silent.
            this._invalidatePiBridgeCompact?.(
                tabInfo,
                tabInfo.ws === pendingOp.ws &&
                    tabInfo.piBridge?.generation === pendingOp.generation,
            );
        // Release evidence retires a blocking Reload marker. The
        // pending waiter itself is never orphaned here: the receipt
        // survives the reload it caused.
        this._piReloadRetire?.(tabInfo);
        const nextKeys = this._piBridgeKeys(tabInfo);
        // The models trigger, the slash presets, and the Compact
        // controls ride the row key; context occupancy rides the bar
        // alone, so a per-turn telemetry frame never rebuilds the row
        // (and never takes the keyboard user's focus with it).
        // Rejected (stale) frames move neither key.
        if (prevKeys.row !== nextKeys.row) {
            this._refreshPiBridgeModels(tabInfo);
            if (
                tabInfo.piBridge?.connected === true &&
                (tabInfo.piBridge?.capabilities || []).includes(
                    'pi.attachments.v3',
                )
            ) {
                void this._refreshAttachmentContext(
                    tabInfo,
                    this._captureAttachmentOwner(tabInfo),
                    this.app?.scope,
                );
            }
        } else if (
            prevKeys.bar !== nextKeys.bar &&
            this.getActiveTab() === tabInfo
        )
            this.renderPiRpcStatusBar?.();
        // A held Reload press flushes only from accepted
        // current-socket state; rejected frames move nothing.
        if (accepted) this._flushPiBridgeReloadQueue?.(tabInfo);
        if (
            this._piRecall?.paneId === tabInfo.paneId &&
            (!this._piRecallEligible(tabInfo) ||
                tabInfo.piBridge?.generation !== this._piRecall.gen)
        ) {
            this._resetPiRecall({ flush: true });
        }
        // running/last_run only arrive post-hello, so their first
        // sight proves the bridge is live (not merely provisioned).
        if (control.running !== undefined || control.last_run) {
            tabInfo._piBridgeLive = true;
        }
        // Live state with no retained run establishes a zero baseline:
        // the tab was already observing, so a later reconnect snapshot
        // with run 1 must ring instead of silently baselining.
        if (
            !control.last_run &&
            control.running !== undefined &&
            !this._piBridgeHasBaseline(tabInfo)
        ) {
            tabInfo._piBridgeLastRun = '0';
            if (
                typeof control.generation === 'string' &&
                /^\d+$/.test(control.generation)
            ) {
                tabInfo._piBridgeGeneration = control.generation;
            }
        }
        if (
            control.last_run &&
            this._piBridgeRunIsNew(
                tabInfo,
                control.last_run,
                control.generation,
            )
        ) {
            const hadBaseline = this._piBridgeHasBaseline(tabInfo);
            tabInfo._piBridgeLastRun = control.last_run;
            if (
                typeof control.generation === 'string' &&
                /^\d+$/.test(control.generation)
            ) {
                tabInfo._piBridgeGeneration = control.generation;
            }
            if (hadBaseline && control.last_outcome !== 'aborted') {
                this._ringPiBridgeBell(tabInfo);
            }
        }
    }

    // _acceptPiBridgeSettled rings one bell per observed run. Duplicates
    // and aborted runs update the high-water mark without ringing.
    _acceptPiBridgeSettled(tabInfo: TabInfo, control: PiBridgeControl) {
        if (!tabInfo || tabInfo.coder !== 'pi') return;
        if (!control.run) return;
        // Settled frames only arrive post-hello: proof of liveness.
        tabInfo._piBridgeLive = true;
        if (!this._piBridgeRunIsNew(tabInfo, control.run, control.generation))
            return;
        tabInfo._piBridgeLastRun = control.run;
        if (
            typeof control.generation === 'string' &&
            /^\d+$/.test(control.generation)
        ) {
            tabInfo._piBridgeGeneration = control.generation;
        }
        // A settlement ends the run, whatever the outcome.
        if (tabInfo.piBridge) tabInfo.piBridge.running = false;
        if (control.outcome === 'aborted') return;
        this._ringPiBridgeBell(tabInfo);
    }

    // _acceptPiBridgeFastDowngraded shows one transient warning when psi
    // reports that the provider served a Fast-mode request at the standard
    // tier. Deduplicated per (generation, sequence) so reconnects or
    // duplicate frames never surface the same downgrade twice.
    _acceptPiBridgeFastDowngraded(
        tabInfo: TabInfo,
        control: PiBridgeControl,
        socket: TabSocket | null | undefined = tabInfo?.ws,
    ) {
        if (!tabInfo || tabInfo.coder !== 'pi') return false;
        if (this.tabs?.get(tabInfo.paneId) !== tabInfo) return false;
        if (socket && tabInfo.ws !== socket) return false;
        if (control.pane_id !== undefined && control.pane_id !== tabInfo.paneId)
            return false;
        const seqRaw =
            typeof control.sequence === 'string' &&
            /^\d+$/.test(control.sequence)
                ? control.sequence
                : null;
        if (!seqRaw) return false;
        let seq: bigint;
        try {
            seq = BigInt(seqRaw);
        } catch {
            return false;
        }
        if (seq <= 0n) return false;
        const gen =
            typeof control.generation === 'string' &&
            /^\d+$/.test(control.generation)
                ? control.generation
                : '';
        const prevGen = tabInfo._piBridgeFastDowngradeGen ?? '';
        const prevSeq = tabInfo._piBridgeFastDowngradeSeq ?? 0n;
        if (gen && prevGen) {
            try {
                const g = BigInt(gen);
                const pg = BigInt(prevGen);
                if (g < pg) return false;
                if (g === pg && seq <= prevSeq) return false;
            } catch {
                if (gen === prevGen && seq <= prevSeq) return false;
            }
        } else if (seq <= prevSeq) {
            return false;
        }
        if (gen) tabInfo._piBridgeFastDowngradeGen = gen;
        tabInfo._piBridgeFastDowngradeSeq = seq;
        this.app?.showToast?.(
            'Fast mode was not applied: the provider served the reply at the standard tier.',
            {
                type: 'info',
                title: 'Fast mode',
                key: 'psi-fast-mode-downgraded',
            },
        );
        return true;
    }

    // Runs and generations are u64 decimal strings; compare numerically,
    // defensively. Ordering is generation-major: any run in a newer
    // generation is new, and any run in an older generation is stale.
    // Frames without a generation fall back to the legacy run-only
    // comparison.
    _piBridgeRunIsNew(
        tabInfo: TabInfo,
        run: unknown,
        generation: string | undefined,
    ) {
        if (typeof run !== 'string' || !/^\d+$/.test(run)) return false;
        const seen = tabInfo._piBridgeLastRun;
        if (typeof seen !== 'string' || !/^\d+$/.test(seen)) return true;
        const seenGen = tabInfo._piBridgeGeneration;
        if (
            typeof generation === 'string' &&
            /^\d+$/.test(generation) &&
            typeof seenGen === 'string' &&
            /^\d+$/.test(seenGen)
        ) {
            try {
                const gen = BigInt(generation);
                const prev = BigInt(seenGen);
                if (gen > prev) return true;
                if (gen < prev) return false;
            } catch (_e) {
                // Fall through to the run comparison.
            }
        }
        try {
            return BigInt(run) > BigInt(seen);
        } catch (_e) {
            return run !== seen;
        }
    }

    // _piBridgeHasBaseline reports whether this tab has observed bridge
    // run state before (a high-water mark exists). First sight is always
    // a silent baseline, never a catch-up bell.
    _piBridgeHasBaseline(tabInfo: TabInfo) {
        const seen = tabInfo._piBridgeLastRun;
        return typeof seen === 'string' && /^\d+$/.test(seen);
    }

    // _ringPiBridgeBell marks a settled run done and always raises
    // attention (marker, toast, chime, OS notification), even for the
    // active visible tab: a settlement is solid bridge signal, and
    // completion is worth announcing while watching. The idle scan
    // clears the marker for foreground tabs; the toast and chime stand.
    _ringPiBridgeBell(tabInfo: TabInfo) {
        tabInfo.userTaskActive = false;
        tabInfo.busyStartTime = null;
        this._setTabAttention(tabInfo, true);
        this.updateDocumentTitle();
        // Ready-at-prompt, never a success claim: the outcome may be an
        // error or explicitly unknown.
        this.triggerAttentionNotification(tabInfo, true);
    }

    // handleServerShutdown is invoked when the WS control stream receives
    // a 0x05 frame. Polls /api/version every 1s; reloads the page when the
    // server is back (different commit or after a generous timeout).
    handleServerShutdown(reason: string) {
        if (this._reloadArmed) return;
        this._reloadArmed = true;

        // Show a one-time toast so the user knows what's happening.
        if (this.app?.showToast) {
            this.app.showToast(`phi is ${reason}… reloading when ready.`, {
                type: 'info',
                duration: 8000,
            });
        }

        const beforeCommit = this.app?.versionInfo?.commit || '';
        const startedAt = Date.now();
        const maxWaitMs = 10_000;

        const poll = async () => {
            // Bail out once we've waited long enough regardless.
            if (Date.now() - startedAt > maxWaitMs) {
                window.location.reload();
                return;
            }
            try {
                const res = await fetch('/api/version', { cache: 'no-store' });
                if (res.ok) {
                    const data = await res.json();
                    // Same commit + same source = same process (still
                    // tearing down). Different commit or different
                    // build_source (e.g. release->source for a swap)
                    // means the new server is up.
                    if (data?.commit && data.commit !== beforeCommit) {
                        window.location.reload();
                        return;
                    }
                }
            } catch (_) {
                // network blip while server is bouncing; keep polling
            }
            setTimeout(poll, 1000);
        };
        setTimeout(poll, 1000);
    }

    // Reload rebuilds the current terminal's connection/state. It never
    // restarts backend processes, deletes panes or fetches the whole archive.
    refreshConsole() {
        const tab = this.getActiveTab();
        if (
            !tab?.term ||
            tab.finalizing ||
            ['pi-rpc', 'review', 'kanban'].includes(tab.coder)
        )
            return;
        tab.userFollowBottom = true;
        // A manual refresh is an explicit request for one more repaint, even
        // when the window is unchanged. It also starts a new recovery
        // episode, so a spent budget never blocks an explicit action.
        tab._forceRedraw = true;
        tab._redraws = 0;
        tab._limitedRecovery = false;
        this._finishRecoveryEpisode(tab);
        this._clearReaderAnchor(tab);
        this.reconnectTab(tab);
    }

    reconnectTab(tabInfo: TabInfo, { auto = false } = {}) {
        if (!this._canReconnectTab(tabInfo)) return;
        // A restart owns its tab until the new pane is provisioned.
        if (tabInfo._restartInFlight) return;
        if (!auto) tabInfo.reconnectAttempts = 0;
        if (tabInfo.reconnectInFlight) {
            if (auto) return;
            // Manual retry forces recovery from stalled in-flight attempt
            if (tabInfo.reconnectWatchdogTimer) {
                clearTimeout(tabInfo.reconnectWatchdogTimer);
                tabInfo.reconnectWatchdogTimer = null;
            }
            if (tabInfo.ws) {
                try {
                    tabInfo.ws.close?.();
                } catch (_e) {}
                tabInfo.ws = null;
            }
            tabInfo.reconnectInFlight = false;
        }
        if (tabInfo.reconnectStableTimer)
            clearTimeout(tabInfo.reconnectStableTimer);
        tabInfo.reconnectStableTimer = null;
        tabInfo.reconnectInFlight = true;
        if (tabInfo.autoReconnectTimer) {
            clearTimeout(tabInfo.autoReconnectTimer);
            tabInfo.autoReconnectTimer = null;
        }
        if (tabInfo._slowReconnectTimer) {
            clearTimeout(tabInfo._slowReconnectTimer);
            tabInfo._slowReconnectTimer = null;
        }
        if (tabInfo.reconnectWatchdogTimer) {
            clearTimeout(tabInfo.reconnectWatchdogTimer);
            tabInfo.reconnectWatchdogTimer = null;
        }
        tabInfo.autoReconnectPending = false;
        tabInfo.exitCode = null;

        const overlay =
            tabInfo.termContainer.querySelector('.reconnect-overlay');
        const msgEl = overlay?.querySelector<HTMLElement>('.reconnect-msg');
        const btnEl =
            overlay?.querySelector<HTMLButtonElement>('.reconnect-btn');
        const restartBtn =
            overlay?.querySelector<HTMLButtonElement>('.restart-btn');

        if (msgEl) msgEl.innerText = auto ? 'reconnecting…' : 'connecting…';
        if (btnEl) btnEl.disabled = true;
        if (restartBtn) restartBtn.disabled = true;

        if (tabInfo.ws) {
            try {
                tabInfo.ws.close?.();
            } catch (_e) {}
            tabInfo.ws = null;
        }

        // Hot attach resumes the proven parser frontier through checkpoint/delta recovery.
        // Keep the visible screen until that recovery owns a replacement.
        tabInfo.awaitingReplay = true;

        // One dial generation owns the next socket. A waiting refresh, a
        // superseded attempt, and a late callback all compare against it so
        // exactly one socket can win.
        tabInfo._dialGen = (tabInfo._dialGen ?? 0) + 1;
        const gen = tabInfo._dialGen;
        const dial = () => {
            if (tabInfo._dialGen !== gen) return;
            this._openReconnectSocket(tabInfo, { auto, gen });
        };

        // The server closes a pane socket at the admitted token exp, so a
        // redial with that same bearer is refused again. Every dial — manual
        // included — waits for a due refresh first. No auth module (or a v1
        // session) keeps the dial synchronous and byte-identical.
        let refresh: Promise<unknown> | undefined;
        try {
            refresh = window.phiAccessAuth?.refreshAccessIfDue?.();
        } catch (_e) {}
        if (refresh && typeof refresh.then === 'function') {
            tabInfo._credentialWait = true;
            this.updateDisconnectBanner();
            void refresh
                .catch(() => {})
                .then(() => {
                    if (tabInfo._dialGen !== gen) return;
                    tabInfo._credentialWait = false;
                    dial();
                });
        } else {
            tabInfo._credentialWait = false;
            dial();
        }
        // A dial in flight is not an actionable disconnect: the banner
        // reflects only panes waiting for a human.
        this.updateDisconnectBanner();
    }

    // Creates the replacement socket for one dial generation and arms its
    // unopened-socket watchdog. Split from reconnectTab so the credential
    // wait never counts as a dial timeout.
    private _openReconnectSocket(
        tabInfo: TabInfo,
        { auto, gen }: { auto: boolean; gen: number },
    ) {
        if (
            tabInfo._dialGen !== gen ||
            this.tabs.get(tabInfo.paneId) !== tabInfo ||
            tabInfo.finalizing ||
            !this._canReconnectTab(tabInfo)
        ) {
            tabInfo.reconnectInFlight = false;
            tabInfo._credentialWait = false;
            this.updateDisconnectBanner();
            return;
        }
        tabInfo._credentialWait = false;

        let opened = false;
        try {
            const newWs = new PTYWebSocket(
                tabInfo.paneId,
                (data) => {
                    if (
                        this.tabs.get(tabInfo.paneId) !== tabInfo ||
                        tabInfo.finalizing ||
                        tabInfo.ws !== newWs
                    )
                        return;
                    this._paneData(tabInfo, data);
                },
                (control) => {
                    if (
                        this.tabs.get(tabInfo.paneId) !== tabInfo ||
                        tabInfo.finalizing ||
                        tabInfo.ws !== newWs
                    )
                        return;
                    this.handleControlMessage(tabInfo, control, newWs);
                },
                () => {
                    if (
                        this.tabs.get(tabInfo.paneId) !== tabInfo ||
                        tabInfo.finalizing ||
                        tabInfo.ws !== newWs
                    )
                        return;
                    this._handleTerminalDisconnect(
                        tabInfo,
                        opened
                            ? 'Connection lost'
                            : 'Connection failed. Retry or check your connection.',
                    );
                },
                () => {
                    if (
                        this.tabs.get(tabInfo.paneId) !== tabInfo ||
                        tabInfo.finalizing ||
                        tabInfo.exitCode != null ||
                        tabInfo.ws !== newWs
                    )
                        return;
                    if (tabInfo.reconnectWatchdogTimer) {
                        clearTimeout(tabInfo.reconnectWatchdogTimer);
                        tabInfo.reconnectWatchdogTimer = null;
                    }
                    opened = true;
                    tabInfo._perfAttachAt = performance.now();
                    tabInfo._perfWrote = false;
                    termPerfMark('ws-open');
                    // Clearing the backoff here on open (rather than after the
                    // connection survives) meant the counter could never climb:
                    // open -> die -> retry reset it every cycle, so the
                    // exponential backoff never engaged and the attempt cap was
                    // unreachable. A flapping pane redialled forever at ~500ms.
                    if (tabInfo.reconnectStableTimer)
                        clearTimeout(tabInfo.reconnectStableTimer);
                    const stableTimer = setTimeout(() => {
                        if (
                            this.tabs.get(tabInfo.paneId) !== tabInfo ||
                            tabInfo.ws !== newWs ||
                            tabInfo.reconnectStableTimer !== stableTimer ||
                            tabInfo.isDead ||
                            tabInfo.finalizing ||
                            tabInfo.exitCode != null
                        )
                            return;
                        tabInfo.reconnectAttempts = 0;
                        tabInfo.reconnectStableTimer = null;
                    }, AUTO_RECONNECT_STABLE_MS);
                    tabInfo.reconnectStableTimer = stableTimer;
                    tabInfo.reconnectInFlight = false;
                    tabInfo.isDead = false;
                    // A reconnect starts quiet. Without this reset, a PTY
                    // that disconnected while busy would revive the ϕ mark
                    // before it had emitted any new output.
                    tabInfo.isBusy = false;
                    tabInfo.lastOutputAt = undefined;
                    tabInfo.busyStartTime = null;
                    tabInfo.userTaskActive = false;
                    tabInfo.userTaskStartTime = null;
                    tabInfo.tabEl.classList.remove('dead');
                    this.updateDocumentTitle();
                    tabInfo.termContainer
                        ?.querySelector('.reconnect-overlay')
                        ?.remove();
                    this.updateDisconnectBanner();
                    if (
                        this._canReconnectTab(tabInfo) &&
                        tabInfo === this.getActiveTab()
                    ) {
                        if (auto)
                            this._queuePanelFit(tabInfo, { forceResize: true });
                        else
                            this.activateTabViewport(tabInfo, {
                                scrollToBottom:
                                    tabInfo.userFollowBottom !== false,
                                autoReconnect: false,
                            });
                    }
                },
                this._hotOptions(tabInfo),
            );
            this._setCurrentTabSocket(tabInfo, newWs);
            const watchdog = setTimeout(() => {
                if (
                    this.tabs.get(tabInfo.paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo.ws !== newWs ||
                    tabInfo.reconnectWatchdogTimer !== watchdog ||
                    !tabInfo.reconnectInFlight
                )
                    return;
                console.warn('[term] Reconnect attempt timed out after 10s');
                newWs.close();
                tabInfo.ws = null;
                this._handleTerminalDisconnect(tabInfo, 'Connection timed out');
            }, 10_000);
            tabInfo.reconnectWatchdogTimer = watchdog;
        } catch (e) {
            this._handleTerminalDisconnect(
                tabInfo,
                'Connection failed. Retry or check your connection.',
            );
            console.error('[term] PTYWebSocket instantiation threw:', e);
        }
    }

    // The rapid budget is finite to stop a hammer loop, but recovery is not:
    // one slow probe keeps trying while the page is visible. A success resets
    // the budget through the normal stable-window path.
    _scheduleSlowReconnect(tabInfo: TabInfo) {
        if (tabInfo._slowReconnectTimer) return false;
        if (tabInfo._restartInFlight) return false;
        if (!this._canReconnectTab(tabInfo) || !tabInfo.isDead) return false;
        if (this.app?.config?.auto_reconnect !== 'visible') return false;
        const timer = setTimeout(() => {
            if (tabInfo._slowReconnectTimer !== timer) return;
            tabInfo._slowReconnectTimer = null;
            if (
                this.tabs.get(tabInfo.paneId) !== tabInfo ||
                tabInfo.finalizing ||
                tabInfo._restartInFlight ||
                !this._canReconnectTab(tabInfo) ||
                !tabInfo.isDead ||
                this.app?.config?.auto_reconnect !== 'visible' ||
                (typeof document !== 'undefined' &&
                    document.visibilityState !== 'visible')
            ) {
                this.updateDisconnectBanner();
                return;
            }
            // The slow probe is the only attempt; a failure re-caps and
            // schedules the next one instead of spending a rapid retry.
            tabInfo.reconnectAttempts = AUTO_RECONNECT_MAX_ATTEMPTS;
            this.reconnectTab(tabInfo, { auto: true });
        }, AUTO_RECONNECT_SLOW_RETRY_MS);
        tabInfo._slowReconnectTimer = timer;
        return true;
    }

    // A pane that no longer exists can never attach. After repeated failures,
    // ask the server once; a missing pane becomes an expired session (Restart),
    // not an endless redial loop. Transport failures leave recovery alone.
    _probePaneStillExists(tabInfo: TabInfo) {
        if (tabInfo._paneProbe) return tabInfo._paneProbe;
        if (tabInfo._restartInFlight)
            return tabInfo._paneProbe ?? Promise.resolve();
        const paneId = tabInfo.paneId;
        const scope = this.app?.scope;
        const fetchFn =
            scope && typeof scope.fetch === 'function'
                ? (url: string, opts?: RequestInit) => scope.fetch(url, opts)
                : (url: string, opts?: RequestInit) => fetch(url, opts);
        const probe = (async () => {
            try {
                const res = await fetchFn('/api/terminals');
                if (!res.ok) return;
                const list = await res.json();
                if (!Array.isArray(list)) return;
                if (
                    this.tabs.get(paneId) !== tabInfo ||
                    tabInfo.finalizing ||
                    tabInfo._restartInFlight ||
                    !tabInfo.isDead
                )
                    return;
                if (list.some((t) => (t.id ?? t.paneId) === paneId)) return;
                tabInfo.exitCode = -1;
                this._clearReconnectTimers(tabInfo);
                tabInfo.tabEl.classList.add('dead');
                this.updateDocumentTitle();
                this._showReconnectOverlay(tabInfo);
                this.updateDisconnectBanner();
            } catch {
                // Offline: unknown is not gone.
            } finally {
                // No newer probe can start while this one is registered.
                tabInfo._paneProbe = null;
            }
        })();
        tabInfo._paneProbe = probe;
        return probe;
    }

    _clearReconnectTimers(tabInfo: TabInfo) {
        for (const timer of [
            'autoReconnectTimer',
            'reconnectWatchdogTimer',
            'reconnectStableTimer',
            '_slowReconnectTimer',
        ] as const) {
            const handle = tabInfo[timer];
            if (handle) clearTimeout(handle);
            tabInfo[timer] = null;
        }
        tabInfo.autoReconnectPending = false;
        tabInfo.reconnectInFlight = false;
        tabInfo._credentialWait = false;
    }

    restartTab(
        tabInfo: TabInfo,
        {
            credentialPrepared = false,
            _gen,
        }: { credentialPrepared?: boolean; _gen?: number } = {},
    ) {
        if (tabInfo.coder === 'pi-rpc') return;
        if (this.tabs.get(tabInfo.paneId) !== tabInfo || tabInfo.finalizing)
            return;
        // A restart owns its tab from the first click until the replacement
        // pane is provisioned. Duplicate clicks during the credential wait or
        // the POST must not spawn duplicate sessions.
        if (!credentialPrepared) {
            if (tabInfo._restartInFlight) return;
            tabInfo._restartInFlight = true;
            // Invalidate any pending reconnect wait so an older refresh
            // cannot dial the old pane after the POST starts.
            tabInfo._dialGen = (tabInfo._dialGen ?? 0) + 1;
            const gen = tabInfo._dialGen;
            // Immediate feedback before any async gap.
            const earlyOverlay =
                tabInfo.termContainer.querySelector('.reconnect-overlay');
            const earlyMsg =
                earlyOverlay?.querySelector<HTMLElement>('.reconnect-msg');
            const earlyReconnectBtn =
                earlyOverlay?.querySelector<HTMLButtonElement>(
                    '.reconnect-btn',
                );
            const earlyRestartBtn =
                earlyOverlay?.querySelector<HTMLButtonElement>('.restart-btn');
            if (earlyMsg) earlyMsg.innerText = 'restarting…';
            if (earlyReconnectBtn) earlyReconnectBtn.disabled = true;
            if (earlyRestartBtn) earlyRestartBtn.disabled = true;
            // Clear slow probes and credential waits; an expired marker must
            // not block its own rebirth.
            this._clearReconnectTimers(tabInfo);
            tabInfo.reconnectAttempts = 0;
            tabInfo.exitCode = null;
            if (tabInfo.ws) {
                try {
                    tabInfo.ws.close?.();
                } catch (_e) {}
                tabInfo.ws = null;
            }
            // Restart POSTs before it dials; a stale bearer would fail the
            // spawn the same way it fails an attach.
            let refresh: Promise<unknown> | undefined;
            try {
                refresh = window.phiAccessAuth?.refreshAccessIfDue?.();
            } catch (_e) {}
            if (refresh && typeof refresh.then === 'function') {
                void refresh
                    .catch(() => {})
                    .then(() => {
                        if (
                            this.tabs.get(tabInfo.paneId) !== tabInfo ||
                            tabInfo.finalizing ||
                            !tabInfo._restartInFlight ||
                            tabInfo._dialGen !== gen
                        ) {
                            // Superseded: release ownership and leave the
                            // surface to the winner.
                            if (tabInfo._dialGen !== gen)
                                tabInfo._restartInFlight = false;
                            if (
                                this.tabs.get(tabInfo.paneId) !== tabInfo ||
                                tabInfo.finalizing
                            )
                                tabInfo._restartInFlight = false;
                            return;
                        }
                        this.restartTab(tabInfo, {
                            credentialPrepared: true,
                            _gen: gen,
                        });
                    });
                return;
            }
            this.restartTab(tabInfo, {
                credentialPrepared: true,
                _gen: gen,
            });
            return;
        }
        // Continuation: only the owning generation may POST.
        if (
            !tabInfo._restartInFlight ||
            (_gen !== undefined && tabInfo._dialGen !== _gen)
        ) {
            if (_gen !== undefined && tabInfo._dialGen !== _gen)
                tabInfo._restartInFlight = false;
            return;
        }
        // Restart drops the old pane: release Thinking ownership while the
        // pending operation still carries this pane id.
        if (tabInfo.coder === 'pi')
            this._invalidatePiBridgeThinking(tabInfo, false);
        const overlay =
            tabInfo.termContainer.querySelector('.reconnect-overlay');
        const msgEl = overlay?.querySelector<HTMLElement>('.reconnect-msg');
        const reconnectBtn =
            overlay?.querySelector<HTMLButtonElement>('.reconnect-btn');
        const restartBtn =
            overlay?.querySelector<HTMLButtonElement>('.restart-btn');

        if (msgEl) msgEl.innerText = 'restarting…';
        if (reconnectBtn) reconnectBtn.disabled = true;
        if (restartBtn) restartBtn.disabled = true;

        this._clearReconnectTimers(tabInfo);
        tabInfo.reconnectAttempts = 0;
        tabInfo.exitCode = null;

        if (tabInfo.ws) {
            try {
                tabInfo.ws.close?.();
            } catch (_e) {}
            tabInfo.ws = null;
        }
        // A restart orphans the pending native Compact waiter for the
        // old pane before the new lease is provisioned.
        this._invalidatePiBridgeCompact?.(tabInfo);
        this._invalidatePiBridgeReload?.(tabInfo);

        fetch('/api/terminals', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                coder: tabInfo.coder,
                cwd: tabInfo.cwd,
                session_id: tabInfo.sessionId || '',
                title: tabInfo.title || '',
                workspace: tabInfo.workspace || '',
                ...(tabInfo.coder === 'opencode'
                    ? { opencode_mini: isOpenCodeMini(tabInfo) }
                    : {}),
                // A restart keeps the pane's own agent; settings never move a
                // running or restored tab to the other one.
                ...(tabInfo.coder === 'pi'
                    ? {
                          pi_mode: tabInfo.piMode === 'psi' ? 'psi' : 'pi',
                          ...(tabInfo.piMode === 'psi' ? { pi_psi: true } : {}),
                      }
                    : {}),
            }),
        })
            .then((res) => {
                if (!res.ok)
                    throw new Error('failed to spawn restarted session');
                return res.json();
            })
            .then((data) => {
                const oldPaneId = tabInfo.paneId;
                // The replacement pane is provisioned: release ownership so
                // recovery owns the new socket. Abort if the tab went away
                // while the POST was in flight.
                tabInfo._restartInFlight = false;
                if (this.tabs.get(oldPaneId) !== tabInfo || tabInfo.finalizing)
                    return;

                // Update paneId and sessionId
                tabInfo.paneId = data.pane_id;
                tabInfo.sessionId = data.session_id;
                if (tabInfo.coder === 'opencode') {
                    tabInfo.opencodeMode = openCodePaneMode(data.opencode_mode);
                }
                if (tabInfo.coder === 'pi') {
                    tabInfo.piMode = data.pi_mode || null;
                }
                // A restart provisions a fresh lease; drop bridge state.
                // The HTTP baseline seeds below, after the new socket
                // resets ordering.
                tabInfo.piBridge = undefined;
                this._resetPiBridgeOrdered(tabInfo);
                // A restart provisions a fresh lease: drop recall state
                // without flushing — the old pane is being reborn.
                this._resetPiRecall();
                tabInfo._piBridgeLastRun = undefined;
                tabInfo._piBridgeGeneration = '';
                tabInfo._piBridgeLive = undefined;
                // The old lease is gone: hide its meter and controls now,
                // before the new socket re-baselines.
                this._refreshPiBridgeModels(tabInfo);

                // Update DOM element references to synchronise new IDs
                tabInfo.tabEl.setAttribute('data-pane-id', data.pane_id);
                tabInfo.termContainer.id = `term-${data.pane_id}`;

                // Update TabManager map tracking
                this.tabs.delete(oldPaneId);
                // A restart provisions a fresh lease and pane id: abort
                // any pending catalog read from the old socket, then
                // arm a fresh startup window for the new one.
                this._slashMenu?.onSocketLost(tabInfo);
                this._slashMenu?.armCatalog(tabInfo);
                this.tabs.set(data.pane_id, tabInfo);

                if (this.activePaneId === oldPaneId) {
                    this.activePaneId = data.pane_id;
                }

                // Report the restart outside the parser: a local banner
                // would shift the raw replay away from its initial baseline.
                tabInfo.term.reset();
                this._clearReaderAnchor(tabInfo);
                tabInfo._pendingRestartNotice = true;

                let opened = false;
                const newWs = new PTYWebSocket(
                    tabInfo.paneId,
                    (msg) => {
                        if (tabInfo.ws !== newWs) return;
                        this._paneData(tabInfo, msg);
                    },
                    (control) => {
                        if (tabInfo.ws !== newWs) return;
                        this.handleControlMessage(tabInfo, control, newWs);
                    },
                    () => {
                        if (tabInfo.ws !== newWs) return;
                        if (opened) {
                            tabInfo.isDead = true;
                            tabInfo.tabEl.classList.add('dead');
                            this.updateDocumentTitle();
                            this._showReconnectOverlay(tabInfo);
                            this.updateDisconnectBanner();
                        } else {
                            tabInfo.isDead = true;
                            if (msgEl)
                                msgEl.innerText =
                                    'Connection failed. Retry or check your connection.';
                            if (reconnectBtn) reconnectBtn.disabled = false;
                            if (restartBtn) restartBtn.disabled = false;
                            this.updateDisconnectBanner();
                        }
                        // A dead restart socket orphans the pending native
                        // Compact waiter, exactly like any other close.
                        this._invalidatePiBridgeCompact?.(tabInfo, true);
                        this._refreshPiBridgeModels(tabInfo);
                    },
                    () => {
                        if (tabInfo.ws !== newWs) return;
                        opened = true;
                        tabInfo._perfAttachAt = performance.now();
                        tabInfo._perfWrote = false;
                        termPerfMark('ws-open');
                        tabInfo.isDead = false;
                        tabInfo.isBusy = false;
                        tabInfo.lastOutputAt = undefined;
                        tabInfo.busyStartTime = null;
                        tabInfo.userTaskActive = false;
                        tabInfo.userTaskStartTime = null;
                        tabInfo.tabEl.classList.remove('dead');
                        this.updateDocumentTitle();
                        if (overlay) overlay.remove();
                        this.updateDisconnectBanner();

                        // Trigger terminal fit & backend resize to synchronise viewport
                        setTimeout(() => {
                            this.activateTabViewport(tabInfo, {
                                scrollToBottom: true,
                                autoReconnect: false,
                            });
                        }, 100);
                    },
                    this._hotOptions(tabInfo),
                );
                this._setCurrentTabSocket(tabInfo, newWs);
                if (data.pi_bridge != null)
                    this._seedHttpPiBridge(tabInfo, data.pi_bridge);

                // Sync with session list in sidebar
                if (this.app.sessionsManager) {
                    this.app.sessionsManager.loadSessions();
                }
            })
            .catch((err) => {
                console.error('[restart] Failed to restart tab:', err);
                tabInfo._restartInFlight = false;
                if (msgEl) msgEl.innerText = 'restart failed';
                if (reconnectBtn) reconnectBtn.disabled = false;
                if (restartBtn) restartBtn.disabled = false;
            });
    }

    updateDisconnectBanner() {
        const banner = document.getElementById('disconnect-banner');
        if (!banner) return;

        const autoReconnectConfig = this.app?.config?.auto_reconnect;
        const autoReconnectActive =
            autoReconnectConfig === 'visible' &&
            (typeof document === 'undefined' ||
                document.visibilityState === 'visible');

        const deadTabs = [];
        for (const tabInfo of this.tabs.values()) {
            if (tabInfo.isDead && this._canReconnectTab(tabInfo)) {
                // Anything the reconnect state machine already owns —
                // pending backoff, an in-flight dial, or the slow probe that
                // follows an exhausted rapid budget — resolves without a
                // human, so it never raises the manual reconnect banner.
                if (
                    autoReconnectActive &&
                    (tabInfo.autoReconnectPending ||
                        tabInfo.reconnectInFlight ||
                        tabInfo.autoReconnectTimer ||
                        tabInfo._slowReconnectTimer)
                ) {
                    continue;
                }
                deadTabs.push(tabInfo);
            }
        }

        const currentCount = deadTabs.length;
        if (currentCount === 0) {
            banner.classList.add('hidden');
            // Leave no stale count behind: a later show always renders a
            // fresh surface for the current tabs.
            banner.replaceChildren();
            this._bannerDismissed = false;
            this._dismissedCount = 0;
            return;
        }

        if (this._bannerDismissed && currentCount <= this._dismissedCount) {
            banner.classList.add('hidden');
            return;
        }

        this._bannerDismissed = false;
        banner.classList.remove('hidden');
        banner.innerHTML = `
            <span>${currentCount} tab${currentCount > 1 ? 's' : ''} disconnected</span>
            <div style="display: flex; gap: 8px;">
                <button class="disconnect-banner-btn reconnect-all-banner-btn">Reconnect all</button>
                <button class="disconnect-banner-btn dismiss-banner-btn" style="background:transparent;border-color:rgba(255,255,255,0.2);">Dismiss</button>
            </div>
        `;

        banner
            .querySelector('.reconnect-all-banner-btn')
            ?.addEventListener('click', () => {
                this.reconnectAllDead();
            });
        banner
            .querySelector('.dismiss-banner-btn')
            ?.addEventListener('click', () => {
                this._bannerDismissed = true;
                this._dismissedCount = currentCount;
                banner.classList.add('hidden');
            });
    }

    reconnectAllDead() {
        let count = 0;
        for (const tabInfo of this.tabs.values()) {
            if (tabInfo.isDead && this._canReconnectTab(tabInfo)) {
                this.reconnectTab(tabInfo, { auto: false });
                count++;
            }
        }
        const activeTab = this.getActiveTab();
        if (activeTab) {
            this.activateTabViewport(activeTab, {
                scrollToBottom: true,
                autoReconnect: false,
            });
        }
        this.updateDisconnectBanner();
        return count;
    }

    reconnectAllTabsWithToast() {
        const deadCount = this.reconnectAllDead();
        const total = this.tabs.size;
        if (this.app?.sessionsManager) {
            this.app.sessionsManager.loadSessions();
        }
        if (this.app && typeof this.app.showToast === 'function') {
            if (deadCount > 0) {
                this.app.showToast(
                    `Reconnected ${deadCount} disconnected tab${deadCount > 1 ? 's' : ''}`,
                    { type: 'info' },
                );
            } else {
                this.app.showToast(
                    `Refreshed ${total} tab${total === 1 ? '' : 's'}`,
                    { type: 'info' },
                );
            }
        }
    }

    _canReconnectTab(tabInfo: TabInfo) {
        return Boolean(
            tabInfo &&
                this.tabs.get(tabInfo.paneId) === tabInfo &&
                !tabInfo.finalizing &&
                !tabInfo.softClosing &&
                tabInfo.exitCode == null &&
                !tabInfo.isReview &&
                !tabInfo.isKanban &&
                !['review', 'kanban', 'pi-rpc'].includes(tabInfo.coder),
        );
    }

    // Wake hints redial dead tabs immediately without backoff delay.
    _reviveActiveTabIfDead({ woken = false }: { woken?: boolean } = {}) {
        if (this.app?.config?.auto_reconnect !== 'visible') return;
        // A host focus/wake proves the window is in front even while the
        // renderer's visibility flag is still catching up.
        const inFront =
            woken ||
            typeof document === 'undefined' ||
            document.visibilityState === 'visible';
        if (!inFront) return;
        const candidates: TabInfo[] = [];
        for (const tabInfo of this.tabs.values()) {
            if (tabInfo._protocolBlocked) continue;
            if (tabInfo._restartInFlight) continue;
            if (
                !this._canReconnectTab(tabInfo) ||
                !tabInfo.isDead ||
                tabInfo.reconnectInFlight
            )
                continue;
            if (tabInfo.autoReconnectTimer) {
                clearTimeout(tabInfo.autoReconnectTimer);
                tabInfo.autoReconnectTimer = null;
            }
            if (tabInfo._slowReconnectTimer) {
                clearTimeout(tabInfo._slowReconnectTimer);
                tabInfo._slowReconnectTimer = null;
            }
            tabInfo.autoReconnectPending = false;
            tabInfo.reconnectAttempts = 0;
            candidates.push(tabInfo);
        }
        if (candidates.length === 0) {
            this.updateDisconnectBanner();
            return;
        }

        for (const tabInfo of candidates) {
            if (
                this.tabs.get(tabInfo.paneId) === tabInfo &&
                !tabInfo._protocolBlocked &&
                this._canReconnectTab(tabInfo) &&
                tabInfo.isDead &&
                !tabInfo.reconnectInFlight &&
                this.app?.config?.auto_reconnect === 'visible' &&
                inFront
            ) {
                this.reconnectTab(tabInfo, { auto: true });
            } else if (tabInfo.isDead && !tabInfo.finalizing) {
                this._showReconnectOverlay(tabInfo);
            }
        }
        this.updateDisconnectBanner();
    }

    maybeAutoReconnect(tabInfo: TabInfo) {
        if (tabInfo._protocolBlocked) return false;
        if (tabInfo._restartInFlight) return false;
        if (
            !this._canReconnectTab(tabInfo) ||
            !tabInfo.isDead ||
            tabInfo.autoReconnectTimer ||
            tabInfo.autoReconnectPending ||
            tabInfo.reconnectInFlight
        )
            return false;
        const autoReconnect = this.app?.config?.auto_reconnect;
        if (autoReconnect !== 'visible') return false;

        if (
            typeof document !== 'undefined' &&
            document.visibilityState !== 'visible'
        )
            return false;
        if (!tabInfo.reconnectAttempts) tabInfo.reconnectAttempts = 0;
        if (tabInfo.reconnectAttempts >= AUTO_RECONNECT_MAX_ATTEMPTS) {
            tabInfo.autoReconnectPending = false;
            const overlay =
                tabInfo.termContainer?.querySelector('.reconnect-overlay');
            const msgEl = overlay?.querySelector<HTMLElement>('.reconnect-msg');
            const btnEl =
                overlay?.querySelector<HTMLButtonElement>('.reconnect-btn');
            const restartBtn =
                overlay?.querySelector<HTMLButtonElement>('.restart-btn');
            if (msgEl)
                msgEl.innerText = 'Connection lost — retrying automatically…';
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerText = '⟳ Retry now';
            }
            if (restartBtn) restartBtn.disabled = false;
            // Rapid attempts are capped to stop a hammer loop, not to give
            // up: a slow probe keeps trying while the page is visible.
            if (tabInfo.reconnectAttempts >= RECONNECT_PANE_PROBE_ATTEMPTS)
                void this._probePaneStillExists(tabInfo);
            this._scheduleSlowReconnect(tabInfo);
            this.updateDisconnectBanner();
            return false;
        }

        if (tabInfo._slowReconnectTimer) {
            clearTimeout(tabInfo._slowReconnectTimer);
            tabInfo._slowReconnectTimer = null;
        }
        tabInfo.reconnectAttempts++;
        tabInfo.autoReconnectPending = true;
        const backoff = Math.min(
            AUTO_RECONNECT_MAX_DELAY_MS,
            2 ** (tabInfo.reconnectAttempts - 1) * 1000,
        );
        const delay = AUTO_RECONNECT_GRACE_MS + Math.random() * backoff;

        console.log(
            `[term] Auto-reconnecting pane ${tabInfo.paneId} (attempt ${tabInfo.reconnectAttempts}) in ${delay}ms...`,
        );

        const overlay =
            tabInfo.termContainer.querySelector('.reconnect-overlay');
        const msgEl = overlay?.querySelector<HTMLElement>('.reconnect-msg');
        if (msgEl)
            msgEl.innerText = `auto-reconnecting (attempt ${tabInfo.reconnectAttempts}/${AUTO_RECONNECT_MAX_ATTEMPTS})...`;

        const timer = setTimeout(() => {
            if (
                this.tabs.get(tabInfo.paneId) !== tabInfo ||
                tabInfo.autoReconnectTimer !== timer
            )
                return;
            tabInfo.autoReconnectTimer = null;
            tabInfo.autoReconnectPending = false;
            if (
                this._canReconnectTab(tabInfo) &&
                tabInfo.isDead &&
                !tabInfo.reconnectInFlight &&
                this.app?.config?.auto_reconnect === 'visible' &&
                document.visibilityState === 'visible'
            ) {
                // reconnectTab owns the credential gate for every dial,
                // manual and automatic alike.
                this.reconnectTab(tabInfo, { auto: true });
            } else {
                if (tabInfo.isDead && !tabInfo.finalizing)
                    this._showReconnectOverlay(tabInfo);
                this.updateDisconnectBanner();
            }
        }, delay);
        tabInfo.autoReconnectTimer = timer;
        this.updateDisconnectBanner();
        return true;
    }

    toggleFindBar(
        tabInfo: TabInfo,
        focusOrigin: HTMLElement | null = document.activeElement as HTMLElement | null,
    ) {
        const existing = tabInfo.termContainer.querySelector('.find-bar');
        if (existing) {
            existing
                .querySelector<HTMLInputElement>('.find-input')
                ?.focus({ preventScroll: true });
            return;
        }

        const previousFocus = focusOrigin;
        const isRpc = tabInfo.coder === 'pi-rpc';
        const rpcLabel =
            tabInfo.piMode === 'psi'
                ? 'Psi RPC transcript'
                : 'Pi RPC transcript';
        const transcriptAvailableAtOpen =
            !isRpc && this._piBridgeTranscriptSearchEligible(tabInfo);
        let activeSource = transcriptAvailableAtOpen
            ? 'transcript'
            : 'terminal';
        let searchBar: SessionSearchBar | null = null;
        let cancelRpcSearch = () => {};
        let transcriptGeneration = 0;
        let transcriptQuery = '';
        let transcriptResults: readonly TranscriptSearchResult[] = [];
        let transcriptIndex = -1;
        let transcriptComplete = false;
        let transcriptCapped = false;
        let transcriptSocket: TabSocket | null = null;
        let transcriptBridgeGeneration = '';
        let transcriptController: AbortController | null = null;
        let transcriptDeadline: ReturnType<typeof setTimeout> | null = null;
        let pendingTranscriptDirection: 'next' | 'previous' | null = null;
        let rpcGeneration = 0;
        let rpcQuery = '';
        let rpcResults: readonly TranscriptSearchResult[] = [];
        let rpcIndex = -1;
        let rpcRevision: number | null = null;
        let rpcComplete = false;
        let rpcCapped = false;
        let pendingDirection: 'next' | 'previous' | null = null;

        const restoreFocus = () => {
            if (
                this.tabs?.get(tabInfo.paneId) !== tabInfo ||
                this.getActiveTab?.() !== tabInfo
            )
                return;
            if (
                previousFocus instanceof HTMLElement &&
                previousFocus.isConnected &&
                (previousFocus === this.inputTextArea ||
                    tabInfo.termContainer.contains(previousFocus))
            ) {
                previousFocus.focus({ preventScroll: true });
            } else if (tabInfo.term) {
                tabInfo.term.focus();
            } else {
                this.inputTextArea?.focus({ preventScroll: true });
            }
        };

        // A bounded delay that aborts with the search it belongs to.
        const searchDelay = (delay: number, signal: AbortSignal) =>
            new Promise<void>((resolve, reject) => {
                if (signal.aborted) {
                    reject(signal.reason || new Error('search canceled'));
                    return;
                }
                const timer = setTimeout(() => {
                    signal.removeEventListener('abort', abort);
                    resolve();
                }, delay);
                const abort = () => {
                    clearTimeout(timer);
                    reject(signal.reason || new Error('search canceled'));
                };
                signal.addEventListener('abort', abort, { once: true });
            });

        const searchTerminal = (
            direction: 'previous' | 'next',
            query: string,
        ) => {
            if (!query) {
                searchBar?.setStatus('');
                tabInfo.searchAddon?.clearDecorations();
                return;
            }
            if (!tabInfo.searchAddon) {
                searchBar?.setStatus(
                    'Search is unavailable for this terminal.',
                );
                return;
            }
            const cursorColor = tabInfo.term?.options?.theme?.cursor;
            const activeMatchBackground =
                typeof cursorColor === 'string' &&
                /^#[\da-f]{6}$/i.test(cursorColor)
                    ? cursorColor
                    : '#7c6af7';
            // xterm types the ruler keys as required, but the reader only
            // ever wanted the two; send exactly what the UI draws.
            const searchOptions = {
                decorations: {
                    matchBackground: `${activeMatchBackground}40`,
                    activeMatchBackground,
                },
            } as import('@xterm/addon-search').ISearchOptions;
            const found =
                direction === 'previous'
                    ? tabInfo.searchAddon.findPrevious(query, searchOptions)
                    : tabInfo.searchAddon.findNext(query, searchOptions);
            searchBar?.setStatus(
                found ? '' : 'No match in loaded terminal output.',
                !found,
            );
        };

        const rpcStatus = () => {
            if (!rpcQuery) return '';
            if (rpcResults.length === 0)
                return rpcComplete
                    ? `No matches in ${rpcLabel}.`
                    : `Searching ${rpcLabel}…`;
            let summary = rpcCapped
                ? '200 results shown; refine the search.'
                : rpcComplete
                  ? `${rpcResults.length} matches in ${rpcLabel}.`
                  : `${rpcResults.length} matches so far; searching transcript…`;
            if (rpcIndex >= 0)
                summary += ` ${rpcIndex + 1} of ${rpcResults.length}.`;
            return summary;
        };

        const navigateRpc = (direction: 'next' | 'previous') => {
            if (!searchBar || !rpcQuery) return;
            if (rpcResults.length === 0) {
                if (!rpcComplete) {
                    pendingDirection = direction;
                    searchBar.setStatus(`Searching ${rpcLabel}…`, false);
                } else {
                    searchBar.setStatus(`No matches in ${rpcLabel}.`, false);
                }
                return;
            }
            const nextIndex =
                rpcIndex < 0
                    ? direction === 'next'
                        ? 0
                        : rpcResults.length - 1
                    : (rpcIndex +
                          (direction === 'next' ? 1 : -1) +
                          rpcResults.length) %
                      rpcResults.length;
            const result = rpcResults[nextIndex];
            if (!rpcChatReveal(tabInfo.paneId, result)) {
                rpcIndex = -1;
                rpcRevision = null;
                searchBar.setPreview(null);
                startRpcSearch(rpcQuery);
                return;
            }
            rpcIndex = nextIndex;
            searchBar.setPreview(result.snippet);
            searchBar.setStatus(rpcStatus(), false);
        };

        const receiveRpcUpdate = (
            generation: number,
            query: string,
            update: TranscriptSearchUpdate,
        ) => {
            if (
                generation !== rpcGeneration ||
                query !== rpcQuery ||
                !searchBar?.root.isConnected
            )
                return;
            if (rpcRevision !== null && rpcRevision !== update.revision) {
                rpcIndex = -1;
                searchBar.setPreview(null);
            }
            rpcRevision = update.revision;
            rpcResults = update.results;
            rpcComplete = update.complete;
            rpcCapped = update.capped;
            if (update.failed) {
                searchBar.setStatus(`${rpcLabel} search failed.`);
                return;
            }
            searchBar.setStatus(rpcStatus(), false);
            if (pendingDirection && rpcResults.length) {
                const direction = pendingDirection;
                pendingDirection = null;
                navigateRpc(direction);
            }
        };

        const startRpcSearch = (query: string) => {
            cancelRpcSearch();
            cancelRpcSearch = () => {};
            const generation = ++rpcGeneration;
            rpcQuery = query;
            rpcResults = [];
            rpcIndex = -1;
            rpcRevision = null;
            rpcComplete = !query;
            rpcCapped = false;
            pendingDirection = null;
            searchBar?.setPreview(null);
            if (!query) {
                searchBar?.setStatus('');
                return;
            }
            searchBar?.setStatus(`Searching ${rpcLabel}…`, false);
            const cancel = rpcChatSearch(tabInfo.paneId, query, (update) =>
                receiveRpcUpdate(generation, query, update),
            );
            if (!cancel) {
                searchBar?.setStatus(`${rpcLabel} search is unavailable.`);
                return;
            }
            cancelRpcSearch = cancel;
        };

        const cancelTranscriptRequest = () => {
            transcriptController?.abort();
            transcriptController = null;
            if (transcriptDeadline) clearTimeout(transcriptDeadline);
            transcriptDeadline = null;
        };

        const transcriptStatus = () => {
            if (!transcriptQuery) return '';
            if (transcriptResults.length === 0)
                return transcriptComplete
                    ? 'No matches in Pi transcript.'
                    : 'Searching Pi transcript…';
            let summary = transcriptCapped
                ? '200 results shown; refine the search.'
                : transcriptComplete
                  ? `${transcriptResults.length} matches in Pi transcript.`
                  : `${transcriptResults.length} matches so far; searching transcript…`;
            if (transcriptIndex >= 0)
                summary += ` ${transcriptIndex + 1} of ${transcriptResults.length}.`;
            return summary;
        };

        const navigateTranscript = (direction: 'next' | 'previous') => {
            if (!searchBar || !transcriptQuery) return;
            if (!this._piBridgeTranscriptSearchEligible(tabInfo)) {
                transcriptGeneration++;
                cancelTranscriptRequest();
                activeSource = 'terminal';
                searchBar.setSource('terminal');
                searchTerminal(direction, searchBar.input.value);
                searchBar.setPreview(null);
                searchBar.setStatus(
                    'Pi transcript unavailable; showing loaded terminal output.',
                    false,
                );
                return;
            }
            if (
                tabInfo.ws !== transcriptSocket ||
                String(tabInfo.piBridge?.generation || '') !==
                    transcriptBridgeGeneration
            ) {
                startPiTranscriptSearch(searchBar.input.value);
                pendingTranscriptDirection = direction;
                return;
            }
            if (transcriptResults.length === 0) {
                if (!transcriptComplete) {
                    pendingTranscriptDirection = direction;
                    searchBar.setStatus('Searching Pi transcript…', false);
                } else {
                    searchBar.setStatus('No matches in Pi transcript.', false);
                }
                return;
            }
            transcriptIndex =
                transcriptIndex < 0
                    ? direction === 'next'
                        ? 0
                        : transcriptResults.length - 1
                    : (transcriptIndex +
                          (direction === 'next' ? 1 : -1) +
                          transcriptResults.length) %
                      transcriptResults.length;
            searchBar.setPreview(transcriptResults[transcriptIndex].snippet);
            searchBar.setStatus(transcriptStatus(), false);
            const cached = tabInfo._piTranscriptSearchCache;
            if (cached?.query === transcriptQuery)
                cached.index = transcriptIndex;
        };

        const startPiTranscriptSearch = (query: string) => {
            cancelTranscriptRequest();
            const generation = ++transcriptGeneration;
            transcriptQuery = query;
            pendingTranscriptDirection = null;
            const socket = tabInfo.ws;
            const bridgeGeneration = String(tabInfo.piBridge?.generation || '');
            transcriptSocket = socket;
            transcriptBridgeGeneration = bridgeGeneration;
            const cached = tabInfo._piTranscriptSearchCache;
            const cacheUsable =
                !!query &&
                cached?.query === query &&
                cached.generation === bridgeGeneration &&
                cached.socket === socket &&
                Array.isArray(cached.results);
            if (cacheUsable) {
                transcriptResults = cached.results.slice(0, 200);
                transcriptIndex = cached.index;
                transcriptComplete = cached.complete === true;
                transcriptCapped = cached.capped === true;
                searchBar?.setPreview(
                    transcriptIndex >= 0
                        ? transcriptResults[transcriptIndex]?.snippet || null
                        : null,
                );
            } else {
                transcriptResults = [];
                transcriptIndex = -1;
                transcriptComplete = !query;
                transcriptCapped = false;
                searchBar?.setPreview(null);
            }
            if (!query) {
                searchBar?.setStatus('');
                return;
            }
            if (!this._piBridgeTranscriptSearchEligible(tabInfo)) {
                activeSource = 'terminal';
                searchBar?.setSource('terminal');
                transcriptResults = [];
                transcriptIndex = -1;
                transcriptComplete = true;
                transcriptCapped = false;
                searchBar?.setPreview(null);
                searchBar?.setStatus(
                    'Pi transcript unavailable; showing loaded terminal output.',
                    false,
                );
                return;
            }

            const controller = new AbortController();
            transcriptController = controller;
            transcriptDeadline = setTimeout(() => controller.abort(), 15000);
            const isCurrent = () =>
                transcriptGeneration === generation &&
                transcriptQuery === query &&
                searchBar?.root.isConnected === true &&
                this.tabs?.get(tabInfo.paneId) === tabInfo &&
                tabInfo.ws === socket &&
                String(tabInfo.piBridge?.generation || '') === bridgeGeneration;
            const isReady = () =>
                this._piBridgeTranscriptSearchEligible(tabInfo) &&
                String(tabInfo.piBridge?.generation || '') === bridgeGeneration;
            const readTranscriptPage = async (
                body: Record<string, unknown>,
            ) => {
                const delays = [500, 1500];
                for (let attempt = 0; ; attempt++) {
                    if (controller.signal.aborted || !isCurrent() || !isReady())
                        throw new Error('transcript search canceled');
                    try {
                        const response = await fetch(
                            '/api/pi-bridge/transcript-search',
                            {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify(body),
                                signal: controller.signal,
                            },
                        );
                        if (
                            response.ok ||
                            (response.status < 500 &&
                                response.status !== 429) ||
                            attempt >= delays.length
                        )
                            return response;
                        await response.body?.cancel();
                    } catch (error) {
                        if (
                            controller.signal.aborted ||
                            attempt >= delays.length
                        )
                            throw error;
                    }
                    await searchDelay(delays[attempt], controller.signal);
                }
            };
            searchBar?.setStatus(
                cacheUsable
                    ? 'Refreshing Pi transcript; cached matches remain available.'
                    : 'Searching Pi transcript; loaded output remains available…',
                false,
            );

            void (async () => {
                let initial = true;
                let startIndex = 0;
                let processId = '';
                let sessionId = '';
                let anchorLeafId = '';
                const seenEntries = new Set();
                const queryPattern = new RegExp(
                    query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                    'iu',
                );
                const freshResults = [];
                let complete = false;
                let capped = false;
                try {
                    await searchDelay(250, controller.signal);
                    while (true) {
                        if (!isCurrent()) return;
                        if (!isReady()) throw new Error('bridge unavailable');
                        const body = {
                            pane: tabInfo.paneId,
                            query,
                            generation: bridgeGeneration,
                            initial,
                            start_index: startIndex,
                        };
                        if (!initial) {
                            Object.assign(body, {
                                process_id: processId,
                                session_id: sessionId,
                                anchor_leaf_id: anchorLeafId,
                            });
                        }
                        const response = await readTranscriptPage(body);
                        if (!response.ok) throw new Error('search unavailable');
                        const page = await response.json();
                        if (
                            !isCurrent() ||
                            page?.unavailable === true ||
                            typeof page?.session_id !== 'string' ||
                            !page.session_id ||
                            typeof page?.anchor_leaf_id !== 'string' ||
                            !Number.isSafeInteger(page?.next_index) ||
                            page.next_index < startIndex ||
                            page.next_index > startIndex + 256 ||
                            !Array.isArray(page?.matches) ||
                            page.matches.length > 50 ||
                            typeof page?.complete !== 'boolean' ||
                            page?.process_id === '' ||
                            typeof page?.process_id !== 'string' ||
                            page?.generation !== bridgeGeneration
                        )
                            throw new Error('invalid search page');
                        if (initial) {
                            processId = page.process_id;
                            sessionId = page.session_id;
                            anchorLeafId = page.anchor_leaf_id;
                            if (
                                anchorLeafId === '' &&
                                !(
                                    page.complete &&
                                    page.next_index === 0 &&
                                    page.matches.length === 0
                                )
                            )
                                throw new Error('invalid empty transcript');
                        } else if (
                            page.process_id !== processId ||
                            page.session_id !== sessionId ||
                            page.anchor_leaf_id !== anchorLeafId ||
                            (!page.complete && page.next_index <= startIndex)
                        ) {
                            throw new Error('stale transcript page');
                        }
                        if (
                            page.unavailable ||
                            (!page.complete && page.next_index <= startIndex)
                        )
                            throw new Error('incomplete transcript page');
                        for (const match of page.matches) {
                            if (
                                typeof match?.entry_id !== 'string' ||
                                !match.entry_id ||
                                !['user', 'assistant', 'toolResult'].includes(
                                    match.role,
                                ) ||
                                typeof match.snippet !== 'string' ||
                                new TextEncoder().encode(match.snippet)
                                    .byteLength > 2048 ||
                                !queryPattern.test(match.snippet) ||
                                seenEntries.has(match.entry_id)
                            )
                                throw new Error('invalid transcript match');
                            seenEntries.add(match.entry_id);
                            freshResults.push(match);
                            if (freshResults.length >= 200) break;
                        }
                        if (freshResults.length >= 200) {
                            freshResults.length = 200;
                            capped = true;
                            break;
                        }
                        if (page.complete) {
                            complete = true;
                            break;
                        }
                        startIndex = page.next_index;
                        initial = false;
                    }
                    if (!isCurrent()) return;
                    transcriptResults = freshResults;
                    transcriptIndex =
                        cacheUsable && transcriptResults.length
                            ? Math.min(
                                  cached.index,
                                  transcriptResults.length - 1,
                              )
                            : -1;
                    transcriptComplete = complete;
                    transcriptCapped = capped;
                    searchBar?.setPreview(
                        transcriptIndex >= 0
                            ? transcriptResults[transcriptIndex]?.snippet ||
                                  null
                            : null,
                    );
                    const resultCache = {
                        query,
                        generation: bridgeGeneration,
                        socket,
                        results: transcriptResults.slice(),
                        complete,
                        capped,
                        index: transcriptIndex,
                    };
                    tabInfo._piTranscriptSearchCache = resultCache;
                    if (
                        pendingTranscriptDirection &&
                        transcriptResults.length
                    ) {
                        const direction = pendingTranscriptDirection;
                        pendingTranscriptDirection = null;
                        navigateTranscript(direction);
                    } else {
                        searchBar?.setStatus(transcriptStatus(), false);
                    }
                } catch {
                    if (!isCurrent()) return;
                    if (cacheUsable) {
                        transcriptResults = cached.results.slice(0, 200);
                        transcriptIndex = cached.index;
                        transcriptComplete = cached.complete === true;
                        transcriptCapped = cached.capped === true;
                        searchBar?.setPreview(
                            transcriptIndex >= 0
                                ? transcriptResults[transcriptIndex]?.snippet ||
                                      null
                                : null,
                        );
                        searchBar?.setStatus(
                            'Pi transcript refresh unavailable; showing cached matches.',
                            false,
                        );
                    } else {
                        activeSource = 'terminal';
                        searchBar?.setSource('terminal');
                        transcriptResults = [];
                        transcriptIndex = -1;
                        transcriptComplete = true;
                        transcriptCapped = false;
                        searchBar?.setPreview(null);
                        searchTerminal('next', query);
                        searchBar?.setStatus(
                            'Pi transcript unavailable; showing loaded terminal output.',
                            false,
                        );
                    }
                } finally {
                    if (transcriptGeneration === generation) {
                        if (transcriptDeadline)
                            clearTimeout(transcriptDeadline);
                        transcriptDeadline = null;
                        transcriptController = null;
                    }
                }
            })();
        };

        searchBar = createSessionSearchBar({
            container: tabInfo.termContainer,
            sourceLabel: isRpc ? rpcLabel : 'Loaded terminal output',
            sources: isRpc
                ? undefined
                : transcriptAvailableAtOpen
                  ? [
                        { value: 'terminal', label: 'Loaded output' },
                        { value: 'transcript', label: 'Pi transcript' },
                    ]
                  : undefined,
            selectedSource: activeSource,
            onSourceChange: (source) => {
                activeSource = source;
                const query = searchBar?.input.value ?? '';
                if (source === 'transcript') {
                    searchTerminal('next', query);
                    startPiTranscriptSearch(query);
                    return;
                }
                transcriptGeneration++;
                cancelTranscriptRequest();
                transcriptQuery = '';
                transcriptResults = [];
                transcriptIndex = -1;
                transcriptComplete = false;
                transcriptCapped = false;
                searchBar?.setPreview(null);
                searchTerminal('next', query);
            },
            ariaLabel: isRpc
                ? `Search ${rpcLabel}`
                : 'Search active terminal history',
            showPreview: true,
            onQuery: (query) => {
                if (isRpc) {
                    startRpcSearch(query);
                    return;
                }
                searchTerminal('next', query);
                if (activeSource !== 'transcript') {
                    transcriptGeneration++;
                    cancelTranscriptRequest();
                    transcriptQuery = '';
                    searchBar?.setPreview(null);
                }
                if (activeSource === 'transcript')
                    startPiTranscriptSearch(query);
            },
            onNavigate: (direction) => {
                if (isRpc) {
                    navigateRpc(direction);
                    return;
                }
                if (activeSource === 'transcript')
                    navigateTranscript(direction);
                else searchTerminal(direction, searchBar?.input.value ?? '');
            },
            onClose: () => {
                rpcGeneration++;
                cancelRpcSearch();
                transcriptGeneration++;
                cancelTranscriptRequest();
                if (!isRpc) tabInfo.searchAddon?.clearDecorations();
                restoreFocus();
            },
        });
        searchBar.input.focus({ preventScroll: true });
        searchBar.search();
    }

    /**
     * Toggles visual tab shortcut badges (1..8, and 9 for last tab)
     * replacing the worktree hieroglyph when Alt/Option is held.
     */
    updateTabShortcutHints(show: boolean) {
        if (typeof document === 'undefined') return;
        if (!show) {
            document.body?.classList.remove('show-tab-shortcuts');
            return;
        }
        const paneIds = Array.from(this.tabs.keys());
        if (paneIds.length === 0) {
            document.body?.classList.remove('show-tab-shortcuts');
            return;
        }
        const total = paneIds.length;
        for (let i = 0; i < total; i++) {
            const tabInfo = this.tabs.get(paneIds[i]);
            if (!tabInfo?.tabEl) continue;
            const badge = tabInfo.tabEl.querySelector('.tab-shortcut-badge');
            let hint = '';
            if (i < 8) {
                hint = String(i + 1);
            } else if (i === total - 1) {
                hint = '9';
            }
            if (badge) {
                badge.textContent = hint;
            }
            if (hint) {
                tabInfo.tabEl.classList.add('has-shortcut');
            } else {
                tabInfo.tabEl.classList.remove('has-shortcut');
            }
        }
        document.body?.classList.add('show-tab-shortcuts');
    }

    handleGlobalTabShortcuts(e: KeyboardEvent) {
        if (this.handleInputToggleShortcut?.(e)) {
            return;
        }

        if (isTerminalFindShortcut(e) && !e.defaultPrevented) {
            const activeTab = this.getActiveTab();
            const target = e.target instanceof Element ? e.target : null;
            const isEditable =
                (target as HTMLElement | null)?.isContentEditable ||
                target?.closest(
                    'input, textarea, select, [contenteditable="true"]',
                );
            const allowedEditable =
                !isEditable ||
                target === this.inputTextArea ||
                isFindBarTarget(target) ||
                activeTab?.termContainer?.contains(target);
            const modalOpen = document.querySelector(
                '.modal-overlay:not(.hidden), .md-modal-overlay:not(.hidden)',
            );
            if (
                (activeTab?.term || activeTab?.coder === 'pi-rpc') &&
                allowedEditable &&
                !modalOpen
            ) {
                e.preventDefault();
                this.toggleFindBar(activeTab);
            }
            return;
        }

        // Shift+F5 or Ctrl/Cmd+Shift+R: Reconnect / refresh all tabs in current workspace (Idea A)
        if (
            (e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                e.key === 'F5') ||
            ((e.ctrlKey || e.metaKey) &&
                e.shiftKey &&
                !e.altKey &&
                (e.key === 'r' || e.key === 'R'))
        ) {
            e.preventDefault();
            this.reconnectAllTabsWithToast();
            return;
        }

        if (
            e.ctrlKey &&
            e.shiftKey &&
            !e.altKey &&
            !e.metaKey &&
            e.key.toLowerCase() === 'f'
        ) {
            const activeTab = this.getActiveTab();
            if (activeTab?.term || activeTab?.coder === 'pi-rpc') {
                e.preventDefault();
                this.toggleFindBar(activeTab);
            }
            return;
        }

        const isMac = isMacPlatform();
        const isTabSwitchModifier =
            !e.ctrlKey && !e.shiftKey && (e.altKey || (isMac && e.metaKey));
        const digit = isTabSwitchModifier ? tabShortcutDigit(e) : null;

        if (digit !== null) {
            const num = digit;
            const paneIds = Array.from(this.tabs.keys());
            if (paneIds.length === 0) return;

            e.preventDefault();

            let targetPaneId: any;
            if (num === 9) {
                // Alt+9 / Cmd+9 switches to the last tab
                targetPaneId = paneIds[paneIds.length - 1];
            } else {
                // Alt+1..8 / Cmd+1..8 switch to corresponding index
                const idx = num - 1;
                if (idx < paneIds.length) {
                    targetPaneId = paneIds[idx];
                }
            }

            if (targetPaneId !== undefined) {
                this.switchTab(targetPaneId, { userInitiated: true });
            }
            return;
        }

        if (
            e.ctrlKey &&
            e.shiftKey &&
            !e.altKey &&
            !e.metaKey &&
            e.key === 'Enter'
        ) {
            const activeTab = this.getActiveTab();
            if (activeTab && activeTab.coder !== 'pi-rpc') {
                e.preventDefault();
                this.sendInput(activeTab, '\x1b[A');
                setTimeout(() => {
                    this.sendInput(activeTab, '\r');
                }, 30);
            }
        }

        // Ctrl+P: capture it so the browser's print dialog never hijacks the key,
        // and forward it (\x10) to the active terminal — opencode and other TUIs
        // use Ctrl+P. Runs at document bubble phase, so if an earlier handler
        // already dealt with it (e.g. the empty staged-input box calls
        // preventDefault and sends \x10 itself, or xterm consumed it while the
        // terminal was focused) we bail via defaultPrevented to avoid double-send.
        if (
            e.ctrlKey &&
            !e.altKey &&
            !e.metaKey &&
            !e.shiftKey &&
            e.key.toLowerCase() === 'p'
        ) {
            if (e.defaultPrevented) return;
            const activeTab = this.getActiveTab();
            if (
                activeTab &&
                activeTab.coder !== 'review' &&
                activeTab.coder !== 'kanban' &&
                activeTab.coder !== 'pi-rpc'
            ) {
                e.preventDefault();
                this.sendInput(activeTab, '\x10');
                this._spamScrollToBottom(activeTab);
            }
            return;
        }
    }

    adjustInputHeight() {
        if (!this.inputTextArea) return;
        if (this.inputBarContainer.classList.contains('terminal-composer')) {
            // The terminal composer has a fixed height. Text scrolls inside
            // it; it must not resize the terminal panel on every keystroke.
            if (this.inputTextArea.value.trim() === '' && isCompactViewport()) {
                this.inputTextArea.placeholder = 'Type a prompt...';
            }
            if (this.inputTextArea.style.height)
                this.inputTextArea.style.removeProperty('height');
            return;
        }
        this.inputTextArea.style.height = 'auto';
        let newHeight = this.inputTextArea.scrollHeight;
        // If empty, prevent the placeholder wrap from making the textarea fat
        if (this.inputTextArea.value.trim() === '') {
            newHeight = isCompactViewport() ? 36 : 40;
            if (isCompactViewport()) {
                this.inputTextArea.placeholder = 'Type a prompt...';
            }
        }
        this.inputTextArea.style.height = `${newHeight}px`;
    }

    // A wheel, touch, or native scrollbar-thumb gesture is an explicit user
    // choice. Cancel only the currently pending restore; `_spamScroll` itself
    // remains the established 10ms / 300ms mechanism for non-interrupted
    // resize, reflow, output, and explicit bottom-follow paths. Also flips
    // userFollowBottom to false so PTY output arriving in this state
    // doesn't snap the viewport back to bottom.
    _cancelScrollFollowForUserScroll(tabInfo: TabInfo) {
        if (!tabInfo) return;
        if (tabInfo.spamInterval) clearInterval(tabInfo.spamInterval);
        if (tabInfo.stopSpamTimeout) clearTimeout(tabInfo.stopSpamTimeout);
        tabInfo.spamInterval = null;
        tabInfo.stopSpamTimeout = null;
        tabInfo.isSpammingBottom = undefined;
        tabInfo.spamScrollY = undefined;
        tabInfo.userFollowBottom = false;
        // A gesture is the reader taking the view back: reveal now instead of
        // holding the pane hidden until the burst drains.
        if (tabInfo._burstPaintSkip !== undefined) {
            tabInfo._burstPaintSkipCooldown = true;
            this._endBurstPaintSkip(tabInfo, false);
            this._settleBurst(tabInfo);
        }
        // A newer viewport intent: a deferred send may still fire, but it does
        // not get to move the reader after this gesture.
        tabInfo._viewportIntentSeq = (tabInfo._viewportIntentSeq ?? 0) + 1;
    }

    // Reader anchor. xterm keeps a scrolled-up view steady by decrementing the
    // buffer offset once per recycled line; a large write backlog therefore
    // consumes the reader's whole offset and clamps them at the top of the
    // retained scrollback. Anchor the row instead of the offset.
    _clearReaderAnchor(tabInfo: TabInfo) {
        const term = tabInfo?.term;
        const marker = internals(term)._phiReaderAnchor?.marker;
        try {
            if (marker && !marker.isDisposed) marker.dispose?.();
        } catch (_e) {
            /* already disposed with the buffer */
        }
        if (term) internals(term)._phiReaderAnchor = null;
    }

    // Every buffer scroll lands here (wheel, key, scrollbar, touch, parser).
    // Parser scrolls move the anchored row and the viewport together, so they
    // leave the invariant below intact and never replace the anchor; a gesture
    // or any other move breaks it and re-anchors to the row now on screen. A
    // marker the parser recycled is gone (line -1), so it is left to the
    // restore's expiry branch instead of being replaced by the oldest row.
    _readerAnchorScroll(tabInfo: TabInfo) {
        if (this._restoringReaderAnchor) return;
        const buffer = tabInfo?.term?.buffer?.active;
        if (!buffer || buffer.viewportY >= buffer.baseY) return;
        const anchor = internals(tabInfo.term)._phiReaderAnchor;
        if (anchor) {
            if (anchor.marker.isDisposed) {
                // Recycled away. At the oldest retained row only the parser can
                // put the view, and expiry must be reported; any move off that
                // row came from a scroll this code did not schedule, so anchor
                // where it landed.
                if (buffer.viewportY <= 0) return;
            } else if (anchor.marker.line === buffer.viewportY) {
                return;
            }
        }
        this._captureReaderAnchor(tabInfo);
    }

    _captureReaderAnchor(tabInfo: TabInfo) {
        const term = tabInfo?.term;
        const buffer = term?.buffer?.active;
        if (!buffer || buffer.type !== 'normal' || tabInfo.isDead) return;
        if (buffer.baseY <= 0) return;
        if (typeof term.registerMarker !== 'function') return;
        const line = buffer.viewportY;
        // The oldest retained row cannot be held: the next trimmed line takes it
        // away, so anchoring there would report eviction for a move the app made.
        if (line <= 0) return;
        const offset = line - (buffer.baseY + buffer.cursorY);
        if (!Number.isFinite(offset)) return;
        const marker = term.registerMarker(offset);
        if (!marker) return;
        this._clearReaderAnchor(tabInfo);
        internals(term)._phiReaderAnchor = { marker };
    }

    _restoreReaderAnchor(tabInfo: TabInfo) {
        const term = tabInfo?.term;
        const anchor = internals(term)._phiReaderAnchor;
        const buffer = term?.buffer?.active;
        if (!anchor || !buffer) return;
        // A TUI owns the alternate screen; the normal buffer is not what is
        // shown, so leave the anchor alone.
        if (buffer.type !== 'normal' || !this._terminalPanelVisible(tabInfo))
            return;
        if (buffer.viewportY >= buffer.baseY) {
            this._clearReaderAnchor(tabInfo);
            return;
        }
        if (anchor.marker.isDisposed || anchor.marker.line < 0) {
            // The reading row left the buffer. Clearing first keeps the notice to
            // one per reading episode (the next batch has nothing to restore) and
            // the reader stays in read mode at the oldest retained row instead of
            // being dropped onto live output.
            this._clearReaderAnchor(tabInfo);
            this._restoringReaderAnchor = true;
            try {
                term.scrollToTop();
            } finally {
                this._restoringReaderAnchor = false;
            }
            this.app?.showToast?.(
                'Reading position evicted; showing the oldest retained output.',
                { type: 'info' },
            );
            return;
        }
        if (buffer.viewportY !== anchor.marker.line) {
            // The restore's own scroll emits onScroll; skip the capture listener
            // so it cannot re-anchor to a programmatic position.
            this._restoringReaderAnchor = true;
            try {
                term.scrollToLine(anchor.marker.line);
            } finally {
                this._restoringReaderAnchor = false;
            }
        }
    }

    // xterm derives its scrollable position from buffer-level scroll
    // events (`Viewport._sync`). A bootstrap screen checkpoint resizes the
    // terminal while the buffer is still empty, which syncs that position
    // to 0; the replay that follows fills the buffer without a programmatic
    // scroll, so the internal position stays stale at the top. From there
    // every viewport-path scroll is clamped — including wheel, PageUp, and
    // `scrollToBottom()` itself, which short-circuits (disp 0) before it can
    // fire the scroll event that would re-derive the position — leaving the
    // user unable to reach scrollback after a reload. A synchronous
    // top→bottom round trip re-derives the position from the buffer; nothing
    // paints between the two calls, so it is visually inert.
    _resyncViewportScroll(tabInfo: TabInfo, includeReader = false) {
        const term = tabInfo?.term;
        const buffer = term?.buffer?.active;
        if (!term || !buffer) return;
        // Alternate-screen apps own the visible screen; normal scrollback is
        // not what their viewport is showing.
        if (
            buffer.baseY <= 0 ||
            (!includeReader && buffer.viewportY < buffer.baseY)
        )
            return;
        try {
            term.scrollToTop();
            term.scrollToBottom();
        } catch (_e) {
            /* xterm not open yet; a later fit resyncs */
        }
    }

    _spamScroll(
        tabInfo: TabInfo,
        isAtBottom: boolean,
        scrollY: number | null = null,
    ) {
        if (!tabInfo || tabInfo.isDead) return;

        // Following live output and holding a reading row are mutually
        // exclusive; the marker would otherwise win on the next parsed batch.
        if (isAtBottom && tabInfo.userFollowBottom !== false) {
            this._clearReaderAnchor(tabInfo);
        }

        this._resyncViewportScroll(tabInfo);

        if (tabInfo.spamInterval) clearInterval(tabInfo.spamInterval);
        if (tabInfo.stopSpamTimeout) clearTimeout(tabInfo.stopSpamTimeout);

        tabInfo.isSpammingBottom = isAtBottom;
        tabInfo.spamScrollY = scrollY ?? undefined;

        tabInfo.spamInterval = setInterval(() => {
            if (isAtBottom) {
                if (tabInfo.userFollowBottom === false) {
                    this._cancelScrollFollowForUserScroll(tabInfo);
                    return;
                }
                tabInfo.term.scrollToBottom();
            } else if (scrollY !== null) {
                if (tabInfo.userFollowBottom === false) {
                    this._cancelScrollFollowForUserScroll(tabInfo);
                    return;
                }
                tabInfo.term.scrollToLine(scrollY);
            }
        }, 10);

        tabInfo.stopSpamTimeout = setTimeout(() => {
            if (tabInfo.spamInterval) clearInterval(tabInfo.spamInterval);
            tabInfo.spamInterval = null;
            tabInfo.stopSpamTimeout = null;
            tabInfo.isSpammingBottom = undefined;
            tabInfo.spamScrollY = undefined;
            if (isAtBottom && tabInfo.userFollowBottom !== false) {
                tabInfo.term.scrollToBottom();
            } else if (scrollY !== null && tabInfo.userFollowBottom !== false) {
                tabInfo.term.scrollToLine(scrollY);
            }
        }, 300);
    }

    _spamScrollToBottom(tabInfo: TabInfo) {
        this._spamScroll(tabInfo, true);
    }

    // A client-side repaint of this pane's own buffer. The buffer change it
    // emits must not be read as the app leaving its full-screen TUI.
    _resetPaneBuffer(tabInfo: TabInfo) {
        tabInfo.writeRuns = [];
        tabInfo._ownBufferReset = true;
        try {
            resetTerminalState(tabInfo.term);
        } finally {
            tabInfo._ownBufferReset = false;
        }
    }

    // The one user action that resumes follow: an accepted submit drops the
    // reading target and puts the view back on live output. Typing does not
    // call this; neither does anything the pane does to itself.
    // A replacement attach failed to certify a frontier. Keep the coherent
    // view only when the reader is actually holding it: a pane following live
    // output gains nothing from retention, and the caller's re-attach is the
    // cheaper repair.

    _setInputRestriction(text: string) {
        // Per pane: recovering a background tab must not clear the message an
        // active restricted tab is showing, and a tab switch must show the
        // restriction that this pane actually has.
        const tab = this.getActiveTab?.();
        if (tab) tab._inputRestriction = text;
        this._renderInputRestriction();
    }

    _renderInputRestriction() {
        const line = document.getElementById('input-restriction');
        if (!line) return;
        const tab = this.getActiveTab?.();
        const pending = tab?.psiSend;
        if (tab && pending) {
            line.classList.remove('hidden');
            line.textContent =
                pending.state === 'pending'
                    ? 'Waiting for Psi to accept this message…'
                    : pending.state === 'refused'
                      ? 'Message refused. Your new draft is unchanged.'
                      : 'Delivery uncertain. Check the conversation before sending again.';
            if (pending.state === 'pending') return;
            const copy = document.createElement('button');
            copy.type = 'button';
            copy.className = 'preset-btn';
            copy.textContent = 'Copy message';
            copy.onclick = () => this.copyTextRobustly(pending.text);
            const resolve = document.createElement('button');
            resolve.type = 'button';
            resolve.className = 'preset-btn';
            resolve.textContent = 'Dismiss recovery';
            resolve.onclick = () => {
                if (this.getActiveTab() !== tab || tab.psiSend !== pending)
                    return;
                tab.psiSend = undefined;
                if (!this.saveTabDraft(tab)) {
                    tab.psiSend = pending;
                    this.app.showToast('Could not update saved draft', {
                        type: 'error',
                    });
                    return;
                }
                this._setInputRestriction('');
            };
            line.append(' ', copy, ' ', resolve);
            return;
        }
        const text = tab?._inputRestriction ?? '';
        if (line.textContent !== text) line.textContent = text;
        line.classList.toggle('hidden', !text);
    }

    _pasteRecoveryStatusText(tabInfo: TabInfo) {
        let base = '';
        if (tabInfo.pasteRecovery === 'unconfirmed')
            base =
                'Paste preserved; delivery unconfirmed. Check the terminal before sending.';
        else if (tabInfo.pasteRecovery === 'not_sent')
            base = 'Paste saved locally, not sent.';
        if (!base) return '';
        if (tabInfo._pasteRecoveryUnsaved)
            base += ' Kept for this session only; copy it before reloading.';
        return base;
    }

    _routeTerminalPaste(tabInfo: TabInfo, term: Terminal, text: string) {
        if (
            tabInfo.finalizing ||
            this.tabs?.get(tabInfo.paneId) !== tabInfo ||
            !tabInfo.ws ||
            tabInfo.isDead ||
            tabInfo.ws.ws?.readyState !== 1
        ) {
            this._preserveTerminalPaste(tabInfo, text, 'not_sent');
            return;
        }
        tabInfo._terminalPaste = { text, outcome: 'not_attempted' };
        try {
            term.paste(text);
        } finally {
            const outcome = tabInfo._terminalPaste?.outcome;
            tabInfo._terminalPaste = null;
            if (outcome && outcome !== 'accepted') {
                this._preserveTerminalPaste(
                    tabInfo,
                    text,
                    outcome === 'unconfirmed' ? 'unconfirmed' : 'not_sent',
                );
            }
        }
    }

    _preserveTerminalPaste(tabInfo: TabInfo, text: string, status: string) {
        if (!tabInfo || tabInfo.finalizing) return false;
        if (this.tabs?.get(tabInfo.paneId) !== tabInfo) return false;
        if (!text) return false;
        const normalized = String(text).replace(/\r\n?/g, '\n');
        if (this.tabs.get(tabInfo.paneId) !== tabInfo) return false;
        const isActive = this.getActiveTab?.() === tabInfo;
        if (isActive && this.inputTextArea) {
            this.inputTextArea.value += normalized;
            tabInfo.draft = this.inputTextArea.value;
            tabInfo.draftAttachments = this.stagedAttachments || [];
            try {
                this.adjustInputHeight?.();
            } catch {}
        } else {
            tabInfo.draft = (tabInfo.draft || '') + normalized;
        }
        if (tabInfo.pasteRecovery !== 'unconfirmed')
            tabInfo.pasteRecovery = status as 'not_sent' | 'unconfirmed';
        tabInfo.directMode = false;
        this.saveTabDraft(tabInfo);
        if (isActive) {
            this.updateDirectModeUI(tabInfo, true);
        }
        return true;
    }

    _resumeFollowOnSubmit(tabInfo: TabInfo) {
        if (!tabInfo || tabInfo.isDead) return;
        tabInfo.userFollowBottom = true;
        this._clearReaderAnchor(tabInfo);
        this._spamScrollToBottom(tabInfo);
    }

    copyTextRobustly(text: string, silent = false) {
        if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard
                .writeText(text)
                .then(() => {
                    if (!silent) {
                        this.app.showToast('Copied to clipboard', {
                            type: 'info',
                            title: 'Clipboard',
                        });
                    }
                })
                .catch(() => this.fallbackCopy(text, silent));
        } else {
            this.fallbackCopy(text, silent);
        }
    }

    fallbackCopy(text: string, silent = false) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let success = false;
        try {
            success = document.execCommand('copy');
            if (success && !silent) {
                this.app.showToast('Copied to clipboard', {
                    type: 'info',
                    title: 'Clipboard',
                });
            }
        } catch (e) {
            console.error('Fallback copy failed', e);
        }
        document.body.removeChild(ta);
        if (!success && !silent) {
            this.app.showToast('Failed to copy. Please copy manually.', {
                type: 'error',
                title: 'Clipboard',
            });
        }
    }

    // Synchronous execCommand('copy') via a hidden textarea. Returns whether it
    // succeeded. Works in insecure contexts (plain-HTTP LAN access) where the
    // async Clipboard API is unavailable, as long as it runs within a user
    // gesture. Does not show any toast.
    _execCommandCopy(text: string) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.left = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (_e) {
            ok = false;
        }
        document.body.removeChild(ta);
        return ok;
    }

    _installTerminalLinkProvider(term: Terminal) {
        return installTerminalLinkProvider(term, (url) => {
            openExternalLink(url);
        });
    }

    // Copy text the agent emitted via OSC 52. phi is commonly served over plain
    // HTTP on a LAN address, where navigator.clipboard is undefined and calling
    // writeText throws synchronously — the previous inline handler let that
    // exception fall into the OSC decode catch, so opencode reported "copied"
    // while nothing reached the clipboard. Prefer the async Clipboard API when
    // it truly exists in a secure context, otherwise fall back to execCommand,
    // and if every automated attempt fails, surface a toast with a manual copy
    // button that runs inside the click's user-gesture. Returns a promise.
    _agentClipboardCopy(text: string) {
        const okToast = () =>
            this.app.showToast(
                `Agent copied ${text.length} characters to clipboard`,
                { type: 'info', title: 'Clipboard Sync' },
            );
        const manualToast = () =>
            this.app.showToast(`Agent copied ${text.length} characters`, {
                type: 'info',
                title: 'Clipboard Sync',
                duration: 15000,
                action: {
                    text: 'Copy to Clipboard',
                    callback: () => {
                        if (this._execCommandCopy(text)) {
                            this.app.showToast('Copied to clipboard!', {
                                type: 'info',
                                title: 'Clipboard Sync',
                            });
                        } else {
                            this.app.showToast(
                                'Failed to copy. Please copy manually.',
                                { type: 'error', title: 'Clipboard Sync' },
                            );
                        }
                    },
                },
            });

        if (
            navigator.clipboard &&
            window.isSecureContext &&
            navigator.clipboard.writeText
        ) {
            return navigator.clipboard
                .writeText(text)
                .then(okToast)
                .catch(() => {
                    if (this._execCommandCopy(text)) okToast();
                    else manualToast();
                });
        }
        // Insecure context (e.g. http://host:port over LAN): no Clipboard API.
        if (this._execCommandCopy(text)) okToast();
        else manualToast();
        return Promise.resolve();
    }

    startResize() {
        const activeTab = this.getActiveTab();
        if (!activeTab || activeTab.isDead) return;

        // Save the correct, stable scroll state before the continuous resize begins
        if (activeTab.isAtBottom === undefined) {
            const buffer = activeTab.term.buffer.active;
            activeTab.isAtBottom = buffer.viewportY >= buffer.baseY;
            activeTab.lastScrollY = buffer.viewportY;
        }
        this.isResizing = true;
    }

    endResize() {
        this.isResizing = false;
        const activeTab = this.getActiveTab();
        if (activeTab) {
            activeTab.isAtBottom = undefined;
            activeTab.lastScrollY = undefined;
            this._queuePanelFit?.(activeTab, { forceResize: true });
        }
    }

    // classifyGeometryChange distinguishes software-keyboard animation
    // (height moves at identical width) from real layout changes
    // (rotation, drawer, window drag). Pure over its inputs except for
    // updating the last-seen dims; unit-tested in
    // test-js/keyboardFit.test.js.
    classifyGeometryChange(w: number, h: number) {
        const widthChanged = w !== this._lastWindowW;
        const heightChanged = h !== this._lastWindowH;
        this._lastWindowW = w;
        this._lastWindowH = h;
        return !widthChanged && heightChanged ? 'keyboard' : 'layout';
    }

    // handleWindowResize is the single choke point for window geometry.
    // Extracted as a method (not an inline closure) so the NEVER-keyboard
    // contract is unit-testable in test-js/keyboardFit.test.js.
    handleWindowResize() {
        const kind = this.classifyGeometryChange(
            window.innerWidth,
            window.innerHeight,
        );
        if (kind === 'keyboard' && isCoarseViewport()) return;
        // The picker row is built per layout (own row on desktop, one
        // swipe strip on compact). Crossing the breakpoint rebuilds it.
        const compact = isCompactViewport();
        if (compact !== this._presetsCompact) {
            this._presetsCompact = compact;
            const tab = this.getActiveTab();
            if (tab && !tab.directMode) this.renderPresets(tab.coder);
        }
        // The action row can rewrap without crossing the breakpoint.
        this._syncOpenDropups();
        this.startResize();
        if (this._windowResizeTimeout) clearTimeout(this._windowResizeTimeout);
        this._windowResizeTimeout = setTimeout(() => {
            this.fitActiveTerminal();
            this.endResize();
        }, 100);
    }

    fitActiveTerminal({ forceResize = false } = {}) {
        const activeTab = this.getActiveTab();
        if (!activeTab || activeTab.isDead) return;
        const visible = this._terminalPanelVisible(activeTab);
        if (activeTab._bootstrapGate || activeTab.writePending || !visible) {
            activeTab._pendingPanelFit = true;
            activeTab._pendingForceResize = Boolean(
                activeTab._pendingForceResize || forceResize || !visible,
            );
            return;
        }

        this._restartRedrawTrace(activeTab);

        try {
            if (forceResize)
                internals(activeTab.term)._core?._charSizeService?.measure?.();
            // One DOM measurement per fit: the proposal feeds both font
            // resolution and the same-geometry skip check below.
            const proposed = activeTab.fitAddon?.proposeDimensions?.();
            const size = this.resolveTerminalFontSize(
                activeTab,
                this.app?.terminalFontSize,
                proposed,
            );
            if (activeTab.term.options.fontSize !== size) {
                activeTab.term.options.fontSize = size;
            } else if (!this.isResizing) {
                // Same-geometry fits change nothing on screen (the addon
                // itself early-returns before resize), but falling through
                // would still run scroll capture, _spamScroll timers, and
                // a backend SIGWINCH round-trip. Tab switches and settle
                // events with unchanged geometry skip all of it.
                // Gated on !isResizing: mid-resize fits own the cached
                // isAtBottom/lastScrollY lifecycle (written when undefined,
                // cleared after a non-resize fit). Skipping mid-resize
                // would strand stale coordinates for a later genuine fit
                // to restore as a viewport jump.
                if (
                    proposed &&
                    proposed.cols === activeTab.term.cols &&
                    proposed.rows === activeTab.term.rows
                ) {
                    // Gate tooling continuity: skipped fits cost ~one
                    // layout read, so they emit their own mark instead of
                    // silently absenting the `fit` measure.
                    termPerfMark('fit-skipped');
                    // The fall-through path clears these below; skipping
                    // must clear them too, or coordinates cached during an
                    // earlier resize survive into a later genuine fit and
                    // restore a stale viewport position (visible jump).
                    activeTab.isAtBottom = undefined;
                    activeTab.lastScrollY = undefined;
                    // Equal-size resizes trigger SIGWINCH. Force only the
                    // local paint; failed sends leave the old grid retryable.
                    const needsBackend = !this._backendHasGrid(activeTab);
                    if (forceResize || needsBackend) {
                        this._refreshTerminalScreen?.(activeTab);
                        if (
                            needsBackend &&
                            this.sendResizeToBackend(activeTab)
                        ) {
                            this._markBackendGrid(activeTab);
                        }
                    }
                    this._restoreReaderAnchor(activeTab);
                    return;
                }
            }

            // Every fit reflows the live buffer; timing it
            // is how the tablet gate distinguishes "fit is slow" from
            // "network delivery is slow".
            const _fitT0 = performance.now();

            // Capture scroll state PRE-FIT
            const buffer = activeTab.term.buffer.active;
            // A reader's position is a row of content, not a buffer index: the
            // fit reflows the buffer, so a pre-fit index points at a different
            // row afterwards. The marker moves with the row, so it owns the
            // restore and the numeric capture below is skipped.
            const readerAnchor = internals(activeTab.term)._phiReaderAnchor;
            let isAtBottom: any;
            let scrollY: any;

            // If we are resizing continuously, cache these stable coordinates on the tab
            if (readerAnchor) {
                isAtBottom = false;
                scrollY = null;
            } else if (this.isResizing) {
                isAtBottom =
                    activeTab.isAtBottom === undefined
                        ? buffer.viewportY >= buffer.baseY
                        : activeTab.isAtBottom;
                scrollY =
                    activeTab.lastScrollY === undefined
                        ? buffer.viewportY
                        : activeTab.lastScrollY;
                activeTab.isAtBottom = isAtBottom;
                activeTab.lastScrollY = scrollY;
            } else if (
                activeTab.spamInterval &&
                activeTab.isSpammingBottom !== undefined
            ) {
                // If a spam scroll is already trying to force the scroll position, respect its intended target
                // instead of capturing a mid-flight coordinate.
                isAtBottom = activeTab.isSpammingBottom;
                scrollY = activeTab.spamScrollY;
            } else {
                isAtBottom = buffer.viewportY >= buffer.baseY;
                scrollY = buffer.viewportY;
            }

            this._resizeWithReaderAnchor(activeTab, () =>
                activeTab.fitAddon?.fit(),
            );
            const fitMs = termPerfMeasureSince('fit', _fitT0);
            termPerfLogSlowFit(
                fitMs,
                activeTab.term.cols,
                activeTab.term.rows,
                buffer.length,
            );

            // Restore scroll state POST-FIT using the unified helper to synchronise viewport
            this._spamScroll(activeTab, isAtBottom, scrollY);

            // Clear temporary saved scroll state only if NOT in the middle of a continuous resize
            if (!this.isResizing) {
                activeTab.isAtBottom = undefined;
                activeTab.lastScrollY = undefined;
            }

            this._refreshTerminalScreen?.(activeTab);
            // A forced fit alone must not request a PTY redraw. Compare with
            // the last known backend grid, not the already-resized local grid.
            if (
                !this._backendHasGrid(activeTab) &&
                this.sendResizeToBackend(activeTab)
            ) {
                this._markBackendGrid(activeTab);
            }
        } catch (e) {
            console.error('[term] Fit error:', e);
        }
    }

    // WebGL renderer lifecycle.
    //
    // Each xterm WebglAddon owns a full-window GL framebuffer (about 11 MB of
    // pixels at 1x, four times that on a retina display) plus the GPU-side
    // IOSurface copies Chromium makes for compositing, and Chromium keeps
    // every live context until it is disposed. Attaching only for the visible
    // tab keeps one context instead of one per open tab; hidden tabs render
    // through the DOM renderer and keep their buffer and scrollback.
    //
    // The try/catch only covers a renderer that fails to construct. A context
    // lost at runtime is the other failure, and the damaging one: the addon
    // keeps drawing into a dead GL context, so the terminal renders garbage
    // and never recovers. Mobile GPUs drop contexts under memory pressure and
    // on backgrounding, and heavy scrollback churn can provoke it on the
    // desktop too. Disposing hands rendering back to the DOM renderer --
    // slower, but correct.
    _attachTermWebgl(tabInfo: TabInfo | null | undefined) {
        const term = tabInfo?.term;
        if (!term) return;
        const phi = internals(term);
        if (phi._phiWebgl || phi._phiWebglUnsupported) return;
        try {
            const webgl = new window.WebglAddon.WebglAddon();
            if (typeof webgl.onContextLoss === 'function') {
                webgl.onContextLoss(() => {
                    console.warn(
                        '[term] WebGL context lost; falling back to the DOM renderer',
                    );
                    phi._phiWebgl = null;
                    try {
                        webgl.dispose();
                    } catch (e) {
                        console.error('[term] WebGL dispose failed:', e);
                    }
                    requestAnimationFrame(() => {
                        const tab = this.tabs.get(tabInfo.paneId);
                        if (tab)
                            this._queuePanelFit(tab, { forceResize: true });
                    });
                });
            }
            term.loadAddon(webgl);
            phi._phiWebgl = webgl;
            // The IntersectionObserver callback for this reveal runs after this
            // task. Until it does, the render service is still paused and the
            // addon's forced refresh is parked in _needsFullRefresh, so the
            // revealed pane shows its stale DOM rows over a transparent canvas
            // for a frame. Resume and paint now, the way WebglRenderer renders
            // synchronously after a resize. Only the visible tab reaches here.
            // Missing internals degrade to the old deferred paint.
            if (document.hidden) return;
            const render = phi._core?._renderService;
            if (typeof render?.refreshRows !== 'function') return;
            try {
                if (typeof render._handleIntersectionChange === 'function') {
                    render._handleIntersectionChange({ isIntersecting: true });
                } else {
                    render._isPaused = false;
                }
                render._needsFullRefresh = false;
                render.refreshRows(0, term.rows - 1, true);
            } catch (e) {
                // A rendering shortcut must never break a tab switch: the
                // parked refresh still paints when the observer resumes.
                console.warn('[term] sync GL paint skipped:', e);
            }
        } catch (_e) {
            // One attempt per terminal: a browser without a usable GL context
            // must not log on every tab switch.
            phi._phiWebglUnsupported = true;
            console.warn('[term] Falling back to standard canvas renderer');
        }
    }

    // Releases the GL context of a tab that is no longer visible. xterm falls
    // back to the DOM renderer, so only the framebuffer goes away.
    _detachTermWebgl(tabInfo: TabInfo | null | undefined) {
        const term = tabInfo?.term;
        if (!term) return;
        const phi = internals(term);
        const webgl = phi._phiWebgl;
        if (!webgl) return;
        phi._phiWebgl = null;
        try {
            webgl.dispose?.();
        } catch (e) {
            console.error('[term] WebGL dispose failed:', e);
        }
    }

    activateTabViewport(
        tabInfo: TabInfo,
        { scrollToBottom = true, autoReconnect = true, force = false } = {},
    ) {
        if (
            !tabInfo ||
            this.tabs.get(tabInfo.paneId) !== tabInfo ||
            tabInfo.finalizing ||
            tabInfo.softClosing
        )
            return;

        // Attach before the fit so the GL canvas is sized once, not twice.
        this._attachTermWebgl(tabInfo);

        // Fit after layout, not after a guessed 50ms settling interval.
        // Coalescing retains the force bit through bootstrap/history gates.
        this._queuePanelFit(tabInfo, {
            forceResize: true,
            trace: 'tab-switch',
        });

        // A tab shown again with no new output would otherwise never restore
        // the reader's row; the fit above may also skip unchanged geometry.
        if (internals(tabInfo.term)._phiReaderAnchor) {
            requestAnimationFrame(() => this._restoreReaderAnchor(tabInfo));
        }

        if (scrollToBottom && tabInfo.term && !tabInfo.isDead) {
            this._spamScrollToBottom(tabInfo);
        }

        // Mobile external-keyboard focus: when a tab becomes active on a
        // phone with an external keyboard attached, the user's typing
        // intent is unambiguous — they want to type into the staged
        // input bar. Without this, focus stays on the previous tab's
        // xterm and the user has to tap the input bar before their hw
        // keyboard routes anywhere. Desktop keeps the original path
        // (focus on xterm) so terminal-internal tools still capture
        // keys normally. Direct mode still wins — if the tab is in
        // direct mode, the xterm is where the user is typing.
        if (
            prefersInputBarFocus() &&
            !tabInfo.directMode &&
            !tabInfo.isDead &&
            this.inputTextArea &&
            !this.inputBarContainer?.classList.contains('hidden') &&
            !document.querySelector(
                '.modal-overlay:not(.hidden), .md-modal-overlay:not(.hidden)',
            )
        ) {
            const ws = tabInfo.ws;
            const focused = document.activeElement;
            setTimeout(() => {
                if (
                    this._canReconnectTab(tabInfo) &&
                    tabInfo.ws === ws &&
                    !tabInfo.isDead &&
                    tabInfo === this.getActiveTab() &&
                    document.visibilityState === 'visible' &&
                    document.activeElement === focused &&
                    !document.querySelector(
                        '.modal-overlay:not(.hidden), .md-modal-overlay:not(.hidden)',
                    )
                ) {
                    this.inputTextArea.focus({ preventScroll: true });
                }
            }, 80);
        }

        // force=true bypasses the passive auto_reconnect gate for explicit user actions.
        if (
            autoReconnect &&
            tabInfo.isDead &&
            this._canReconnectTab(tabInfo) &&
            !tabInfo.reconnectInFlight
        ) {
            if (force) this.reconnectTab(tabInfo, { auto: false });
            else this.maybeAutoReconnect(tabInfo);
        }
    }

    // Compare against the last queued send or committed server geometry.
    _backendHasGrid(tab: TabInfo): boolean {
        const sized = tab._sizedGrid;
        return (
            !!sized &&
            sized.ws === tab.ws &&
            sized.cols === tab.term.cols &&
            sized.rows === tab.term.rows
        );
    }

    // Record only queued sends or validated geometry, never a failed send.
    _markBackendGrid(tab: TabInfo) {
        tab._sizedGrid = {
            ws: tab.ws,
            cols: tab.term.cols,
            rows: tab.term.rows,
        };
    }

    // Reports whether the resize went out so first-fit sync can retry
    // an unsent sizing later. Fakes returning undefined count as sent
    // (the historical assumption); only an explicit false means dropped.
    sendResizeToBackend(tab: TabInfo) {
        if (!tab || tab.isDead || this._terminalPanelVisible?.(tab) === false)
            return false;
        if (tab.writePending) {
            tab._pendingPanelFit = true;
            tab._pendingForceResize = true;
            return false;
        }
        const term = tab.term;
        if (term?.cols && term.rows && tab.ws) {
            return tab.ws.sendResize?.(term.cols, term.rows) !== false;
        }
        return false;
    }

    // Sit flush on the presets bar: it is one or two rows tall and its
    // height changes with the layout and the live picker labels.
    _syncDropupOffset(dropup: HTMLElement) {
        // Dropups clear the presets row. A trigger that rides with the input
        // controls sits one row higher, so its menu clears the whole bar.
        const lift =
            dropup.dataset.lift === 'input-row' && isCompactViewport()
                ? document.querySelector<HTMLElement>('#input-bar-container')
                      ?.offsetHeight || 0
                : 0;
        dropup.style.bottom = `${(this.presetsContainer?.offsetHeight || 40) + lift}px`;
    }

    _toggleDropup(
        dropupId: string,
        triggerBtn: HTMLElement | null,
        renderFn: () => void,
    ) {
        const dropup = document.getElementById(dropupId);
        if (!dropup) return;
        const wasHidden = dropup.classList.contains('hidden');
        document.querySelectorAll('.model-presets-dropup').forEach((d) => {
            d.classList.add('hidden');
        });
        if (wasHidden) {
            if (!triggerBtn) return;
            if (triggerBtn.closest('.input-actions'))
                dropup.dataset.lift = 'input-row';
            else delete dropup.dataset.lift;
            const btnRect = triggerBtn.getBoundingClientRect();
            const container = document.querySelector('.terminal-content');
            const containerRect = container?.getBoundingClientRect?.() || {
                left: 0,
                width: window.innerWidth,
            };
            let left = btnRect.left - containerRect.left;
            const dropupWidth = isCompactViewport()
                ? Math.min(
                      dropupId === 'pi-rpc-model-dropup'
                          ? 480
                          : dropupId === 'attachment-source-dropup'
                            ? 320
                            : 280,
                      containerRect.width - 24,
                      window.innerWidth - 24,
                  )
                : dropupId === 'pi-rpc-model-dropup'
                  ? 420
                  : dropupId === 'pi-rpc-thinking-dropup'
                    ? 280
                    : dropupId === 'keys-presets-dropup'
                      ? 300
                      : 320;
            left = Math.max(
                12,
                Math.min(left, containerRect.width - dropupWidth - 12),
            );
            dropup.style.left = `${left}px`;
            this._syncDropupOffset(dropup);
            dropup.classList.remove('hidden');
            renderFn();
        }
    }

    // Every bridge frame and coder switch rebuilds the preset row from
    // scratch, which used to drop keyboard focus to <body>: the focused button
    // was removed, so the next Enter went nowhere. Capture the focused
    // control before the rebuild and hand focus back to its replacement.
    _presetFocusKey() {
        const active = document.activeElement;
        if (!active || !active.classList?.contains('preset-btn')) return null;
        const signature = presetFocusSignature(active);
        const peers = [...document.querySelectorAll('.preset-btn')].filter(
            (el) => presetFocusSignature(el) === signature,
        );
        const index = peers.indexOf(active);
        return index < 0 ? null : { signature, index };
    }

    _restorePresetFocus(key: { signature: string; index: number } | null) {
        if (!key) return;
        // Only recover focus the rebuild actually lost. Focus that moved on to
        // a live element belongs to the user.
        if (document.activeElement && document.activeElement !== document.body)
            return;
        const match = [...document.querySelectorAll('.preset-btn')].filter(
            (el) => presetFocusSignature(el) === key.signature,
        )[key.index];
        (match as HTMLElement | undefined)?.focus({ preventScroll: true });
    }

    renderPresets(
        coderId: string,
        {
            refreshQuickCommands = true,
        }: { refreshQuickCommands?: boolean } = {},
    ) {
        const activeTab = this.getActiveTab();
        if (activeTab?.coder === 'pi') {
            this._bindThinkingPresetStore(this.app?.scope);
            this._bindAttachmentStore(this.app?.scope);
        }
        if (activeTab?.coder === 'pi-rpc') {
            // Pi RPC renders its own row: parked chips must go, or their
            // callbacks keep firing at the newly active pane.
            this._placeCompactQuickChips([]);
            this._renderPiRpcPresets();
            return;
        }
        if (!this.presetsContainer) return;
        if (activeTab?.coder === 'pi') {
            if (!this._piBridgeModelsEligible(activeTab)) {
                ++this._piRpcMenuRequest;
                this._piRpcModels = null;
                this._piBridgeModelsTruncated = false;
                this._piBridgeModelsUnavailable = false;
                this._dropPiRpcModelInflight(activeTab.paneId);
                const modelDropup = document.getElementById(
                    'pi-rpc-model-dropup',
                );
                modelDropup?.classList.add('hidden');
                modelDropup?.replaceChildren();
            }
            // The retained skill list belongs to the runtime that
            // produced it. A lost peer, a swapped socket, or a moved
            // generation drops the list and closes the picker. A
            // started invocation keeps its ownership instead: the
            // dispatch may still have landed, so its bounded reply
            // settles the outcome.
            const skillsContext = this._piBridgeSkillsContext;
            if (
                !this._piBridgeSkillsEligible(activeTab) ||
                (skillsContext?.paneId === activeTab.paneId &&
                    this._piBridgeSkillsContextStale(skillsContext))
            )
                this._invalidatePiBridgeSkillsList();
            if (!this._piBridgeThinkingEligible(activeTab))
                this._invalidatePiBridgeThinking(activeTab);
        }
        const presetFocus = this._presetFocusKey();
        this.presetsContainer.innerHTML = '';
        // A previous compact render may have parked chips with the input
        // controls; drop them so this render owns the placement.
        this._placeCompactQuickChips([]);

        const coderPresetInfo = this._getCoderPresetInfo(coderId, activeTab);
        const presets: CoderPreset[] = coderPresetInfo?.presets || [];
        const visiblePresets = presets.filter(
            (p: CoderPreset) => !MOVED_PRESET_VALUES.has(p.value),
        );
        const hasCoderPresets = visiblePresets.length > 0;

        // Reuse the original button so rerenders keep its picker handlers.
        const attachmentButton = coderId === 'pi' ? this.attachInputBtn : null;
        if (attachmentButton) {
            attachmentButton.classList.remove('input-quick-chip');
            this.presetsContainer.appendChild(attachmentButton);
        }

        // Collapsed input keeps only Interrupt and Expand visible.
        if (activeTab?.directMode) {
            this.presetsContainer.classList.add('hidden');
            return;
        }

        this.presetsContainer.classList.remove('hidden');

        const isMobile = isCompactViewport();
        // Compact keeps attachment, slash and control-key actions with the
        // composer, outside the scrolling picker row.
        const compactChips = attachmentButton ? [attachmentButton] : [];

        // 1. Render Static Coder Presets / Slash Menu
        if (hasCoderPresets) {
            if (isMobile) {
                // Separate slash commands from utility shortcuts
                const slashPresets = visiblePresets.filter((p: CoderPreset) =>
                    p.value.startsWith('/'),
                );
                const utilityPresets = visiblePresets.filter(
                    (p: CoderPreset) => !p.value.startsWith('/'),
                );

                // Render single Slash trigger button if slash commands exist
                if (slashPresets.length > 0) {
                    const slashBtn = document.createElement('button');
                    slashBtn.className = 'preset-btn slash-trigger-btn';
                    slashBtn.innerText = '/ ▾';
                    slashBtn.title = 'Open slash commands';
                    slashBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this._toggleDropup(
                            'slash-presets-dropup',
                            slashBtn,
                            () => this.renderSlashDropup(slashPresets),
                        );
                    });
                    compactChips.push(slashBtn);
                }

                // Render the remaining utility presets (ctrl+o, ...). ctrl+c
                // is skipped: the ✕ cancel button already interrupts with the
                // right key for the coder, so it stays the single one.
                utilityPresets
                    .filter((p: CoderPreset) => p.value !== '\u0003')
                    .forEach((p: CoderPreset) => {
                        const btn = this._buildPresetButton(p);
                        btn.addEventListener('click', () => {
                            this.sendRawInput(p.value, {
                                focusInputOnMobile: false,
                                submit: true,
                            });
                        });
                        compactChips.push(btn);
                    });
            } else {
                // Desktop: Render everything horizontally as before
                visiblePresets.forEach((p: CoderPreset) => {
                    const btn = this._buildPresetButton(p);
                    if (p.value === '/compact\r' && activeTab?.coder === 'pi') {
                        const compactState =
                            this._piBridgeCompactControlState(activeTab);
                        btn.disabled = compactState.disabled;
                        btn.classList.add('pi-compact-btn');
                        if (compactState.title) btn.title = compactState.title;
                        if (compactState.label)
                            btn.innerText = compactState.label;
                        btn.classList.toggle(
                            'pi-compact-queued',
                            compactState.queued === true,
                        );
                    }
                    btn.addEventListener('click', () => {
                        this._sendCoderPreset(p.value);
                    });
                    this.presetsContainer.appendChild(btn);
                });
            }
        }

        // 2. Render Divider if static presets exist
        if (hasCoderPresets && !isMobile) {
            const divider = document.createElement('div');
            divider.className = 'presets-divider';
            this.presetsContainer.appendChild(divider);
        }

        // 3. Render QuickCmds trigger button
        const quickCmdsTriggerBtn = document.createElement('button');
        quickCmdsTriggerBtn.className = 'preset-btn model-trigger-btn';
        quickCmdsTriggerBtn.innerText = 'Cmds ▾';
        quickCmdsTriggerBtn.title = 'Open quick commands';
        quickCmdsTriggerBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._toggleDropup(
                'quick-commands-dropup',
                quickCmdsTriggerBtn,
                () => this.renderQuickCmdsDropup(),
            );
        });

        // Built-in shells and restored unknown tabs keep the original
        // Models control. New custom backends without a recipe remain
        // disabled rather than guessing a command they might not support.
        const modelsTriggerBtn = document.createElement('button');
        modelsTriggerBtn.className = 'preset-btn model-trigger-btn';
        modelsTriggerBtn.innerText = '🤖 Models ▾';
        modelsTriggerBtn.title = 'Select the model for this session';

        const modelCoder = activeTab?.coder;
        const isCustomModelCoder =
            modelCoder &&
            getCoder(modelCoder) &&
            !['opencode', 'claude', 'pi', 'agy', 'bash', 'pwsh'].includes(
                modelCoder,
            );
        if (
            activeTab &&
            modelCoder === 'pi' &&
            this._piBridgeModelsEligible(activeTab)
        ) {
            // Bridge-live Pi tabs share the Pi RPC model picker.
            // Anything else falls through to the legacy static list.
            const fast = this._piBridgeFastModeState(activeTab);
            modelsTriggerBtn.classList.add('pi-rpc-model-trigger');
            if (fast.active) modelsTriggerBtn.classList.add('is-fast-active');
            // The compact strip is width-bound: short label there.
            if (isCompactViewport()) {
                modelsTriggerBtn.innerText = '🤖 Models ▾';
            } else if (fast.active) {
                const fastBadge = document.createElement('span');
                fastBadge.className = 'pi-fast-badge';
                fastBadge.textContent = 'fast';
                modelsTriggerBtn.replaceChildren(
                    document.createTextNode(
                        `Model: ${activeTab.piBridge?.model || '—'} `,
                    ),
                    fastBadge,
                    document.createTextNode(' ▾'),
                );
            } else {
                modelsTriggerBtn.innerText = `Model: ${activeTab.piBridge?.model || '—'} ▾`;
            }
            modelsTriggerBtn.title = fast.active
                ? 'Change the model for this session (Fast mode active)'
                : 'Change the model for this session';
            modelsTriggerBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._toggleDropup(
                    'pi-rpc-model-dropup',
                    modelsTriggerBtn,
                    () => this._renderPiRpcModelsDropup(),
                );
            });
        } else if (modelCoder === 'codex') {
            // /model has no inline model argument. Let Codex's live,
            // account-specific picker choose the model and reasoning effort.
            modelsTriggerBtn.innerText = '🤖 Models';
            modelsTriggerBtn.title =
                'Choose model and reasoning effort in Codex';
            modelsTriggerBtn.addEventListener('click', () => {
                if (activeTab) this.sendSlashCommand(activeTab, '/model');
            });
        } else if (isCustomModelCoder && !hasModelSwitch(modelCoder)) {
            modelsTriggerBtn.disabled = true;
            modelsTriggerBtn.classList.add('disabled');
            modelsTriggerBtn.title =
                'Model selection not supported for this coder';
        } else {
            modelsTriggerBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._toggleDropup(
                    'model-presets-dropup',
                    modelsTriggerBtn,
                    () => this.renderModelDropup(),
                );
            });
        }

        // Skills picker: only on bridge-live Pi tabs that negotiated
        // the skills capability. Without it the composer keeps exactly
        // the controls it had, so a missing bridge adds no dead button.
        let skillsTriggerBtn: HTMLButtonElement | null = null;
        if (
            activeTab &&
            modelCoder === 'pi' &&
            this._piBridgeSkillsEligible(activeTab)
        ) {
            skillsTriggerBtn = document.createElement('button');
            skillsTriggerBtn.type = 'button';
            skillsTriggerBtn.className =
                'preset-btn model-trigger-btn pi-rpc-skills-trigger';
            skillsTriggerBtn.textContent = 'Skills ▾';
            skillsTriggerBtn.disabled =
                activeTab.isDead === true ||
                !activeTab.ws ||
                activeTab.ws.readyState === 3;
            skillsTriggerBtn.title = 'Send a Pi skill to the session';
            const skillsBtn = skillsTriggerBtn;
            skillsBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (
                    skillsBtn.disabled ||
                    this.getActiveTab() !== activeTab ||
                    this.tabs?.get(activeTab.paneId) !== activeTab
                )
                    return;
                if (!this._piBridgeSkillsEligible(activeTab)) {
                    this._closePiRpcDropups(true);
                    return;
                }
                this._toggleDropup('pi-rpc-skills-dropup', skillsBtn, () =>
                    this._renderPiRpcSkillsDropup(),
                );
            });
        }

        let thinkingTriggerBtn: HTMLButtonElement | null = null;
        if (activeTab && modelCoder === 'pi') {
            thinkingTriggerBtn = document.createElement('button');
            thinkingTriggerBtn.type = 'button';
            thinkingTriggerBtn.className =
                'preset-btn model-trigger-btn pi-rpc-thinking-trigger';
            thinkingTriggerBtn.textContent = 'Thinking ▾';
            // The compact strip is width-bound: short label there.
            const thinkingLive = this._piBridgeThinkingEligible(activeTab);
            const thinkingLevel = activeTab.piBridge?.thinking_level || '—';
            if (thinkingLive && !isCompactViewport())
                thinkingTriggerBtn.textContent = `Thinking: ${thinkingLevel} ▾`;
            thinkingTriggerBtn.title = thinkingLive
                ? `Thinking · ${thinkingLevel}`
                : 'Thinking · saved options';
            const thinkingBtn = thinkingTriggerBtn;
            thinkingBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (
                    this.getActiveTab() !== activeTab ||
                    this.tabs?.get(activeTab.paneId) !== activeTab
                )
                    return;
                this.thinkingPresetStore?.start();
                this._toggleDropup('pi-rpc-thinking-dropup', thinkingBtn, () =>
                    this._renderPiRpcThinkingDropup(),
                );
            });
        }

        // 4b. Render Keys trigger button (keyboard icon only)
        const keysTriggerBtn = document.createElement('button');
        keysTriggerBtn.className =
            'preset-btn model-trigger-btn keys-trigger-btn';
        keysTriggerBtn.title = 'Virtual Keyboard & Shortcuts';
        keysTriggerBtn.setAttribute(
            'aria-label',
            'Virtual Keyboard and Shortcuts',
        );
        keysTriggerBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px; display: inline-block; vertical-align: middle;"><rect x="2" y="4" width="20" height="16" rx="2" ry="2"></rect><line x1="6" y1="8" x2="6" y2="8"></line><line x1="10" y1="8" x2="10" y2="8"></line><line x1="14" y1="8" x2="14" y2="8"></line><line x1="18" y1="8" x2="18" y2="8"></line><line x1="6" y1="12" x2="6" y2="12"></line><line x1="10" y1="12" x2="10" y2="12"></line><line x1="14" y1="12" x2="14" y2="12"></line><line x1="18" y1="12" x2="18" y2="12"></line><line x1="7" y1="16" x2="17" y2="16"></line></svg>`;
        keysTriggerBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._toggleDropup('keys-presets-dropup', keysTriggerBtn, () =>
                this.renderKeysDropup(),
            );
        });

        // One explicit order for the row: the pickers, then the command
        // catalog, then the virtual keyboard.
        for (const button of [
            modelsTriggerBtn,
            thinkingTriggerBtn,
            skillsTriggerBtn,
            quickCmdsTriggerBtn,
            keysTriggerBtn,
        ]) {
            if (button) this.presetsContainer.appendChild(button);
        }

        // Picker buttons keep their append order; the row scrolls sideways.

        // Auto-refresh dropup content if currently open
        const dropup = document.getElementById('model-presets-dropup');
        if (dropup && !dropup.classList.contains('hidden')) {
            this.renderModelDropup();
        }
        if (coderId === 'pi' && this._piBridgeModelsEligible(activeTab)) {
            const mDropup = document.getElementById('pi-rpc-model-dropup');
            if (mDropup && !mDropup.classList.contains('hidden')) {
                this._renderPiRpcModelsDropup(true);
            }
        }
        if (coderId === 'pi') {
            const tDropup = document.getElementById('pi-rpc-thinking-dropup');
            if (tDropup && !tDropup.classList.contains('hidden')) {
                if (activeTab && this._piBridgeThinkingEligible(activeTab))
                    this._renderPiRpcThinkingDropup();
                else if (activeTab)
                    this._renderPiPtyThinkingFallback(tDropup, activeTab);
            }
        }
        const qcDropup = document.getElementById('quick-commands-dropup');
        if (
            refreshQuickCommands &&
            qcDropup &&
            !qcDropup.classList.contains('hidden')
        ) {
            this.renderQuickCmdsDropup();
        }
        const keysDropup = document.getElementById('keys-presets-dropup');
        if (keysDropup && !keysDropup.classList.contains('hidden')) {
            this.renderKeysDropup();
        }
        const slashDropup = document.getElementById('slash-presets-dropup');
        if (slashDropup && !slashDropup.classList.contains('hidden')) {
            this.renderSlashDropup(
                visiblePresets.filter((p: CoderPreset) =>
                    p.value.startsWith('/'),
                ),
            );
        }

        // 5. Render mobile virtual navigation keys (arrows) to compensate for touch keyboard limits
        if (isMobile) {
            const divider = document.createElement('div');
            divider.className = 'presets-divider';
            this.presetsContainer.appendChild(divider);

            const mobileNavs = [
                { name: '▲', value: '\u001b[A' },
                { name: '▼', value: '\u001b[B' },
                { name: '◀', value: '\u001b[D' },
                { name: '▶', value: '\u001b[C' },
            ];

            mobileNavs.forEach((nav) => {
                const btn = document.createElement('button');
                btn.className = 'preset-btn mobile-nav-btn';
                btn.innerText = nav.name;
                btn.title = `Send the ${nav.name} arrow key`;
                btn.addEventListener('click', () => {
                    this.sendRawInput(nav.value);
                });
                this.presetsContainer.appendChild(btn);
            });
        }

        if (isMobile)
            this._compactPickerRow({
                models: modelsTriggerBtn,
                thinking: thinkingTriggerBtn,
                cmds: quickCmdsTriggerBtn,
                skills: skillsTriggerBtn,
                keys: keysTriggerBtn,
                pi:
                    activeTab && modelCoder === 'pi'
                        ? {
                              model: this._piBridgeModelsEligible(activeTab)
                                  ? activeTab.piBridge?.model || ''
                                  : '',
                              thinkingLevel: this._piBridgeThinkingEligible(
                                  activeTab,
                              )
                                  ? activeTab.piBridge?.thinking_level || ''
                                  : '',
                              fastActive:
                                  this._piBridgeFastModeState(activeTab).active,
                          }
                        : undefined,
            });
        if (isMobile) this._placeCompactQuickChips(compactChips);
        // Measured last: the chips above change the composer height, and an
        // open menu must clear the row it was opened over.
        this._syncOpenDropups();
        this._restorePresetFocus(presetFocus);
    }

    _syncOpenDropups() {
        document
            .querySelectorAll<HTMLElement>('.model-presets-dropup:not(.hidden)')
            .forEach((d) => {
                this._syncDropupOffset(d);
            });
    }

    // Compact Pi only: one 16 px slot carries the provider mark from the
    // inlined vendored bytes, or a robot when the provider is unknown. The
    // mask is set synchronously, so a known provider never shows the robot.
    _applyCompactModelMark(
        button: HTMLButtonElement,
        model: string | null | undefined,
        fastActive = false,
    ): void {
        button.classList.add('compact-icon-btn');
        button.classList.toggle('is-fast-active', fastActive);
        const slot = document.createElement('span');
        slot.className = 'compact-mark-slot';
        slot.setAttribute('aria-hidden', 'true');
        const title = button.title;
        const value = typeof model === 'string' ? model.trim() : '';
        const fastLabel = fastActive ? ' fast' : '';
        button.setAttribute(
            'aria-label',
            value
                ? `Model: ${value}${fastLabel}. ${title}`
                : fastActive
                  ? `Model fast. ${title}`
                  : title || 'Model',
        );
        const mark = providerMarkFor(value);
        const url = mark ? providerMarkUrlFor(mark.id) : null;
        if (mark && url) {
            slot.classList.add('model-provider-mark');
            slot.style.setProperty('--model-mark', `url("${url}")`);
            button.dataset.modelMark = mark.id;
        } else {
            const fallback = document.createElement('span');
            fallback.className = 'compact-model-fallback';
            fallback.textContent = '🤖';
            slot.appendChild(fallback);
            button.dataset.modelMark = 'fallback';
        }
        if (fastActive) {
            const badge = document.createElement('span');
            badge.className = 'pi-fast-badge pi-fast-badge--compact';
            badge.setAttribute('aria-hidden', 'true');
            badge.textContent = 'fast';
            button.replaceChildren(slot, badge);
        } else {
            button.replaceChildren(slot);
        }
    }

    // Compact Pi only: the brain grows inside the same 16 px slot, and `max`
    // swaps the glyph without resizing the pill.
    _applyCompactThinkingMark(
        button: HTMLButtonElement,
        level: string | null | undefined,
    ): void {
        button.classList.add('compact-icon-btn');
        const value = typeof level === 'string' ? level.trim() : '';
        const mark = thinkingGlyphFor(value);
        const slot = document.createElement('span');
        slot.className = 'compact-mark-slot';
        slot.setAttribute('aria-hidden', 'true');
        const glyph = document.createElement('span');
        glyph.className = `thinking-glyph thinking-glyph--${mark.tier}`;
        glyph.textContent = mark.glyph;
        glyph.dataset.thinkingTier = mark.tier;
        glyph.style.fontSize = `${mark.size}px`;
        slot.appendChild(glyph);
        const title = button.title;
        button.setAttribute(
            'aria-label',
            value ? `Thinking: ${value}. ${title}` : title || 'Thinking',
        );
        button.replaceChildren(slot);
    }

    // Compact only: the strip is width-bound, so the pickers trade words for
    // icons and sit in the order the phone asks for. Desktop renders keep
    // their labels and their append order.
    _compactPickerRow({
        models,
        thinking,
        cmds,
        skills,
        keys,
        pi,
    }: {
        models: HTMLButtonElement;
        thinking: HTMLButtonElement | null;
        cmds?: HTMLElement | null;
        skills?: HTMLElement | null;
        keys?: HTMLElement | null;
        pi?: { model: string; thinkingLevel: string; fastActive?: boolean };
    }) {
        if (pi) {
            // Pi knows its active provider, so both controls keep their state
            // in the icon. Each capability is honored on its own.
            this._applyCompactModelMark(models, pi.model, pi.fastActive);
            if (thinking)
                this._applyCompactThinkingMark(thinking, pi.thinkingLevel);
        } else {
            models.innerText = '🤖';
            // The emoji replaces the words, so the name has to move to the
            // accessibility tree (title alone does not name a button).
            models.setAttribute('aria-label', models.title || 'Model');
            if (thinking) {
                thinking.textContent = '🧠';
                thinking.setAttribute(
                    'aria-label',
                    thinking.title || 'Thinking',
                );
            }
        }
        if (skills) {
            skills.textContent = '📚';
            skills.setAttribute('aria-label', 'Skills');
        }
        // Inserting ahead of the divider leaves the arrow keys at the end.
        const anchor = this.presetsContainer.querySelector('.presets-divider');
        for (const btn of [models, thinking, skills, cmds, keys]) {
            if (btn) this.presetsContainer.insertBefore(btn, anchor);
        }
    }

    // Compact only: park attachment, slash and control-key actions at the
    // start of the input controls, so the bottom row keeps just the pickers.
    // Idempotent: chips from an earlier render are removed before the move.
    _placeCompactQuickChips(chips: HTMLElement[] = []) {
        // Fall back to the presets row when the composer is not on the page,
        // so a chip is never built and thrown away.
        const actions =
            document.querySelector('#input-bar-container .input-actions') ||
            this.presetsContainer;
        if (!actions) return;
        for (const el of actions.querySelectorAll('.input-quick-chip'))
            el.remove();
        for (const chip of chips) {
            chip.classList.add('input-quick-chip');
            const before = actions.querySelector<HTMLElement>(
                ':scope > :not(.input-quick-chip)',
            );
            actions.insertBefore(chip, before);
        }
    }

    // One preset chip. Control-key presets send a bare byte, so their text
    // label is the only clue to what the key does: those render as an icon
    // and keep the key name in the tooltip. Slash commands keep their text.
    _buildPresetButton(preset: CoderPreset) {
        const btn = document.createElement('button');
        btn.className = 'preset-btn';
        const icon = Object.hasOwn(PRESET_ICONS, preset.value)
            ? PRESET_ICONS[preset.value as keyof typeof PRESET_ICONS]
            : null;
        if (icon) {
            btn.classList.add('btn-icon');
            btn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
            btn.setAttribute('aria-label', preset.name);
        } else {
            btn.innerText = preset.name;
        }
        btn.title = `Send ${preset.name} to the terminal`;
        return btn;
    }

    _getCoderPresetInfo(
        coderId: string,
        activeTab: TabInfo | null | undefined = this.getActiveTab(),
    ):
        | {
              presets?: CoderPreset[];
              [key: string]: unknown;
          }
        | undefined {
        const defaultPresetInfo = this.app?.codersPresetRegistry?.[coderId] as
            | { presets?: CoderPreset[]; [key: string]: unknown }
            | undefined;
        const miniPresets = getCoder(coderId)?.opencode_mini_presets;
        return isOpenCodeMini(activeTab) && miniPresets?.length
            ? { ...(defaultPresetInfo ?? {}), presets: miniPresets }
            : defaultPresetInfo;
    }

    _sendCoderPreset(
        value: string,
        { focusInputOnMobile = true }: { focusInputOnMobile?: boolean } = {},
    ) {
        const activeTab = this.getActiveTab();
        if (!activeTab || activeTab.directMode || activeTab.coder === 'pi-rpc')
            return;

        const options = focusInputOnMobile
            ? undefined
            : { focusInputOnMobile: false };
        if (
            ['opencode', 'pi', 'codex'].includes(activeTab.coder) &&
            value.startsWith('/') &&
            value.endsWith('\r')
        ) {
            const command = value.slice(0, -1);
            if (options) this.sendSlashCommand(activeTab, command, options);
            else this.sendSlashCommand(activeTab, command);
        } else if (options) {
            this.sendRawInput(value, options);
        } else {
            this.sendRawInput(value);
        }
    }

    _sendBuiltInPreset(
        value: string,
        options?: { focusInputOnMobile?: boolean },
    ) {
        const activeTab = this.getActiveTab();
        if (!activeTab || activeTab.directMode || activeTab.coder === 'pi-rpc')
            return;
        const preset = this._getCoderPresetInfo(
            activeTab.coder,
            activeTab,
        )?.presets?.find((p: CoderPreset) => p.value === value);
        if (preset && MOVED_PRESET_VALUES.has(preset.value))
            this._sendCoderPreset(preset.value, options);
    }

    renderSlashDropup(slashPresets: CoderPreset[]) {
        const dropup = document.getElementById('slash-presets-dropup');
        if (!dropup) return;
        dropup.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.innerText = 'Slash Commands';
        dropup.appendChild(header);

        if (slashPresets.length === 0) {
            const row = document.createElement('div');
            row.className = 'dropup-row';
            row.style.color = 'var(--text-muted)';
            row.style.padding = '8px 12px';
            row.style.fontSize = '12px';
            row.innerText = 'No commands';
            dropup.appendChild(row);
            return;
        }

        slashPresets.forEach((p: CoderPreset) => {
            const row = document.createElement('div');
            row.className = 'dropup-row';

            const btn = document.createElement('button');
            btn.className = 'dropup-model-btn';
            btn.innerText = p.name;
            if (
                p.value === '/compact\r' &&
                this.getActiveTab()?.coder === 'pi'
            ) {
                const compactState = this._piBridgeCompactControlState(
                    this.getActiveTab() ?? null,
                );
                btn.disabled = compactState.disabled;
                btn.classList.add('pi-compact-btn');
                if (compactState.title) btn.title = compactState.title;
                if (compactState.label) btn.innerText = compactState.label;
                btn.classList.toggle(
                    'pi-compact-queued',
                    compactState.queued === true,
                );
            }
            btn.addEventListener('click', () => {
                this._sendCoderPreset(p.value, {
                    focusInputOnMobile: false,
                });
                dropup.classList.add('hidden');
            });
            row.appendChild(btn);
            dropup.appendChild(row);
        });
    }

    _refreshHostnameTabsDropdown() {
        const dropdown = document.getElementById('hostname-tabs-dropdown');
        if (!dropdown || dropdown.classList.contains('hidden')) return;
        // A live settlement rebuilds the list; keep the keyboard user's
        // place (row + control) and the scroll offset across the rebuild.
        const active = document.activeElement;
        const focusRow = active?.closest?.('.hostname-dropdown-row') || null;
        const focusControl = focusRow?.contains(active)
            ? Array.from(
                  focusRow.querySelectorAll<HTMLButtonElement>('button'),
              ).indexOf(active as HTMLButtonElement)
            : -1;
        const focusPaneId =
            focusRow && dropdown.contains(focusRow)
                ? (focusRow as HTMLElement).dataset.paneId
                : null;
        const scrollTop = dropdown.scrollTop;
        this.renderHostnameTabsDropdown();
        dropdown.scrollTop = scrollTop;
        if (focusPaneId && focusControl >= 0) {
            // Equality match, never an interpolated selector: pane IDs
            // can carry quotes or backslashes (e.g. review-${id}), which
            // would throw here and interrupt completion handling.
            const row = Array.from(
                dropdown.querySelectorAll('.hostname-dropdown-row'),
            ).find(
                (candidate) =>
                    (candidate as HTMLElement).dataset.paneId === focusPaneId,
            );
            row?.querySelectorAll<HTMLElement>('button')[focusControl]?.focus({
                preventScroll: true,
            });
        }
    }

    renderHostnameTabsDropdown() {
        const dropdown = document.getElementById('hostname-tabs-dropdown');
        if (!dropdown) return;
        dropdown.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.style.borderBottom = '1px solid var(--bg-border)';
        header.style.padding = '6px 12px';
        header.style.color = 'var(--accent)';
        header.innerText = 'Active Sessions';
        dropdown.appendChild(header);

        if (this.tabs.size === 0) {
            const emptyItem = document.createElement('div');
            emptyItem.className = 'hostname-dropdown-item';
            emptyItem.style.color = 'var(--text-muted)';
            emptyItem.innerText = 'No active tabs';
            dropdown.appendChild(emptyItem);
            return;
        }

        const tabEntries = Array.from(this.tabs.entries());
        // Unread (needing attention) first; existing tab order secondary.
        // Closing rows get no unread priority during the undo grace period.
        const isListUnread = (tabInfo: TabInfo) =>
            !tabInfo.softClosing && tabInfo.isAttention;
        const orderedEntries = [
            ...tabEntries.filter(([, tabInfo]) => isListUnread(tabInfo)),
            ...tabEntries.filter(([, tabInfo]) => !isListUnread(tabInfo)),
        ];
        for (const [paneId, tabInfo] of orderedEntries) {
            const row = document.createElement('div');
            row.className = 'hostname-dropdown-row';
            row.dataset.paneId = paneId;
            if (paneId === this.activePaneId) {
                row.classList.add('active');
            }
            if (isListUnread(tabInfo)) row.classList.add('has-attention');

            // Click target to switch tab
            const selectBtn = document.createElement('button');
            selectBtn.className = 'hostname-dropdown-select-btn';

            // Coder favicon (icon-only — the coder prefix text was redundant
            // since the favicon already identifies the coder)
            const faviconImg = document.createElement('img');
            faviconImg.className = 'hostname-dropdown-favicon';
            faviconImg.src =
                logoFor(tabInfo.coder) ||
                CODER_FAVICONS[tabInfo.coder] ||
                'vendor/logos/bash.jpg';
            faviconImg.alt = tabInfo.coder;

            // Worktree hieroglyph — same glyph shown on the tab itself.
            // Ties the dropdown row to its worktree group at a glance.
            const glyphSpan = document.createElement('span');
            glyphSpan.className = 'hostname-dropdown-glyph';
            glyphSpan.setAttribute('aria-hidden', 'true');
            glyphSpan.textContent = tabInfo.tabEl?.dataset.worktreeGlyph || '◆';

            const titleSpan = document.createElement('span');
            titleSpan.className = 'hostname-dropdown-title';
            if (tabInfo.marked) {
                titleSpan.classList.add('marked');
            }
            titleSpan.innerText = tabInfo.title || 'Session';

            const metaSpan = document.createElement('span');
            metaSpan.className = 'hostname-dropdown-meta';
            // Show project/worktree path instead of redundant status
            metaSpan.innerText = this.getProjectWorktreeLabel(tabInfo.cwd);
            metaSpan.style.color = 'var(--text-muted)';
            metaSpan.style.fontSize = '10px';

            selectBtn.appendChild(faviconImg);
            selectBtn.appendChild(glyphSpan);
            selectBtn.appendChild(titleSpan);
            selectBtn.appendChild(metaSpan);
            if (isListUnread(tabInfo)) {
                selectBtn.appendChild(
                    this._makeAttentionMarker(
                        'hostname-dropdown-attention',
                        'Needs attention',
                    ),
                );
            }
            selectBtn.addEventListener('click', () => {
                this.switchTab(paneId, { userInitiated: true });
                dropdown.classList.add('hidden');
            });
            row.appendChild(selectBtn);

            // Marker button (toggles glow on session name)
            const markerBtn = document.createElement('button');
            markerBtn.className = 'hostname-dropdown-marker-btn';
            if (tabInfo.marked) {
                markerBtn.classList.add('marked');
            }
            markerBtn.innerHTML = '◆';
            markerBtn.title = 'Mark session (highlights in list)';
            markerBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                tabInfo.marked = !tabInfo.marked;
                this.syncBackendMark(paneId, tabInfo.marked);
                this.renderHostnameTabsDropdown(); // refresh to show updated state
            });
            row.appendChild(markerBtn);

            // Pin button
            const pinBtn = document.createElement('button');
            pinBtn.className = 'hostname-dropdown-pin-btn';
            if (tabInfo.pinned) {
                pinBtn.classList.add('pinned');
            }
            pinBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path></svg>`;
            pinBtn.title = 'Pin session (Keep alive overnight)';
            pinBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePinTab(paneId);
                this.renderHostnameTabsDropdown(); // refresh dropdown layout
            });
            row.appendChild(pinBtn);

            // Close button
            const closeBtn = document.createElement('button');
            closeBtn.className = 'hostname-dropdown-close-btn';
            closeBtn.innerHTML = '×';
            closeBtn.title = 'Close session';
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (confirm(`Close session: ${tabInfo.title || 'Session'}?`)) {
                    this.closeTab(paneId);
                    this.renderHostnameTabsDropdown(); // refresh dropdown layout
                }
            });
            row.appendChild(closeBtn);

            dropdown.appendChild(row);
        }
    }

    getProjectWorktreeLabel(cwd: string) {
        return projectWorktreeLabel(cwd);
    }

    async addModelPreset(backend: string) {
        if (backend === 'agy') return;
        const values = await this.app.openConfigEditor({
            title: 'Add Model Preset',
            subtitle: `Saved under ${backend}. Use the exact model identifier your backend expects.`,
            fields: [
                {
                    id: 'model',
                    label: 'Model identifier',
                    placeholder: 'provider/model-name',
                },
            ],
            submitLabel: 'Add Model',
        });
        if (!values) return;

        try {
            const res = await fetch('/api/config/models', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: values.model, coder: backend }),
            });
            if (!res.ok)
                throw new Error(
                    (await res.text()) || 'Failed to add model preset',
                );
            await this.app.sessionsManager.loadConfig();
            this.renderModelDropup();
            this.app.showToast(`Added model preset "${values.model}"`, {
                type: 'info',
                title: 'Models',
            });
        } catch (err) {
            console.error('Failed to add model preset:', err);
            this.app.showToast(
                err instanceof Error ? err.message : String(err),
                { type: 'error', title: 'Models' },
            );
        }
    }

    async editModelPreset(backend: string, model: string) {
        if (backend === 'agy') return;
        const values = await this.app.openConfigEditor({
            title: 'Edit Model Preset',
            subtitle: `Update the saved model identifier for ${backend}.`,
            fields: [
                {
                    id: 'model',
                    label: 'Model identifier',
                    value: model,
                    placeholder: 'provider/model-name',
                },
            ],
            submitLabel: 'Save Model',
        });
        if (!values || values.model === model) return;

        try {
            const res = await fetch('/api/config/models', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    old_model: model,
                    model: values.model,
                    coder: backend,
                }),
            });
            if (!res.ok)
                throw new Error(
                    (await res.text()) || 'Failed to edit model preset',
                );
            await this.app.sessionsManager.loadConfig();
            this.renderModelDropup();
            this.app.showToast(`Updated model preset "${values.model}"`, {
                type: 'info',
                title: 'Models',
            });
        } catch (err) {
            console.error('Failed to edit model preset:', err);
            this.app.showToast(
                err instanceof Error ? err.message : String(err),
                { type: 'error', title: 'Models' },
            );
        }
    }

    async addQuickCommand() {
        const values = await this.app.openConfigEditor({
            title: 'Add Quick Command',
            subtitle:
                'Quick commands run in the active terminal. Use {} as a placeholder for selected input text.',
            fields: [
                {
                    id: 'name',
                    label: 'Label',
                    placeholder: 'tests',
                    monospace: false,
                },
                {
                    id: 'command',
                    label: 'Command',
                    placeholder: 'npm test',
                    multiline: true,
                },
            ],
            submitLabel: 'Add Command',
        });
        if (!values) return;

        try {
            const res = await fetch('/api/config/quick-commands', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: values.name,
                    command: values.command,
                }),
            });
            if (!res.ok)
                throw new Error(
                    (await res.text()) || 'Failed to add quick command',
                );
            await this.app.sessionsManager.loadConfig();
            this.renderQuickCmdsDropup();
            this.app.showToast(`Added quick command "${values.name}"`, {
                type: 'info',
                title: 'Commands',
            });
        } catch (err) {
            console.error('Failed to add quick command:', err);
            this.app.showToast(
                err instanceof Error ? err.message : String(err),
                {
                    type: 'error',
                    title: 'Commands',
                },
            );
        }
    }

    async editQuickCommand(cmd: QuickCommandEntry) {
        const values = await this.app.openConfigEditor({
            title: 'Edit Quick Command',
            subtitle:
                'Rename the action or change the text sent to the active terminal.',
            fields: [
                {
                    id: 'name',
                    label: 'Label',
                    value: cmd.name,
                    monospace: false,
                },
                {
                    id: 'command',
                    label: 'Command',
                    value: cmd.command,
                    multiline: true,
                },
            ],
            submitLabel: 'Save Command',
        });
        if (
            !values ||
            (values.name === cmd.name && values.command === cmd.command)
        )
            return;

        try {
            const res = await fetch('/api/config/quick-commands', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    old_name: cmd.name,
                    name: values.name,
                    command: values.command,
                }),
            });
            if (!res.ok)
                throw new Error(
                    (await res.text()) || 'Failed to edit quick command',
                );
            await this.app.sessionsManager.loadConfig();
            this.renderQuickCmdsDropup();
            this.app.showToast(`Updated quick command "${values.name}"`, {
                type: 'info',
                title: 'Commands',
            });
        } catch (err) {
            console.error('Failed to edit quick command:', err);
            this.app.showToast(
                err instanceof Error ? err.message : String(err),
                {
                    type: 'error',
                    title: 'Commands',
                },
            );
        }
    }

    renderModelDropup() {
        const dropup = document.getElementById('model-presets-dropup');
        if (!dropup) return;
        dropup.innerHTML = '';

        const activeTab = this.getActiveTab();
        if (!activeTab) return;

        const backend = activeTab.coder;
        const isFixedModelList = backend === 'agy';
        const allPresets = this.app.modelPresets || {};
        const rawPresets = [...(allPresets[backend] || [])];
        const modelPresets = isFixedModelList
            ? rawPresets
            : rawPresets.sort((a, b) => a.localeCompare(b));

        // 1. Header
        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.innerText = isFixedModelList ? 'Models' : 'Model Presets';
        dropup.appendChild(header);

        // 2. Render preset rows
        modelPresets.forEach((model) => {
            const row = document.createElement('div');
            row.className = 'dropup-row';

            const btn = document.createElement('button');
            btn.className = 'dropup-model-btn';
            btn.innerText = model;
            btn.addEventListener('click', () => {
                // Model-switch sequences are pinned to the click-time
                // tab (activeTab captured at render) so a tab switch
                // mid-chain cannot redirect the puppet sequence.
                //
                // Legacy OpenCode / Pi / Claude retain their historical
                // timings. Mini uses its own native command/model menus
                // through the bounded executor, with the same pane pin
                // and cancellation rules as custom recipes.
                let recipe = recipeFor(backend);
                if (isOpenCodeMini(activeTab)) {
                    try {
                        recipe = opencodeMiniRecipe(model);
                    } catch (err) {
                        this.app.showToast(
                            err instanceof Error ? err.message : String(err),
                            {
                                type: 'error',
                                title: 'Models',
                            },
                        );
                        return;
                    }
                }
                if (recipe) {
                    const paneId =
                        activeTab.paneId ||
                        activeTab.tabId ||
                        activeTab.id ||
                        '';
                    executeRecipe({
                        paneId,
                        recipe,
                        model,
                        sendFn: (id, payload) => {
                            const tab = this.app.tabManager?.tabs?.get?.(id);
                            return tab
                                ? this.sendToTab(tab, payload, { submit: true })
                                : false;
                        },
                        isAliveFn: (id) => {
                            const tab = this.app.tabManager?.tabs?.get?.(id);
                            if (!tab?.term) return false;
                            return !tab.isDead;
                        },
                    }).catch((err) => {
                        console.error('[model-switch] recipe aborted:', err);
                    });
                    dropup.classList.add('hidden');
                    return;
                }
                if (backend === 'opencode') {
                    // Pinned to the click-time tab (captured at render, line 4376)
                    // so the puppet sequence can't be redirected by a tab switch
                    // mid-chain. Timing unchanged from prior behavior.
                    this.sendToTab(activeTab, '/models', { submit: true });
                    setTimeout(() => {
                        this.sendToTab(activeTab, '\r', { submit: true });
                        setTimeout(() => {
                            this.sendToTab(activeTab, model, { submit: true });
                            setTimeout(() => {
                                this.sendToTab(activeTab, '\r', {
                                    submit: true,
                                });
                            }, 350);
                        }, 350);
                    }, 350);
                } else if (backend === 'pi') {
                    // /model <id> [PAUSE] <Esc> [PAUSE] <Enter>, every send
                    // pinned to the tab clicked above.
                    //
                    // The Esc is the load-bearing step. Typing `/model` opens
                    // pi-tui's command autocomplete, and while that dropdown
                    // is up it consumes Enter to accept its own highlighted
                    // entry -- so an Enter sent straight after the identifier
                    // submits whatever the dropdown had selected instead of
                    // the line we typed. Esc dismisses the dropdown, leaving
                    // the typed text intact, and the following Enter then
                    // submits that text.
                    //
                    // A PAUSE is not an Enter. It is only time, letting pi-tui
                    // render one state before the next key arrives; Enter is a
                    // commit keystroke. Earlier revisions of this sequence
                    // conflated the two (see 0e18ebc, f5b0d54, de9562e).
                    //
                    // Do not collapse this into a bracketed paste: pasting
                    // bundles the keys into one event, so the dropdown never
                    // opens, the Esc has nothing to dismiss, and the Enter
                    // lands in whatever state pi-tui happened to be in.
                    this.sendToTab(activeTab, `/model ${model}`, {
                        submit: true,
                    });
                    setTimeout(() => {
                        this.sendToTab(activeTab, '\x1b');
                        setTimeout(() => {
                            this.sendToTab(activeTab, '\r', { submit: true });
                        }, PI_MODEL_STEP_MS);
                    }, PI_MODEL_STEP_MS);
                } else if (backend === 'claude') {
                    // Claude may show a model-switch cache warning after the
                    // command resolves. The second Enter acknowledges it.
                    // Pin it to the clicked tab just like the other delayed
                    // backend-specific model flows.
                    this.sendToTab(activeTab, `/model ${model}\r`, {
                        submit: true,
                    });
                    setTimeout(() => {
                        this.sendToTab(activeTab, '\r', { submit: true });
                    }, 500);
                } else if (
                    backend === 'bash' ||
                    backend === 'pwsh' ||
                    !getCoder(backend)
                ) {
                    // Preserve the legacy shell/unknown-tab behavior;
                    // never guess a command for a registered custom backend.
                    this.sendRawInput(`/model ${model}\r`, { submit: true });
                }
                dropup.classList.add('hidden');
            });
            row.appendChild(btn);

            if (!isFixedModelList) {
                const actionsContainer = document.createElement('div');
                actionsContainer.className = 'dropup-row-actions';

                const editBtn = document.createElement('button');
                editBtn.className = 'dropup-action-btn dropup-edit-btn';
                editBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`;
                editBtn.title = `Edit model preset ${model}`;
                editBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    await this.editModelPreset(backend, model);
                });
                actionsContainer.appendChild(editBtn);

                const delBtn = document.createElement('button');
                delBtn.className = 'dropup-action-btn dropup-del-btn';
                delBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;
                delBtn.title = `Delete model preset ${model}`;
                delBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (confirm(`Remove model preset "${model}"?`)) {
                        try {
                            await fetch('/api/config/models', {
                                method: 'DELETE',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ model, coder: backend }),
                            });
                            await this.app.sessionsManager.loadConfig();
                        } catch (err) {
                            console.error(
                                'Failed to delete model preset:',
                                err,
                            );
                        }
                    }
                });
                actionsContainer.appendChild(delBtn);
                row.appendChild(actionsContainer);
            }
            dropup.appendChild(row);
        });

        if (!isFixedModelList) {
            // 3. Add Preset Action Row
            const addRow = document.createElement('div');
            addRow.className = 'dropup-add-row';

            const addBtn = document.createElement('button');
            addBtn.className = 'dropup-add-btn';
            addBtn.innerText = '+ Add Model Preset...';
            addBtn.addEventListener('click', async () => {
                await this.addModelPreset(backend);
            });
            addRow.appendChild(addBtn);
            dropup.appendChild(addRow);

            // 4. Config Copy/Paste Footer
            this._appendConfigFooter(dropup, 'models');
        }
    }

    renderQuickCmdsDropup() {
        const dropup = document.getElementById('quick-commands-dropup');
        if (!dropup) return;
        dropup.innerHTML = '';

        const quickCmds = this.app.quickCommands || [];
        const activeTab = this.getActiveTab();
        const builtInPresets =
            activeTab && !activeTab.directMode && activeTab.coder !== 'pi-rpc'
                ? (
                      this._getCoderPresetInfo(activeTab.coder, activeTab)
                          ?.presets || []
                  ).filter((p: CoderPreset) => MOVED_PRESET_VALUES.has(p.value))
                : [];

        if (builtInPresets.length > 0) {
            const builtInHeader = document.createElement('div');
            builtInHeader.className = 'dropup-header';
            builtInHeader.innerText = 'Built-in Commands';
            dropup.appendChild(builtInHeader);

            builtInPresets.forEach((preset: CoderPreset) => {
                const row = document.createElement('div');
                row.className = 'dropup-row';
                const btn = document.createElement('button');
                btn.className = 'dropup-model-btn';
                btn.innerText = preset.name;
                let reloadState = null;
                if (preset.value === '/reload\r' && activeTab?.coder === 'pi') {
                    reloadState = this._piReloadControlState(activeTab);
                    btn.classList.add('pi-reload-btn');
                    if (reloadState.title) btn.title = reloadState.title;
                    btn.classList.toggle(
                        'pi-reload-queued',
                        reloadState.queued === true,
                    );
                    if (reloadState.dismiss)
                        btn.setAttribute(
                            'aria-describedby',
                            'pi-reload-status',
                        );
                }
                btn.addEventListener('click', () => {
                    this._sendBuiltInPreset(preset.value, {
                        focusInputOnMobile: false,
                    });
                    dropup.classList.add('hidden');
                });
                row.appendChild(btn);
                if (reloadState?.dismiss) {
                    const status = document.createElement('span');
                    status.id = 'pi-reload-status';
                    status.className = 'pi-reload-status';
                    status.textContent = reloadState.title;
                    row.appendChild(status);
                    row.appendChild(this._piReloadDismissActions());
                }
                dropup.appendChild(row);
            });
        }

        const header = document.createElement('div');
        header.className = 'dropup-header';
        header.innerText = 'Quick Commands';
        dropup.appendChild(header);

        quickCmds.forEach((cmd: QuickCommandEntry) => {
            const row = document.createElement('div');
            row.className = 'dropup-row';

            const btn = document.createElement('button');
            btn.className = 'dropup-model-btn';
            btn.innerText = cmd.name ?? '';
            const command = cmd.command ?? '';
            btn.title = command;
            btn.addEventListener('click', () => {
                const activeTab = this.getActiveTab();
                if (!activeTab || activeTab.coder === 'pi-rpc') return;
                const prefix = this.inputTextArea.value.trim();
                const combined =
                    prefix && command.includes('{}')
                        ? command.replace('{}', prefix)
                        : prefix
                          ? `${prefix} ${command}`
                          : command;
                let payload = combined;
                if (
                    activeTab.coder === 'codex' ||
                    combined.length > 16 ||
                    combined.includes('\n')
                ) {
                    payload = `\x1b[200~${combined}\x1b[201~`;
                }
                if (this.sendInput(activeTab, `${payload}\r`) === false) return;
                this.inputTextArea.value = '';
                this.lastInputValue = '';
                this.saveActiveDraft();
                this.adjustInputHeight();
                if (prefersInputBarFocus()) {
                    this.inputTextArea.blur();
                } else {
                    this.inputTextArea.focus({ preventScroll: true });
                }
                this._spamScrollToBottom(activeTab);
                dropup.classList.add('hidden');
            });
            row.appendChild(btn);

            const actionsContainer = document.createElement('div');
            actionsContainer.className = 'dropup-row-actions';

            const editBtn = document.createElement('button');
            editBtn.className = 'dropup-action-btn dropup-edit-btn';
            editBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`;
            editBtn.title = `Edit quick command "${cmd.name}"`;
            editBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                await this.editQuickCommand(cmd);
            });
            actionsContainer.appendChild(editBtn);

            const delBtn = document.createElement('button');
            delBtn.className = 'dropup-action-btn dropup-del-btn';
            delBtn.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 12px; height: 12px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;
            delBtn.title = `Delete quick command "${cmd.name}"`;
            delBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (confirm(`Remove quick command "${cmd.name}"?`)) {
                    try {
                        await fetch('/api/config/quick-commands', {
                            method: 'DELETE',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ name: cmd.name }),
                        });
                        await this.app.sessionsManager.loadConfig();
                    } catch (err) {
                        console.error('Failed to delete quick command:', err);
                    }
                }
            });
            actionsContainer.appendChild(delBtn);
            row.appendChild(actionsContainer);
            dropup.appendChild(row);
        });

        const addRow = document.createElement('div');
        addRow.className = 'dropup-add-row';

        const addBtn = document.createElement('button');
        addBtn.className = 'dropup-add-btn';
        addBtn.innerText = '+ Add Command...';
        addBtn.addEventListener('click', async () => {
            await this.addQuickCommand();
        });
        addRow.appendChild(addBtn);
        dropup.appendChild(addRow);

        // Config Copy/Paste Footer
        this._appendConfigFooter(dropup, 'cmds');
    }

    renderKeysDropup() {
        const dropup = document.getElementById('keys-presets-dropup');
        if (!dropup) return;
        dropup.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'dropup-header kb-dropup-header';

        const titleSpan = document.createElement('span');
        titleSpan.innerText = 'Virtual Keys';
        header.appendChild(titleSpan);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'kb-dropup-close-btn';
        closeBtn.innerText = '✕';
        closeBtn.title = 'Close';
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            dropup.classList.add('hidden');
        });
        header.appendChild(closeBtn);
        dropup.appendChild(header);

        const body = document.createElement('div');
        body.className = 'kb-dropup-body';

        const groups = [
            {
                title: 'Navigation',
                keys: [
                    {
                        label: 'Home',
                        title: 'Home (Line Start)',
                        value: '\x1b[H',
                    },
                    { label: '▲', title: 'Up Arrow', value: '\x1b[A' },
                    { label: 'End', title: 'End (Line End)', value: '\x1b[F' },
                    { label: 'PgUp', title: 'Page Up', value: '\x1b[5~' },
                    { label: '◀', title: 'Left Arrow', value: '\x1b[D' },
                    { label: '▼', title: 'Down Arrow', value: '\x1b[B' },
                    { label: '▶', title: 'Right Arrow', value: '\x1b[C' },
                    { label: 'PgDn', title: 'Page Down', value: '\x1b[6~' },
                ],
            },
            {
                title: 'Keys & Modifiers',
                keys: [
                    {
                        label: 'Shift+Tab',
                        title: 'Backtab (Shift+Tab)',
                        value: '\x1b[Z',
                        span: 2,
                    },
                    { label: 'Tab', title: 'Tab', value: '\t' },
                    { label: 'Esc', title: 'Escape', value: '\x1b' },
                    {
                        label: 'Del',
                        title: 'Forward Delete',
                        value: '\x1b[3~',
                        span: 2,
                    },
                    {
                        label: 'Enter ↵',
                        title: 'Enter (Carriage Return)',
                        value: '\r',
                        span: 2,
                    },
                ],
            },
            {
                title: 'Control Shortcuts',
                keys: [
                    {
                        label: 'Ctrl+C',
                        title: 'Interrupt (SIGINT)',
                        value: '\x03',
                    },
                    {
                        label: 'Ctrl+D',
                        title: 'EOF / Exit Shell',
                        value: '\x04',
                    },
                    {
                        label: 'Ctrl+Z',
                        title: 'Suspend Process (SIGTSTP)',
                        value: '\x1a',
                    },
                    { label: 'Ctrl+L', title: 'Clear Screen', value: '\x0c' },
                    {
                        label: 'Ctrl+R',
                        title: 'Reverse History Search',
                        value: '\x12',
                    },
                    { label: 'Ctrl+A', title: 'Start of Line', value: '\x01' },
                    { label: 'Ctrl+E', title: 'End of Line', value: '\x05' },
                    {
                        label: 'Ctrl+U',
                        title: 'Clear Line to Cursor',
                        value: '\x15',
                    },
                ],
            },
        ];

        groups.forEach((group) => {
            const groupEl = document.createElement('div');
            groupEl.className = 'kb-group';

            const groupTitle = document.createElement('div');
            groupTitle.className = 'kb-group-title';
            groupTitle.innerText = group.title;
            groupEl.appendChild(groupTitle);

            const grid = document.createElement('div');
            grid.className = 'kb-grid';

            group.keys.forEach((k) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `kb-key-btn${k.span ? ` span-${k.span}` : ''}`;
                btn.innerText = k.label;
                btn.title = k.title || k.label;
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const activeTab = this.getActiveTab();
                    if (!activeTab || activeTab.coder === 'pi-rpc') return;
                    this.sendRawInput(k.value, {
                        focusInputOnMobile: false,
                        submit: k.value === '\r',
                    });
                    btn.classList.add('key-pressed');
                    setTimeout(() => btn.classList.remove('key-pressed'), 120);
                });
                grid.appendChild(btn);
            });

            groupEl.appendChild(grid);
            body.appendChild(groupEl);
        });

        dropup.appendChild(body);
    }

    _appendConfigFooter(dropup: HTMLElement, mode = 'models') {
        const footer = document.createElement('div');
        footer.className = 'dropup-config-footer';

        const copyBtn = document.createElement('button');
        copyBtn.className = 'dropup-config-btn';
        copyBtn.title =
            mode === 'cmds'
                ? 'Copy commands config to clipboard'
                : 'Copy models config to clipboard';
        copyBtn.innerHTML = '↑ Copy config';
        copyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (mode === 'cmds') {
                // Right-side cmds = quick commands (sent to the active PTY).
                this.app.exportQuickCommandsConfig?.(copyBtn);
            } else {
                this.app.exportModelsConfig?.(copyBtn);
            }
        });

        const pasteBtn = document.createElement('button');
        pasteBtn.className = 'dropup-config-btn';
        pasteBtn.title =
            mode === 'cmds'
                ? 'Paste commands config from clipboard'
                : 'Paste models config from clipboard';
        pasteBtn.innerHTML = '↓ Paste config';
        pasteBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (mode === 'cmds') {
                await this.app.importCmdsConfig?.(pasteBtn);
            } else {
                await this.app.importModelsConfig?.(pasteBtn);
            }
            document.querySelectorAll('.model-presets-dropup').forEach((d) => {
                d.classList.add('hidden');
            });
            const activeTab = this.getActiveTab();
            if (activeTab) {
                this.renderPresets(activeTab.coder);
            }
        });

        footer.appendChild(copyBtn);
        footer.appendChild(pasteBtn);
        dropup.appendChild(footer);
    }

    getTerminalTheme(coder: string, accentColorKeyOrHex?: string | null) {
        return getTerminalTheme(coder, accentColorKeyOrHex, this.app?.config);
    }

    applyThemeToAllActiveTerminals(color?: string) {
        const activeColor =
            color ||
            (typeof document !== 'undefined' &&
                document.documentElement?.style?.getPropertyValue(
                    '--accent',
                )) ||
            '#7c6af7';
        for (const tab of this.tabs.values()) {
            if (tab.term) {
                tab.term.options.theme = this.getTerminalTheme(
                    tab.coder,
                    activeColor,
                );
            }
        }
    }

    // Resolve a preferred reading scale against FitAddon's actual grid.
    // This is deliberately separate from fitting/scroll restoration: it only
    // chooses options.fontSize before the existing fit path runs, leaving the
    // hard-won _spamScroll timing behavior untouched.
    resolveTerminalFontSize(
        tab: TabInfo,
        preference = this.app?.terminalFontSize,
        proposed?: { cols?: number; rows?: number } | null,
    ) {
        // The caller may pass pre-measured proposeDimensions so the fit
        // path measures the DOM once and reuses it for the skip check.
        const dims = proposed ?? tab?.fitAddon?.proposeDimensions?.();
        return responsiveTerminalFontSize(
            terminalPreferredFontSize(preference),
            Number(tab?.term?.options?.fontSize),
            dims?.cols,
            TERMINAL_TARGET_COLUMNS,
        );
    }

    // applyFontToAllActiveTerminals sets a new fontFamily on every
    // live xterm. Hidden viewport fits wait until activation.
    // Empty/invalid input falls back to 'JetBrains Mono, monospace'.
    // Deliberately does NOT touch any scroll / _spamScroll timing
    // (see AGENTS.md hard-won-stabilization rule).
    applyFontToAllActiveTerminals(family: string) {
        const safe =
            (family && String(family).trim()) || 'JetBrains Mono, monospace';
        for (const tab of this.tabs.values()) {
            if (tab.term) {
                tab.term.options.fontFamily = safe;
                if (tab.fitAddon && typeof tab.fitAddon.fit === 'function') {
                    try {
                        this._fitVisibleTerminal(tab);
                    } catch (_e) {
                        /* tolerate closed term */
                    }
                }
            } else if (tab.coder === 'pi-rpc' && tab.termContainer) {
                tab.termContainer.style.fontFamily = safe;
            }
        }
        // Diff panel xterm lives on app.diffController (not in this.tabs), so
        // the loop above misses it. Route through the controller's live-apply
        // hook so the diff screen honors the family picker alongside size.
        this.app.diffController?.applyFontFamily?.(safe);
    }

    // applyTerminalFontSizeToAll sets a new fontSize on every live xterm,
    // then fits visible panels and sends their geometry to the backend PTY.
    // Hidden fits wait until activation. Deliberately does NOT touch any
    // scroll / _spamScroll timing (see AGENTS.md hard-won-stabilization rule).
    applyTerminalFontSizeToAll(size: number) {
        const preferred = terminalPreferredFontSize(size);
        const activeTab = this.getActiveTab();
        for (const tab of this.tabs.values()) {
            if (!tab.term) {
                if (tab.coder === 'pi-rpc' && tab.termContainer)
                    tab.termContainer.style.fontSize = `${preferred}px`;
                continue;
            }
            // A hidden xterm has no meaningful proposed dimensions. Keep its
            // preferred scale; activation resolves it once it has a viewport.
            const resolved =
                tab === activeTab && this._terminalPanelVisible(tab)
                    ? this.resolveTerminalFontSize(tab, preferred)
                    : preferred;
            if (tab.term.options.fontSize === resolved) continue;
            tab.term.options.fontSize = resolved;
            if (tab.fitAddon && typeof tab.fitAddon.fit === 'function') {
                try {
                    this._fitVisibleTerminal(tab);
                    if (
                        !this._backendHasGrid(tab) &&
                        this.sendResizeToBackend(tab)
                    )
                        this._markBackendGrid(tab);
                } catch (_e) {
                    /* tolerate closed term */
                }
            }
        }
        // Diff's xterm is outside this.tabs. Its controller uses the same
        // preference-as-scale policy against its own measured grid.
        this.app.diffController?.applyFontSize?.();
    }

    pollTerminalIdleAndNotifications() {
        const isTabVisible = !document.hidden;
        let statusChanged = false;

        for (const tab of this.tabs.values()) {
            if (tab.isDead) continue;

            const isActiveAndVisible =
                tab.paneId === this.activePaneId && isTabVisible;

            // If the tab is currently focused and visible, clear attention states immediately.
            if (isActiveAndVisible) {
                if (tab.isAttention) {
                    this._setTabAttention(tab, false);
                    statusChanged = true;
                }
                // When actively focused on this tab, user sees it live: clear active task state once quiet/prompt
                if (tab.userTaskActive) {
                    const bufferState = detectTerminalBufferState(tab.term);
                    if (bufferState.hasPrompt || !tab.isBusy) {
                        tab.userTaskActive = false;
                        tab.busyStartTime = null;
                    }
                }
            }

            // Track busy-to-idle transition for active terminal connections.
            if (tab.isBusy && tab.lastOutputAt !== undefined) {
                const idleTime = Date.now() - tab.lastOutputAt;
                if (idleTime > 3000) {
                    // Output has stopped for 3 seconds. The PTY transitioned to idle!
                    tab.isBusy = false;
                    statusChanged = true;

                    // Release backend pin if NOT manually pinned by the user.
                    if (!tab.pinned) {
                        this.syncBackendPin(tab.paneId, false);
                    }

                    // Calculate total execution duration
                    const totalDuration =
                        Date.now() -
                        (tab.busyStartTime ||
                            tab.userTaskStartTime ||
                            Date.now());
                    const isLongTask = totalDuration > 4000;

                    // Only notify if this tab is NOT currently active and focused, was a running task, and is NOT a shell tab.
                    const isShellTab =
                        isShell(tab.coder) ||
                        tab.coder === 'bash' ||
                        tab.coder === 'pwsh';
                    // Bridge-managed Pi panes ring only on explicit
                    // settlements once the bridge is live: solid signal
                    // replaces the heuristic guess. Managed-but-never-
                    // connected panes (bridge disabled in Pi, manual
                    // install missing, Pi crashed pre-hello) keep the
                    // heuristic as a fallback, so a silent bridge never
                    // means no signal at all. Unavailable panes likewise.
                    const isBridgeActive =
                        tab.piBridge?.state === 'managed' &&
                        tab._piBridgeLive === true;

                    if (!isActiveAndVisible && !isShellTab && !isBridgeActive) {
                        const taskWasRunning =
                            tab.userTaskActive === true ||
                            (tab.userTaskActive === undefined && isLongTask);

                        if (taskWasRunning) {
                            const bufferState = detectTerminalBufferState(
                                tab.term,
                            );

                            if (bufferState.hasSpinner) {
                                // Coding agent is still spinning / actively working despite output pause!
                                // Do not mark as done. Keep userTaskActive = true so completion can be
                                // caught once the spinner disappears and prompt arrives.
                            } else {
                                const promptDetected = bufferState.hasPrompt;
                                const processExited =
                                    tab.exitCode !== undefined &&
                                    tab.exitCode !== null;
                                const isTestMockWithoutTerm =
                                    !tab.term?.buffer?.active;

                                if (
                                    promptDetected ||
                                    processExited ||
                                    (isTestMockWithoutTerm && isLongTask)
                                ) {
                                    this._setTabAttention(tab, true);
                                    tab.userTaskActive = false;
                                    tab.busyStartTime = null;
                                    statusChanged = true;

                                    this.triggerAttentionNotification(
                                        tab,
                                        promptDetected,
                                    );
                                }
                            }
                        }
                    }

                    // Reset busyStartTime once quiescent if not retained by an active spinner task
                    if (!tab.userTaskActive) {
                        tab.busyStartTime = null;
                    }
                }
            }
        }

        // A single render after the scan covers both the ϕ → Φ quiet
        // transition and any completion attention marker without title churn.
        if (statusChanged) this.updateDocumentTitle();
    }

    triggerAttentionNotification(tab: TabInfo, promptDetected: boolean) {
        const message = promptDetected
            ? `Session "${tab.title}" is waiting at a prompt.`
            : `Session "${tab.title}" completed execution.`;

        // 1. Show in-app toast notification.
        if (this.app && typeof this.app.showToast === 'function') {
            this.app.showToast(message, {
                title: 'Task Done',
                type: 'info',
                duration: 6000,
                readyPaneId: tab.paneId,
                action: {
                    text: 'Go to tab',
                    callback: () =>
                        this.switchTab(tab.paneId, { userInitiated: true }),
                },
            });
        }

        // 2. Play subtle chime if backgrounded.
        if (!doneChimeAudio) {
            doneChimeAudio = new Audio('vendor/bell.wav');
            doneChimeAudio.volume = 0.2;
        }
        doneChimeAudio.currentTime = 0;
        doneChimeAudio.play().catch(() => {});

        // 3. Show OS-level notification if tab is hidden / not active.
        if (
            document.hidden &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
        ) {
            try {
                const n = new Notification('Phi Session Done', {
                    body: message,
                    tag: `phi-pane-${tab.paneId}`,
                    icon: 'screenshot.png',
                    silent: true,
                });
                n.onclick = () => {
                    window.focus();
                    this.switchTab(tab.paneId, { userInitiated: true });
                    n.close();
                };
            } catch (e) {
                console.error(
                    '[notification] Failed to show OS notification:',
                    e,
                );
            }
        }
    }

    _setTabAttention(tab: TabInfo, attention: boolean) {
        if (Boolean(tab.isAttention) === attention) return false;
        tab.isAttention = attention;
        if (tab.tabEl) {
            tab.tabEl.classList.toggle('has-attention', attention);
            const indicator = tab.tabEl.querySelector(
                '.tab-attention-indicator',
            );
            if (attention && !indicator) {
                const status = document.createElement('span');
                status.className = 'tab-attention-indicator';
                status.setAttribute('role', 'img');
                status.setAttribute('aria-label', 'Needs attention');
                status.textContent = '●';
                tab.tabEl.insertBefore(
                    status,
                    tab.tabEl.querySelector('.tab-title'),
                );
            } else if (!attention) {
                indicator?.remove();
            }
        }
        this._refreshOverflowDropdown?.();
        this._refreshHostnameTabsDropdown?.();
        return true;
    }

    clearAttentionIndicators() {
        // Clear the completion/attention layer, then recompose the title.
        // This intentionally preserves ϕ when another tab is still emitting.
        let cleared = false;
        for (const tab of this.tabs.values()) {
            if (this._setTabAttention(tab, false)) cleared = true;
        }
        if (cleared) this.updateDocumentTitle();
    }

    // _cyclePromptHistory advances/retreats through the user's previously
    // sent prompts for the active cwd. direction is 'older' (Alt+Up) or
    // 'newer' (Alt+Down). On first call for a cwd, fetches from the
    // server; subsequent calls walk the in-memory cache. Replaces the
    // textarea value and places the cursor at the end.
    //
    // Cursor semantics: -1 = free-form textarea (no entry shown). Any
    // non-negative index is an offset into _historyCache. Pressing Alt+Up
    // from -1 jumps to 0 (newest). Pressing Alt+Up from 0 jumps to 1
    // (older). Pressing Alt+Down decrements; reaching -1 restores the
    // pre-cycle value (saved in _historyPreCycleValue).
    async _cyclePromptHistory(direction: 'older' | 'newer') {
        if (!this.inputTextArea) return;

        // Capture the value before any cycle starts so Alt+Down can
        // return to it.
        if (this._historyCursor === -1 && direction === 'newer') {
            return; // already at the "newest" position
        }
        // An Alt-history cycle replaces the textarea, so it abandons
        // any Pi recall cycle (flushing a deferred arrow first).
        this._resetPiRecall({ flush: true });
        if (
            this._historyPreCycleValue === undefined &&
            this._historyCursor === -1
        ) {
            this._historyPreCycleValue = this.inputTextArea.value;
        }

        const cwd = this.app.sessionsManager?.activeCWD || '';
        if (cwd !== this._historyCwd || !this._historyLoaded) {
            // Lazy-load the cache for this cwd.
            const ok = await this._loadPromptHistory(cwd);
            if (!ok) return;
        }
        if (this._historyCache.length === 0) {
            return; // nothing to cycle through
        }

        if (direction === 'older') {
            this._historyCursor = Math.min(
                this._historyCursor < 0 ? 0 : this._historyCursor + 1,
                this._historyCache.length - 1,
            );
        } else {
            // 'newer' (Alt+Down)
            if (this._historyCursor <= 0) {
                // Past the newest — restore pre-cycle value.
                this.inputTextArea.value = this._historyPreCycleValue || '';
                this._historyCursor = -1;
                this._historyPreCycleValue = undefined;
                this._placeCursorAtEnd();
                this.adjustInputHeight();
                return;
            }
            this._historyCursor -= 1;
        }

        const entry = this._historyCache[this._historyCursor];
        if (entry) {
            // The local-history fetch may have overlapped a Pi read.
            this._resetPiRecall({ flush: true });
            this.inputTextArea.value = entry.text;
            this._placeCursorAtEnd();
            this.adjustInputHeight();
        }
    }

    // _caretOnFirstLine / _caretOnLastLine gate per-chat history cycling so
    // plain arrows still move the caret inside multiline drafts. True when no
    // newline sits before (after) the caret; the caller guarantees a
    // collapsed selection.
    _caretOnFirstLine() {
        if (!this.inputTextArea) return false;
        return !this.inputTextArea.value
            .slice(0, this.inputTextArea.selectionStart)
            .includes('\n');
    }

    _caretOnLastLine() {
        if (!this.inputTextArea) return false;
        return !this.inputTextArea.value
            .slice(this.inputTextArea.selectionEnd)
            .includes('\n');
    }

    // _cycleChatHistory walks the active Pi RPC tab's per-chat prompt history
    // (recorded in sendStagedInput). Mirrors _cyclePromptHistory's cursor
    // semantics — -1 = free-form draft, non-negative = index into
    // tab.promptHistory, the first 'older' saves the draft in
    // tab.chatHistoryPreCycleValue and 'newer' past 0 restores it — minus the
    // async server load.
    _cycleChatHistory(direction: 'older' | 'newer', tab: TabInfo) {
        if (!this.inputTextArea || !tab) return false;
        const history = Array.isArray(tab.promptHistory)
            ? tab.promptHistory
            : [];
        if (history.length === 0) return false;
        if (tab.chatHistoryCursor === undefined) tab.chatHistoryCursor = -1;
        if (direction === 'newer' && tab.chatHistoryCursor === -1) return false;
        if (
            tab.chatHistoryPreCycleValue === undefined &&
            tab.chatHistoryCursor === -1
        ) {
            tab.chatHistoryPreCycleValue = this.inputTextArea.value;
        }
        if (direction === 'older') {
            tab.chatHistoryCursor = Math.min(
                tab.chatHistoryCursor < 0 ? 0 : tab.chatHistoryCursor + 1,
                history.length - 1,
            );
        } else {
            if (tab.chatHistoryCursor <= 0) {
                this.inputTextArea.value = tab.chatHistoryPreCycleValue || '';
                tab.chatHistoryCursor = -1;
                tab.chatHistoryPreCycleValue = undefined;
                this._placeCursorAtEnd();
                this.adjustInputHeight();
                return true;
            }
            tab.chatHistoryCursor -= 1;
        }
        const entry = history[tab.chatHistoryCursor];
        if (entry === undefined) return false;
        this.inputTextArea.value = entry;
        this._placeCursorAtEnd();
        this.adjustInputHeight();
        return true;
    }

    _placeCursorAtEnd() {
        if (!this.inputTextArea) return;
        const len = this.inputTextArea.value.length;
        this.inputTextArea.setSelectionRange(len, len);
    }

    async _loadPromptHistory(cwd: string) {
        try {
            const res = await fetch(
                `/api/prompt-history/recent?cwd=${encodeURIComponent(cwd)}&n=50`,
            );
            if (!res.ok) return false;
            const entries = await res.json();
            if (!Array.isArray(entries)) return false;
            // Server returns newest-first; cache as-is.
            this._historyCache = entries.filter(
                (entry): entry is { ts?: string; cwd?: string; text: string } =>
                    !!entry &&
                    typeof entry === 'object' &&
                    typeof (entry as { text?: unknown }).text === 'string',
            );
            this._historyCwd = cwd;
            this._historyLoaded = true;
            // Do NOT touch _historyCursor / _historyPreCycleValue here:
            // _cyclePromptHistory captures the pre-cycle draft (and
            // reads/advances the cursor) around this call, and this
            // load can run mid-cycle. Clobbering either field here
            // would drop the user's draft on the first Alt+Up.
            return true;
        } catch (err) {
            console.warn('[prompt_history] load failed', err);
            return false;
        }
    }

    _piRecallEligible(tab: TabInfo) {
        return (
            tab?.coder === 'pi' &&
            !tab.isDead &&
            tab.piBridge?.state === 'managed' &&
            tab.piBridge.connected === true &&
            Array.isArray(tab.piBridge.capabilities) &&
            tab.piBridge.capabilities.includes('pi.history.v1')
        );
    }

    // The shared model picker needs the models capability; anything
    // else keeps the legacy static presets exactly.
    _piBridgeModelsEligible(tab: TabInfo | null | undefined) {
        return (
            tab?.coder === 'pi' &&
            !tab.isDead &&
            !!tab.ws &&
            tab._piBridgeFresh === tab.ws &&
            tab.piBridge?.state === 'managed' &&
            tab.piBridge.connected === true &&
            Array.isArray(tab.piBridge.capabilities) &&
            tab.piBridge.capabilities.includes('pi.models.v1')
        );
    }

    _piBridgeThinkingEligible(tab: TabInfo) {
        return (
            tab?.coder === 'pi' &&
            !tab.isDead &&
            !!tab.ws &&
            tab._piBridgeFresh === tab.ws &&
            tab.piBridge?.state === 'managed' &&
            tab.piBridge.connected === true &&
            Array.isArray(tab.piBridge.capabilities) &&
            tab.piBridge.capabilities.includes('pi.thinking.v1')
        );
    }

    // Transcript search is an optional source; the terminal search remains
    // available when the pane is unmanaged, disconnected, or missing the cap.
    _piBridgeTranscriptSearchEligible(tab: TabInfo) {
        return (
            tab?.coder === 'pi' &&
            !tab.isDead &&
            piBridgeCapable(tab, 'pi.transcript-search.v2') &&
            /^[1-9]\d*$/.test(String(tab.piBridge?.generation || ''))
        );
    }

    // The skills picker needs the skills capability; anything else
    // keeps the composer exactly as it was, without a dead control.
    _piBridgeSkillsEligible(tab: TabInfo | null | undefined) {
        return piBridgeCapable(tab, 'pi.skills.v1');
    }

    // _piBridgeSkillsContext pins a skills request to the runtime that
    // owns it: the pane and its socket. The answer names the peer that
    // served it, and the browser's generation view only decides
    // staleness: a view that moved on drops the retained rows.
    _piBridgeSkillsContextFor(tab: TabInfo): PiBridgeSkillsContext | null {
        if (!this._piBridgeSkillsEligible(tab)) return null;
        return {
            paneId: tab.paneId,
            tab,
            socket: tab.ws,
            // The browser's view when the list was asked for.
            seen: tab.piBridge?.generation ?? '',
            origin: null,
        };
    }

    // _piBridgeSkillsContextBound reports whether a skills request
    // still belongs to the tab, socket, and capability it was made
    // for. A replaced tab, a swapped socket, or a revoked capability
    // invalidates the request at once.
    _piBridgeSkillsContextBound(
        context: PiBridgeSkillsContext | null | undefined,
    ) {
        return (
            !!context &&
            this.tabs?.get(context.paneId) === context.tab &&
            context.tab.ws === context.socket &&
            this._piBridgeSkillsEligible(context.tab)
        );
    }

    _piBridgeSkillsContextValid(context: PiBridgeSkillsContext | null) {
        if (!context) return false;
        if (!this._piBridgeSkillsContextBound(context)) return false;
        const view = context.tab.piBridge?.generation ?? '';
        if (view === context.seen) return true;
        // The view moved on. The rows stay usable only when the answer
        // already belongs to the runtime the browser now sees: the
        // view can lag behind the answer, and a generation counter
        // alone cannot tell one lease from the next.
        return !!context.origin && context.origin.generation === view;
    }

    // _piBridgeSkillsContextStale reports whether a retained skills
    // request must be dropped. A generation view that moved on decides
    // only once the answer landed and named a different runtime: an
    // answer still in flight may belong to the runtime the browser
    // now sees, so it is judged when it arrives.
    _piBridgeSkillsContextStale(context: PiBridgeSkillsContext | null) {
        if (this._piBridgeSkillsContextValid(context)) return false;
        if (
            context?.origin === null &&
            this._piBridgeSkillsContextBound(context)
        )
            return false;
        return true;
    }

    // _piBridgeSkillsOriginMatches reports whether a dispatch and a
    // list belong to the same runtime. The server's answer owns the
    // identity: the browser's generation view can lag behind it, so
    // the view must not decide who owns a pending dispatch.
    _piBridgeSkillsOriginMatches(
        operation: PiBridgeOperation | null | undefined,
        context: PiBridgeSkillsContext | null,
    ) {
        const sent = operation?.origin;
        const listed = context?.origin;
        return (
            !!sent &&
            !!listed &&
            sent.processId === listed.processId &&
            sent.generation === listed.generation
        );
    }

    // _piBridgeSkillsRuntimeCurrent reports whether a started
    // invocation still belongs to the runtime that received it. A
    // swapped socket or a different answering runtime makes the waiter
    // stale; a lost peer does not, because the dispatch may still have
    // landed in the session that is gone.
    _piBridgeSkillsRuntimeCurrent(
        operation: PiBridgeOperation | null | undefined,
    ) {
        return (
            !!operation &&
            operation.tab?.ws === operation.socket &&
            this._piBridgeSkillsOriginMatches(
                operation,
                this._piBridgeSkillsContext,
            )
        );
    }

    // _invalidatePiBridgeSkillsList drops the retained skill list and
    // closes the picker. A late reply must not repopulate a picker
    // the user can no longer use. A started invocation keeps its
    // ownership: the dispatch may still have landed, so its bounded
    // reply settles the outcome.
    _invalidatePiBridgeSkillsList() {
        ++this._piBridgeSkillsRequest;
        this._piBridgeSkills = null;
        this._piBridgeSkillsTruncated = false;
        this._piBridgeSkillsUnavailable = false;
        this._piBridgeSkillsStale = false;
        this._piBridgeSkillsContext = null;
        const dropup = document.getElementById('pi-rpc-skills-dropup');
        dropup?.classList.add('hidden');
        dropup?.replaceChildren();
    }

    _piBridgeThinkingContext(tab: TabInfo) {
        if (!this._piBridgeThinkingEligible(tab)) return null;
        const bridge = tab.piBridge;
        // The display model stays the comparison key; provider and model are
        // never split here because either identity may contain '/'.
        const model = bridge?.model || '';
        if (!model) return null;
        return {
            tab,
            paneId: tab.paneId,
            socket: tab.ws,
            generation: bridge?.generation,
            model,
        };
    }

    _piBridgeThinkingContextValid(
        context: PiBridgeThinkingContext | null | undefined,
    ) {
        return (
            !!context &&
            this.tabs?.get(context.paneId) === context.tab &&
            this.getActiveTab() === context.tab &&
            context.tab.ws === context.socket &&
            context.tab.piBridge?.generation === context.generation &&
            context.tab.piBridge?.model === context.model &&
            this._piBridgeThinkingEligible(context.tab)
        );
    }

    _piBridgeThinkingOriginMatches(
        context: PiBridgeThinkingContext | null,
        result: {
            provider?: unknown;
            model?: unknown;
            generation?: unknown;
            process_id?: unknown;
            unavailable?: unknown;
            levels?: unknown[];
        } | null,
    ) {
        if (!context) return false;
        const levels = result?.levels;
        return (
            this._piBridgeThinkingContextValid(context) &&
            typeof result?.provider === 'string' &&
            result.provider.length > 0 &&
            typeof result?.model === 'string' &&
            result.model.length > 0 &&
            `${result.provider}/${result.model}` === context.model &&
            result?.generation === context.generation &&
            typeof result?.process_id === 'string' &&
            result.process_id.length > 0 &&
            result.unavailable !== true &&
            Array.isArray(levels) &&
            levels.length > 0 &&
            levels.length <= 7 &&
            levels.every(
                (level, index) =>
                    typeof level === 'string' &&
                    PI_BRIDGE_THINKING_LEVELS.includes(level) &&
                    levels.indexOf(level) === index,
            )
        );
    }

    async _piBridgeThinkingLevels(paneId: string) {
        const controller = new AbortController();
        // Short by design: failure falls back to Pi's own /thinking picker,
        // which is local and works offline.
        const timer = setTimeout(() => controller.abort(), 1000);
        try {
            const response = await fetch(
                `/api/pi-bridge/thinking-levels?pane=${encodeURIComponent(paneId)}`,
                { signal: controller.signal },
            );
            if (!response.ok)
                throw new Error(
                    `Pi thinking levels unavailable (${response.status})`,
                );
            return await response.json();
        } catch (error) {
            if (isAbortError(error))
                throw new Error(
                    'Pi thinking levels unavailable (request timed out)',
                );
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    async _piBridgeThinkingSet(
        context: PiBridgeThinkingContext | null,
        level: string,
        origin: PiBridgeOrigin | null,
    ) {
        if (!context || !origin) throw new Error('unknown — reopen the picker');
        const controller = new AbortController();
        // The menu closes on click; this only bounds the reconciliation.
        const timer = setTimeout(() => controller.abort(), 15000);
        let result: any;
        try {
            const response = await fetch('/api/pi-bridge/thinking', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pane: context.paneId,
                    level,
                    provider: origin.provider,
                    model: origin.model,
                    process_id: origin.process_id ?? origin.processId,
                    generation: origin.generation,
                }),
                signal: controller.signal,
            });
            if (!response.ok) throw new Error('unknown');
            result = await response.json();
        } catch {
            // A lost or truncated reply may still have been applied by Pi.
            throw new Error('unknown — reopen the picker');
        } finally {
            clearTimeout(timer);
        }
        if (result?.ok === true) return;
        if (result?.reason === 'unsupported-level')
            throw new Error('Thinking level is no longer supported');
        if (result?.reason === 'model-changed')
            throw new Error('Model changed — reopen the picker');
        throw new Error('unknown — reopen the picker');
    }

    _invalidatePiBridgeThinking(
        tab: TabInfo | null | undefined,
        preserveFallback = true,
    ) {
        if (this._piRpcThinkingPending?.paneId === tab?.paneId)
            this._piRpcThinkingPending = null;
        if (!tab || this.getActiveTab() !== tab) return;
        this._piBridgeThinkingMenuRequest =
            (this._piBridgeThinkingMenuRequest || 0) + 1;
        const dropup = document.getElementById('pi-rpc-thinking-dropup');
        if (
            preserveFallback &&
            dropup &&
            !dropup.classList.contains('hidden') &&
            dropup.dataset.thinkingFallbackPaneId === String(tab.paneId) &&
            this.tabs?.get(tab.paneId) === tab
        )
            return;
        dropup?.classList.add('hidden');
        dropup?.replaceChildren();
        if (dropup) delete dropup.dataset.thinkingFallbackPaneId;
    }

    // Socket changes and bridge views share the same picker invalidation.

    // _piBridgeCapable delegates to the module predicate: point-of-use
    // capability checks stay identical between renders and the
    // ordered-view refresh key.
    _piBridgeCapable(tab: TabInfo, capability: string) {
        return piBridgeCapable(tab, capability);
    }

    // Point-of-use capability checks read the module predicate
    // directly, so renders and the ordered-view refresh key cannot
    // disagree about a pane's capabilities.
    _piBridgeContextEligible(tab: TabInfo) {
        return piBridgeCapable(tab, 'pi.context.v1');
    }

    _piBridgeCompactEligible(tab: TabInfo) {
        return piBridgeCapable(tab, 'pi.compact.v1');
    }

    _piBridgeReloadEligible(tab: TabInfo) {
        return piBridgeCapable(tab, 'pi.reload.v1');
    }

    _piBridgeFastModeEligible(tab: TabInfo | null | undefined) {
        return piBridgeCapable(tab, 'psi.fast-mode.v1');
    }

    _piBridgeFastModeState(tab: TabInfo | null | undefined) {
        const eligible = this._piBridgeFastModeEligible(tab);
        const view = tab?.piBridge;
        const enabled = eligible && view?.service_tier === 'fast';
        const applies = eligible ? view?.service_tier_applies !== false : false;
        return {
            eligible,
            enabled,
            applies,
            active: enabled && applies,
        };
    }

    // _piReloadControlState derives the Cmds Reload row from the
    // live intent. A marker for a replaced target reads as no
    // state; the next press spends it. The command name never
    // changes; status rides the title plus the dismiss control.
    _piReloadControlState(tab: TabInfo) {
        const none = { title: '', queued: false, dismiss: false };
        if (tab && !tab._piReloadIntent)
            tab._piReloadIntent = this._piReloadRestore(tab);
        this._piReloadRetire(tab);
        const intent = tab?._piReloadIntent;
        if (!intent) return none;
        if (
            tab.piBridge?.process_id !== intent.processId ||
            tab.piBridge?.generation !== intent.generation
        )
            return none;
        switch (intent.phase) {
            case 'queued': {
                const waitingTurn =
                    this._piBridgeReloadEligible(tab) &&
                    tab.piBridge?.running === true;
                return {
                    title: waitingTurn
                        ? 'Reload queued — press to cancel'
                        : 'Reload queued — waiting for connection',
                    queued: true,
                    dismiss: false,
                };
            }
            case 'sending':
                return {
                    title: 'Reload sending…',
                    queued: false,
                    dismiss: false,
                };
            case 'requested':
                return {
                    title: 'Reload requested — check Pi',
                    queued: false,
                    dismiss: true,
                };
            case 'unconfirmed':
                return {
                    title: 'Reload unconfirmed — check Pi. Not retried.',
                    queued: false,
                    dismiss: true,
                };
            case 'review':
                return {
                    title: 'Reload not sent — review the current Pi session',
                    queued: false,
                    dismiss: true,
                };
            default:
                return none;
        }
    }

    // _piReloadDismissActions builds the sibling dismiss control
    // for a settled Reload status. Never nested in the command.
    _piReloadDismissActions() {
        const actions = document.createElement('div');
        actions.className = 'dropup-row-actions';
        const dismiss = document.createElement('button');
        dismiss.className = 'dropup-action-btn pi-reload-dismiss-btn';
        dismiss.textContent = 'Dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss reload status');
        dismiss.addEventListener('click', (event) => {
            event.stopPropagation();
            const tab = this.getActiveTab();
            // Dismissal clears browser status only: native work,
            // if any, is untouched, and nothing resends.
            if (tab) this._piReloadClear(tab);
            this.renderQuickCmdsDropup();
            document
                .querySelector<HTMLButtonElement>(
                    '#quick-commands-dropup .pi-reload-btn',
                )
                ?.focus({ preventScroll: true });
        });
        actions.appendChild(dismiss);
        return actions;
    }

    // _refreshPiReloadRow patches the open Cmds Reload row in place
    // during background changes. Attributes and the dismiss sibling
    // update; the focused command button is never replaced.
    _refreshPiReloadRow(tabInfo: TabInfo) {
        if (!tabInfo || this.getActiveTab?.() !== tabInfo) return;
        const dropup = document.getElementById('quick-commands-dropup');
        if (!dropup || dropup.classList.contains('hidden')) return;
        const btn = dropup.querySelector<HTMLButtonElement>('.pi-reload-btn');
        if (!btn) return;
        const state = this._piReloadControlState(tabInfo);
        if (state.title) btn.title = state.title;
        else btn.removeAttribute('title');
        btn.classList.toggle('pi-reload-queued', state.queued === true);
        const row = btn.closest('.dropup-row');
        const actions = row?.querySelector('.dropup-row-actions');
        const status = row?.querySelector('#pi-reload-status');
        if (state.dismiss) {
            btn.setAttribute('aria-describedby', 'pi-reload-status');
            if (status) status.textContent = state.title;
            else if (row) {
                const described = document.createElement('span');
                described.id = 'pi-reload-status';
                described.className = 'pi-reload-status';
                described.textContent = state.title;
                row.appendChild(described);
            }
            if (!actions) row?.appendChild(this._piReloadDismissActions());
        } else {
            status?.remove();
            btn.removeAttribute('aria-describedby');
            if (actions) {
                if (actions.contains(document.activeElement))
                    btn.focus({ preventScroll: true });
                actions.remove();
            }
        }
    }

    // _piBridgeStatusFor adapts bridge context telemetry into the
    // shared status-bar input. Only real cwd/model/tokens/window are
    // carried; RPC totals, cache, cost, and thinking stay unknown.
    _piBridgeStatusFor(tab: TabInfo) {
        const view = tab?.piBridge;
        return {
            cwd: typeof tab?.cwd === 'string' ? tab.cwd : '',
            model: typeof view?.model === 'string' ? view.model : null,
            thinking: null,
            inputTokens: null,
            outputTokens: null,
            contextUsedTokens:
                typeof view?.context_tokens === 'number'
                    ? view.context_tokens
                    : null,
            contextWindowTokens:
                typeof view?.context_window === 'number'
                    ? view.context_window
                    : null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            skills: null,
        };
    }

    // _piBridgeCompactControlState keeps the /compact control actionable
    // for capable Pi PTY tabs: a press during a turn queues, an unknown
    // or queued-message press explains itself, and only a compaction
    // already in flight (native pending or a running compaction) is
    // disabled. Incapable tabs keep legacy buttons.
    _piBridgeCompactControlState(tab: TabInfo | null | undefined) {
        if (!tab || !this._piBridgeCompactEligible(tab))
            return { disabled: false, title: '' };
        if (this._piBridgeCompactPending?.get(tab.paneId))
            return {
                disabled: true,
                title: 'Compacting…',
                label: 'Compacting…',
            };
        if (tab._piCompactQueued)
            return {
                disabled: false,
                queued: true,
                title: 'Compact queued — press to cancel',
            };
        const { ready, reason } = piBridgeCompactReady(tab.piBridge);
        if (ready) return { disabled: false, title: reason };
        // A compaction already running is a status, not a dead
        // action. Everything else stays pressable so the control can
        // queue a run (busy) or explain itself (unknown/queued).
        if (
            tab.piBridge?.compact_active === true ||
            tab.piBridge?.compact_pending === true
        )
            return { disabled: true, title: reason, label: 'Compacting…' };
        if (this._piBridgeCompactQueueable(tab))
            return { disabled: false, title: 'Compact after this turn' };
        return { disabled: false, title: reason };
    }

    // _piBridgeKeys splits one retained view into the two refresh keys.
    // The row key covers what the presets row renders (Models trigger,
    // slash presets, Compact readiness); the bar key adds the context
    // occupancy only the status-bar meter renders.
    _piBridgeKeys(tab: TabInfo, view = tab.piBridge) {
        if (!view) return { row: '', bar: '' };
        const row = `${this._piBridgeModelsEligible(tab)}|${this._piBridgeThinkingEligible(tab)}|${piBridgeCapable(tab, 'psi.fast-mode.v1')}|${piBridgeCapable(tab, 'pi.skills.v1')}|${piBridgeCapable(tab, 'pi.context.v1')}|${piBridgeCapable(tab, 'pi.compact.v1')}|${piBridgeCapable(tab, 'pi.reload.v1')}|${view.state}|${view.generation || ''}|${view.model || ''}|${view.thinking_level || ''}|${view.service_tier || ''}|${view.service_tier_applies ?? ''}|${view.connected}|${view.running}|${view.last_run || ''}|${(view.capabilities || []).join(',')}|${view.compact_idle}/${view.compact_queued}/${view.compact_active}/${view.compact_pending}|${view.process_id || ''}|${view.run_id || ''}|${view.context_revision || ''}|${view.reload_idle}/${view.reload_queued}/${view.reload_active}/${view.reload_compact_pending}/${view.reload_pending}|${view.reload_high_water || ''}`;
        return {
            row,
            bar: `${row}|${view.context_tokens ?? ''},${view.context_window ?? ''},${view.context_percent ?? ''}`,
        };
    }

    // Socket changes and bridge views share the same row/bar
    // invalidation: the models picker, the context meter, and the
    // Compact controls all re-derive from the retained view.
    _refreshPiBridgeModels(tab: TabInfo) {
        if (tab?.coder !== 'pi') return;
        const eligible = this._piBridgeModelsEligible(tab);
        // Per pane, not through the last-started pointer: another pane's
        // request must not keep this one's dead slot alive.
        if (!eligible && this._piRpcModelInflight?.has(tab.paneId))
            this._dropPiRpcModelInflight(tab.paneId);
        // A pick the user made while the bridge was away goes out now.
        if (eligible) this._flushPiRpcModelNext(tab.paneId);
        // A Compact press made during a turn goes out on the settle
        // frame, before the row repaints with its queued state gone.
        this._flushPiBridgeCompactQueue?.(tab);
        // Thinking cleanup first so the single renderPresets below owns the
        // open-picker re-render with settled pending state (one levels fetch).
        this._refreshPiBridgeThinking(tab);
        if (this.getActiveTab() === tab) {
            // Bridge telemetry changes Reload status, not the Cmds catalog.
            // Patch that row without replacing a keyboard user's focus.
            this.renderPresets('pi', { refreshQuickCommands: false });
            this._refreshPiReloadRow(tab);
        }
        if (
            this.getActiveTab() === tab &&
            typeof this.renderPiRpcStatusBar === 'function'
        )
            this.renderPiRpcStatusBar();
    }

    // Cleanup only; the open-picker re-render is owned by renderPresets
    // (via _refreshPiBridgeModels), one levels fetch per frame.
    _refreshPiBridgeThinking(tab: TabInfo) {
        if (tab?.coder !== 'pi') return;
        const pending = this._piRpcThinkingPending;
        if (
            pending?.paneId === tab.paneId &&
            pending.context?.tab === tab &&
            (tab.ws !== pending.context.socket ||
                tab.piBridge?.generation !== pending.context.generation ||
                tab.piBridge?.model !== pending.context.model ||
                !this._piBridgeThinkingEligible(tab))
        )
            this._piRpcThinkingPending = null;
        if (!this._piBridgeThinkingEligible(tab)) {
            this._invalidatePiBridgeThinking(tab);
            return;
        }
    }

    // Both replies and fallback keys belong to the original runtime/socket.
    _piRecallContextValid(recall: PiRecallSnapshot | null) {
        if (!recall) return false;
        return (
            this.tabs?.get(recall.paneId) === recall.tab &&
            recall.tab.paneId === recall.paneId &&
            !recall.tab.isDead &&
            recall.tab.ws === recall.socket &&
            recall.tab.piBridge?.generation === recall.gen
        );
    }

    _piRecallCycleValid(tab: TabInfo) {
        const recall = this._piRecall;
        return (
            !!recall &&
            recall.tab === tab &&
            this._piRecallContextValid(recall) &&
            recall.cache?.[recall.cursor] === this.inputTextArea.value
        );
    }

    _resetPiRecall({ flush = false } = {}) {
        const recall = this._piRecall;
        this._piRecall = null;
        if (!recall?.pending) return;
        if (recall.pending.timer) clearTimeout(recall.pending.timer);
        recall.pending.controller.abort();
        if (
            flush &&
            recall.pending.deferKey &&
            this._piRecallContextValid(recall)
        ) {
            // No toast on a system fallback, even if the socket just closed.
            recall.socket?.sendInput(
                recall.pending.deferKey === 'ArrowDown' ? '\x1b[B' : '\x1b[A',
            );
        }
    }

    // Empty input defers a PTY arrow; nonempty input keeps native movement.
    async _fetchPiRecall(
        direction: 'older' | 'newer',
        tab: TabInfo,
        deferKey: string | null,
    ) {
        this._resetPiRecall({ flush: true });
        const controller = new AbortController();
        const recall: PiRecallSnapshot = {
            tab,
            socket: tab.ws,
            paneId: tab.paneId,
            gen: tab.piBridge?.generation,
            cursor: -1,
            preCycleValue: this.inputTextArea.value,
            pending: { controller, deferKey, timer: null },
        };
        this._piRecall = recall;
        const fail = () => {
            if (this._piRecall === recall) this._resetPiRecall({ flush: true });
        };
        // Bound the browser too: an HTTP request can stall before reaching Phi.
        if (recall.pending) recall.pending.timer = setTimeout(fail, 1000);
        try {
            const res = await fetch(
                `/api/pi-history?pane=${encodeURIComponent(recall.paneId)}`,
                { signal: controller.signal, cache: 'no-store' },
            );
            if (!res.ok) {
                fail();
                return;
            }
            const body = await res.json();
            if (this._piRecall !== recall) return;
            if (
                body?.unavailable ||
                !Array.isArray(body?.entries) ||
                body.entries.length === 0 ||
                !body.entries.every(
                    (entry: unknown) => typeof entry === 'string',
                ) ||
                !this._piRecallContextValid(recall) ||
                this.getActiveTab() !== tab ||
                !this._piRecallEligible(tab) ||
                this.inputTextArea.value !== recall.preCycleValue
            ) {
                fail();
                return;
            }
            if (recall.pending?.timer) clearTimeout(recall.pending.timer);
            const deferred = recall.pending?.deferKey ?? null;
            recall.pending = undefined;
            recall.cache = body.entries;
            if (!this._cyclePiRecallCached(direction)) {
                // A fresh Down has no cache position to advance from.
                recall.pending = {
                    controller,
                    deferKey: deferred,
                    timer: null,
                };
                fail();
            }
        } catch {
            fail();
        }
    }

    // _cyclePiRecallCached walks the fetched Pi snapshot. Mirrors
    // _cycleChatHistory's cursor semantics — -1 = free-form draft,
    // non-negative = index into the newest-first cache, the first
    // 'older' saves the draft and 'newer' past 0 restores it — except
    // a full exit clears the snapshot so the next cycle fetches fresh.
    _cyclePiRecallCached(direction: 'older' | 'newer') {
        const recall = this._piRecall;
        if (!this.inputTextArea || !recall || !Array.isArray(recall.cache))
            return false;
        if (recall.cache.length === 0) return false;
        if (direction === 'newer' && recall.cursor === -1) return false;
        if (recall.preCycleValue === undefined && recall.cursor === -1) {
            recall.preCycleValue = this.inputTextArea.value;
        }
        if (direction === 'older') {
            recall.cursor = Math.min(
                recall.cursor < 0 ? 0 : recall.cursor + 1,
                recall.cache.length - 1,
            );
        } else if (recall.cursor <= 0) {
            this.inputTextArea.value = recall.preCycleValue || '';
            // Full exit: the next cycle fetches a fresh snapshot.
            this._piRecall = null;
            this._placeCursorAtEnd();
            this.adjustInputHeight();
            return true;
        } else {
            recall.cursor -= 1;
        }
        const entry = recall.cache[recall.cursor];
        if (entry === undefined) return false;
        this.inputTextArea.value = entry;
        this._placeCursorAtEnd();
        this.adjustInputHeight();
        return true;
    }
}
