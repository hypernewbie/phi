// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockFetch, setupDomHarness } from './_dom.js';
import { rebuildRegistry, seedBuiltins } from '../web/coders.js';
import { openSettingsModal } from '../web/settings.js';
import { TabManager } from '../web/terminal.js';
import { ACCENT_COLORS } from '../web/theme.js';

setupDomHarness();

function makeControlledClock() {
    let now = 0;
    let nextId = 1;
    const timers = new Map();

    return {
        clock: {
            setInterval(fn, ms) {
                const id = nextId++;
                const period = Math.max(1, Number(ms) || 1);
                timers.set(id, { fn, period, nextAt: now + period });
                return id;
            },
            clearInterval(id) {
                timers.delete(id);
            },
        },
        advance(ms) {
            const target = now + ms;
            while (true) {
                let earliest = null;
                for (const [id, entry] of timers.entries()) {
                    if (
                        entry.nextAt <= target &&
                        (!earliest || entry.nextAt < earliest.entry.nextAt)
                    ) {
                        earliest = { id, entry };
                    }
                }
                if (!earliest) break;
                now = earliest.entry.nextAt;
                earliest.entry.nextAt += earliest.entry.period;
                earliest.entry.fn();
            }
            now = target;
        },
        activeCount() {
            return timers.size;
        },
    };
}

function buildAutoEnterHarness(config = {}) {
    seedBuiltins();
    document.body.innerHTML = `
        <div id="tabs-container"></div>
        <div id="input-bar-container">
            <div class="input-actions">
                <button id="session-search-btn" class="direct-mode-btn mobile-only" type="button">S</button>
                <button id="agy-auto-enter-btn" class="btn agy-auto-enter-btn hidden" type="button" aria-pressed="false" hidden>
                    <span class="agy-auto-enter-dot" aria-hidden="true"></span>
                    <span class="agy-auto-enter-label">↵ 3s</span>
                </button>
                <button id="send-input-btn" class="btn btn-accent">Send ↵</button>
                <button id="cancel-input-btn" class="direct-mode-btn cancel-btn-icon">✕</button>
            </div>
        </div>
        <div class="presets-toolbar">
            <div id="presets-container" class="presets-container"></div>
            <div class="presets-actions">
                <button id="direct-mode-toggle" class="tab-action-btn input-mode-toggle" type="button">⌄</button>
            </div>
        </div>
    `;

    const controlled = makeControlledClock();
    const showToast = vi.fn();
    const tm = Object.create(TabManager.prototype);
    tm.app = {
        config: {
            agy_auto_enter: true,
            agy_auto_enter_seconds: 3,
            ...config,
        },
        showToast,
    };
    tm.tabs = new Map();
    tm.activePaneId = null;
    tm.inputBarContainer = document.getElementById('input-bar-container');
    tm.presetsContainer = document.getElementById('presets-container');
    tm.agyAutoEnterBtn = document.getElementById('agy-auto-enter-btn');
    tm.sendInputBtn = document.getElementById('send-input-btn');
    tm.cancelInputBtn = document.getElementById('cancel-input-btn');
    tm.sessionSearchBtn = document.getElementById('session-search-btn');
    tm.directModeToggle = document.getElementById('direct-mode-toggle');
    tm._autoEnterClock = controlled.clock;
    tm.getActiveTab = function () {
        return this.activePaneId
            ? (this.tabs.get(this.activePaneId) ?? null)
            : null;
    };

    const addTab = (paneId, coder) => {
        const tabEl = document.createElement('div');
        tabEl.className = 'tab';
        tabEl.innerHTML = `
            <span class="tab-title">${paneId}</span>
            <button class="tab-close">×</button>
        `;
        document.getElementById('tabs-container').appendChild(tabEl);
        const ws = {
            sent: [],
            sendInput: vi.fn((data) => {
                ws.sent.push(data);
                return true;
            }),
        };
        const tab = {
            paneId,
            coder,
            tabEl,
            ws,
            isDead: false,
            directMode: false,
            userTaskActive: false,
            userTaskStartTime: null,
        };
        tm.tabs.set(paneId, tab);
        return tab;
    };

    return {
        tm,
        btn: tm.agyAutoEnterBtn,
        controlled,
        showToast,
        addTab,
    };
}

describe('Agy per-tab Auto-Enter', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    it('shows the toggle button only on agy tabs when enabled in config', () => {
        const { tm, btn, addTab } = buildAutoEnterHarness();
        const agyTab = addTab('agy-1', 'agy');
        const piTab = addTab('pi-1', 'pi');
        const claudeTab = addTab('claude-1', 'claude');
        const bashTab = addTab('bash-1', 'bash');

        tm.activePaneId = agyTab.paneId;
        tm.updateAgyAutoEnterUI();
        expect(btn.hidden).toBe(false);
        expect(btn.classList.contains('hidden')).toBe(false);
        expect(btn.getAttribute('aria-pressed')).toBe('false');
        expect(btn.querySelector('.agy-auto-enter-label').textContent).toBe(
            '↵ 3s',
        );

        for (const nonAgy of [piTab, claudeTab, bashTab]) {
            tm.activePaneId = nonAgy.paneId;
            tm.updateAgyAutoEnterUI();
            expect(btn.hidden).toBe(true);
            expect(btn.classList.contains('hidden')).toBe(true);
        }
    });

    it('runs independently per agy tab across tab switches using a controlled clock', () => {
        const { tm, btn, controlled, addTab } = buildAutoEnterHarness();
        const agyA = addTab('agy-a', 'agy');
        const agyB = addTab('agy-b', 'agy');
        const piTab = addTab('pi-1', 'pi');

        // Focus agy-a and arm Auto-Enter
        tm.activePaneId = agyA.paneId;
        tm.updateAgyAutoEnterUI();
        expect(tm.toggleTabAutoEnter()).toBe(true);

        // Immediate Enter fired on toggle-on; badge added to agy-a only
        expect(agyA.ws.sent).toEqual(['\r']);
        expect(agyB.ws.sent).toEqual([]);
        expect(btn.classList.contains('active')).toBe(true);
        expect(btn.getAttribute('aria-pressed')).toBe('true');
        expect(
            agyA.tabEl.querySelector('.tab-auto-enter-badge'),
        ).not.toBeNull();
        expect(agyB.tabEl.querySelector('.tab-auto-enter-badge')).toBeNull();

        // Switch to agy-b: composer toggle reflects agy-b (off), while agy-a keeps ticking
        tm.activePaneId = agyB.paneId;
        tm.updateAgyAutoEnterUI();
        expect(btn.hidden).toBe(false);
        expect(btn.classList.contains('active')).toBe(false);
        expect(btn.getAttribute('aria-pressed')).toBe('false');

        controlled.advance(3000);
        expect(agyA.ws.sent).toEqual(['\r', '\r']);
        expect(agyB.ws.sent).toEqual([]);

        // Switch to non-agy pi tab: button hides, agy-a still ticks every 3s
        tm.activePaneId = piTab.paneId;
        tm.updateAgyAutoEnterUI();
        expect(btn.hidden).toBe(true);

        controlled.advance(6000);
        expect(agyA.ws.sent).toEqual(['\r', '\r', '\r', '\r']);
        expect(agyB.ws.sent).toEqual([]);
        expect(piTab.ws.sent).toEqual([]);

        // Switch back to agy-a and toggle off
        tm.activePaneId = agyA.paneId;
        tm.updateAgyAutoEnterUI();
        expect(btn.classList.contains('active')).toBe(true);
        expect(tm.toggleTabAutoEnter()).toBe(false);
        expect(controlled.activeCount()).toBe(0);
        expect(agyA.tabEl.querySelector('.tab-auto-enter-badge')).toBeNull();

        controlled.advance(9000);
        expect(agyA.ws.sent).toHaveLength(4);
    });

    it('skips disconnected ticks quietly without error toasts and cleans up on tab stop', () => {
        const { tm, controlled, showToast, addTab } = buildAutoEnterHarness();
        const agy = addTab('agy-1', 'agy');
        tm.activePaneId = agy.paneId;
        tm.toggleTabAutoEnter(agy);
        expect(agy.ws.sent).toEqual(['\r']);

        // Disconnect tab temporarily
        agy.isDead = true;
        controlled.advance(6000);
        expect(agy.ws.sent).toEqual(['\r']);
        expect(showToast).not.toHaveBeenCalled();

        // Reconnect tab: ticks resume cleanly
        agy.isDead = false;
        controlled.advance(3000);
        expect(agy.ws.sent).toEqual(['\r', '\r']);

        // Stopping on tab close clears interval
        tm._stopTabAutoEnter(agy);
        expect(controlled.activeCount()).toBe(0);
    });

    it('reschedules active timers on interval change and stops all timers when config disables feature', () => {
        const { tm, btn, controlled, addTab } = buildAutoEnterHarness();
        const agy = addTab('agy-1', 'agy');
        tm.activePaneId = agy.paneId;
        tm.toggleTabAutoEnter(agy);
        expect(agy.ws.sent).toEqual(['\r']);

        // Change interval to 5s via config sync (no spurious immediate Enter)
        tm.app.config.agy_auto_enter_seconds = 5;
        tm.syncAgyAutoEnterConfig();
        expect(btn.querySelector('.agy-auto-enter-label').textContent).toBe(
            '↵ 5s',
        );
        expect(agy.ws.sent).toEqual(['\r']);

        controlled.advance(3000);
        expect(agy.ws.sent).toEqual(['\r']);
        controlled.advance(2000);
        expect(agy.ws.sent).toEqual(['\r', '\r']);

        // Disable feature in config: stops active timers and hides button
        tm.app.config.agy_auto_enter = false;
        tm.syncAgyAutoEnterConfig();
        expect(btn.hidden).toBe(true);
        expect(agy.autoEnterActive).toBe(false);
        expect(controlled.activeCount()).toBe(0);

        controlled.advance(10000);
        expect(agy.ws.sent).toEqual(['\r', '\r']);
    });

    it('keeps Auto-Enter reachable in collapsed direct mode and restores beside Send on expand', () => {
        const { tm, addTab } = buildAutoEnterHarness({
            agy_auto_enter: true,
            agy_auto_enter_seconds: 3,
        });
        const agy = addTab('agy-direct', 'agy');
        const bash = addTab('bash-direct', 'bash');
        const btn = document.getElementById('agy-auto-enter-btn');
        const inputActions = document.querySelector('.input-actions');
        const presetsActions = document.querySelector('.presets-actions');

        // Collapse AGY tab into direct mode -> button moves to .presets-actions before cancel/toggle
        tm.activePaneId = agy.paneId;
        agy.directMode = true;
        tm.directModeToggle.before(tm.cancelInputBtn);
        tm.updateAgyAutoEnterUI(agy);
        expect(btn.hidden).toBe(false);
        expect(btn.parentElement).toBe(presetsActions);
        expect(btn.nextElementSibling).toBe(tm.cancelInputBtn);

        // Switching to a direct-mode non-AGY tab restores button back to .input-actions and hides it
        tm.activePaneId = bash.paneId;
        bash.directMode = true;
        tm.updateAgyAutoEnterUI(bash);
        expect(btn.hidden).toBe(true);
        expect(btn.parentElement).toBe(inputActions);
        expect(btn.nextElementSibling).toBe(tm.sendInputBtn);

        // Switching back to direct-mode AGY tab moves it back into .presets-actions
        tm.activePaneId = agy.paneId;
        tm.updateAgyAutoEnterUI(agy);
        expect(btn.hidden).toBe(false);
        expect(btn.parentElement).toBe(presetsActions);

        // Expanding AGY tab moves it back immediately left of Send
        agy.directMode = false;
        tm.updateAgyAutoEnterUI(agy);
        expect(btn.hidden).toBe(false);
        expect(btn.parentElement).toBe(inputActions);
        expect(btn.nextElementSibling).toBe(tm.sendInputBtn);
    });

    it('supports custom AGY backends advertised as auto_enter_eligible', () => {
        const { tm, controlled, addTab } = buildAutoEnterHarness({
            agy_auto_enter: true,
            agy_auto_enter_seconds: 2,
        });
        rebuildRegistry({
            'agy-work': {
                name: 'Agy Work',
                short_label: 'AgyWork',
                sidebar_visible: true,
                is_shell: false,
                input_mode: 'staged',
                capabilities: {
                    list: true,
                    transcript: false,
                    rename: true,
                    pi_rpc: false,
                },
                model_switch_disabled: false,
                auto_enter_eligible: true,
            },
            'other-custom': {
                name: 'Other',
                short_label: 'Other',
                sidebar_visible: true,
                is_shell: false,
                input_mode: 'staged',
                capabilities: {
                    list: false,
                    transcript: false,
                    rename: false,
                    pi_rpc: false,
                },
                model_switch_disabled: true,
                auto_enter_eligible: false,
            },
        });
        const customAgy = addTab('custom-agy', 'agy-work');
        const other = addTab('other', 'other-custom');
        const btn = document.getElementById('agy-auto-enter-btn');

        tm.activePaneId = other.paneId;
        tm.updateAgyAutoEnterUI(other);
        expect(btn.hidden).toBe(true);

        tm.activePaneId = customAgy.paneId;
        tm.updateAgyAutoEnterUI(customAgy);
        expect(btn.hidden).toBe(false);
        expect(tm.toggleTabAutoEnter(customAgy)).toBe(true);
        expect(customAgy.ws.sent).toEqual(['\r']);
        controlled.advance(2000);
        expect(customAgy.ws.sent).toEqual(['\r', '\r']);
        tm._stopTabAutoEnter(customAgy);
        seedBuiltins();
    });
});

describe('Settings Modal Agy Auto-Enter controls', () => {
    it('renders the toggle and interval input, syncs TabManager, and posts updates', async () => {
        const fetchMock = mockFetch(() => ({
            ok: true,
            json: async () => ({ enabled: false, seconds: 5 }),
        }));
        const app = {
            config: { agy_auto_enter: true, agy_auto_enter_seconds: 3 },
            tabManager: {
                applyThemeToAllActiveTerminals: vi.fn(),
                applyFontToAllActiveTerminals: vi.fn(),
                applyTerminalFontSizeToAll: vi.fn(),
                syncAgyAutoEnterConfig: vi.fn(),
            },
            applyAccentTheme: vi.fn(),
            applyUIFont: vi.fn(),
            applyFastMode: vi.fn(),
            persistAppearance: vi.fn(),
            _saveAppearanceLocal: vi.fn(),
            showToast: vi.fn(),
            sessionsManager: { workspaces: [] },
        };

        openSettingsModal(app, ACCENT_COLORS);

        const checkbox = document.getElementById('settings-agy-auto-enter');
        const secInput = document.getElementById(
            'settings-agy-auto-enter-seconds',
        );
        expect(checkbox).not.toBeNull();
        expect(secInput).not.toBeNull();
        expect(checkbox.checked).toBe(true);
        expect(secInput.value).toBe('3');
        expect(secInput.disabled).toBe(false);

        // Update interval to 5s
        secInput.value = '5';
        secInput.dispatchEvent(new Event('change'));
        expect(app.config.agy_auto_enter_seconds).toBe(5);
        expect(app.tabManager.syncAgyAutoEnterConfig).toHaveBeenCalledTimes(1);
        const secPost = fetchMock.mock.calls.find(
            (c) => c[0] === '/api/config/agy-auto-enter',
        );
        expect(secPost).toBeTruthy();
        expect(JSON.parse(secPost[1].body)).toEqual({ seconds: 5 });

        // Toggle off: disables interval input and posts { enabled: false }
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        expect(app.config.agy_auto_enter).toBe(false);
        expect(secInput.disabled).toBe(true);
        expect(app.tabManager.syncAgyAutoEnterConfig).toHaveBeenCalledTimes(2);
        const togglePost = fetchMock.mock.calls
            .filter((c) => c[0] === '/api/config/agy-auto-enter')
            .at(-1);
        expect(JSON.parse(togglePost[1].body)).toEqual({ enabled: false });
    });
});
