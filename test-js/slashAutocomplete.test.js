// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDomHarness } from './_dom.js';

vi.mock('../web/chat-pi/controller.js', () => ({
    rpcChatSend: vi.fn(() => true),
    destroyRpcChat: vi.fn(),
    getPiRpcStatus: vi.fn(() => null),
    getPiRpcControls: vi.fn(() => null),
    rpcChatModels: vi.fn(() => Promise.resolve([])),
    rpcChatThinkingLevels: vi.fn(() => Promise.resolve([])),
    rpcChatSetModel: vi.fn(() => Promise.resolve()),
    rpcChatSetThinking: vi.fn(() => Promise.resolve()),
    rpcChatReset: vi.fn(() => Promise.resolve()),
    rpcChatCompact: vi.fn(() => Promise.resolve()),
    rpcChatInterrupt: vi.fn(() => Promise.resolve()),
    closePiSubagentViewer: vi.fn(() => false),
    subscribePiRpcStatus: vi.fn(() => () => {}),
}));

// The emitted module is the same artifact the browser loads; its
// piBridgeCapable import comes from the same emitted terminal.js the
// bridge-skills suite already exercises under jsdom.
import {
    PI_BUILTIN_COMMANDS,
    SlashAutocomplete,
    mergeCatalog,
    sanitizeLiveCommands,
} from '../web/slash-autocomplete.js';

setupDomHarness();

function bridgeTab(over = {}) {
    const ws = { ws: { readyState: 1 } };
    return {
        ws,
        _piBridgeFresh: ws,
        paneId: 'pi-pane-1',
        coder: 'pi',
        isDead: false,
        directMode: false,
        piMode: null,
        piBridge: {
            state: 'managed',
            connected: true,
            generation: '1',
            process_id: 'proc-1',
            capabilities: [
                'pi.lifecycle.v1',
                'pi.models.v1',
                'pi.skills.v1',
                'pi.commands.v1',
            ],
        },
        ...over,
    };
}

function commandsReply(over = {}) {
    return {
        commands: [
            { name: 'skill:demo-skill', description: 'demo' },
            { name: 'phi-fixture', description: 'fixture prompt' },
        ],
        truncated: false,
        unavailable: false,
        process_id: 'proc-1',
        generation: '1',
        ...over,
    };
}

function skillsReply(over = {}) {
    return {
        skills: [{ name: 'demo-skill', description: 'demo' }],
        truncated: false,
        unavailable: false,
        process_id: 'proc-1',
        generation: '1',
        ...over,
    };
}

function harness(tab) {
    const inputBarContainer = document.createElement('div');
    const inputTextArea = document.createElement('textarea');
    inputBarContainer.appendChild(inputTextArea);
    document.body.appendChild(inputBarContainer);
    const active = { current: tab };
    let saved = '';
    const host = {
        getActiveTab: () => active.current,
        getTab: (paneId) => (paneId === tab.paneId ? tab : null),
        inputTextArea,
        inputBarContainer,
        saveActiveDraft: vi.fn(() => {
            saved = inputTextArea.value;
        }),
    };
    const menu = new SlashAutocomplete(host);
    menu.attach();
    inputTextArea.focus();
    menu.armCatalog(tab);
    return {
        menu,
        tab,
        inputTextArea,
        setActive: (next) => {
            active.current = next;
        },
        get saved() {
            return saved;
        },
    };
}

// Type a draft at the end of the textarea with a collapsed caret, the
// only shape the menu accepts.
function stage(h, value) {
    h.inputTextArea.value = value;
    const end = value.length;
    h.inputTextArea.setSelectionRange(end, end);
    h.menu.onInput();
}

function keydown(h, init) {
    const event = new KeyboardEvent('keydown', {
        key: init.key,
        bubbles: true,
        cancelable: true,
        ...(init.init ?? {}),
    });
    if (init.compose) {
        Object.defineProperty(event, 'isComposing', { value: true });
    }
    const handled = h.menu.handleKeydown(event);
    return { handled, defaultPrevented: event.defaultPrevented };
}

// Ignore abort when testing the commit fence independently of fetch.
function deferredFetch({ ignoreAbort = false } = {}) {
    const calls = [];
    let deferred = null;
    const stub = vi.fn((url, init) => {
        calls.push({ url, signal: init?.signal ?? null });
        return new Promise((resolve, reject) => {
            deferred = { resolve, reject };
            if (init?.signal && !ignoreAbort) {
                init.signal.addEventListener('abort', () => {
                    reject(new DOMException('Aborted', 'AbortError'));
                });
            }
        });
    });
    return {
        stub,
        calls,
        resolve: (body) =>
            deferred?.resolve({
                ok: true,
                json: () => Promise.resolve(body),
            }),
        reject: (error) => deferred?.reject(error),
    };
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe('slash autocomplete catalog', () => {
    it('prefers pi.commands.v1 on a native Pi peer and maps names verbatim', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        h.menu.onBridgeView(h.tab, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls).toHaveLength(1);
        expect(fetcher.calls[0].url).toBe(
            '/api/pi-bridge/commands?pane=pi-pane-1',
        );
        fetcher.resolve(commandsReply());
        await vi.advanceTimersByTimeAsync(0);
        stage(h, '/');
        const menu = document.getElementById('slash-ac');
        expect(menu.classList.contains('hidden')).toBe(false);
        const names = [...menu.querySelectorAll('.slash-ac-name')].map(
            (el) => el.textContent,
        );
        // Built-ins stay first; the live rows keep their invocation
        // spelling without a second prefix.
        expect(names[0]).toBe('/settings');
        expect(names).toContain('/skill:demo-skill');
        expect(names).toContain('/phi-fixture');
    });

    it('shows Psi built-ins and loads skills for Psi and older Pi peers', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const psi = bridgeTab({
            paneId: 'psi-pane',
            piMode: 'psi',
            piBridge: {
                state: 'managed',
                connected: true,
                generation: '2',
                process_id: 'proc-psi',
                capabilities: ['pi.skills.v1', 'pi.commands.v1'],
            },
        });
        const h = harness(psi);
        h.menu.onBridgeView(psi, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls).toHaveLength(1);
        expect(fetcher.calls[0].url).toBe(
            '/api/pi-bridge/skills?pane=psi-pane',
        );
        const menu = document.getElementById('slash-ac');
        const names = () =>
            Array.from(
                menu.querySelectorAll('.slash-ac-name'),
                (row) => row.textContent,
            );
        stage(h, '/');
        expect(menu.classList.contains('hidden')).toBe(false);
        expect(names()).toEqual(expect.arrayContaining(['/compact', '/quit']));
        expect(names()).not.toContain('/tree'); // Pi-only
        const embedded = Array.from(
            menu.querySelectorAll('.slash-ac-row'),
            (row) => [
                row.querySelector('.slash-ac-name').textContent,
                row.querySelector('.slash-ac-desc').textContent,
            ],
        );
        expect(embedded).toEqual(
            expect.arrayContaining([
                ['/ac', 'adaptive automatic compaction controls'],
                ['/autocompact', 'alias for /ac'],
                [
                    '/loop',
                    'repeat work until the goal is confirmed, N passes, or the user stops',
                ],
                ['/loop-stop', 'stop the active loop'],
            ]),
        );
        fetcher.resolve(
            skillsReply({ process_id: 'proc-psi', generation: '2' }),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(names()).toEqual(
            expect.arrayContaining(['/compact', '/quit', '/skill:demo-skill']),
        );

        const older = bridgeTab({
            paneId: 'old-pane',
            piBridge: {
                state: 'managed',
                connected: true,
                generation: '3',
                process_id: 'proc-old',
                capabilities: ['pi.lifecycle.v1', 'pi.skills.v1'],
            },
        });
        const h2 = harness(older);
        h2.menu.onBridgeView(older, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls[1].url).toBe(
            '/api/pi-bridge/skills?pane=old-pane',
        );
    });

    it('keeps built-ins working before the deadline and merges on time', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        h.menu.onBridgeView(h.tab, true);
        await vi.advanceTimersByTimeAsync(0);
        // Duplicate readiness during a pending read must not start another.
        h.menu.onBridgeView(h.tab, true);
        expect(fetcher.calls).toHaveLength(1);
        // Before the reply: built-ins serve the menu already.
        stage(h, '/mod');
        const menu = document.getElementById('slash-ac');
        expect(menu.textContent).toContain('/model');
        const before = [...menu.querySelectorAll('.slash-ac-row')].map((el) =>
            el.getAttribute('aria-selected'),
        );
        expect(before.filter((s) => s === 'true')).toHaveLength(1);
        const caret = h.inputTextArea.selectionStart;
        const selected = menu.querySelector(
            '.slash-ac-row.active .slash-ac-name',
        ).textContent;
        fetcher.resolve(commandsReply());
        await vi.advanceTimersByTimeAsync(0);
        // The commit refreshes rows without moving the caret, changing
        // the draft, or moving the selection. The narrowed query keeps
        // its match; the full list now carries the live rows too.
        expect(h.inputTextArea.selectionStart).toBe(caret);
        expect(h.inputTextArea.value).toBe('/mod');
        const after = menu.querySelector(
            '.slash-ac-row.active .slash-ac-name',
        ).textContent;
        expect(after).toBe(selected);
        stage(h, '/');
        expect(menu.textContent).toContain('/skill:demo-skill');
        expect(menu.textContent).toContain('/phi-fixture');
    });

    it('aborts at the request deadline and ignores a resolved reply even before the startup window ends', async () => {
        const fetcher = deferredFetch({ ignoreAbort: true });
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        h.menu.onBridgeView(h.tab, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls).toHaveLength(1);
        vi.advanceTimersByTime(2001);
        expect(fetcher.calls[0].signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        stage(h, '/');
        const menu = document.getElementById('slash-ac');
        expect(menu.textContent).toContain('/settings');
        expect(menu.textContent).not.toContain('/skill:demo-skill');
        // Resolve the deferred reply anyway: the commit fence rejects
        // it, no exception escapes, and no second request starts.
        fetcher.resolve(commandsReply());
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls).toHaveLength(1);
        expect(menu.textContent).not.toContain('/skill:demo-skill');
    });

    it('rejects results after a pane or runtime replacement', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        h.menu.onBridgeView(h.tab, true);
        await vi.advanceTimersByTimeAsync(0);
        // Socket replacement: an accepted view with a new socket
        // invalidates the pending read and aborts it.
        const replaced = bridgeTab({
            ws: {},
            _piBridgeFresh: undefined,
            piBridge: {
                state: 'managed',
                connected: true,
                generation: '2',
                process_id: 'proc-2',
                capabilities: ['pi.commands.v1', 'pi.skills.v1'],
            },
        });
        replaced._slashCatalog = h.tab._slashCatalog;
        h.setActive(replaced);
        h.menu.onBridgeView(replaced, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls[0].signal.aborted).toBe(true);
        fetcher.resolve(commandsReply());
        await vi.advanceTimersByTimeAsync(0);
        stage(h, '/');
        expect(document.getElementById('slash-ac').textContent).not.toContain(
            '/skill:demo-skill',
        );
    });

    it('keeps built-ins on unavailable, malformed, and rejected replies', async () => {
        const variants = [
            commandsReply({ unavailable: true }),
            commandsReply({ process_id: 'proc-2' }),
            commandsReply({ generation: '2' }),
            commandsReply({ generation: undefined }),
            { unexpected: 'shape' },
            null,
        ];
        for (const body of variants) {
            const fetcher = deferredFetch();
            global.fetch = fetcher.stub;
            const h = harness(bridgeTab({ paneId: `pane-${Math.random()}` }));
            h.menu.onBridgeView(h.tab, true);
            await vi.advanceTimersByTimeAsync(0);
            if (body === null) fetcher.reject(new Error('boom'));
            else fetcher.resolve(body);
            await vi.advanceTimersByTimeAsync(0);
            stage(h, '/');
            const menu =
                h.inputTextArea.parentElement.querySelector('.slash-ac');
            expect(menu.textContent).toContain('/settings');
            expect(menu.textContent).not.toContain('/skill:demo-skill');
        }
    });

    it('clears a displayed catalog on peer loss without changing the selected command or retrying', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        h.menu.onBridgeView(h.tab, true);
        fetcher.resolve(
            commandsReply({ commands: [{ name: 'settings-extra' }] }),
        );
        await vi.advanceTimersByTimeAsync(0);
        stage(h, '/set');
        const menu = document.getElementById('slash-ac');
        keydown(h, { key: 'ArrowDown' });
        expect(menu.querySelector('[aria-selected=true]').textContent).toBe(
            '/settings-extra',
        );

        h.tab.piBridge.connected = false;
        h.menu.onBridgeView(h.tab, true);
        expect(
            [...menu.querySelectorAll('.slash-ac-name')].map(
                (row) => row.textContent,
            ),
        ).toEqual(['/settings']);
        expect(menu.querySelector('[aria-selected=true]')).toBeNull();
        expect(keydown(h, { key: 'Enter' }).handled).toBe(true);
        expect(h.inputTextArea.value).toBe('/set');

        h.tab.piBridge.connected = true;
        h.menu.onBridgeView(h.tab, true);
        expect(fetcher.calls).toHaveLength(1);
    });

    it('never starts after the startup window closes', async () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        vi.advanceTimersByTime(6000);
        h.menu.onBridgeView(h.tab, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher.calls).toHaveLength(0);
    });
});

describe('slash autocomplete menu keys', () => {
    function openMenu() {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab());
        stage(h, '/s');
        return { h, menu: document.getElementById('slash-ac') };
    }

    it('consumes unmodified menu keys and stages on Tab', () => {
        const { h, menu } = openMenu();
        expect(menu.classList.contains('hidden')).toBe(false);
        const tab = keydown(h, { key: 'Tab' });
        expect(tab.handled).toBe(true);
        expect(tab.defaultPrevented).toBe(true);
        expect(h.inputTextArea.value).toBe('/settings');
        expect(h.saved).toBe('/settings');
        expect(document.activeElement).toBe(h.inputTextArea);
        expect(menu.classList.contains('hidden')).toBe(true);
    });

    it.each([
        ['Pi', null, '<provider>'],
        ['Psi', 'psi', '[provider]'],
    ])(
        'shows the native %s login hint without staging it',
        (_name, piMode, hint) => {
            const h = harness(bridgeTab({ piMode }));
            stage(h, '/logi');
            const selected = document.querySelector(
                '#slash-ac [aria-selected=true]',
            );
            expect(selected.querySelector('.slash-ac-name').textContent).toBe(
                '/login',
            );
            expect(selected.querySelector('.slash-ac-desc').textContent).toBe(
                `${hint} — Configure provider authentication`,
            );
            expect(keydown(h, { key: 'Tab' }).handled).toBe(true);
            expect(h.inputTextArea.value).toBe('/login');
            expect(h.saved).toBe('/login');
        },
    );

    it('stages on Enter, swallows the held repeat, and frees the next press', () => {
        const { h, menu } = openMenu();
        const first = keydown(h, { key: 'Enter' });
        expect(first.handled).toBe(true);
        expect(first.defaultPrevented).toBe(true);
        expect(h.inputTextArea.value).toBe('/settings');
        // The key is still down: the repeat keydown is swallowed even
        // though the menu already closed.
        const repeat = keydown(h, { key: 'Enter', init: { repeat: true } });
        expect(repeat.handled).toBe(true);
        expect(repeat.defaultPrevented).toBe(true);
        expect(h.inputTextArea.value).toBe('/settings');
        // keyup releases the guard; a fresh Enter falls through to the
        // ordinary submit path.
        h.inputTextArea.ownerDocument.dispatchEvent(
            new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
        );
        const fresh = keydown(h, { key: 'Enter' });
        expect(fresh.handled).toBe(false);
        expect(fresh.defaultPrevented).toBe(false);
        expect(menu.classList.contains('hidden')).toBe(true);
    });

    it('keeps a row clickable when RPC chat republishes the same catalog', () => {
        const h = harness(bridgeTab({ coder: 'pi-rpc' }));
        const command = { name: 'skill:demo-skill', description: 'demo' };
        h.menu.applyChatCatalog(h.tab, [command]);
        stage(h, '/ski');
        const row = document.querySelector('#slash-ac [role=option]');
        row.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        // A streaming chat status sends a fresh copy of the same rows.
        h.menu.applyChatCatalog(h.tab, [{ ...command }]);
        row.click();
        expect(h.saved).toBe('/skill:demo-skill');
        expect(document.activeElement).toBe(h.inputTextArea);
    });

    it('lets Tab move focus when a catalog update leaves no selection', () => {
        const fetcher = deferredFetch();
        global.fetch = fetcher.stub;
        const h = harness(bridgeTab({ coder: 'pi-rpc' }));
        h.menu.applyChatCatalog(h.tab, [{ name: 'settings' }]);
        stage(h, '/set');
        h.menu.applyChatCatalog(h.tab, [{ name: 'setup' }]);
        // Tab still moves focus normally with no selection.
        const tab = keydown(h, { key: 'Tab' });
        expect(tab.handled).toBe(false);
        expect(tab.defaultPrevented).toBe(false);
    });

    it('dismisses once with Escape and leaves the next Escape to history', () => {
        const { h, menu } = openMenu();
        const first = keydown(h, { key: 'Escape' });
        expect(first.handled).toBe(true);
        expect(menu.classList.contains('hidden')).toBe(true);
        const second = keydown(h, { key: 'Escape' });
        expect(second.handled).toBe(false);
        expect(second.defaultPrevented).toBe(false);
    });

    it('falls through with modified keys and during composition', () => {
        const { h } = openMenu();
        for (const init of [
            { key: 'ArrowDown', init: { altKey: true } },
            { key: 'Enter', init: { ctrlKey: true } },
            { key: 'Tab', init: { shiftKey: true } },
            { key: 'Escape', init: { metaKey: true } },
        ]) {
            const result = keydown(h, init);
            expect(result.handled).toBe(false);
            expect(result.defaultPrevented).toBe(false);
        }
        // Composing keys reach the IME: none stages or sends.
        const composingEnter = keydown(h, { key: 'Enter', compose: true });
        expect(composingEnter.handled).toBe(true);
        expect(composingEnter.defaultPrevented).toBe(false);
        expect(h.inputTextArea.value).toBe('/s');
        const composingTab = keydown(h, { key: 'Tab', compose: true });
        expect(composingTab.handled).toBe(true);
        expect(composingTab.defaultPrevented).toBe(false);
        const composingOther = keydown(h, { key: 'a', compose: true });
        expect(composingOther.handled).toBe(false);
        expect(h.inputTextArea.value).toBe('/s');
    });

    it('closes on blur, pane switch, send, and direct-mode change', () => {
        const { h, menu } = openMenu();
        h.menu.onBlur();
        expect(menu.classList.contains('hidden')).toBe(true);
        stage(h, '/s');
        h.menu.onPaneSwitch();
        expect(menu.classList.contains('hidden')).toBe(true);
        stage(h, '/s');
        h.menu.onSend();
        expect(menu.classList.contains('hidden')).toBe(true);
        stage(h, '/s');
        h.menu.onDirectModeChange();
        expect(menu.classList.contains('hidden')).toBe(true);
    });

    it('does not consume cursor navigation after the caret leaves the token end', () => {
        const { h, menu } = openMenu();
        h.inputTextArea.setSelectionRange(1, 1);
        expect(keydown(h, { key: 'ArrowUp' }).handled).toBe(false);
        expect(menu.classList.contains('hidden')).toBe(true);
    });

    it('keeps the composed Enter out of submit even when the slash prefix has no matches', () => {
        const h = harness(bridgeTab());
        stage(h, '/未');
        expect(keydown(h, { key: 'Enter', compose: true })).toEqual({
            handled: true,
            defaultPrevented: false,
        });
    });

    it('never opens on a programmatic draft, multiline, or moved caret', () => {
        const h = harness(bridgeTab());
        // Programmatic value set: no input event, no menu.
        h.inputTextArea.value = '/settings';
        const end = h.inputTextArea.value.length;
        h.inputTextArea.setSelectionRange(end, end);
        expect(
            document.getElementById('slash-ac').classList.contains('hidden'),
        ).toBe(true);
        // Multiline drafts and arguments are ordinary input.
        stage(h, '/settings extra');
        expect(
            document.getElementById('slash-ac').classList.contains('hidden'),
        ).toBe(true);
        h.inputTextArea.value = '/a\n/b';
        const end2 = h.inputTextArea.value.length;
        h.inputTextArea.setSelectionRange(end2, end2);
        h.menu.onInput();
        expect(
            document.getElementById('slash-ac').classList.contains('hidden'),
        ).toBe(true);
        // Caret not at the end.
        h.inputTextArea.value = '/settings';
        h.inputTextArea.setSelectionRange(1, 1);
        h.menu.onInput();
        expect(
            document.getElementById('slash-ac').classList.contains('hidden'),
        ).toBe(true);
    });
});

describe('slash catalog bounds', () => {
    it('bounds, dedupes, and cleans one live reply', () => {
        const raw = [
            { name: 'demo-skill', description: 'demo' },
            { name: 'demo-skill', description: 'second copy' },
            { name: '', description: 'empty name' },
            { name: 'has space', description: '' },
            { name: 'with/slash', description: '' },
            { name: 'back\\slash', description: '' },
            { name: `x`.repeat(129), description: '' },
            { name: 'unsafe-desc', description: 'a\tb' },
            { name: `y`.repeat(128), description: 'z'.repeat(256) },
        ];
        const rows = sanitizeLiveCommands(raw, 'skills');
        expect(rows.map((row) => row.name)).toEqual([
            'skill:demo-skill',
            'skill:unsafe-desc',
            // Skills-route rows all carry the prefix, including the
            // 128-byte boundary name.
            `skill:${'y'.repeat(128)}`,
        ]);
        // The unsafe description is omitted; the row survives. The
        // overlong-but-safe description is kept verbatim.
        expect(rows[1].description).toBe('');
        expect(rows[2].description).toBe('z'.repeat(256));
        // Commands-route names stay verbatim and dedupe independently.
        const verbatim = sanitizeLiveCommands(
            [{ name: 'skill:demo-skill', description: '' }],
            'commands',
        );
        expect(verbatim.map((row) => row.name)).toEqual(['skill:demo-skill']);
    });

    it('caps the live list and merges built-ins first', () => {
        const many = Array.from({ length: 300 }, (_, i) => ({
            name: `cmd-${i}`,
            description: '',
        }));
        const rows = sanitizeLiveCommands(many, 'skills');
        expect(rows).toHaveLength(200);
        const merged = mergeCatalog(PI_BUILTIN_COMMANDS, rows);
        expect(merged[0].name).toBe('settings');
        expect(merged[0].live).toBe(false);
        expect(merged.at(-1).live).toBe(true);
        // Dedupe by exact invocation name, built-ins first.
        const duped = mergeCatalog(PI_BUILTIN_COMMANDS, [
            { name: 'settings', description: 'live copy', live: true },
        ]);
        expect(duped.filter((row) => row.name === 'settings')).toHaveLength(1);
        expect(duped.find((row) => row.name === 'settings').live).toBe(false);
    });
});
