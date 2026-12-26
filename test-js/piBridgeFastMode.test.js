// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupDomHarness, mockFetch } from './_dom.js';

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

import { TabManager } from '../web/terminal.js';
import { TerminalServerFrame } from '../web/proto/terminal.js';
import { PTYWebSocket } from '../web/ws.js';

setupDomHarness();

afterEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setWidth(1024);
});

function setWidth(width) {
    Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: width,
    });
}

function makeTab(piBridge = {}) {
    const ws = {};
    return {
        ws,
        _piBridgeFresh: ws,
        _piBridgeRev: 1n,
        paneId: 'psi-pane-1',
        coder: 'pi',
        isDead: false,
        directMode: false,
        piBridge: {
            state: 'managed',
            connected: true,
            generation: '1',
            telemetry_revision: '1',
            process_id: 'proc-psi-1',
            model: 'openai/gpt-5',
            capabilities: [
                'pi.lifecycle.v1',
                'pi.models.v1',
                'psi.fast-mode.v1',
            ],
            service_tier: '',
            service_tier_applies: true,
            ...piBridge,
        },
    };
}

function makeHarness(tab) {
    const tm = Object.create(TabManager.prototype);
    tm.presetsContainer = document.createElement('div');
    tm.presetsContainer.className = 'presets-container';
    document.body.appendChild(tm.presetsContainer);
    const dropup = document.createElement('div');
    dropup.id = 'pi-rpc-model-dropup';
    dropup.className = 'model-presets-dropup hidden';
    document.body.appendChild(dropup);
    tm.getActiveTab = vi.fn(() => tab);
    tm.tabs = new Map([[tab.paneId, tab]]);
    tm.app = { showToast: vi.fn(), codersPresetRegistry: {} };
    tm.piThinkingBtn = document.createElement('button');
    tm._piRpcMenuRequest = 0;
    tm._piBridgeFastModePending = new Set();
    return { tm, dropup };
}

describe('psi Fast mode bridge UI', () => {
    it('hides toggle and badge when psi.fast-mode.v1 is absent (real Pi)', () => {
        const tab = makeTab({
            capabilities: ['pi.lifecycle.v1', 'pi.models.v1'],
            service_tier: 'fast',
            service_tier_applies: true,
        });
        const { tm, dropup } = makeHarness(tab);
        mockFetch({
            '/api/pi-bridge/models': {
                models: [{ provider: 'openai', id: 'gpt-5' }],
            },
        });

        tm.renderPresets('pi');
        const trigger = tm.presetsContainer.querySelector(
            '.pi-rpc-model-trigger',
        );
        expect(trigger).not.toBeNull();
        expect(trigger.querySelector('.pi-fast-badge')).toBeNull();

        dropup.classList.remove('hidden');
        tm._renderPiRpcModelsDropup();
        expect(dropup.querySelector('.pi-fast-mode-bar')).toBeNull();
        expect(dropup.querySelector('.pi-fast-badge')).toBeNull();
    });

    it('renders Fast mode toggle, posts toggle request, and updates badge from snapshot', async () => {
        const tab = makeTab();
        const { tm, dropup } = makeHarness(tab);
        const fetchMock = mockFetch({
            '/api/pi-bridge/models': {
                models: [{ provider: 'openai', id: 'gpt-5' }],
            },
            '/api/pi-bridge/fast-mode': {
                ok: true,
                enabled: true,
                applies: true,
            },
        });

        tm.renderPresets('pi');
        expect(
            tm.presetsContainer.querySelector(
                '.pi-rpc-model-trigger .pi-fast-badge',
            ),
        ).toBeNull();

        dropup.classList.remove('hidden');
        tm._renderPiRpcModelsDropup();

        const sw = dropup.querySelector('.pi-fast-mode-switch');
        expect(sw).not.toBeNull();
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.textContent).toBe('Off');

        sw.click();
        await vi.waitFor(() => {
            expect(fetchMock).toHaveBeenCalledWith(
                '/api/pi-bridge/fast-mode',
                expect.objectContaining({ method: 'POST' }),
            );
        });
        const postCall = fetchMock.mock.calls.find(
            ([url]) => url === '/api/pi-bridge/fast-mode',
        );
        expect(JSON.parse(postCall[1].body)).toEqual({
            pane: 'psi-pane-1',
            on: true,
            process_id: 'proc-psi-1',
            generation: '1',
        });

        // Apply the server StateSnapshot that psi publishes right after the toggle.
        tm._acceptPiBridgeState(
            tab,
            {
                type: 'pi-bridge-state',
                pane_id: 'psi-pane-1',
                state: 'managed',
                connected: true,
                generation: '1',
                telemetry_revision: '2',
                process_id: 'proc-psi-1',
                model: 'openai/gpt-5',
                capabilities: [
                    'pi.lifecycle.v1',
                    'pi.models.v1',
                    'psi.fast-mode.v1',
                ],
                service_tier: 'fast',
                service_tier_applies: true,
            },
            tab.ws,
        );

        const trigger = tm.presetsContainer.querySelector(
            '.pi-rpc-model-trigger',
        );
        expect(trigger.classList.contains('is-fast-active')).toBe(true);
        expect(trigger.querySelector('.pi-fast-badge')?.textContent).toBe(
            'fast',
        );
        expect(
            dropup.querySelector('.dropup-header .pi-fast-badge')?.textContent,
        ).toBe('fast');
        const updatedSw = dropup.querySelector('.pi-fast-mode-switch');
        expect(updatedSw.getAttribute('aria-checked')).toBe('true');
        expect(updatedSw.textContent).toBe('On');
    });

    it('keeps toggle ON without header badge on non-GPT models and renders compact mobile badge when active', () => {
        const tab = makeTab({
            model: 'anthropic/claude-sonnet-4-5',
            service_tier: 'fast',
            service_tier_applies: false,
        });
        const { tm, dropup } = makeHarness(tab);
        mockFetch({
            '/api/pi-bridge/models': {
                models: [{ provider: 'anthropic', id: 'claude-sonnet-4-5' }],
            },
        });

        tm.renderPresets('pi');
        expect(
            tm.presetsContainer.querySelector(
                '.pi-rpc-model-trigger .pi-fast-badge',
            ),
        ).toBeNull();

        dropup.classList.remove('hidden');
        tm._renderPiRpcModelsDropup();
        const sw = dropup.querySelector('.pi-fast-mode-switch');
        expect(sw.getAttribute('aria-checked')).toBe('true');
        expect(
            dropup.querySelector('.pi-fast-mode-meta')?.textContent,
        ).toContain('GPT models only');
        expect(
            dropup.querySelector('.dropup-header .pi-fast-badge'),
        ).toBeNull();

        // Compact mobile strip shows compact fast badge when active on GPT model.
        setWidth(390);
        tab.piBridge.model = 'openai/gpt-5';
        tab.piBridge.service_tier_applies = true;
        tm.renderPresets('pi');
        const mobileTrigger = tm.presetsContainer.querySelector(
            '.pi-rpc-model-trigger',
        );
        expect(
            mobileTrigger.querySelector('.pi-fast-badge--compact')?.textContent,
        ).toBe('fast');
    });

    it('surfaces each Fast mode downgrade warning once per generation/sequence', () => {
        const tab = makeTab();
        const { tm } = makeHarness(tab);

        expect(
            tm._acceptPiBridgeFastDowngraded(
                tab,
                {
                    type: 'pi-bridge-fast-downgraded',
                    pane_id: 'psi-pane-1',
                    generation: '1',
                    sequence: '1',
                    run_id: '3',
                },
                tab.ws,
            ),
        ).toBe(true);
        expect(tm.app.showToast).toHaveBeenCalledTimes(1);
        expect(tm.app.showToast).toHaveBeenCalledWith(
            'Fast mode was not applied: the provider served the reply at the standard tier.',
            {
                type: 'info',
                title: 'Fast mode',
                key: 'psi-fast-mode-downgraded',
            },
        );

        // Duplicate sequence in same generation is suppressed.
        expect(
            tm._acceptPiBridgeFastDowngraded(
                tab,
                {
                    type: 'pi-bridge-fast-downgraded',
                    pane_id: 'psi-pane-1',
                    generation: '1',
                    sequence: '1',
                    run_id: '3',
                },
                tab.ws,
            ),
        ).toBe(false);
        expect(tm.app.showToast).toHaveBeenCalledTimes(1);

        // New generation resets sequence ordering.
        expect(
            tm._acceptPiBridgeFastDowngraded(
                tab,
                {
                    type: 'pi-bridge-fast-downgraded',
                    pane_id: 'psi-pane-1',
                    generation: '2',
                    sequence: '1',
                    run_id: '1',
                },
                tab.ws,
            ),
        ).toBe(true);
        expect(tm.app.showToast).toHaveBeenCalledTimes(2);
    });

    it('decodes bridgeState serviceTier and fastModeDowngraded protobuf frames in PTYWebSocket', () => {
        const controls = [];
        const sock = Object.create(PTYWebSocket.prototype);
        sock.onControl = (msg) => controls.push(msg);

        const stateBytes = TerminalServerFrame.encode({
            payload: {
                $case: 'bridgeState',
                value: {
                    paneId: 'psi-pane-1',
                    state: 'managed',
                    connected: true,
                    generation: 1n,
                    telemetryRevision: 4n,
                    model: 'openai/gpt-5',
                    capabilities: ['psi.fast-mode.v1'],
                    serviceTier: 'fast',
                    serviceTierApplies: false,
                },
            },
        }).finish();
        const decodedState = TerminalServerFrame.decode(stateBytes);
        sock._handleBridgeState(decodedState.payload.value);
        expect(controls[0]).toMatchObject({
            type: 'pi-bridge-state',
            service_tier: 'fast',
            service_tier_applies: false,
            capabilities: ['psi.fast-mode.v1'],
        });

        const downBytes = TerminalServerFrame.encode({
            payload: {
                $case: 'fastModeDowngraded',
                value: {
                    paneId: 'psi-pane-1',
                    generation: 2n,
                    sequence: 5n,
                    runId: 9n,
                },
            },
        }).finish();
        const decodedDown = TerminalServerFrame.decode(downBytes);
        sock._handleFastModeDowngraded(decodedDown.payload.value);
        expect(controls[1]).toEqual({
            type: 'pi-bridge-fast-downgraded',
            pane_id: 'psi-pane-1',
            generation: '2',
            sequence: '5',
            run_id: '9',
        });
    });
});
