// @vitest-environment jsdom
// Reconnect robustness corpus.
//
// These tests drive the REAL reconnect state machine (reconnectTab,
// maybeAutoReconnect, _handleTerminalDisconnect, the overlay and the banner)
// against a controllable WebSocket. They pin the parts of recovery that a
// flaky link exposes: superseded dials, credential expiry, duplicate sockets,
// long outages, and panes that no longer exist.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabManager } from '../web/terminal.js';

const OPEN = 1;
const CONNECTING = 0;
const CLOSED = 3;

class FakeSocket {
    static CONNECTING = CONNECTING;
    static OPEN = OPEN;
    static CLOSING = 2;
    static CLOSED = CLOSED;
    static instances = [];
    static throwOnConstruct = false;
    static reset() {
        FakeSocket.instances = [];
        FakeSocket.throwOnConstruct = false;
    }
    static last() {
        return FakeSocket.instances.at(-1);
    }
    static forPane(paneId) {
        return FakeSocket.instances.filter((s) =>
            s.url.includes(`/ws/pane/${paneId}`),
        );
    }

    constructor(url, protocol) {
        if (FakeSocket.throwOnConstruct) throw new Error('offline');
        this.url = String(url);
        this.protocol = protocol;
        this.readyState = CONNECTING;
        this.sent = [];
        this.closedByClient = false;
        this.onopen = null;
        this.onclose = null;
        this.onerror = null;
        this.onmessage = null;
        FakeSocket.instances.push(this);
    }
    send(data) {
        if (this.readyState !== OPEN) throw new Error('socket is not open');
        this.sent.push(data);
    }
    close() {
        this.readyState = CLOSED;
        this.closedByClient = true;
    }
    open() {
        if (this.readyState !== CONNECTING) return;
        this.readyState = OPEN;
        this.protocol = this.protocol || 'phi.terminal.protobuf.v3';
        this.onopen?.({});
    }
    serverClose() {
        if (this.readyState === CLOSED) return;
        this.readyState = CLOSED;
        this.onclose?.({});
    }
    watchdogClose() {
        this.readyState = CLOSED;
    }
}

function bannerEl() {
    return document.getElementById('disconnect-banner');
}

function makeTab(manager, paneId = 'p1', overrides = {}) {
    const tab = {
        paneId,
        coder: 'bash',
        title: paneId,
        isDead: true,
        exitCode: null,
        reconnectAttempts: 0,
        reconnectInFlight: false,
        autoReconnectTimer: null,
        autoReconnectPending: false,
        reconnectWatchdogTimer: null,
        reconnectStableTimer: null,
        awaitingReplay: false,
        isBusy: false,
        userFollowBottom: true,
        pinned: false,
        termContainer: document.createElement('div'),
        tabEl: document.createElement('div'),
        term: {
            cols: 80,
            rows: 24,
            buffer: { active: { viewportY: 0, baseY: 0 } },
        },
        ...overrides,
    };
    tab.tabEl.setAttribute('data-pane-id', paneId);
    manager.tabs.set(paneId, tab);
    manager.activePaneId = paneId;
    return tab;
}

function makeManager({
    config = { auto_reconnect: 'visible' },
    fetchImpl,
} = {}) {
    const manager = Object.create(TabManager.prototype);
    Object.assign(manager, {
        tabs: new Map(),
        activePaneId: null,
        restoringTabs: false,
        _bannerDismissed: false,
        _dismissedCount: 0,
        app: {
            config,
            showToast: vi.fn(),
            versionInfo: { terminal_protocol: '3' },
            scope: {
                aborted: false,
                fetch: vi.fn(
                    fetchImpl ||
                        (async () => ({
                            ok: true,
                            json: async () => [],
                        })),
                ),
            },
        },
    });
    manager.updateDocumentTitle = vi.fn();
    manager.syncBackendPin = vi.fn();
    manager._scheduleCheckpointUpload = vi.fn();
    manager._openTermAndViewport = vi.fn((tab) => {
        tab._termOpened = true;
    });
    manager._queuePanelFit = vi.fn();
    manager._fitVisibleTerminal = vi.fn();
    manager._paneData = vi.fn();
    manager._hotOptions = () => ({});
    manager._refreshPiBridgeModels = vi.fn();
    manager._invalidatePiBridgeCompact = vi.fn();
    manager._invalidatePiBridgeReload = vi.fn();
    manager._resetPiBridgeOrdered = vi.fn();
    manager.activateTabViewport = vi.fn();
    manager.getActiveTab = () => manager.tabs.get(manager.activePaneId) ?? null;
    return manager;
}

const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    FakeSocket.reset();
    vi.stubGlobal('WebSocket', FakeSocket);
    document.body.innerHTML =
        '<div id="tabs-container"></div>' +
        '<div id="terminals-wrapper"></div>' +
        '<div id="disconnect-banner" class="disconnect-banner hidden"></div>';
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
    });
});

afterEach(() => {
    delete window.phiAccessAuth;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('credential gate: every dial waits for a due refresh', () => {
    it('keeps the dial synchronous when no auth module exists', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tab.reconnectInFlight).toBe(true);
    });

    it('keeps the dial synchronous when no refresh is due', () => {
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => undefined),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        expect(window.phiAccessAuth.refreshAccessIfDue).toHaveBeenCalledOnce();
        expect(FakeSocket.instances).toHaveLength(1);
    });

    it('waits for a due refresh before constructing the socket', async () => {
        let release;
        const refresh = new Promise((resolve) => {
            release = resolve;
        });
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refresh),
        };
        const manager = makeManager();
        const tab = makeTab(manager);

        manager.reconnectTab(tab);
        expect(FakeSocket.instances).toHaveLength(0);
        expect(tab.reconnectInFlight).toBe(true);
        expect(tab._credentialWait).toBe(true);

        release();
        await flush();
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tab._credentialWait).toBe(false);
    });

    it('manual Retry uses the same gate as the automatic path', async () => {
        let release;
        const refresh = new Promise((resolve) => {
            release = resolve;
        });
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refresh),
        };
        const manager = makeManager();
        const tab = makeTab(manager, 'p1', { isDead: true });
        manager._showReconnectOverlay(tab);

        tab.termContainer.querySelector('.reconnect-btn').click();
        expect(FakeSocket.instances).toHaveLength(0);
        expect(tab.reconnectInFlight).toBe(true);

        release();
        await flush();
        expect(FakeSocket.instances).toHaveLength(1);
    });

    it('Reconnect all waits for the same refresh before each dial', async () => {
        let release;
        const refresh = new Promise((resolve) => {
            release = resolve;
        });
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refresh),
        };
        const manager = makeManager();
        const a = makeTab(manager, 'pa');
        const b = makeTab(manager, 'pb');

        manager.reconnectAllDead();
        expect(FakeSocket.instances).toHaveLength(0);
        release();
        await flush();
        expect(FakeSocket.forPane('pa')).toHaveLength(1);
        expect(FakeSocket.forPane('pb')).toHaveLength(1);
        expect(a.reconnectInFlight).toBe(true);
        expect(b.reconnectInFlight).toBe(true);
    });

    it('an automatic backoff attempt passes through the same gate', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        expect(manager.maybeAutoReconnect(tab)).toBe(true);
        vi.advanceTimersByTime(1_000);
        expect(FakeSocket.instances).toHaveLength(0);
        release();
        await flush();
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('a slow probe passes through the same gate', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        vi.advanceTimersByTime(30_000);
        expect(FakeSocket.instances).toHaveLength(0);
        release();
        await flush();
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('still dials when the refresh rejects', async () => {
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() =>
                Promise.reject(new Error('auth offline')),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        await flush();
        expect(FakeSocket.instances).toHaveLength(1);
    });

    it('a manual retry during a credential wait supersedes it, one socket wins', async () => {
        let release;
        const refresh = new Promise((resolve) => {
            release = resolve;
        });
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refresh),
        };
        const manager = makeManager();
        const tab = makeTab(manager);

        manager.reconnectTab(tab, { auto: true });
        manager.reconnectTab(tab, { auto: false });
        release();
        await flush();
        const live = FakeSocket.forPane('p1').filter(
            (s) => s.readyState !== CLOSED,
        );
        expect(live).toHaveLength(1);
    });

    it('an automatic retry cannot stack behind a pending credential wait', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab, { auto: true });
        manager.reconnectTab(tab, { auto: true });
        release();
        await flush();
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('Restart waits for the same refresh before its spawn request', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const fetchSpy = vi.fn(async () => ({
            ok: false,
            text: async () => '',
        }));
        vi.stubGlobal('fetch', fetchSpy);
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.restartTab(tab);
        expect(fetchSpy).not.toHaveBeenCalled();
        release();
        await flush();
        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/terminals');
    });

    it('duplicate Restart clicks during one refresh issue one spawn POST', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const fetchSpy = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal('fetch', fetchSpy);
        const manager = makeManager();
        const tab = makeTab(manager);
        tab.termContainer.innerHTML =
            '<div class="reconnect-overlay"><span class="reconnect-msg"></span><button class="reconnect-btn"></button><button class="restart-btn"></button></div>';
        manager.restartTab(tab);
        manager.restartTab(tab);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(
            tab.termContainer.querySelector('.reconnect-msg').innerText,
        ).toBe('restarting…');
        release();
        await flush();
        await flush();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('a pending reconnect cannot dial after Restart has begun its POST', async () => {
        let releaseReconnect;
        let releaseRestart;
        const refreshes = [
            new Promise((resolve) => {
                releaseReconnect = resolve;
            }),
            new Promise((resolve) => {
                releaseRestart = resolve;
            }),
        ];
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refreshes.shift()),
        };
        const fetchSpy = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal('fetch', fetchSpy);
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        manager.restartTab(tab);
        releaseRestart();
        await flush();
        await flush();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        releaseReconnect();
        await flush();
        await flush();
        expect(FakeSocket.instances).toHaveLength(0);
    });

    it('a reconnect started during a restart is blocked', async () => {
        let release;
        const refresh = vi.fn(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                }),
        );
        window.phiAccessAuth = { refreshAccessIfDue: refresh };
        const fetchSpy = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal('fetch', fetchSpy);
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.restartTab(tab);
        expect(refresh).toHaveBeenCalledTimes(1);
        manager.reconnectTab(tab);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(FakeSocket.instances).toHaveLength(0);
        release();
        await flush();
        await flush();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(FakeSocket.instances).toHaveLength(0);
    });

    it('a pane probe does not expire a restarting tab', async () => {
        const scopeFetch = vi.fn(async () => ({
            ok: true,
            json: async () => [],
        }));
        const manager = makeManager({ fetchImpl: scopeFetch });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        tab._restartInFlight = true;
        manager._probePaneStillExists(tab);
        await flush();
        await flush();
        expect(scopeFetch).not.toHaveBeenCalled();
        expect(tab.exitCode).toBeNull();
    });

    it('restart clears an expired marker so the new pane can recover', () => {
        const fetchSpy = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal('fetch', fetchSpy);
        const manager = makeManager();
        const tab = makeTab(manager, 'p1', { exitCode: -1 });
        manager.restartTab(tab);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(tab.exitCode).toBeNull();
        expect(tab._restartInFlight).toBe(true);
    });

    it('a direct dial supersedes a pending credential wait', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        manager._connectTabSocket(tab);
        const direct = FakeSocket.forPane('p1').at(-1);
        direct.open();
        release();
        await flush();
        const live = FakeSocket.forPane('p1').filter(
            (s) => s.readyState !== CLOSED,
        );
        expect(live).toHaveLength(1);
        expect(live[0]).toBe(direct);
    });

    it('a tab removed during the wait never dials', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        manager.tabs.delete('p1');
        release();
        await flush();
        expect(FakeSocket.instances).toHaveLength(0);
        expect(tab.reconnectInFlight).toBe(false);
    });

    it('a pane that exits during the wait never dials', async () => {
        let release;
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    }),
            ),
        };
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        tab.exitCode = 0;
        release();
        await flush();
        expect(FakeSocket.instances).toHaveLength(0);
        expect(tab.reconnectInFlight).toBe(false);
    });
});

describe('retry budget: the cap schedules a slow probe instead of giving up', () => {
    it('a capped pane schedules exactly one slow retry and keeps the manual banner hidden', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager._showReconnectOverlay(tab);
        expect(manager.maybeAutoReconnect(tab)).toBe(false);
        expect(tab._slowReconnectTimer).toBeTruthy();
        expect(tab.autoReconnectPending).toBe(false);
        // The slow probe is automatic recovery, not a human decision: it
        // must never raise the manual "Reconnect all" banner.
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        expect(bannerEl().textContent).not.toContain('disconnected');
        expect(
            tab.termContainer.querySelector('.reconnect-msg').innerText,
        ).toContain('retrying automatically');
    });

    it('does not schedule a second slow timer on repeat calls', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        const first = tab._slowReconnectTimer;
        manager.maybeAutoReconnect(tab);
        expect(tab._slowReconnectTimer).toBe(first);
        expect(vi.getTimerCount()).toBe(1);
    });

    it('the slow timer dials once, then re-arms after a failure', async () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        vi.advanceTimersByTime(29_999);
        expect(FakeSocket.instances).toHaveLength(0);
        vi.advanceTimersByTime(1);
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
        expect(tab.reconnectAttempts).toBe(10);

        FakeSocket.last().serverClose();
        expect(tab.reconnectAttempts).toBe(10);
        expect(tab._slowReconnectTimer).toBeTruthy();
    });

    it('a slow probe that opens clears the dead banner and the budget', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        vi.advanceTimersByTime(30_000);
        FakeSocket.last().open();
        expect(tab.isDead).toBe(false);
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        vi.advanceTimersByTime(5_000);
        expect(tab.reconnectAttempts).toBe(0);
    });

    it('wake cancels the slow timer and dials immediately', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        manager._reviveActiveTabIfDead();
        expect(tab._slowReconnectTimer).toBeNull();
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('manual Retry cancels the slow timer and restarts the budget', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        manager._showReconnectOverlay(tab);
        tab.termContainer.querySelector('.reconnect-btn').click();
        expect(tab._slowReconnectTimer).toBeNull();
        expect(tab.reconnectAttempts).toBe(0);
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('a hidden page does not start a slow probe', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
        });
        manager.maybeAutoReconnect(tab);
        expect(tab._slowReconnectTimer).toBeFalsy();
    });

    it('a slow probe that fires while hidden waits for the next hint', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
        });
        vi.advanceTimersByTime(30_000);
        expect(FakeSocket.instances).toHaveLength(0);
        expect(tab._slowReconnectTimer).toBeNull();

        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'visible',
        });
        manager._reviveActiveTabIfDead();
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('auto_reconnect off never schedules a slow probe', () => {
        const manager = makeManager({
            config: { auto_reconnect: 'off' },
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        expect(tab._slowReconnectTimer).toBeFalsy();
    });

    it.each([
        ['exitCode', { exitCode: 0 }],
        ['finalizing', { finalizing: true }],
        ['softClosing', { softClosing: true }],
        ['review', { coder: 'review' }],
        ['kanban', { isKanban: true }],
        ['pi-rpc', { coder: 'pi-rpc' }],
    ])('a %s pane never schedules a slow probe', (_name, state) => {
        const manager = makeManager();
        const tab = makeTab(manager, 'p1', {
            reconnectAttempts: 10,
            ...state,
        });
        manager.maybeAutoReconnect(tab);
        expect(tab._slowReconnectTimer).toBeFalsy();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('pane existence probe after repeated failures', () => {
    it('a missing pane becomes an expired session and stops redialing', async () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'someone-else' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        await flush();
        await flush();
        expect(tab.exitCode).toBe(-1);
        expect(tab._slowReconnectTimer).toBeNull();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        expect(
            tab.termContainer.querySelector('.reconnect-msg').textContent,
        ).toBe('Session expired (PTY gone)');
        expect(tab.termContainer.querySelector('.reconnect-btn')).toBeNull();
        expect(tab.termContainer.querySelector('.restart-btn')).not.toBeNull();
    });

    it('an existing pane keeps recovering', async () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        await flush();
        await flush();
        expect(tab.exitCode).toBeNull();
        expect(tab._slowReconnectTimer).toBeTruthy();
    });

    it('a failed probe is unknown, not gone', async () => {
        const manager = makeManager({
            fetchImpl: async () => {
                throw new Error('offline');
            },
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        await flush();
        await flush();
        expect(tab.exitCode).toBeNull();
        expect(tab._slowReconnectTimer).toBeTruthy();
    });

    it('a non-OK probe is unknown, not gone', async () => {
        const manager = makeManager({
            fetchImpl: async () => ({ ok: false, json: async () => [] }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        await flush();
        await flush();
        expect(tab.exitCode).toBeNull();
    });

    it('only one probe runs at a time', async () => {
        let resolveFetch;
        const manager = makeManager({
            fetchImpl: () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        manager.maybeAutoReconnect(tab);
        expect(manager.app.scope.fetch).toHaveBeenCalledOnce();
        resolveFetch({ ok: true, json: async () => [{ id: 'p1' }] });
        await flush();
        await flush();
        expect(manager.app.scope.fetch).toHaveBeenCalledOnce();
    });
});

describe('banner truth and recovery without the reconnect state machine', () => {
    it('hides and clears stale content', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(false);
        tab.isDead = false;
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        expect(bannerEl().innerHTML).toBe('');
    });

    it('a direct socket open clears a dead tab, overlay, class, and banner', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager._showReconnectOverlay(tab);
        tab.tabEl.classList.add('dead');
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(false);

        manager._connectTabSocket(tab);
        const socket = FakeSocket.forPane('p1').at(-1);
        socket.open();

        expect(tab.isDead).toBe(false);
        expect(tab.reconnectInFlight).toBe(false);
        expect(tab.tabEl.classList.contains('dead')).toBe(false);
        expect(
            tab.termContainer.querySelector('.reconnect-overlay'),
        ).toBeNull();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
    });

    it('hides the banner for a slow-waiting pane and counts only manual work', () => {
        const manager = makeManager();
        const waiting = makeTab(manager, 'waiting', {
            reconnectAttempts: 10,
        });
        const inFlight = makeTab(manager, 'inflight', {
            isDead: true,
            reconnectInFlight: true,
        });
        manager.maybeAutoReconnect(waiting);
        manager.updateDisconnectBanner();
        expect(waiting._slowReconnectTimer).toBeTruthy();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        inFlight.isDead = true;
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        // With automatic reconnect turned off the same pane is manual work.
        manager.app.config.auto_reconnect = 'off';
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(false);
        expect(bannerEl().textContent).toContain('2 tabs disconnected');
    });

    it('dismissal re-arms only when the dead count grows', () => {
        const manager = makeManager({
            config: { auto_reconnect: 'off' },
        });
        const a = makeTab(manager, 'a');
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(false);
        bannerEl().querySelector('.dismiss-banner-btn').click();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(true);
        const b = makeTab(manager, 'b');
        manager.updateDisconnectBanner();
        expect(bannerEl().classList.contains('hidden')).toBe(false);
        expect(bannerEl().textContent).toContain('2 tabs disconnected');
    });
});

describe('socket hygiene', () => {
    it('an unopened socket is retired by the watchdog and retried', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        const socket = FakeSocket.last();
        vi.advanceTimersByTime(10_000);
        expect(socket.readyState).toBe(CLOSED);
        expect(tab.isDead).toBe(true);
        expect(tab.reconnectInFlight).toBe(false);
        expect(tab.autoReconnectPending).toBe(true);
        vi.advanceTimersByTime(1_000);
        expect(FakeSocket.forPane('p1')).toHaveLength(2);
    });

    it('a socket that opens after the watchdog cannot revive itself', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        const first = FakeSocket.last();
        vi.advanceTimersByTime(10_000);
        first.open();
        expect(tab.isDead).toBe(true);
        expect(tab.ws).not.toBe(first);
    });

    it('an old socket open/close/watchdog cannot touch its successor', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        manager.reconnectTab(tab);
        const first = FakeSocket.last();
        const oldOpen = first.onopen;
        const oldClose = first.onclose;
        const watchdog = tab.reconnectWatchdogTimer;

        manager.reconnectTab(tab, { auto: false });
        const second = FakeSocket.last();
        expect(second).not.toBe(first);
        second.open();
        tab.reconnectAttempts = 7;
        const stable = tab.reconnectStableTimer;

        oldOpen?.({});
        oldClose?.({});
        clearTimeout(watchdog);
        expect(tab.ws.ws).toBe(second);
        expect(tab.isDead).toBe(false);
        expect(tab.reconnectInFlight).toBe(false);
        expect(tab.reconnectAttempts).toBe(7);
        expect(tab.reconnectStableTimer).toBe(stable);
    });

    it('a manual storm leaves one live socket', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        for (let i = 0; i < 25; i++) manager.reconnectTab(tab, { auto: false });
        const live = FakeSocket.forPane('p1').filter(
            (s) => s.readyState !== CLOSED,
        );
        expect(live).toHaveLength(1);
        expect(tab.ws.ws).toBe(live[0]);
    });

    it('constructor failure schedules recovery without a stuck in-flight flag', () => {
        const manager = makeManager();
        const tab = makeTab(manager);
        FakeSocket.throwOnConstruct = true;
        manager.reconnectTab(tab, { auto: true });
        expect(tab.isDead).toBe(true);
        expect(tab.reconnectInFlight).toBe(false);
        expect(tab.autoReconnectPending).toBe(true);
        vi.advanceTimersByTime(1_000);
        expect(FakeSocket.instances).toHaveLength(0);
    });

    it('a stale close after a direct open cannot re-deaden the pane', () => {
        const manager = makeManager();
        const tab = makeTab(manager, 'p1', { isDead: false });
        manager._connectTabSocket(tab);
        const socket = FakeSocket.last();
        socket.open();
        socket.serverClose();
        expect(tab.isDead).toBe(true);
        // The current socket's close is a real disconnect; the successor
        // starts with its own state and is not affected by later old events.
        manager.reconnectTab(tab);
        const successor = FakeSocket.last();
        socket.serverClose();
        expect(tab.ws.ws).toBe(successor);
    });
});

describe('isolation: state belongs to the tab and pane that owns it', () => {
    it('a late probe cannot expire a replacement tab with the same pane id', async () => {
        let resolveFetch;
        const manager = makeManager({
            fetchImpl: () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                }),
        });
        const oldTab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(oldTab);
        const replacement = makeTab(manager, 'p1', {
            isDead: true,
            reconnectAttempts: 0,
        });
        resolveFetch({ ok: true, json: async () => [] });
        await flush();
        await flush();
        expect(oldTab.exitCode).toBeNull();
        expect(replacement.exitCode).toBeNull();
    });

    it('a probe result for a pane that already reconnected changes nothing', async () => {
        let resolveFetch;
        const manager = makeManager({
            fetchImpl: () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        tab.isDead = false;
        resolveFetch({ ok: true, json: async () => [] });
        await flush();
        await flush();
        expect(tab.exitCode).toBeNull();
    });

    it('a non-array pane list is unknown, not gone', async () => {
        const manager = makeManager({
            fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        await flush();
        await flush();
        expect(tab.exitCode).toBeNull();
    });

    it('a direct socket open clears a slow probe waiting for the same pane', () => {
        const manager = makeManager({
            fetchImpl: async () => ({
                ok: true,
                json: async () => [{ id: 'p1' }],
            }),
        });
        const tab = makeTab(manager, 'p1', { reconnectAttempts: 10 });
        manager.maybeAutoReconnect(tab);
        expect(tab._slowReconnectTimer).toBeTruthy();

        manager._connectTabSocket(tab);
        expect(tab._slowReconnectTimer).toBeNull();
        FakeSocket.last().open();
        vi.advanceTimersByTime(30_000);
        expect(FakeSocket.forPane('p1')).toHaveLength(1);
    });

    it('only an active tab gets the viewport side of a successful dial', () => {
        const manager = makeManager();
        const active = makeTab(manager, 'active');
        const background = makeTab(manager, 'background');
        manager.activePaneId = 'active';
        manager.reconnectTab(active, { auto: true });
        manager.reconnectTab(background, { auto: true });
        FakeSocket.forPane('active')[0].open();
        FakeSocket.forPane('background')[0].open();
        // An automatic recovery never yanks the viewport of a background
        // tab, and only the active pane earns the post-reconnect fit.
        expect(manager._queuePanelFit).toHaveBeenCalledOnce();
        expect(manager._queuePanelFit).toHaveBeenCalledWith(active, {
            forceResize: true,
        });
        expect(manager.activateTabViewport).not.toHaveBeenCalled();

        manager.reconnectTab(active, { auto: false });
        FakeSocket.forPane('active').at(-1).open();
        expect(manager.activateTabViewport).toHaveBeenCalledOnce();
        expect(manager.activateTabViewport).toHaveBeenCalledWith(
            active,
            expect.objectContaining({ autoReconnect: false }),
        );
    });

    it('a live, an auto-recovering, and an expired pane produce the right count', () => {
        const manager = makeManager();
        makeTab(manager, 'live', { isDead: false });
        const waiting = makeTab(manager, 'waiting', {
            reconnectAttempts: 10,
        });
        makeTab(manager, 'expired', { isDead: true, exitCode: -1 });
        makeTab(manager, 'manual', { isDead: true, _protocolBlocked: true });
        manager.maybeAutoReconnect(waiting);
        manager.updateDisconnectBanner();
        expect(bannerEl().textContent).toContain('1 tab disconnected');
        expect(bannerEl().textContent).not.toContain('2 tabs');
    });
});

describe('seeded event fuzz: invariants hold across mixed recoveries', () => {
    // Deterministic PRNG so a failure reproduces from the seed alone.
    function prng(seed) {
        let state = seed >>> 0;
        return () => {
            state = (state * 1664525 + 1013904223) >>> 0;
            return state / 0x100000000;
        };
    }

    function eligible(manager, tab) {
        return (
            tab.isDead &&
            manager.tabs.get(tab.paneId) === tab &&
            !tab.finalizing &&
            !tab.softClosing &&
            tab.exitCode == null &&
            !tab.isReview &&
            !tab.isKanban &&
            !['review', 'kanban', 'pi-rpc'].includes(tab.coder)
        );
    }

    function assertInvariants(manager, step) {
        const dead = [...manager.tabs.values()].filter((t) =>
            eligible(manager, t),
        );
        const autoActive =
            manager.app.config.auto_reconnect === 'visible' &&
            document.visibilityState === 'visible';
        const counted = dead.filter(
            (t) =>
                !(
                    autoActive &&
                    (t.autoReconnectPending ||
                        t.reconnectInFlight ||
                        t.autoReconnectTimer ||
                        t._slowReconnectTimer)
                ),
        );
        expect(
            bannerEl().classList.contains('hidden'),
            `step ${step}: banner hidden with ${counted.length} counted ` +
                JSON.stringify(
                    dead.map((t) => ({
                        id: t.paneId,
                        pending: t.autoReconnectPending,
                        inFlight: t.reconnectInFlight,
                        slow: !!t._slowReconnectTimer,
                        attempts: t.reconnectAttempts,
                    })),
                ),
        ).toBe(counted.length === 0);
        if (counted.length > 0)
            expect(
                bannerEl().querySelector('.reconnect-all-banner-btn'),
                `step ${step}: actionable banner`,
            ).not.toBeNull();

        for (const tab of manager.tabs.values()) {
            if (!tab.isDead && tab.ws) {
                const live = FakeSocket.forPane(tab.paneId).filter(
                    (s) => s.readyState !== CLOSED,
                );
                expect(
                    live.length,
                    `step ${step}: ${tab.paneId} live sockets`,
                ).toBeLessThanOrEqual(1);
                const readyState = tab.ws.ws?.readyState;
                expect(
                    readyState === OPEN ||
                        (readyState === CONNECTING && tab.reconnectInFlight),
                    `step ${step}: ${tab.paneId} open state ` +
                        JSON.stringify({
                            readyState,
                            dead: tab.isDead,
                            inFlight: tab.reconnectInFlight,
                            pending: tab.autoReconnectPending,
                            attempts: tab.reconnectAttempts,
                            exitCode: tab.exitCode,
                            sockets: FakeSocket.forPane(tab.paneId).map(
                                (s) => s.readyState,
                            ),
                        }),
                ).toBe(true);
            }
        }
    }

    it.each([1, 7, 42, 1337, 90210])(
        'seed %i never strands a dead pane or stacks sockets',
        async (seed) => {
            const random = prng(seed);
            const manager = makeManager();
            const tabs = [
                makeTab(manager, 'a'),
                makeTab(manager, 'b'),
                makeTab(manager, 'c'),
            ];
            manager.activePaneId = 'a';
            manager.updateDisconnectBanner();

            for (let step = 0; step < 180; step++) {
                const roll = random();
                const tab = tabs[Math.floor(random() * tabs.length)];
                if (roll < 0.2) {
                    const ws = FakeSocket.forPane(tab.paneId).at(-1);
                    if (ws && ws.readyState !== CLOSED) ws.serverClose();
                } else if (roll < 0.35) {
                    const ws = FakeSocket.forPane(tab.paneId).at(-1);
                    if (ws && ws.readyState === CONNECTING) ws.open();
                } else if (roll < 0.45) {
                    manager.reconnectTab(tab, { auto: false });
                } else if (roll < 0.55) {
                    manager.maybeAutoReconnect(tab);
                } else if (roll < 0.62) {
                    manager._reviveActiveTabIfDead();
                } else if (roll < 0.7) {
                    manager.activePaneId = tab.paneId;
                } else if (roll < 0.76) {
                    Object.defineProperty(document, 'visibilityState', {
                        configurable: true,
                        value: 'hidden',
                    });
                } else if (roll < 0.82) {
                    Object.defineProperty(document, 'visibilityState', {
                        configurable: true,
                        value: 'visible',
                    });
                } else if (roll < 0.86) {
                    tab.exitCode = Math.floor(random() * 3);
                } else if (roll < 0.9) {
                    if (tab.exitCode != null && random() < 0.5)
                        tab.exitCode = null;
                }
                const advance = [0, 1, 1000, 5000, 30_000][
                    Math.floor(random() * 5)
                ];
                manager.updateDisconnectBanner();
                await vi.advanceTimersByTimeAsync(advance);
                assertInvariants(manager, step);
            }
        },
    );
});
