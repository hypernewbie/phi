// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { setupDomHarness } from './_dom.js';
import { TabManager } from '../web/terminal.js';
import { SessionsManager } from '../web/sessions.js';

// Right-clicking an open Pi tab offers the same one-shot agent override
// as the session rows: "Open with Psi" (or back with Pi) without
// touching the configured default.

setupDomHarness();

function makeSessions(mode = 'pi') {
    const sm = Object.create(SessionsManager.prototype);
    sm.app = { piLaunchStore: { mode } };
    sm.switchCoder = vi.fn();
    sm.launchSession = vi.fn();
    return sm;
}

describe('SessionsManager.openTabWithOppositeAgent', () => {
    it('opens the tab session with Psi when Pi is the default', () => {
        const sm = makeSessions('pi');
        let captured = null;
        sm._showPiLaunchMenu = vi.fn((e, agent, launch) => {
            captured = { e, agent, launch };
        });
        const event = new MouseEvent('contextmenu', { bubbles: true });
        sm.openTabWithOppositeAgent(event, {
            sessionId: 'sess-1',
            title: 'tab title',
        });
        expect(sm._showPiLaunchMenu).toHaveBeenCalledTimes(1);
        expect(captured.agent).toBe('psi');
        captured.launch();
        expect(sm.switchCoder).toHaveBeenCalledWith('pi');
        expect(sm.launchSession).toHaveBeenCalledWith(
            'sess-1',
            'tab title',
            [],
            false,
            'psi',
        );
    });

    it('opens the tab session with Pi when Psi is the default', () => {
        const sm = makeSessions('psi');
        let agent = null;
        sm._showPiLaunchMenu = vi.fn((e, a, launch) => {
            agent = a;
            launch();
        });
        sm.openTabWithOppositeAgent(new MouseEvent('contextmenu'), {
            sessionId: 'sess-9',
            title: 'psi tab',
        });
        expect(agent).toBe('pi');
        expect(sm.launchSession).toHaveBeenCalledWith(
            'sess-9',
            'psi tab',
            [],
            false,
            'pi',
        );
    });
});

function makeTmWithTab({ paneId = 'p1', coder = 'pi' } = {}) {
    const tm = Object.create(TabManager.prototype);
    tm.tabs = new Map();
    tm.tabsContainer = document.createElement('div');
    document.body.appendChild(tm.tabsContainer);
    tm.app = { sessionsManager: { openTabWithOppositeAgent: vi.fn() } };
    const tabEl = document.createElement('div');
    tabEl.className = 'tab';
    tabEl.setAttribute('data-pane-id', paneId);
    tm.tabsContainer.appendChild(tabEl);
    const tab = { paneId, sessionId: 'sess-1', title: 'T', coder };
    tm.tabs.set(paneId, tab);
    tm._bindTabContextMenu(tabEl);
    return { tm, tabEl, tab };
}

function rightClick(el) {
    const e = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
    });
    el.dispatchEvent(e);
    return e;
}

describe('TabManager tab context menu', () => {
    it('right-click on a Pi tab opens the opposite-agent menu', () => {
        const { tm, tabEl, tab } = makeTmWithTab({ coder: 'pi' });
        const e = rightClick(tabEl);
        expect(e.defaultPrevented).toBe(true);
        expect(
            tm.app.sessionsManager.openTabWithOppositeAgent,
        ).toHaveBeenCalledTimes(1);
        expect(
            tm.app.sessionsManager.openTabWithOppositeAgent,
        ).toHaveBeenCalledWith(e, tab);
    });

    it('right-click on a Psi pane still counts as the Pi family', () => {
        const { tm, tabEl } = makeTmWithTab({ coder: 'pi' });
        tm.tabs.get('p1').piMode = 'psi';
        rightClick(tabEl);
        expect(
            tm.app.sessionsManager.openTabWithOppositeAgent,
        ).toHaveBeenCalledTimes(1);
    });

    it('non-Pi tabs keep the native menu', () => {
        const { tm, tabEl } = makeTmWithTab({ coder: 'bash' });
        const e = rightClick(tabEl);
        expect(e.defaultPrevented).toBe(false);
        expect(
            tm.app.sessionsManager.openTabWithOppositeAgent,
        ).not.toHaveBeenCalled();
    });

    it('an unknown pane id does nothing', () => {
        const { tm, tabEl } = makeTmWithTab();
        tabEl.setAttribute('data-pane-id', 'gone');
        const e = rightClick(tabEl);
        expect(e.defaultPrevented).toBe(false);
        expect(
            tm.app.sessionsManager.openTabWithOppositeAgent,
        ).not.toHaveBeenCalled();
    });

    it('a missing sessions manager never throws', () => {
        const { tm, tabEl } = makeTmWithTab();
        tm.app.sessionsManager = undefined;
        expect(() => rightClick(tabEl)).not.toThrow();
    });
});
