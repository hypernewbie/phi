// Slash-command autocomplete for the shared web composer. One menu per
// TabManager, anchored above the staged-input textarea as an absolutely
// positioned overlay: opening, filtering, accepting, and dismissing it
// must never change composer bounds, terminal bounds, or the xterm grid,
// and must never send a resize frame.
//
// Two sources feed the rows:
//  - Baked-in interactive commands for Pi and Psi PTY panes. They work
//    with no bridge, no network, and no startup delay.
//  - One bounded startup lookup per pane object. It never blocks typing,
//    completion, or sending, and it never retries: not after a timeout,
//    not after invalidation, not on reconnect.
//
// Enter and Tab stage the selected name only; a separate Enter uses the
// ordinary submit path. Argument hints are display text, not completions.
// Rows render as text, never HTML.

import { piBridgeCapable } from './terminal.js';

// Native Pi 1.5.0 autocomplete copy. The display description includes
// any argument hint; the invocation name never does.
export const PI_BUILTIN_COMMANDS: ReadonlyArray<{
    name: string;
    description: string;
}> = [
    { name: 'settings', description: 'Open settings menu' },
    {
        name: 'model',
        description: '<provider/model> — Select model (opens selector UI)',
    },
    { name: 'tree', description: 'Navigate session tree (switch branches)' },
    { name: 'thinking', description: '<level> — Set thinking level' },
    {
        name: 'scoped-models',
        description: 'Enable/disable models for Ctrl+P cycling',
    },
    {
        name: 'export',
        description:
            'Export session (HTML default, or specify path: .html/.jsonl)',
    },
    {
        name: 'import',
        description:
            'Import a JSONL session, preserving its ID and working directory',
    },
    {
        name: 'share',
        description: 'Share session via a Radius artifact or a GitHub gist',
    },
    {
        name: 'bug',
        description: '<description> — Report a bug to the Pi developers',
    },
    { name: 'copy', description: 'Copy last agent message to clipboard' },
    { name: 'name', description: 'Set session display name' },
    { name: 'session', description: 'Show session info and stats' },
    { name: 'changelog', description: 'Show changelog entries' },
    { name: 'hotkeys', description: 'Show all keyboard shortcuts' },
    {
        name: 'fork',
        description: 'Create a new fork from a previous user message',
    },
    {
        name: 'clone',
        description: 'Duplicate the current session at the current position',
    },
    {
        name: 'trust',
        description: 'Save project trust decision for future sessions',
    },
    {
        name: 'login',
        description: '<provider> — Configure provider authentication',
    },
    { name: 'logout', description: 'Remove provider authentication' },
    { name: 'new', description: 'Start a new session' },
    { name: 'compact', description: 'Manually compact the session context' },
    { name: 'resume', description: 'Resume another session' },
    {
        name: 'reload',
        description:
            'Reload keybindings, extensions, skills, prompts, themes, and context files',
    },
    { name: 'quit', description: 'Quit pi' },
];

// Native Psi 0.5.1 (7531c70) autocomplete copy, including the default
// embedded commands. Skills are loaded live.
const PSI_BUILTIN_COMMANDS: ReadonlyArray<{
    name: string;
    description: string;
}> = [
    { name: 'settings', description: 'Open settings menu' },
    {
        name: 'trust',
        description: 'Save project trust decision for future sessions',
    },
    {
        name: 'login',
        description: '[provider] — Configure provider authentication',
    },
    {
        name: 'logout',
        description: 'Remove a stored API key or OAuth credential',
    },
    {
        name: 'model',
        description: '<provider/model> — Select model (opens selector UI)',
    },
    { name: 'thinking', description: '<level> — Set thinking level' },
    { name: 'name', description: 'Set session display name' },
    { name: 'session', description: 'Show session info and stats' },
    { name: 'hotkeys', description: 'Show all keyboard shortcuts' },
    {
        name: 'clone',
        description: 'Duplicate the current session at the current position',
    },
    { name: 'new', description: 'Start a new session' },
    { name: 'compact', description: 'Manually compact the session context' },
    { name: 'dequeue', description: 'Restore queued messages to the editor' },
    { name: 'b', description: 'Request another response without a new prompt' },
    {
        name: 'bump',
        description: 'Request another response without a new prompt',
    },
    { name: 'resume', description: 'Resume another session' },
    {
        name: 'reload',
        description:
            'Reload themes, display settings, prompt inputs, skills, queue modes, the local model catalog, and MCP configuration',
    },
    { name: 'mcp', description: 'Show MCP server and tool status' },
    { name: 'quit', description: 'Quit psi' },
    { name: 'ac', description: 'adaptive automatic compaction controls' },
    { name: 'autocompact', description: 'alias for /ac' },
    {
        name: 'loop',
        description:
            'repeat work until the goal is confirmed, N passes, or the user stops',
    },
    { name: 'loop-stop', description: 'stop the active loop' },
];

// Catalog bounds. Byte limits are UTF-8, measured on the fields the
// bridge sends, before the `skill:` prefix is added.
export const SLASH_CATALOG_MAX_ENTRIES = 200;
export const SLASH_NAME_MAX_BYTES = 128;
export const SLASH_DESCRIPTION_MAX_BYTES = 256;
export const SLASH_VISIBLE_ROWS = 30;
export const SLASH_LOOKUP_TIMEOUT_MS = 2000;
export const SLASH_STARTUP_WINDOW_MS = 5000;

export interface SlashCommandEntry {
    /** Invocation name without the leading slash, e.g. `skill:demo-skill`. */
    name: string;
    description: string;
    /** True when the row came from the startup lookup, false when baked in. */
    live: boolean;
}

export interface SlashBridgeView {
    state?: string;
    connected?: boolean;
    capabilities?: string[];
    process_id?: string | null;
    generation?: string;
}

export interface SlashCatalogState {
    /** `armed` waits for a ready bridge inside the startup window. */
    status: 'armed' | 'pending' | 'done';
    /** Epoch ms. The lookup never starts or commits after this point. */
    deadline: number;
    paneId: string;
    /** Identity fence: the reply must still belong to this triple. */
    socket: unknown;
    processId: string;
    generation: string;
    controller: AbortController | null;
    timer: ReturnType<typeof setTimeout> | null;
    entries: SlashCommandEntry[];
    /**
     * Live source chosen once at dispatch: a native Pi peer that
     * negotiated pi.commands.v1 serves its full catalog; every other
     * peer, including Psi, uses the skills route. A failed route is
     * never re-probed through the other one.
     */
    route: 'commands' | 'skills' | '';
}

export interface SlashTabLike {
    paneId: string;
    coder: string;
    isDead: boolean;
    directMode: boolean;
    /** PTY runtime flavor: 'psi' selects Psi built-ins, null is Pi. */
    piMode: string | null;
    ws: { ws?: { readyState: number } | null } | null;
    _piBridgeFresh?: unknown;
    piBridge?: SlashBridgeView | null;
    _slashCatalog?: SlashCatalogState;
}

export interface SlashAutocompleteHost {
    getActiveTab(): SlashTabLike | null | undefined;
    inputTextArea: HTMLTextAreaElement;
    inputBarContainer: HTMLElement;
    saveActiveDraft(): void;
    /** Resolve a pane id to its tab, for commit-time fences. */
    getTab(paneId: string): SlashTabLike | null;
}

// byteLength counts the UTF-8 bytes of one string field.
function byteLength(text: string): number {
    return new TextEncoder().encode(text).length;
}

// hasUnsafeChars rejects control characters anywhere in a display field.
function hasUnsafeChars(text: string): boolean {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: filter control characters from display text
    return /[\u0000-\u001f\u007f]/.test(text);
}

// sanitizeLiveCommands bounds and cleans one live reply. Names and
// descriptions are display fields only: anything over the byte caps,
// containing whitespace, separators, or control characters, is
// dropped. The first valid row of a duplicate name wins. Skills-route
// names are bare and gain the `skill:` prefix; commands-route names
// are already invocation forms and stay verbatim.
export function sanitizeLiveCommands(
    raw: unknown,
    route: 'commands' | 'skills',
): SlashCommandEntry[] {
    const out: SlashCommandEntry[] = [];
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
        if (out.length >= SLASH_CATALOG_MAX_ENTRIES) break;
        if (!item || typeof item !== 'object') continue;
        const record = item as { name?: unknown; description?: unknown };
        const name = typeof record.name === 'string' ? record.name : '';
        if (
            !name ||
            byteLength(name) > SLASH_NAME_MAX_BYTES ||
            /[\\/\s]/.test(name) ||
            hasUnsafeChars(name)
        )
            continue;
        const invocation = route === 'skills' ? `skill:${name}` : name;
        if (out.some((entry) => entry.name === invocation)) continue;
        const description =
            typeof record.description === 'string' &&
            record.description !== '' &&
            byteLength(record.description) <= SLASH_DESCRIPTION_MAX_BYTES &&
            !hasUnsafeChars(record.description)
                ? record.description
                : '';
        out.push({ name: invocation, description, live: true });
    }
    return out;
}

// mergeCatalog combines baked-ins and live entries. Built-ins stay
// first; rows deduplicate by exact invocation name. Callers cap the
// visible rows at render time.
export function mergeCatalog(
    builtins: ReadonlyArray<{ name: string; description: string }>,
    live: ReadonlyArray<SlashCommandEntry>,
): SlashCommandEntry[] {
    const rows: SlashCommandEntry[] = builtins.map((entry) => ({
        name: entry.name,
        description: entry.description,
        live: false,
    }));
    for (const entry of live) {
        if (rows.some((row) => row.name === entry.name)) continue;
        rows.push(entry);
    }
    return rows;
}

export class SlashAutocomplete {
    private readonly host: SlashAutocompleteHost;
    private el: HTMLDivElement | null = null;
    private rows: SlashCommandEntry[] = [];
    private selected = -1;
    private edit: { tab: SlashTabLike; query: string } | null = null;
    private readonly repeatGuard = new Set<string>();
    private detachListeners: (() => void) | null = null;

    constructor(host: SlashAutocompleteHost) {
        this.host = host;
    }

    // attach builds the hidden listbox once and wires the document-level
    // keyup listener that releases the consumed-key repeat guard.
    attach() {
        if (this.el) return;
        const el =
            this.host.inputBarContainer.ownerDocument.createElement('div');
        el.id = 'slash-ac';
        el.className = 'slash-ac hidden';
        el.setAttribute('role', 'listbox');
        el.setAttribute('aria-label', 'Slash commands');
        this.host.inputBarContainer.appendChild(el);
        this.el = el;
        const onKeyUp = (event: KeyboardEvent) => {
            this.repeatGuard.delete(event.key);
        };
        const ta = this.host.inputTextArea;
        const onSelectionChange = () => this.currentEdit();
        ta.addEventListener('selectionchange', onSelectionChange);
        el.ownerDocument.addEventListener('keyup', onKeyUp, true);
        this.detachListeners = () => {
            ta.removeEventListener('selectionchange', onSelectionChange);
            el.ownerDocument.removeEventListener('keyup', onKeyUp, true);
        };
        // A row press must never move focus off the composer, so the
        // pointerdown default (focus change, text selection) is dropped.
        el.addEventListener('pointerdown', (event) => {
            event.preventDefault();
        });
        el.addEventListener('click', (event) => {
            const target = event.target as HTMLElement | null;
            const rowEl = target?.closest?.('.slash-ac-row');
            if (!(rowEl instanceof HTMLElement)) return;
            const index = Number(rowEl.dataset.index);
            if (!Number.isInteger(index)) return;
            this.selected = index;
            this.syncSelection();
            this.accept();
        });
    }

    destroy() {
        this.close();
        this.detachListeners?.();
        this.detachListeners = null;
        this.el?.remove();
        this.el = null;
    }

    // armCatalog starts the one bounded startup window for a Pi tab.
    // Every entry into this.tabs arms a fresh window, restore included.
    armCatalog(tab: SlashTabLike) {
        if (tab.coder !== 'pi') return;
        tab._slashCatalog = {
            status: 'armed',
            deadline: Date.now() + SLASH_STARTUP_WINDOW_MS,
            paneId: tab.paneId,
            socket: null,
            processId: '',
            generation: '',
            controller: null,
            timer: null,
            entries: [],
            route: '',
        };
    }

    private routeCapable(
        tab: SlashTabLike,
        route: 'commands' | 'skills',
    ): boolean {
        return (
            tab.ws?.ws?.readyState === WebSocket.OPEN &&
            (route !== 'commands' || tab.piMode !== 'psi') &&
            piBridgeCapable(tab, `pi.${route}.v1`)
        );
    }

    // The same fence applies to a pending reply and to rows already on screen.
    private currentOrigin(
        tab: SlashTabLike,
        catalog: SlashCatalogState,
    ): boolean {
        return (
            catalog.route !== '' &&
            this.host.getTab(catalog.paneId) === tab &&
            tab._slashCatalog === catalog &&
            tab.paneId === catalog.paneId &&
            tab.ws === catalog.socket &&
            tab.piBridge?.process_id === catalog.processId &&
            tab.piBridge.generation === catalog.generation &&
            this.routeCapable(tab, catalog.route)
        );
    }

    // onBridgeView runs on accepted bridge views only. A pending
    // lookup whose socket, runtime identity, or chosen-route
    // capability moved is aborted and discarded; otherwise the first
    // ready view inside the startup window dispatches the single
    // attempt and fixes the route.
    onBridgeView(tab: SlashTabLike, accepted: boolean) {
        if (!accepted) return;
        const catalog = tab._slashCatalog;
        if (!catalog) return;
        if (catalog.route !== '') {
            if (!this.currentOrigin(tab, catalog)) this.onSocketLost(tab);
            return;
        }
        if (catalog.status !== 'armed' || tab.directMode) return;
        if (Date.now() >= catalog.deadline) {
            catalog.status = 'done';
            return;
        }
        if (
            !tab.piBridge?.process_id ||
            !/^[1-9][0-9]*$/.test(tab.piBridge.generation ?? '')
        )
            return;
        if (this.routeCapable(tab, 'commands'))
            this.dispatch(catalog, tab, 'commands');
        else if (this.routeCapable(tab, 'skills'))
            this.dispatch(catalog, tab, 'skills');
    }

    // dispatch consumes the attempt before any await and fixes the
    // route. The request gets at most 2 seconds and never runs past
    // the startup deadline.
    private dispatch(
        catalog: SlashCatalogState,
        tab: SlashTabLike,
        route: 'commands' | 'skills',
    ) {
        catalog.status = 'pending';
        catalog.route = route;
        catalog.paneId = tab.paneId;
        catalog.socket = tab.ws;
        catalog.processId = String(tab.piBridge?.process_id ?? '');
        catalog.generation = String(tab.piBridge?.generation ?? '');
        const controller = new AbortController();
        catalog.controller = controller;
        const now = Date.now();
        const deadline = Math.min(
            now + SLASH_LOOKUP_TIMEOUT_MS,
            catalog.deadline,
        );
        catalog.timer = setTimeout(
            () => this.invalidate(catalog),
            deadline - now,
        );
        this.fetchCatalog(tab.paneId, route, controller.signal).then(
            (body) => this.settle(catalog, tab, deadline, body),
            () => this.settle(catalog, tab, deadline, null),
        );
    }

    // settle applies the reply behind the full fence: pending state,
    // startup deadline, pane identity, socket identity, bridge
    // identity, and the chosen route's capability must all still hold.
    // Any miss keeps the built-ins and stays silent. A lookup result
    // never dismisses or reopens the menu; a visible menu just
    // refreshes its rows.
    private settle(
        catalog: SlashCatalogState,
        tab: SlashTabLike,
        deadline: number,
        body: {
            entries: unknown;
            unavailable: boolean;
            process_id: string;
            generation: string;
        } | null,
    ) {
        if (catalog.status !== 'pending') return;
        catalog.controller = null;
        this.invalidate(catalog);
        if (
            !body ||
            body.unavailable ||
            catalog.route === '' ||
            Date.now() >= deadline ||
            body.process_id !== catalog.processId ||
            body.generation !== catalog.generation ||
            !this.currentOrigin(tab, catalog)
        )
            return;
        catalog.entries = sanitizeLiveCommands(body.entries, catalog.route);
        this.refreshOpenMenu(tab);
    }

    // invalidate aborts a pending read and discards its rows. The latch
    // holds: an invalidated pane never starts a second lookup.
    private invalidate(catalog: SlashCatalogState) {
        if (catalog.status === 'pending') catalog.controller?.abort();
        if (catalog.timer) {
            clearTimeout(catalog.timer);
            catalog.timer = null;
        }
        catalog.controller = null;
        catalog.entries = [];
        catalog.status = 'done';
    }

    onSocketLost(tab: SlashTabLike) {
        const catalog = tab._slashCatalog;
        if (!catalog?.route) return;
        const hadRows = catalog.entries.length > 0;
        this.invalidate(catalog);
        if (hadRows) this.refreshOpenMenu(tab);
    }

    private async fetchCatalog(
        paneId: string,
        route: 'commands' | 'skills',
        signal: AbortSignal,
    ) {
        const endpoint =
            route === 'commands'
                ? '/api/pi-bridge/commands'
                : '/api/pi-bridge/skills';
        const field = route === 'commands' ? 'commands' : 'skills';
        const response = await fetch(
            `${endpoint}?pane=${encodeURIComponent(paneId)}`,
            { signal },
        );
        if (!response.ok)
            throw new Error(`Pi ${field} unavailable (${response.status})`);
        const body = (await response.json()) as {
            unavailable?: unknown;
            process_id?: unknown;
            generation?: unknown;
        } & Record<string, unknown>;
        return {
            entries: body[field],
            unavailable: body.unavailable === true,
            process_id:
                typeof body.process_id === 'string' ? body.process_id : '',
            generation:
                typeof body.generation === 'string' ? body.generation : '',
        };
    }

    // applyChatCatalog publishes one RPC-chat catalog onto a pi-rpc
    // tab and refreshes an already visible menu. Null is a clear: an
    // absent catalog never retains old rows. The catalog is the only
    // live source here — RPC chat has no built-in text commands and no
    // startup lookup.
    applyChatCatalog(
        tab: SlashTabLike,
        entries: { name: string; description: string }[] | null,
    ) {
        if (tab.coder !== 'pi-rpc') return;
        if (!tab._slashCatalog) {
            tab._slashCatalog = {
                status: 'done',
                deadline: 0,
                paneId: tab.paneId,
                socket: null,
                processId: '',
                generation: '',
                controller: null,
                timer: null,
                entries: [],
                route: '',
            };
        }
        tab._slashCatalog.entries = sanitizeLiveCommands(entries, 'commands');
        this.refreshOpenMenu(tab);
    }

    // onInput runs after every user edit of the staged draft. It is the
    // only path that opens the menu, so programmatic drafts and history
    // restores never open it.
    onInput(composing = false) {
        const match = composing ? null : this.eligibleDraft();
        if (!match) {
            this.close();
            return;
        }
        this.show(match.query, match.tab);
    }

    // eligibleDraft gates the menu: a live Pi PTY pane or a pi-rpc
    // chat tab, not in direct mode, with a single-line draft of exactly
    // one `/token`, and a collapsed caret at the very end.
    private eligibleDraft(): {
        tab: SlashTabLike;
        query: string;
    } | null {
        const tab = this.host.getActiveTab();
        if (!tab || tab.directMode) return null;
        // A pi-rpc tab keeps its creation-time isDead flag: chat
        // liveness is the controls' ready state, and an exited chat's
        // own submit path refuses sends. The PTY gate stays strict.
        if (tab.coder === 'pi-rpc' && tab.piMode === 'psi') return null;
        if (tab.coder === 'pi' ? tab.isDead : tab.coder !== 'pi-rpc')
            return null;
        const ta = this.host.inputTextArea;
        const value = ta.value;
        if (!value.startsWith('/') || /\s/.test(value)) return null;
        if (
            ta.selectionStart !== ta.selectionEnd ||
            ta.selectionEnd !== value.length
        )
            return null;
        return { tab, query: value.slice(1).toLowerCase() };
    }

    // show filters the catalog and opens (or refreshes) the menu.
    // Built-ins follow the pane's actual PTY mode. RPC chat only uses live rows.
    private show(query: string, tab: SlashTabLike, resetSelection = true) {
        const catalog = tab._slashCatalog;
        if (catalog?.route && !this.currentOrigin(tab, catalog))
            this.invalidate(catalog);
        const live = catalog?.entries ?? [];
        const all =
            tab.coder === 'pi-rpc'
                ? live
                : mergeCatalog(
                      tab.piMode === 'psi'
                          ? PSI_BUILTIN_COMMANDS
                          : PI_BUILTIN_COMMANDS,
                      live,
                  );
        const matched = all.filter((entry) =>
            entry.name.toLowerCase().startsWith(query),
        );
        if (matched.length === 0) {
            this.close();
            return;
        }
        const rows = matched.slice(0, SLASH_VISIBLE_ROWS);
        // A catalog update that leaves the visible rows unchanged must not
        // replace them or scroll the list during a pointer press.
        if (
            !resetSelection &&
            rows.length === this.rows.length &&
            rows.every((row, index) => {
                const current = this.rows[index];
                return (
                    row.name === current.name &&
                    row.description === current.description &&
                    row.live === current.live
                );
            })
        )
            return;
        const previous = this.rows[this.selected]?.name;
        this.rows = rows;
        const keep = previous
            ? this.rows.findIndex((row) => row.name === previous)
            : -1;
        // Edits reset the selection to the first match; a catalog
        // refresh preserves it by name, and a vanished selection
        // clears instead of jumping to a different command.
        this.selected = keep >= 0 ? keep : resetSelection ? 0 : -1;
        this.render();
        if (!this.edit) {
            this.el?.classList.remove('hidden');
            this.host.inputTextArea.setAttribute('aria-controls', 'slash-ac');
        }
        this.edit = { tab, query };
        this.syncSelection();
    }

    // refreshOpenMenu applies new catalog rows to an already visible
    // menu without touching the draft or the caret. Selection survives
    // by name; a vanished selection clears it and requires a new edit
    // or an arrow key before staging.
    private refreshOpenMenu(tab: SlashTabLike) {
        if (this.edit?.tab !== tab) return;
        const match = this.currentEdit();
        if (match) this.show(match.query, tab, false);
    }

    private currentEdit() {
        if (!this.edit) return null;
        const match = this.eligibleDraft();
        if (
            !match ||
            match.tab !== this.edit.tab ||
            match.query !== this.edit.query
        ) {
            this.close();
            return null;
        }
        return match;
    }

    private render() {
        const el = this.el;
        if (!el) return;
        el.textContent = '';
        this.rows.forEach((row, index) => {
            const rowEl = el.ownerDocument.createElement('div');
            rowEl.className = 'slash-ac-row';
            rowEl.dataset.index = String(index);
            rowEl.setAttribute('role', 'option');
            rowEl.setAttribute('aria-selected', 'false');
            rowEl.id = `slash-ac-option-${index}`;
            const nameEl = el.ownerDocument.createElement('span');
            nameEl.className = 'slash-ac-name';
            nameEl.textContent = `/${row.name}`;
            rowEl.appendChild(nameEl);
            if (row.description) {
                const descEl = el.ownerDocument.createElement('span');
                descEl.className = 'slash-ac-desc';
                descEl.textContent = row.description;
                rowEl.appendChild(descEl);
            }
            el.appendChild(rowEl);
        });
    }

    private syncSelection() {
        const el = this.el;
        if (!el) return;
        const rowEls = el.querySelectorAll<HTMLElement>('.slash-ac-row');
        rowEls.forEach((rowEl, index) => {
            const active = index === this.selected;
            rowEl.classList.toggle('active', active);
            rowEl.setAttribute('aria-selected', String(active));
        });
        const ta = this.host.inputTextArea;
        if (this.selected >= 0 && rowEls[this.selected]) {
            ta.setAttribute('aria-activedescendant', rowEls[this.selected].id);
            // Direct scrollTop writes only: no scrollIntoView, so no
            // ancestor can be scrolled to reveal the row.
            const rowEl = rowEls[this.selected];
            const top = rowEl.offsetTop;
            const bottom = top + rowEl.offsetHeight;
            if (top < el.scrollTop) el.scrollTop = top;
            else if (bottom > el.scrollTop + el.clientHeight)
                el.scrollTop = bottom - el.clientHeight;
        } else {
            ta.removeAttribute('aria-activedescendant');
        }
    }

    // accept stages the selected name in place of the `/token` and
    // saves the draft. It never sends, never fits, and never reopens
    // the menu for the accepted text.
    private accept() {
        const match = this.currentEdit();
        const row = this.rows[this.selected];
        if (!match || !row) return;
        const catalog = match.tab._slashCatalog;
        if (
            row.live &&
            catalog?.route &&
            !this.currentOrigin(match.tab, catalog)
        ) {
            this.onSocketLost(match.tab);
            return;
        }
        const ta = this.host.inputTextArea;
        const text = `/${row.name}`;
        ta.value = text;
        ta.selectionStart = ta.selectionEnd = text.length;
        this.host.saveActiveDraft();
        this.close();
    }

    close() {
        if (!this.edit) return;
        this.edit = null;
        this.rows = [];
        this.selected = -1;
        this.el?.classList.add('hidden');
        if (this.el) this.el.textContent = '';
        const ta = this.host.inputTextArea;
        ta.removeAttribute('aria-controls');
        ta.removeAttribute('aria-activedescendant');
    }

    // handleKeydown returns true when it consumed the key. The repeat
    // guard runs before the visibility check so a consumed Enter or Tab
    // is swallowed through keyup or blur, even after the menu closed.
    handleKeydown(event: KeyboardEvent): boolean {
        if (
            (event.key === 'Enter' || event.key === 'Tab') &&
            event.repeat &&
            this.repeatGuard.has(event.key)
        ) {
            event.preventDefault();
            return true;
        }
        // Composition keys reach the IME, including with no matching rows.
        if (event.isComposing || event.keyCode === 229) {
            return (
                Boolean(this.edit || this.eligibleDraft()) &&
                ['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown'].includes(
                    event.key,
                )
            );
        }
        if (!this.currentEdit()) return false;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return false;
        switch (event.key) {
            case 'ArrowDown': {
                if (this.selected < this.rows.length - 1) this.selected++;
                this.syncSelection();
                event.preventDefault();
                return true;
            }
            case 'ArrowUp': {
                if (this.selected < 0) this.selected = this.rows.length - 1;
                else if (this.selected > 0) this.selected--;
                this.syncSelection();
                event.preventDefault();
                return true;
            }
            case 'Enter': {
                event.preventDefault();
                if (this.selected >= 0) this.accept();
                this.latchRepeat('Enter');
                return true;
            }
            case 'Tab': {
                // With a visible list but no selection, Tab keeps its
                // normal focus-moving behavior.
                if (this.selected < 0) return false;
                event.preventDefault();
                this.accept();
                this.latchRepeat('Tab');
                return true;
            }
            case 'Escape': {
                event.preventDefault();
                this.close();
                return true;
            }
            default:
                return false;
        }
    }

    private latchRepeat(key: string) {
        this.repeatGuard.add(key);
    }

    onBlur() {
        this.repeatGuard.clear();
        this.close();
    }

    onSend() {
        this.close();
    }

    onPaneSwitch() {
        this.close();
    }

    onDirectModeChange() {
        this.close();
    }
}
