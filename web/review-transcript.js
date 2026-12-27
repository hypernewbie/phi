import { renderMarkdownSafe, highlightCodeIn } from './md-render.js';
import { assistantErrorText, renderTranscriptStructured, } from './chat-pi/render.js';
import { renderBashExecution } from './chat-pi/bash-render.js';
import { renderToolExecution, validatedToolDiff, } from './chat-pi/tool-render.js';
/** Wrap a structured array as a source-compatible view without conversion. */
function arrayAsSource(messages) {
    return {
        get length() {
            return messages.length;
        },
        slice(start, end) {
            const safeStart = Math.min(Math.max(start, 0), messages.length);
            const safeEnd = Math.min(Math.max(end ?? messages.length, safeStart), messages.length);
            return messages.slice(safeStart, safeEnd);
        },
    };
}
/** Coerce call-site arrays or sources into the view's internal source. */
function asSource(messages) {
    if (typeof messages.slice === 'function') {
        return messages;
    }
    return arrayAsSource(messages);
}
const DEFAULT_WINDOW_SIZE = 1000;
const DEFAULT_PAGE_SIZE = 50;
const SCROLL_NEAR_TOP_PX = 24;
const SCROLL_NEAR_BOTTOM_PX = 40;
// Shared by snapScroll's at-bottom detection and the jump button's
// visibility sync so "is at bottom" means the same thing everywhere.
// Bumped from 24→80 to tolerate 1ch border/padding on wrapper and
// keep new pi messages pinned when user is near bottom.
const SNAP_ZONE_PX = 80;
const SEARCH_BATCH_SIZE = 50;
const SEARCH_CHUNK_SIZE = 32 * 1024;
const SEARCH_RESULT_LIMIT = 200;
function searchTaskBoundary() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}
function escapeSearchQuery(query) {
    return query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function previousCodePoint(text, index, count) {
    let at = index;
    while (count-- > 0 && at > 0) {
        const last = text.charCodeAt(at - 1);
        const first = at > 1 ? text.charCodeAt(at - 2) : 0;
        at -=
            last >= 0xdc00 &&
                last <= 0xdfff &&
                first >= 0xd800 &&
                first <= 0xdbff
                ? 2
                : 1;
    }
    return at;
}
function nextCodePoint(text, index, count) {
    let at = index;
    while (count-- > 0 && at < text.length) {
        const first = text.charCodeAt(at);
        const second = at + 1 < text.length ? text.charCodeAt(at + 1) : 0;
        at +=
            first >= 0xd800 &&
                first <= 0xdbff &&
                second >= 0xdc00 &&
                second <= 0xdfff
                ? 2
                : 1;
    }
    return at;
}
function searchSnippet(text, index, matchLength) {
    const start = previousCodePoint(text, index, 80);
    const end = nextCodePoint(text, index + matchLength, 80);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}
async function findTextSnippet(text, pattern, query, isCurrent) {
    const overlap = Math.max(2, query.length * 2);
    let start = 0;
    while (start < text.length && isCurrent()) {
        let end = Math.min(text.length, start + SEARCH_CHUNK_SIZE);
        if (end < text.length &&
            end > start &&
            text.charCodeAt(end - 1) >= 0xd800 &&
            text.charCodeAt(end - 1) <= 0xdbff &&
            text.charCodeAt(end) >= 0xdc00 &&
            text.charCodeAt(end) <= 0xdfff)
            end--;
        const chunk = text.slice(start, end);
        const match = pattern.exec(chunk);
        if (match)
            return searchSnippet(text, start + match.index, match[0].length);
        if (end >= text.length)
            break;
        start = Math.max(start + 1, end - overlap);
        if (start < text.length &&
            text.charCodeAt(start) >= 0xdc00 &&
            text.charCodeAt(start) <= 0xdfff &&
            text.charCodeAt(start - 1) >= 0xd800 &&
            text.charCodeAt(start - 1) <= 0xdbff)
            start++;
        await searchTaskBoundary();
    }
    return null;
}
async function findJsonSnippet(value, pattern, query, isCurrent, seen = new WeakSet(), depth = 0) {
    if (!isCurrent() || depth > 64)
        return null;
    if (typeof value === 'string')
        return findTextSnippet(value, pattern, query, isCurrent);
    if (typeof value === 'number' || typeof value === 'boolean')
        return findTextSnippet(String(value), pattern, query, isCurrent);
    if (!value || typeof value !== 'object' || seen.has(value))
        return null;
    seen.add(value);
    if (Array.isArray(value)) {
        for (const item of value) {
            const result = await findJsonSnippet(item, pattern, query, isCurrent, seen, depth + 1);
            if (result !== null)
                return result;
        }
        return null;
    }
    for (const [key, item] of Object.entries(value)) {
        const keyMatch = await findTextSnippet(key, pattern, query, isCurrent);
        if (keyMatch !== null)
            return keyMatch;
        const result = await findJsonSnippet(item, pattern, query, isCurrent, seen, depth + 1);
        if (result !== null)
            return result;
    }
    return null;
}
function roleLabel(role) {
    if (role === 'user')
        return 'User';
    if (role === 'assistant')
        return 'Assistant';
    if (role === 'toolResult')
        return 'Tool Output';
    return role.charAt(0).toUpperCase() + role.slice(1);
}
function appendThinkingText(target, text) {
    const pattern = /\*\*(.+?)\*\*/gs;
    let lastIndex = 0;
    let match;
    while (true) {
        match = pattern.exec(text);
        if (match === null)
            break;
        if (match.index > lastIndex) {
            target.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        const strong = document.createElement('strong');
        strong.textContent = match[1];
        target.appendChild(strong);
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
        target.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
}
// ─── Legacy bubble renderer (kept verbatim for sessions.ts) ──────────
function createBubble(message, copyText, plainText = false) {
    const bubble = document.createElement('div');
    bubble.className = `review-bubble role-${message.role}`;
    const header = document.createElement('div');
    header.className = 'review-bubble-header';
    const roleSpan = document.createElement('span');
    roleSpan.textContent = roleLabel(message.role);
    header.appendChild(roleSpan);
    if (copyText && !plainText) {
        const copyButton = document.createElement('button');
        copyButton.className = 'copy-bubble-btn';
        copyButton.title = 'Copy message markdown';
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('class', 'icon');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', 'currentColor');
        icon.setAttribute('stroke-width', '2');
        icon.setAttribute('stroke-linecap', 'round');
        icon.setAttribute('stroke-linejoin', 'round');
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', '9');
        rect.setAttribute('y', '9');
        rect.setAttribute('width', '13');
        rect.setAttribute('height', '13');
        rect.setAttribute('rx', '2');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
        icon.append(rect, path);
        const copyLabel = document.createElement('span');
        copyLabel.textContent = 'Copy';
        copyButton.append(icon, copyLabel);
        copyButton.addEventListener('click', () => {
            copyText(message.text);
            const label = copyButton.querySelector('span');
            if (label)
                label.textContent = 'Copied!';
            copyButton.classList.add('copied');
            setTimeout(() => {
                if (label)
                    label.textContent = 'Copy';
                copyButton.classList.remove('copied');
            }, 2000);
        });
        header.appendChild(copyButton);
    }
    bubble.appendChild(header);
    const content = document.createElement('div');
    content.className = 'review-bubble-content';
    if (plainText) {
        content.textContent = message.text;
    }
    else {
        const parsed = new DOMParser().parseFromString(renderMarkdownSafe(message.text), 'text/html');
        content.replaceChildren(...parsed.body.childNodes);
        highlightCodeIn(content);
    }
    bubble.appendChild(content);
    return bubble;
}
// ─── Structured renderer (Pi-TUI blocks) ─────────────────────────────
/** Stable cache key for one rendered message and its paired tool state. */
function cacheKeyFor(msg, toolResults, toolDiffs) {
    const parts = [msg.role];
    // Envelope markers (Milestone 2) belong in the key so a settled
    // envelope and a clean follow-up share no cached block — the
    // error row must rebuild when stopReason/errorMessage change.
    parts.push(`s:${msg.stopReason ?? ''}`);
    parts.push(`e:${msg.errorMessage ?? ''}`);
    for (const seg of msg.segments) {
        switch (seg.kind) {
            case 'text':
                parts.push(`t:${seg.text}`);
                break;
            case 'thinking':
                parts.push(`T:${seg.text}`);
                break;
            case 'toolCall': {
                const result = toolResults.get(seg.id);
                const diff = toolDiffs.get(seg.id);
                parts.push(`c:${seg.id}:${seg.name}:${JSON.stringify(seg.args)}:${result ? `${result.isError}:${extractTextFromToolResult(result.message)}` : 'pending'}:d:${diff === undefined ? 'none' : JSON.stringify(diff)}`);
                break;
            }
            case 'toolResult':
                parts.push(`r:${seg.toolCallId}:${seg.content}`);
                break;
        }
    }
    return parts.join('|');
}
function extractTextFromToolResult(message) {
    const content = message.content;
    if (typeof content === 'string')
        return content;
    if (Array.isArray(content)) {
        return content
            .map((item) => {
            if (item && typeof item === 'object') {
                const t = item.text;
                if (typeof t === 'string')
                    return t;
            }
            return '';
        })
            .filter(Boolean)
            .join('\n');
    }
    if (content && typeof content === 'object' && !Array.isArray(content)) {
        const t = content.text;
        if (typeof t === 'string')
            return t;
    }
    return '';
}
function collectValidatedToolDiffs(messages, toolResults) {
    const diffs = new Map();
    for (const message of messages) {
        for (const segment of message.segments) {
            if (segment.kind !== 'toolCall' || segment.name !== 'edit')
                continue;
            const diff = validatedToolDiff(toolResults.get(segment.id));
            if (diff !== undefined)
                diffs.set(segment.id, diff);
        }
    }
    return diffs;
}
function buildAssistantMessageBlock(msg, toolResults, toolDiffs, copyText, expanded, messageIndex = 0) {
    const block = document.createElement('div');
    block.className = 'assistant-message';
    let copyTextAggregate = '';
    let hasToolCalls = false;
    for (const seg of msg.segments) {
        if (seg.kind === 'text') {
            const textDiv = document.createElement('div');
            // `markdown-content` opts the parsed markdown into the vendored
            // Pi export styles (pre overflow-x, img max-width, p/h/list
            // spacing). Without it, long lines and images render past the
            // message box. Mirrors Pi's own exporter, which emits
            // `assistant-text markdown-content`.
            textDiv.className = 'assistant-text markdown-content';
            copyTextAggregate += seg.text;
            const parsed = new DOMParser().parseFromString(renderMarkdownSafe(seg.text), 'text/html');
            textDiv.replaceChildren(...parsed.body.childNodes);
            highlightCodeIn(textDiv);
            block.appendChild(textDiv);
        }
        else if (seg.kind === 'thinking') {
            const thinkDiv = document.createElement('div');
            thinkDiv.className = 'thinking-block collapsed';
            const header = document.createElement('div');
            header.className = 'thinking-header';
            const label = document.createElement('span');
            label.className = 'thinking-label';
            label.textContent = 'Thinking';
            const dots = document.createElement('span');
            dots.className = 'thinking-dots';
            dots.setAttribute('aria-hidden', 'true');
            for (let i = 0; i < 3; i++) {
                const d = document.createElement('span');
                d.className = 'thinking-dot';
                d.textContent = '.';
                dots.appendChild(d);
            }
            const left = document.createElement('span');
            left.className = 'thinking-left';
            left.append(label, dots);
            const toggle = document.createElement('span');
            toggle.className = 'thinking-toggle';
            toggle.textContent = '▶';
            toggle.setAttribute('aria-hidden', 'true');
            header.append(left, toggle);
            const thinkText = document.createElement('div');
            thinkText.className = 'thinking-text';
            appendThinkingText(thinkText, seg.text);
            header.addEventListener('click', () => {
                const collapsed = thinkDiv.classList.toggle('collapsed');
                toggle.textContent = collapsed ? '▶' : '▼';
            });
            thinkDiv.append(header, thinkText);
            block.appendChild(thinkDiv);
        }
        else if (seg.kind === 'toolCall') {
            hasToolCalls = true;
            const result = toolResults.get(seg.id);
            // Per-tool error propagation for stopReason error/aborted.
            // When a tool call has no paired result AND the envelope
            // carries an error/abort marker, render the tool block with
            // status='error' and the BARE error text as its output (no
            // "Error: " prefix — pi's interactive-mode.js:2622–2633
            // overwrites errorMessage before the per-tool loop and
            // shows it verbatim in the output slot).
            let status = result
                ? result.isError
                    ? 'error'
                    : 'success'
                : 'pending';
            let output = result
                ? extractTextFromToolResult(result.message)
                : '';
            if (!result &&
                (msg.stopReason === 'error' || msg.stopReason === 'aborted')) {
                status = 'error';
                output = mapAbortErrorText(msg.errorMessage);
            }
            const diff = toolDiffs.get(seg.id);
            const disclosure = expanded
                ? {
                    expanded,
                    messageIndex,
                    cancelled: !result && msg.stopReason === 'aborted',
                }
                : undefined;
            if (seg.name === 'bash') {
                const cmd = typeof seg.args.command === 'string'
                    ? seg.args.command
                    : '';
                block.appendChild(renderBashExecution({
                    disclosure,
                    id: seg.id,
                    command: cmd,
                    status,
                    output,
                    ...(result?.message.details !== undefined
                        ? { details: result.message.details }
                        : {}),
                }));
                copyTextAggregate += `\n\`\`\`bash\n${cmd}\n\`\`\``;
            }
            else {
                block.appendChild(renderToolExecution({
                    disclosure,
                    id: seg.id,
                    name: seg.name,
                    args: seg.args,
                    status,
                    output,
                    ...(diff !== undefined ? { diff } : {}),
                }));
                copyTextAggregate += `\n\`\`\`json\n${JSON.stringify(seg.args, null, 2)}\n\`\`\``;
            }
        }
    }
    // Milestone 3: append a red error row after the partial content
    // when the contract calls for it. Per the behaviour table:
    //   stopReason="length" — always (even with pending tool calls)
    //   stopReason="error"|"aborted" — only when no tool calls
    //     (per-tool propagation owns the surface otherwise)
    const errorText = assistantErrorText(msg);
    if (errorText && (msg.stopReason === 'length' || !hasToolCalls)) {
        const errorDiv = document.createElement('div');
        errorDiv.className = 'assistant-error error-text';
        errorDiv.textContent = errorText;
        block.appendChild(errorDiv);
    }
    if (copyText && copyTextAggregate.trim()) {
        const btn = document.createElement('button');
        btn.className = 'copy-link-btn';
        btn.title = 'Copy message';
        btn.textContent = '⧉';
        btn.addEventListener('click', () => {
            copyText(copyTextAggregate.trim());
            btn.classList.add('copied');
            setTimeout(() => btn.classList.remove('copied'), 2000);
        });
        block.appendChild(btn);
    }
    return block;
}
/**
 * Map pi's raw "Request was aborted" sentinel to the user-facing
 * "Operation aborted" before using it as a per-tool output slot.
 * Mirrors the mapping in assistantErrorText (interactive-mode.js
 * overwrites errorMessage with the sentinel before the per-tool
 * loop); parity requires the same rewrite here.
 */
function mapAbortErrorText(raw) {
    if (typeof raw === 'string' && raw === 'Request was aborted')
        return 'Operation aborted';
    return typeof raw === 'string' && raw ? raw : '';
}
function buildUserMessageBlock(segments, copyText) {
    const block = document.createElement('div');
    block.className = 'user-message';
    // Render every valid text segment in source order. The previous
    // single-segment path used `.find` and silently dropped the rest;
    // structured user messages can carry multiple text segments (e.g.
    // interrupted + resumed input) and all must surface in the DOM.
    for (const seg of segments) {
        const div = document.createElement('div');
        // Same `markdown-content` opt-in as the assistant path; Pi's
        // exporter wraps user text in a bare `markdown-content` div.
        div.className = 'user-text markdown-content';
        const parsed = new DOMParser().parseFromString(renderMarkdownSafe(seg.text), 'text/html');
        div.replaceChildren(...parsed.body.childNodes);
        highlightCodeIn(div);
        block.appendChild(div);
    }
    // Predictable copy text: segments concatenated in source order with no
    // separator, then trimmed. Mirrors the assistant aggregator's no-sep
    // behaviour so a downstream notepad sees the same joined source.
    const copyAggregate = segments
        .map((s) => s.text)
        .join('')
        .trim();
    if (copyText && copyAggregate) {
        const btn = document.createElement('button');
        btn.className = 'copy-link-btn';
        btn.title = 'Copy message';
        btn.textContent = '⧉';
        btn.addEventListener('click', () => {
            copyText(copyAggregate);
            btn.classList.add('copied');
            setTimeout(() => btn.classList.remove('copied'), 2000);
        });
        block.appendChild(btn);
    }
    return block;
}
// ─── Public factory ──────────────────────────────────────────────────
export function createReviewTranscriptView(root, options) {
    root.replaceChildren();
    // Vendored Pi export CSS resets live behind `.pi-export-scope`. Only
    // the structured chat-pi view depends on that scope; the legacy
    // sessions.ts bubble renderer must keep the host page's own CSS
    // untouched, so the class is opt-in via `mode: 'structured'`.
    if (options.mode === 'structured') {
        root.classList.add('pi-export-scope');
    }
    const header = document.createElement('div');
    header.className = 'review-header-bar';
    const left = document.createElement('div');
    left.className = 'review-header-left';
    const title = document.createElement('span');
    title.className = 'review-header-title';
    title.textContent = options.title;
    const coder = document.createElement('span');
    coder.className = 'review-header-coder';
    coder.textContent = options.coder;
    left.append(title, coder);
    header.appendChild(left);
    let refreshButton = null;
    let status = null;
    if (options.refresh) {
        refreshButton = document.createElement('button');
        refreshButton.className = 'review-refresh-btn';
        refreshButton.title = 'Refresh Transcript';
        refreshButton.textContent = 'Refresh';
        header.appendChild(refreshButton);
    }
    else if (options.status) {
        status = document.createElement('span');
        status.className = 'review-header-coder';
        status.textContent = options.status;
        header.appendChild(status);
    }
    root.appendChild(header);
    const contentBody = document.createElement('div');
    contentBody.className = 'review-content-body';
    root.appendChild(contentBody);
    const transcript = document.createElement('div');
    transcript.className = 'review-chat-wrapper';
    contentBody.appendChild(transcript);
    const workingText = options.agent === 'psi' ? 'Psi is working' : 'Pi is working';
    let activeHeader = null;
    let activeTop = null;
    let activeBottom = null;
    if (options.mode === 'structured') {
        activeHeader = document.createElement('div');
        activeHeader.className = 'pi-active-turn';
        const working = document.createElement('span');
        working.className = 'pi-working-label';
        working.textContent = workingText;
        const dots = document.createElement('span');
        dots.className = 'pi-working-dots';
        for (let i = 0; i < 3; i++) {
            const dot = document.createElement('span');
            dot.className = 'pi-working-dot';
            dot.setAttribute('aria-hidden', 'true');
            dots.appendChild(dot);
        }
        const hint = document.createElement('span');
        hint.className = 'pi-working-hint';
        hint.textContent = 'Esc to interrupt';
        activeHeader.append(working, dots, hint);
        // Keep the working row outside the transcript flex column and
        // directly above the chat input bar, which lives below this root.
        // The transcript viewport ends above this status row, while pins
        // remain overlays of the actual scroll viewport.
        root.append(activeHeader);
        activeHeader.classList.add('hidden');
        activeTop = document.createElement('div');
        activeTop.className =
            'pi-active-prompt-overlay pi-active-prompt-top hidden';
        activeBottom = document.createElement('div');
        activeBottom.className =
            'pi-active-prompt-overlay pi-active-prompt-bottom hidden';
        contentBody.append(activeTop, activeBottom);
    }
    const windowSize = options.windowSize ?? DEFAULT_WINDOW_SIZE;
    const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
    // ── Jump-to-bottom (structured mode only) ──
    // Reuses the terminal's `.scroll-to-bottom-btn` styles (web/style.css)
    // so the chat and terminal buttons read as one pattern. Hidden while
    // the DOM window is at the newest page AND scrolled to bottom.
    let jumpBtn = null;
    if (options.mode === 'structured') {
        jumpBtn = document.createElement('button');
        jumpBtn.className = 'scroll-to-bottom-btn hidden';
        jumpBtn.setAttribute('aria-label', 'Jump to bottom');
        jumpBtn.textContent = '↓';
        contentBody.appendChild(jumpBtn);
        jumpBtn.addEventListener('click', () => {
            const newestStart = getNewestStart();
            if (currentStart < newestStart) {
                currentStart = newestStart;
                rebuildStructuredWindow({
                    appendPartial: latestPartial,
                    partialStreaming: latestPartial !== '',
                });
            }
            transcript.scrollTop = transcript.scrollHeight;
            syncJumpButton();
        });
    }
    let following = true;
    function syncJumpButton() {
        if (!jumpBtn)
            return;
        const newestStart = getNewestStart();
        const atBottom = transcript.scrollHeight -
            transcript.scrollTop -
            transcript.clientHeight <=
            SNAP_ZONE_PX;
        if (transcript.clientHeight > 0)
            following = currentStart >= newestStart && atBottom;
        jumpBtn.classList.toggle('hidden', currentStart >= newestStart && atBottom);
    }
    // ── Structured-mode state ──
    let structuredMessages = {
        length: 0,
        slice: () => [],
    };
    let sourceIdentity;
    let sourceLength = 0;
    let searchRevision = 0;
    let activeSearch = null;
    let toolResults = new Map();
    let compactSnapshot = null;
    let liveMessages = null;
    // Latest streaming partial, stashed on every setStructuredMessages
    // paint. Window slides (appendNewer, jump button) rebuild outside it
    // and would otherwise drop the live tail for one paint.
    let latestPartial = '';
    let activeTurn = null;
    // Milestone 3: persistent (within-view) red error row. Phi treats
    // it as ephemeral: it is not in the snapshot/persist surface and
    // is re-applied from this view state on every rebuild. Setting
    // null clears any stale row.
    let ephemeralErrorText = null;
    let currentStart = 0; // index into structuredMessages of the first rendered
    const expandedTools = options.interactive ? new Set() : undefined;
    const cache = new Map();
    function clearActivePromptMarkers(block) {
        delete block.dataset.piActivePromptIndex;
        delete block.dataset.piOptimisticPrompt;
    }
    const startBadge = document.createElement('div');
    startBadge.className = 'review-start-badge';
    startBadge.textContent = 'Start of loaded history';
    startBadge.style.display = 'none';
    transcript.appendChild(startBadge);
    function rebuildStructuredWindow(opts) {
        cancelLiveFrame();
        const totalLen = compactSnapshot
            ? combinedLength()
            : structuredMessages.length;
        const end = Math.min(totalLen, currentStart + windowSize);
        const slice = compactSnapshot
            ? combinedSlice(currentStart, end)
            : structuredMessages.slice(currentStart, end);
        const toolDiffs = collectValidatedToolDiffs(slice.filter((m) => !m.__compaction), toolResults);
        const blocks = [];
        // Tool calls render their result inline (bash-render /
        // tool-render), so a paired toolResult message would duplicate the
        // output as a dim assistant block. Collect rendered call ids once
        // and skip their result messages; orphaned results (call outside
        // the window) still fall through to the dim block.
        const renderedCallIds = new Set();
        for (const msg of slice) {
            if (msg.__compaction)
                continue;
            for (const seg of msg.segments) {
                if (seg.kind === 'toolCall')
                    renderedCallIds.add(seg.id);
            }
        }
        const retainedKeys = new Set();
        for (const [index, msg] of slice.entries()) {
            if (msg.__compaction) {
                const info = msg.info;
                const key = `${currentStart + index}:compaction:${info?.summary ?? ''}`;
                retainedKeys.add(key);
                const cached = cache.get(key);
                const block = cached ?? buildCompactionBlock(info);
                block.dataset.piMessageIndex = String(currentStart + index);
                if (!cached)
                    cache.set(key, block);
                blocks.push(block);
                continue;
            }
            if (msg.role === 'toolResult' &&
                msg.toolCallId &&
                renderedCallIds.has(msg.toolCallId)) {
                continue;
            }
            // The global message index prevents two identical messages from
            // sharing one DOM node; paired result state makes a pending tool
            // call rebuild when its result arrives.
            const key = `${currentStart + index}:${cacheKeyFor(msg, toolResults, toolDiffs)}`;
            retainedKeys.add(key);
            const cached = cache.get(key);
            const block = cached ??
                buildAssistantOrUserBlock(msg, toolDiffs, currentStart + index);
            clearActivePromptMarkers(block);
            block.dataset.piMessageIndex = String(currentStart + index);
            if (!cached)
                cache.set(key, block);
            if (compactSnapshot &&
                currentStart + index < compactSnapshot.messages.length) {
                block.classList.add('compacted-old');
            }
            else {
                block.classList.remove('compacted-old');
            }
            blocks.push(block);
        }
        for (const key of cache.keys()) {
            if (!retainedKeys.has(key))
                cache.delete(key);
        }
        // Virtual "live" assistant message appended when streaming. It
        // lives outside the slice and never enters the settled-message cache.
        if (opts.partialStreaming &&
            opts.appendPartial &&
            (!options.interactive || end === totalLen)) {
            blocks.push(buildLiveAssistantBlock(opts.appendPartial));
        }
        // Milestone 3: persistent (within-view) red error row. Phi
        // treats the row as ephemeral: not in the snapshot/persist
        // surface, re-applied from view state on every repaint. Best-
        // effort placement at the end of the rendered window — a live
        // partial that streams in afterwards may sit above the row
        // until the next rebuild, by design.
        if (ephemeralErrorText) {
            blocks.push(buildEphemeralErrorBlock(ephemeralErrorText));
        }
        if (options.interactive) {
            // Cached rows are already in index order. Detaching them, even
            // to reinsert the same nodes, destroys native selections and focus.
            const focused = document.activeElement;
            const key = focused && transcript.contains(focused)
                ? focused.closest('[data-tool-key]')?.dataset
                    .toolKey
                : undefined;
            const keep = new Set(blocks);
            for (const child of Array.from(transcript.children)) {
                if (child !== startBadge && !keep.has(child))
                    child.remove();
            }
            let previous = startBadge;
            for (const block of blocks) {
                if (previous.nextElementSibling !== block)
                    previous.after(block);
                previous = block;
            }
            if (key && !focused?.isConnected) {
                const row = Array.from(transcript.querySelectorAll('[data-tool-key]')).find((el) => el.dataset.toolKey === key);
                row?.querySelector('[aria-expanded]')?.focus({
                    preventScroll: true,
                });
            }
        }
        else {
            transcript.replaceChildren(startBadge, ...blocks);
        }
        startBadge.style.display = currentStart === 0 ? 'block' : 'none';
        syncActivePromptMarkers();
        syncActiveTurn();
    }
    function buildEphemeralErrorBlock(text) {
        const div = document.createElement('div');
        div.className = 'pi-ephemeral-error error-text';
        div.textContent = text;
        return div;
    }
    function syncActivePromptMarkers() {
        for (const block of transcript.querySelectorAll('[data-pi-active-prompt-index]')) {
            delete block.dataset.piActivePromptIndex;
        }
        for (const block of transcript.querySelectorAll('[data-pi-optimistic-message]')) {
            block.remove();
        }
        // A queued prompt renders its optimistic row without claiming an
        // active turn, so the gate is on pending prompt content, not `active`.
        if (!activeTurn)
            return;
        // Rows for prompts still awaiting confirmation are drawn whatever the
        // active prompt resolved to: once the newest prompt reconciles to a
        // transcript index, an older unconfirmed one must stay on screen.
        // An empty list is authoritative — the fallback only covers a state
        // that carries prompt text and no list at all.
        const pending = activeTurn.outgoing ??
            (activeTurn.promptOrigin === 'optimistic' && activeTurn.promptText
                ? [
                    {
                        text: activeTurn.promptText,
                        stateLabel: activeTurn.stateLabel,
                    },
                ]
                : []);
        for (const item of pending) {
            const optimistic = buildUserMessageBlock([
                {
                    kind: 'text',
                    text: `${item.stateLabel}: ${item.text}`,
                },
            ], undefined);
            optimistic.dataset.piOptimisticMessage = 'true';
            if (item.text === activeTurn.promptText)
                optimistic.dataset.piOptimisticPrompt = 'true';
            transcript.appendChild(optimistic);
        }
        if (typeof activeTurn.promptOrigin === 'number') {
            const block = transcript.querySelector(`[data-pi-message-index="${activeTurn.promptOrigin}"]`);
            if (block)
                block.dataset.piActivePromptIndex = String(activeTurn.promptOrigin);
        }
    }
    function syncActiveTurn() {
        if (!activeHeader || !activeTop || !activeBottom)
            return;
        const state = activeTurn;
        // Milestone 3: retry indicator alone keeps the working row
        // visible. Overlay/marker pins remain gated on `active` —
        // they describe the user's prompt in flight, not provider
        // bookkeeping.
        const showHeader = !!state?.active || !!state?.retry;
        activeHeader.classList.toggle('hidden', !showHeader);
        // Empty the overlays as they hide: a stale copy left in a hidden
        // sibling still reads as chat text to assistive tech and to any
        // consumer of textContent.
        activeTop.classList.add('hidden');
        activeBottom.classList.add('hidden');
        activeTop.replaceChildren();
        activeBottom.replaceChildren();
        // Retry indicator swaps the working label to
        // "Retrying · attempt N of M"; dots + Esc hint stay unchanged.
        // The label is updated BEFORE the active-only early return so
        // a retry-only state (active=false, retry={...}) still mutates
        // the visible text on the just-shown working row.
        const retry = state?.retry;
        if (retry &&
            Number.isFinite(retry.attempt) &&
            Number.isFinite(retry.maxAttempts)) {
            const working = activeHeader.querySelector('.pi-working-label');
            if (working)
                working.textContent = `Retrying · attempt ${retry.attempt} of ${retry.maxAttempts}`;
        }
        else {
            const working = activeHeader.querySelector('.pi-working-label');
            if (working)
                working.textContent = workingText;
        }
        if (!state?.active)
            return;
        activeHeader.setAttribute('aria-label', `${state.stateLabel}. Esc to interrupt`);
        if (options.interactive)
            return;
        const source = typeof state.promptOrigin === 'number'
            ? transcript.querySelector(`[data-pi-active-prompt-index="${state.promptOrigin}"]`)
            : transcript.querySelector('[data-pi-optimistic-prompt="true"]');
        let placement = null;
        if (typeof state.promptOrigin === 'number' &&
            (state.promptOrigin < currentStart ||
                state.promptOrigin >= currentStart + windowSize)) {
            placement = state.promptOrigin < currentStart ? 'top' : 'bottom';
        }
        else if (source) {
            const viewport = transcript.getBoundingClientRect();
            const rect = source.getBoundingClientRect();
            if (rect.bottom <= viewport.top)
                placement = 'top';
            else if (rect.top >= viewport.bottom)
                placement = 'bottom';
        }
        else if (state.promptOrigin === 'optimistic') {
            placement = 'bottom';
        }
        const target = placement === 'top'
            ? activeTop
            : placement === 'bottom'
                ? activeBottom
                : null;
        if (!target)
            return;
        target.replaceChildren();
        const bubble = buildUserMessageBlock([
            {
                kind: 'text',
                text: `${state.stateLabel}: ${state.promptText}`,
            },
        ], undefined);
        bubble.classList.add('pi-active-prompt-copy');
        target.appendChild(bubble);
        target.classList.remove('hidden');
    }
    // Live text is append-only between authoritative message snapshots.
    // Keep settled blocks in place and parse only the unfinished suffix.
    const liveLimit = 16 * 1024;
    let liveFrame = null;
    let liveStart = 0;
    let liveNodes = 0;
    let plainLength = 0;
    function cancelLiveFrame() {
        if (liveFrame !== null)
            cancelAnimationFrame(liveFrame);
        liveFrame = null;
    }
    function renderLiveText(text, partial) {
        if (!options.interactive) {
            text.textContent = partial;
            return;
        }
        if (plainLength && partial.length >= plainLength) {
            text.lastElementChild?.append(partial.slice(plainLength));
            plainLength = partial.length;
            return;
        }
        while (text.childNodes.length > liveNodes)
            text.lastChild?.remove();
        const tail = partial.slice(liveStart);
        const plain = (value) => {
            const span = document.createElement('span');
            span.className = 'pi-live-tail';
            span.textContent = value;
            text.append(span);
        };
        if (tail.length > liveLimit ||
            new TextEncoder().encode(tail).length > liveLimit) {
            plain(tail);
            plainLength = partial.length;
            return;
        }
        // A blank line can finish a block, but never split an open fence.
        let fence = '', open = -1, boundary = 0;
        for (const match of tail.matchAll(/^ {0,3}(`{3,}|~{3,}).*$|^\n/gm)) {
            if (!match[1]) {
                if (!fence)
                    boundary = match.index + 1;
                continue;
            }
            if (!fence) {
                fence = match[1];
                open = match.index;
            }
            else if (match[1].startsWith(fence) &&
                match[0].trim() === match[1]) {
                fence = '';
                open = -1;
            }
        }
        const append = (value) => {
            if (!value)
                return;
            try {
                const parsed = new DOMParser().parseFromString(renderMarkdownSafe(value), 'text/html');
                highlightCodeIn(parsed.body);
                text.append(...parsed.body.childNodes);
            }
            catch {
                plain(value);
            }
        };
        if (boundary) {
            append(tail.slice(0, boundary));
            liveNodes = text.childNodes.length;
            liveStart += boundary;
        }
        append(tail.slice(boundary, open < 0 ? undefined : open));
        if (open >= 0)
            plain(tail.slice(open));
    }
    /** Build the streaming virtual assistant block (not cached). */
    function buildLiveAssistantBlock(partial) {
        const block = document.createElement('div');
        block.className = 'assistant-message pi-streaming';
        const text = document.createElement('div');
        text.className = 'assistant-text pi-partial';
        liveStart = liveNodes = plainLength = 0;
        if (options.interactive)
            text.classList.add('markdown-content');
        renderLiveText(text, partial);
        block.appendChild(text);
        return block;
    }
    /**
     * Locate the streaming live block if it is currently rendered inside
     * the transcript. The block is always appended as the last child of
     * `transcript` by `rebuildStructuredWindow`, so the live block is the
     * last descendant matching `.pi-streaming`.
     */
    function findLiveAssistantBlock() {
        return transcript.querySelector(':scope > .assistant-message.pi-streaming');
    }
    /**
     * Update only the streaming live block. Never rebuilds the
     * transcript or looks up tool results. An empty
     * `partial` removes the live block if present; otherwise the block
     * is lazily created or its `.pi-partial` text content is mutated.
     *
     * Bottom-stick: when the user was at the bottom before the update,
     * the view re-anchors to the bottom; otherwise the scroll position
     * is preserved so a reader who scrolled up keeps their place.
     *
     * Updates `latestPartial` so subsequent window slides
     * (prependOlder / appendNewer / jump) can re-create the live block
     * with the latest text.
     */
    function setStructuredPartial(partial) {
        latestPartial = partial;
        if (options.interactive && partial) {
            if (currentStart < getNewestStart() || liveFrame !== null)
                return;
            const frame = requestAnimationFrame(() => {
                if (liveFrame !== frame)
                    return;
                liveFrame = null;
                paintPartial(latestPartial);
            });
            liveFrame = frame;
            return;
        }
        cancelLiveFrame();
        paintPartial(partial);
    }
    function paintPartial(partial) {
        const existing = findLiveAssistantBlock();
        if (partial === '') {
            if (existing)
                existing.remove();
            syncJumpButton();
            return;
        }
        const { wasAtBottom } = snapScroll();
        if (existing) {
            const textNode = existing.querySelector('.assistant-text.pi-partial');
            if (textNode)
                renderLiveText(textNode, partial);
        }
        else {
            const live = buildLiveAssistantBlock(partial);
            transcript.appendChild(live);
        }
        if (wasAtBottom) {
            transcript.scrollTop = transcript.scrollHeight;
            if (!options.interactive)
                requestAnimationFrame(() => {
                    transcript.scrollTop = transcript.scrollHeight;
                });
        }
        syncJumpButton();
    }
    function buildAssistantOrUserBlock(msg, toolDiffs, messageIndex) {
        if (msg.role === 'user') {
            const texts = msg.segments.filter((s) => s.kind === 'text');
            if (texts.length > 0) {
                return buildUserMessageBlock(texts, options.copyText);
            }
            // No text segment for user (rare): emit empty user block.
            const empty = document.createElement('div');
            empty.className = 'user-message';
            return empty;
        }
        if (msg.role === 'toolResult') {
            // Standalone toolResult messages without a paired call: render
            // as a dim assistant block. Pairing lives in the assistant
            // branch above (bash-render takes the result inline).
            const text = msg.segments
                .filter((s) => s.kind === 'text')
                .map((s) => (s.kind === 'text' ? s.text : ''))
                .join('\n');
            const block = document.createElement('div');
            block.className = 'assistant-message';
            const textDiv = document.createElement('div');
            textDiv.className = 'assistant-text';
            textDiv.textContent = text;
            block.appendChild(textDiv);
            return block;
        }
        return buildAssistantMessageBlock(msg, toolResults, toolDiffs, options.copyText, expandedTools, messageIndex);
    }
    function buildCompactionBlock(info) {
        const wrap = document.createElement('div');
        wrap.className = 'compaction-block';
        const line = document.createElement('div');
        line.className = 'compaction-divider';
        const kept = info?.kept ?? '?';
        const from = info?.from ?? '?';
        line.textContent = `— Compacted ${from} → ${kept} —`;
        wrap.appendChild(line);
        if (info?.summary) {
            const sum = document.createElement('div');
            sum.className = 'compaction-summary markdown-content';
            const parsed = new DOMParser().parseFromString(renderMarkdownSafe(String(info.summary)), 'text/html');
            sum.replaceChildren(...parsed.body.childNodes);
            highlightCodeIn(sum);
            wrap.appendChild(sum);
        }
        return wrap;
    }
    function combinedSlice(start, end) {
        if (!compactSnapshot || !liveMessages)
            return structuredMessages.slice(start, end);
        const snapLen = compactSnapshot.messages.length;
        const divider = 1;
        const total = snapLen + divider + liveMessages.length;
        const out = [];
        for (let i = start; i < end && i < total; i++) {
            if (i < snapLen)
                out.push(compactSnapshot.messages[i]);
            else if (i === snapLen)
                out.push({
                    __compaction: true,
                    info: compactSnapshot,
                });
            else
                out.push(liveMessages[i - snapLen - divider]);
        }
        return out;
    }
    function combinedLength() {
        if (!compactSnapshot || !liveMessages)
            return structuredMessages.length;
        return compactSnapshot.messages.length + 1 + liveMessages.length;
    }
    function isCurrentSearch(run) {
        return activeSearch === run && run.revision === searchRevision;
    }
    function publishSearch(run) {
        if (!isCurrentSearch(run))
            return;
        try {
            run.listener({
                revision: run.revision,
                results: [...run.results],
                scanned: run.scanned,
                complete: run.complete,
                capped: run.capped,
                failed: run.failed,
            });
        }
        catch {
            // A closed search surface cannot interrupt transcript updates.
        }
    }
    function newSearchRun(owner, query, listener) {
        return {
            owner,
            query,
            revision: searchRevision,
            pattern: new RegExp(escapeSearchQuery(query), 'iu'),
            listener,
            results: [],
            scanned: 0,
            complete: false,
            capped: false,
            failed: false,
            scanning: false,
            toolCalls: new Map(),
        };
    }
    async function findMessageSnippet(message, run) {
        const isCurrent = () => isCurrentSearch(run);
        const segments = Array.isArray(message.segments)
            ? message.segments
            : [];
        for (const segment of segments) {
            if (!isCurrent())
                return null;
            if (segment.kind === 'text' || segment.kind === 'thinking') {
                const match = await findTextSnippet(segment.text, run.pattern, run.query, isCurrent);
                if (match !== null)
                    return { snippet: match };
            }
            else if (segment.kind === 'toolCall') {
                const snippet = (await findTextSnippet(segment.name, run.pattern, run.query, isCurrent)) ??
                    (await findJsonSnippet(segment.args, run.pattern, run.query, isCurrent));
                if (snippet !== null)
                    return { snippet, toolCallId: segment.id };
            }
            else if (segment.kind === 'toolResult') {
                const resultMatch = await findTextSnippet(segment.content, run.pattern, run.query, isCurrent);
                if (resultMatch !== null)
                    return { snippet: resultMatch };
            }
        }
        const errorText = assistantErrorText(message);
        if (!errorText)
            return null;
        const snippet = await findTextSnippet(errorText, run.pattern, run.query, isCurrent);
        return snippet === null ? null : { snippet };
    }
    async function scanSearch(run) {
        if (run.scanning || !isCurrentSearch(run) || run.failed || run.capped)
            return;
        run.scanning = true;
        try {
            await searchTaskBoundary();
            while (isCurrentSearch(run)) {
                const total = combinedLength();
                if (run.scanned >= total) {
                    run.complete = true;
                    publishSearch(run);
                    return;
                }
                const start = run.scanned;
                const end = Math.min(total, start + SEARCH_BATCH_SIZE);
                const batch = combinedSlice(start, end);
                if (batch.length === 0) {
                    run.failed = true;
                    publishSearch(run);
                    return;
                }
                for (let offset = 0; offset < batch.length; offset++) {
                    if (!isCurrentSearch(run))
                        return;
                    const combinedIndex = start + offset;
                    const message = batch[offset];
                    const compaction = message;
                    let snippet = null;
                    let toolCallId;
                    let kind = 'message';
                    if (compaction.__compaction) {
                        if (typeof compaction.info?.summary === 'string') {
                            snippet = await findTextSnippet(compaction.info.summary, run.pattern, run.query, () => isCurrentSearch(run));
                            kind = 'summary';
                        }
                    }
                    else {
                        for (const segment of message.segments ?? []) {
                            if (segment.kind === 'toolCall' && segment.id)
                                run.toolCalls.set(segment.id, combinedIndex);
                        }
                        const match = await findMessageSnippet(message, run);
                        snippet = match?.snippet ?? null;
                        toolCallId = match?.toolCallId;
                    }
                    run.scanned = combinedIndex + 1;
                    if (snippet !== null) {
                        const pairedCallIndex = !compaction.__compaction &&
                            message.role === 'toolResult' &&
                            message.toolCallId
                            ? run.toolCalls.get(message.toolCallId)
                            : undefined;
                        if (pairedCallIndex !== undefined)
                            toolCallId = message.toolCallId;
                        run.results.push({
                            revision: run.revision,
                            combinedIndex: pairedCallIndex ?? combinedIndex,
                            ...(toolCallId ? { toolCallId } : {}),
                            kind,
                            snippet,
                        });
                        if (run.results.length >= SEARCH_RESULT_LIMIT) {
                            run.capped = true;
                            publishSearch(run);
                            return;
                        }
                    }
                }
                publishSearch(run);
                await searchTaskBoundary();
            }
        }
        catch {
            if (isCurrentSearch(run)) {
                run.failed = true;
                publishSearch(run);
            }
        }
        finally {
            run.scanning = false;
        }
    }
    function invalidateSearchIndexes() {
        searchRevision++;
        const previous = activeSearch;
        if (!previous)
            return;
        const restarted = newSearchRun(previous.owner, previous.query, previous.listener);
        activeSearch = restarted;
        publishSearch(restarted);
        void scanSearch(restarted);
    }
    function resumeSearchAfterGrowth() {
        const run = activeSearch;
        if (!run || run.capped || run.failed)
            return;
        if (run.scanned >= combinedLength())
            return;
        run.complete = false;
        publishSearch(run);
        void scanSearch(run);
    }
    function startStructuredSearch(query, listener) {
        activeSearch = null;
        if (!query) {
            listener({
                revision: searchRevision,
                results: [],
                scanned: 0,
                complete: true,
                capped: false,
                failed: false,
            });
            return () => { };
        }
        const owner = {};
        const run = newSearchRun(owner, query, listener);
        activeSearch = run;
        publishSearch(run);
        void scanSearch(run);
        return () => {
            if (activeSearch?.owner === owner)
                activeSearch = null;
        };
    }
    function cancelStructuredSearch() {
        activeSearch = null;
    }
    function getNewestStart() {
        const total = compactSnapshot
            ? combinedLength()
            : structuredMessages.length;
        return Math.max(0, total - windowSize);
    }
    function snapScroll() {
        // Snap-to-bottom detection uses a slightly more generous threshold
        // than the scroll-near-top prepending trigger so the view sticks
        // to the bottom under hand jitter but still detaches when the
        // user scrolls up by more than ~one row.
        const wasAtBottom = transcript.scrollHeight -
            transcript.scrollTop -
            transcript.clientHeight <=
            SNAP_ZONE_PX;
        return {
            wasAtBottom: options.interactive && !transcript.clientHeight
                ? following
                : wasAtBottom,
            preHeight: transcript.scrollHeight,
        };
    }
    // Prefer the first visible surviving row. A pending tool can change
    // identity when its result arrives, so keep visible neighbors too.
    function captureReader() {
        const top = transcript.scrollTop;
        const viewport = transcript.getBoundingClientRect();
        const rows = [];
        for (const row of transcript.querySelectorAll('[data-pi-message-index]')) {
            const rect = row.getBoundingClientRect();
            if (rect.top >= viewport.bottom)
                break;
            if (rect.bottom > viewport.top)
                rows.push({ row, y: rect.top - viewport.top });
        }
        return () => {
            const anchor = rows.find(({ row }) => transcript.contains(row));
            if (anchor) {
                const y = anchor.row.getBoundingClientRect().top -
                    transcript.getBoundingClientRect().top;
                transcript.scrollTop += y - anchor.y;
            }
            else if (transcript.clientHeight) {
                transcript.scrollTop = top;
            }
        };
    }
    function applyScrollAnchor(snap, delta) {
        if (snap.wasAtBottom) {
            transcript.scrollTop = transcript.scrollHeight;
        }
        else {
            transcript.scrollTop = Math.max(0, transcript.scrollTop + delta);
        }
    }
    // ── Scroll handler (forward-references the view's prependOlder) ──
    const onScroll = () => {
        if (transcript.scrollTop <= SCROLL_NEAR_TOP_PX) {
            view.prependOlder(pageSize);
        }
        else if (transcript.scrollHeight -
            transcript.scrollTop -
            transcript.clientHeight <=
            SCROLL_NEAR_BOTTOM_PX) {
            view.appendNewer(pageSize);
        }
        syncJumpButton();
        syncActiveTurn();
    };
    transcript.addEventListener('scroll', onScroll);
    const resize = options.interactive && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!transcript.clientHeight)
                return;
            if (following && currentStart === getNewestStart())
                transcript.scrollTop = transcript.scrollHeight;
            syncJumpButton();
        })
        : null;
    resize?.observe(transcript);
    // ── Public surface ──
    const view = {
        root,
        title,
        contentBody,
        transcript,
        status,
        refreshButton,
        dispose() {
            cancelLiveFrame();
            resize?.disconnect();
            transcript.removeEventListener('scroll', onScroll);
            cancelStructuredSearch();
        },
        setMessages(messages, partial = '') {
            // Legacy path — unchanged from prior implementation.
            if (!transcript.isConnected)
                contentBody.replaceChildren(transcript);
            transcript.replaceChildren(startBadge);
            for (const message of messages) {
                transcript.appendChild(createBubble(message, options.copyText));
            }
            if (partial) {
                transcript.appendChild(createBubble({ role: 'assistant', text: `${partial}▌` }, undefined, true));
            }
            startBadge.style.display = 'none';
            transcript.scrollTop = transcript.scrollHeight;
        },
        showEmpty() {
            if (!transcript.isConnected)
                contentBody.replaceChildren(transcript);
            transcript.replaceChildren(startBadge);
            startBadge.style.display = 'none';
            const empty = document.createElement('div');
            empty.className = 'review-empty';
            empty.textContent = 'No messages found in this session.';
            transcript.appendChild(empty);
        },
        setStructuredMessages(messages, partial, results) {
            const sourceRaw = asSource(messages);
            const stablePrefix = sourceRaw.identity !== undefined &&
                sourceRaw.identity === sourceIdentity &&
                sourceRaw.length >= sourceLength;
            const sourceGrew = stablePrefix && sourceRaw.length > sourceLength;
            sourceIdentity = sourceRaw.identity;
            sourceLength = sourceRaw.length;
            let source = sourceRaw;
            let sourceArr = null;
            if (compactSnapshot) {
                sourceArr = sourceRaw.slice(0, sourceRaw.length);
                const snapIds = compactSnapshot.ids;
                const filtered = sourceArr.filter((m) => !m?.id ||
                    !snapIds.has(m.id));
                if (filtered.length !==
                    sourceArr.length) {
                    source = asSource(filtered);
                    sourceArr = filtered;
                }
            }
            const previousTotal = compactSnapshot
                ? combinedLength()
                : structuredMessages.length;
            const previousNewestStart = Math.max(0, previousTotal - windowSize);
            const wasAtNewest = currentStart === previousNewestStart;
            const snap = snapScroll();
            const reading = options.interactive &&
                previousTotal > 0 &&
                !(wasAtNewest && snap.wasAtBottom);
            const restore = reading ? captureReader() : null;
            if (compactSnapshot) {
                liveMessages = (sourceArr ??
                    source.slice(0, source.length));
                structuredMessages = source;
            }
            else {
                structuredMessages = source;
            }
            toolResults = results;
            latestPartial = partial;
            if (stablePrefix) {
                if (sourceGrew)
                    resumeSearchAfterGrowth();
            }
            else {
                invalidateSearchIndexes();
            }
            const newestTotal = compactSnapshot
                ? combinedLength()
                : source.length;
            const newestStart = Math.max(0, newestTotal - windowSize);
            const curLen = sourceArr
                ? sourceArr.length
                : source.length;
            if (!reading && (wasAtNewest || curLen < previousTotal)) {
                currentStart = newestStart;
            }
            else {
                currentStart = Math.min(currentStart, newestStart);
            }
            rebuildStructuredWindow({
                appendPartial: partial,
                partialStreaming: partial !== '',
            });
            if (options.interactive) {
                following = !reading;
                if (restore)
                    restore();
                else
                    transcript.scrollTop = transcript.scrollHeight;
                syncJumpButton();
                return;
            }
            const delta = transcript.scrollHeight - snap.preHeight;
            applyScrollAnchor(snap, delta);
            const effectiveLen = compactSnapshot
                ? combinedLength()
                : source.length;
            if (wasAtNewest && effectiveLen > previousTotal) {
                const nearBottom = transcript.scrollHeight -
                    transcript.scrollTop -
                    transcript.clientHeight <=
                    SNAP_ZONE_PX * 1.5;
                if (nearBottom || snap.wasAtBottom) {
                    transcript.scrollTop = transcript.scrollHeight;
                }
                else {
                    requestAnimationFrame(() => {
                        transcript.scrollTop = transcript.scrollHeight;
                    });
                }
            }
            syncJumpButton();
        },
        setStructuredPartial(partial) {
            setStructuredPartial(partial);
        },
        setActiveTurn(state) {
            activeTurn = state;
            syncActivePromptMarkers();
            syncActiveTurn();
        },
        setEphemeralError(text) {
            // Milestone 3: toggle the persistent (within-view) red
            // error row. Phi treats the row as ephemeral: not in the
            // snapshot/persist surface. The row survives the next
            // repaint because rebuildStructuredWindow re-appends it
            // from view state.
            ephemeralErrorText = text;
            // Mutate the DOM directly when a transcript is already
            // rendered; otherwise the next rebuild will pick the
            // updated state up. Avoids a full repaint for the
            // common case where only the row toggles.
            const existing = transcript.querySelector('.pi-ephemeral-error');
            if (text === null) {
                if (existing)
                    existing.remove();
                return;
            }
            if (existing) {
                existing.textContent = text;
                return;
            }
            transcript.appendChild(buildEphemeralErrorBlock(text));
        },
        getStructuredMessages() {
            if (compactSnapshot) {
                const all = combinedSlice(0, combinedLength());
                return all.filter((m) => !m
                    .__compaction);
            }
            return structuredMessages.slice(0, structuredMessages.length);
        },
        searchStructured(query, onUpdate) {
            return startStructuredSearch(query, onUpdate);
        },
        revealSearchResult(result) {
            if (options.mode !== 'structured' ||
                result.revision !== searchRevision ||
                result.combinedIndex < 0 ||
                result.combinedIndex >= combinedLength())
                return false;
            currentStart = Math.max(0, Math.min(result.combinedIndex - Math.floor(windowSize / 2), Math.max(0, combinedLength() - windowSize)));
            rebuildStructuredWindow({
                appendPartial: latestPartial,
                partialStreaming: latestPartial !== '',
            });
            let target = transcript.querySelector(`[data-pi-message-index="${result.combinedIndex}"]`);
            if (!target)
                return false;
            if (result.toolCallId && options.interactive) {
                const tool = Array.from(target.querySelectorAll('[data-tool-id]')).find((el) => el.dataset.toolId === result.toolCallId);
                if (!tool)
                    return false;
                tool.querySelector('[aria-expanded="false"]')?.click();
                target = tool;
                const query = activeSearch?.query.toLowerCase();
                if (query) {
                    const match = Array.from(tool.querySelectorAll('.tool-output > div, .tool-output pre, .tool-diff > div')).find((line) => line.textContent?.toLowerCase().includes(query));
                    if (match)
                        target = match;
                }
            }
            const targetRect = target.getBoundingClientRect();
            const transcriptRect = transcript.getBoundingClientRect();
            transcript.scrollTop = Math.max(0, transcript.scrollTop +
                targetRect.top -
                transcriptRect.top -
                transcript.clientHeight / 2 +
                target.clientHeight / 2);
            syncJumpButton();
            return true;
        },
        cancelSearch() {
            cancelStructuredSearch();
        },
        hasCompactSnapshot() {
            return !!compactSnapshot;
        },
        setCompactSnapshot(snapshot) {
            if (!snapshot || !Array.isArray(snapshot.messages)) {
                compactSnapshot = null;
                liveMessages = null;
                cache.clear();
                invalidateSearchIndexes();
                return;
            }
            const msgs = snapshot.messages;
            const ids = snapshot.ids instanceof Set
                ? snapshot.ids
                : new Set(msgs
                    .map((m) => m.id)
                    .filter(Boolean));
            compactSnapshot = {
                messages: msgs,
                ids,
                summary: snapshot.summary ?? null,
                from: snapshot.from ?? msgs.length,
                kept: snapshot.kept ?? null,
                at: snapshot.at ?? Date.now(),
            };
            liveMessages = [];
            currentStart = Math.max(0, compactSnapshot.messages.length + 1 - windowSize);
            cache.clear();
            invalidateSearchIndexes();
        },
        clearCompactSnapshot() {
            expandedTools?.clear();
            compactSnapshot = null;
            liveMessages = null;
            cache.clear();
            invalidateSearchIndexes();
            rebuildStructuredWindow({
                appendPartial: latestPartial,
                partialStreaming: latestPartial !== '',
            });
        },
        async loadCompactSnapshotFromFile(opts) {
            const fetchImpl = opts?.fetchImpl ?? fetch;
            let sessionPath = opts?.sessionPath ?? null;
            if (!sessionPath && opts?.cwd) {
                try {
                    const res = await fetchImpl(`/api/sessions?coder=pi&cwd=${encodeURIComponent(opts.cwd)}`);
                    if (res.ok) {
                        const data = await res.json();
                        const sessions = Array.isArray(data
                            ?.sessions)
                            ? data.sessions
                            : Array.isArray(data)
                                ? data
                                : [];
                        const match = sessions[0];
                        if (match?.path)
                            sessionPath = match.path;
                        else if (match?.file)
                            sessionPath = match.file;
                    }
                }
                catch { }
            }
            if (!sessionPath)
                return false;
            try {
                const res = await fetchImpl(`/api/fs/read?path=${encodeURIComponent(sessionPath)}`);
                if (!res.ok)
                    return false;
                const text = await res.text();
                const lines = text.split('\n').filter(Boolean);
                const old = [];
                const liveIds = new Set((liveMessages ??
                    structuredMessages.slice(0, structuredMessages.length))
                    .map((m) => m.id)
                    .filter(Boolean));
                const snapIds = compactSnapshot?.ids ?? new Set();
                let compactionSummary = null;
                for (const line of lines) {
                    try {
                        const entry = JSON.parse(line);
                        if (entry.type === 'compaction') {
                            compactionSummary =
                                entry.summary ?? entry.data?.summary ?? null;
                            continue;
                        }
                        if (entry.type !== 'message' && entry.type !== 'custom')
                            continue;
                        if (entry.type === 'custom' &&
                            entry.customType !== 'pi-compaction')
                            continue;
                        const msg = (entry.message ??
                            entry.data?.message ??
                            entry.data);
                        if (!msg?.id)
                            continue;
                        if (liveIds.has(msg.id) || snapIds.has(msg.id))
                            continue;
                        const structured = Array.isArray(msg.segments)
                            ? msg
                            : renderTranscriptStructured([
                                msg,
                            ])[0];
                        if (structured)
                            old.push({
                                ...structured,
                                id: msg.id,
                            });
                    }
                    catch { }
                }
                if (old.length === 0)
                    return false;
                if (!compactSnapshot) {
                    compactSnapshot = {
                        messages: old,
                        ids: new Set(old
                            .map((m) => m.id)
                            .filter(Boolean)),
                        summary: compactionSummary,
                        from: old.length + (liveMessages?.length ?? 0),
                        kept: liveMessages?.length ?? structuredMessages.length,
                        at: Date.now(),
                    };
                    liveMessages = (liveMessages ??
                        structuredMessages.slice(0, structuredMessages.length));
                }
                else {
                    const existingIds = compactSnapshot.ids;
                    const add = old.filter((m) => !existingIds.has(m.id));
                    if (add.length) {
                        compactSnapshot.messages = [
                            ...add,
                            ...compactSnapshot.messages,
                        ];
                        for (const m of add)
                            existingIds.add(m.id);
                    }
                    else
                        return false;
                }
                invalidateSearchIndexes();
                const preHeight = transcript.scrollHeight;
                currentStart = 0;
                rebuildStructuredWindow({
                    appendPartial: latestPartial,
                    partialStreaming: latestPartial !== '',
                });
                const delta = transcript.scrollHeight - preHeight;
                transcript.scrollTop = Math.max(0, transcript.scrollTop + delta);
                syncJumpButton();
                return true;
            }
            catch {
                return false;
            }
        },
        prependOlder(count) {
            const _totalLen = compactSnapshot
                ? combinedLength()
                : structuredMessages.length;
            if (currentStart === 0)
                return false;
            const newStart = Math.max(0, currentStart - count);
            if (newStart === currentStart)
                return false;
            const preHeight = transcript.scrollHeight;
            const restore = options.interactive ? captureReader() : null;
            currentStart = newStart;
            rebuildStructuredWindow({
                appendPartial: latestPartial,
                partialStreaming: latestPartial !== '',
            });
            const delta = transcript.scrollHeight - preHeight;
            if (restore)
                restore();
            else
                transcript.scrollTop = Math.max(0, transcript.scrollTop + delta);
            syncJumpButton();
            return true;
        },
        appendNewer(count) {
            if (count <= 0)
                return false;
            const newestStart = getNewestStart();
            if (currentStart >= newestStart)
                return false;
            const newStart = Math.min(newestStart, currentStart + count);
            if (newStart === currentStart)
                return false;
            // Boundary-top anchoring: tag the current last rendered block
            // before the rebuild. Cache keys use the GLOBAL message index
            // and paired tool state, so the tagged node survives the
            // rebuild via cache reuse (same index → same cached DOM node).
            // The anchor must be a settled block: the live partial
            // (`.pi-streaming`) is rebuilt from scratch every paint and
            // never survives the slide, so skip it when it is last.
            let anchor = transcript.lastElementChild;
            while (anchor &&
                (!(anchor instanceof HTMLElement) ||
                    anchor.classList.contains('pi-streaming'))) {
                anchor = anchor.previousElementSibling;
            }
            if (anchor instanceof HTMLElement)
                anchor.dataset.appendAnchor = '';
            currentStart = newStart;
            rebuildStructuredWindow({
                appendPartial: latestPartial,
                partialStreaming: latestPartial !== '',
            });
            const restored = anchor instanceof HTMLElement ? anchor : null;
            // Containment against the transcript, not isConnected: the
            // view may legitimately run detached (tests; pre-mount paint).
            if (restored && transcript.contains(restored)) {
                // Place the previously-last message at the viewport top so
                // the newly revealed page flows beneath it — the reading
                // continuation. Far-from-bottom position also prevents the
                // scroll event from re-triggering appendNewer (no cascade).
                const tr = transcript.getBoundingClientRect().top;
                transcript.scrollTop =
                    restored.getBoundingClientRect().top -
                        tr +
                        transcript.scrollTop;
                delete restored.dataset.appendAnchor;
            }
            syncJumpButton();
            return true;
        },
    };
    return view;
}
