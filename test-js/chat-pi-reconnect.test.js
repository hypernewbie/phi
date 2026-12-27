// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectControl, ControlCallTimeout } from '../web/chat-pi/client.js';
import { mountChatPi } from '../web/chat-pi/index.js';
import {
    ControlClientFrame,
    ControlServerFrame,
} from '../web/proto/control.js';

// End-to-end over the real control transport: a mounted chat, a socket that
// drops mid-prompt, and a redial. It exists to prove the delivery contract
// the unit tests only approximate: only never-written work replays, a
// written-but-unacknowledged prompt keeps its text, and the reconnect order
// is prompt-then-hydrate.
class FakeWebSocket {
    static instances = [];

    constructor(url) {
        this.url = url;
        this.binaryType = '';
        this.readyState = 0;
        this.sent = [];
        FakeWebSocket.instances.push(this);
    }

    send(raw) {
        this.sent.push(ControlClientFrame.decode(new Uint8Array(raw)));
    }

    open() {
        this.readyState = 1;
        this.onopen?.();
    }

    receive(frame) {
        const bytes = ControlServerFrame.encode(
            ControlServerFrame.fromPartial(frame),
        ).finish();
        this.onmessage?.({ data: new Uint8Array(bytes).buffer });
    }

    close() {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
    }
}

function controlState(over = {}) {
    return {
        sid: 's1',
        title: 'demo',
        cwd: '/work/demo',
        skills: [],
        busy: false,
        status: 'live',
        queueDepth: 0,
        ...over,
    };
}

function reply(socket, id, result) {
    socket.receive({ payload: { $case: 'response', value: { id, result } } });
}

function calls(socket, op) {
    return socket.sent
        .filter((frame) => frame.payload?.$case === 'call')
        .map((frame) => frame.payload.value)
        .filter((call) => call.call.$case === op);
}

function promptTexts(socket) {
    return calls(socket, 'prompt').map((call) => call.call.value.message);
}

async function settle() {
    for (let index = 0; index < 4; index++) await Promise.resolve();
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
    document.body.replaceChildren();
});

describe('Pi chat over a real control socket', () => {
    function startPsi() {
        vi.useFakeTimers();
        vi.stubGlobal('WebSocket', FakeWebSocket);
        const client = connectControl();
        const root = document.createElement('div');
        document.body.append(root);
        const state = controlState({ agent: 'psi', sessionPath: '/saved' });
        const chat = mountChatPi(
            root,
            state.cwd,
            client,
            state.sessionPath,
            undefined,
            undefined,
            undefined,
            undefined,
            'psi',
        );
        const socket = FakeWebSocket.instances[0];
        const open = async () => {
            socket.open();
            reply(socket, calls(socket, 'spawnPsi')[0].id, {
                $case: 'spawnPsi',
                value: {
                    sid: 's1',
                    cwd: state.cwd,
                    state,
                    session: { messages: [], lastSeq: 0n },
                },
            });
            await settle();
        };
        const hydrate = async (socket, lastSeq = 0n, busy = false) => {
            reply(socket, calls(socket, 'hydrate').at(-1).id, {
                $case: 'hydrate',
                value: {
                    session: {
                        messages: [],
                        lastSeq,
                        state: { ...state, busy },
                    },
                },
            });
            await settle();
        };
        return { socket, state, chat, open, hydrate, root };
    }
    it('expires a stalled spawn before the first successful open', async () => {
        const { chat, root } = startPsi();
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        expect(root.textContent).toContain('timeout');
        const latest = FakeWebSocket.instances.at(-1);
        latest.open();
        expect(calls(latest, 'spawnPsi')).toHaveLength(0);
        chat.destroy();
    });
    it('blocks through drops and a short hydrate, ignores stale frames and never replays Psi sends', async () => {
        const { socket, state, chat, open, hydrate } = startPsi();
        await open();
        expect(await chat.sendPsi('early')).toBe(false);
        await hydrate(socket);
        const stale = socket.onmessage;
        const first = chat.sendPsi('test');
        expect(promptTexts(socket)).toEqual(['test']);
        socket.onclose({ code: 1013 });
        await expect(first).rejects.toMatchObject({ transport: true });
        window.dispatchEvent(new Event('online'));
        const second = FakeWebSocket.instances.at(-1);
        second.open();
        expect(calls(second, 'hydrate')).toHaveLength(1);
        second.close();
        window.dispatchEvent(new Event('online'));
        const third = FakeWebSocket.instances.at(-1);
        third.open();
        stale({ data: new ArrayBuffer(0) });
        for (const seq of [2n, 4n])
            third.receive({
                payload: {
                    $case: 'event',
                    value: {
                        sid: 's1',
                        seq,
                        event: {
                            $case: 'stateChanged',
                            value: { change: { $case: 'state', value: state } },
                        },
                    },
                },
            });
        await hydrate(third, 2n);
        expect(await chat.sendPsi('early')).toBe(false);
        expect(calls(third, 'hydrate')).toHaveLength(2);
        await hydrate(third, 4n);
        expect(promptTexts(third)).toEqual([]);
        third.send = () => {
            throw new Error('write refused');
        };
        await expect(chat.sendPsi('no replay')).rejects.toMatchObject({
            notSent: true,
        });
        window.dispatchEvent(new Event('online'));
        const last = FakeWebSocket.instances.at(-1);
        last.open();
        expect(promptTexts(last)).toEqual([]);
        const count = FakeWebSocket.instances.length;
        last.onclose({ code: 1011 });
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        expect(FakeWebSocket.instances).toHaveLength(count);
        chat.destroy();
    });
    it('does not treat identical user text as acceptance, and ignores an expired reply', async () => {
        const { socket, chat, open, hydrate } = startPsi();
        await open();
        await hydrate(socket);
        const first = chat.sendPsi('same');
        socket.receive({
            payload: {
                $case: 'event',
                value: {
                    sid: 's1',
                    seq: 1n,
                    event: {
                        $case: 'messageEnd',
                        value: {
                            message: {
                                role: 'user',
                                content: {
                                    kind: {
                                        $case: 'stringValue',
                                        value: 'same',
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
        const respond = (index, accepted) =>
            reply(socket, calls(socket, 'prompt')[index].id, {
                $case: 'prompt',
                value: { accepted },
            });
        respond(0, false);
        expect(await first).toBe(false);
        const expired = expect(chat.sendPsi('again')).rejects.toThrow(
            'timeout',
        );
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        await expired;
        respond(1, true);
        expect(promptTexts(socket)).toEqual(['same', 'again']);
        // No busy event ever arrived to arm the active-turn watchdog.
        expect(socket.readyState).toBe(3);
        window.dispatchEvent(new Event('online'));
        const replacement = FakeWebSocket.instances.at(-1);
        replacement.open();
        expect(await chat.sendPsi('before hydrate')).toBe(false);
        await hydrate(replacement, 1n);
        expect(promptTexts(replacement)).toEqual([]);
        chat.destroy();
    });
    it('probes silent active turns only, and drops just the unanswered connection', async () => {
        const { socket, state, chat, open, hydrate, root } = startPsi();
        await open();
        await hydrate(socket);
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        expect(calls(socket, 'getState')).toHaveLength(0);
        socket.receive({
            payload: {
                $case: 'event',
                value: {
                    sid: 's1',
                    seq: 1n,
                    event: {
                        $case: 'stateChanged',
                        value: {
                            change: {
                                $case: 'state',
                                value: { ...state, busy: true },
                            },
                        },
                    },
                },
            },
        });
        // A first response may take minutes. Show work on agent_start,
        // not after the next message triggers a full transcript paint.
        expect(root.querySelector('.pi-active-turn.hidden')).toBeNull();
        expect(root.querySelector('.pi-working-label').textContent).toBe(
            'Psi is working',
        );
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        reply(socket, calls(socket, 'getState')[0].id, {
            $case: 'getState',
            value: { state },
        });
        await settle();
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        expect(calls(socket, 'getState')).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(ControlCallTimeout);
        expect(socket.readyState).toBe(3);
        expect(promptTexts(socket)).toEqual([]);
        chat.destroy();
    });
    it('replays only never-written work and keeps an unacknowledged prompt on screen', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('WebSocket', FakeWebSocket);
        const client = connectControl();
        const root = document.createElement('div');
        document.body.appendChild(root);
        const chat = mountChatPi(root, '/work/demo', client);
        const socket = FakeWebSocket.instances[0];
        socket.open();

        reply(socket, calls(socket, 'spawn')[0].id, {
            $case: 'spawn',
            value: {
                sid: 's1',
                title: 'demo',
                cwd: '/work/demo',
                session: { messages: [], lastSeq: 0n },
                state: controlState({ busy: true }),
            },
        });
        await settle();
        reply(socket, calls(socket, 'hydrate')[0].id, {
            $case: 'hydrate',
            value: { session: { messages: [], lastSeq: 0n } },
        });
        await settle();

        // A prompt is written, then the socket dies before its acknowledgement.
        expect(chat.send('first')).toBe(true);
        expect(promptTexts(socket)).toEqual(['first']);
        socket.close();
        await settle();
        expect(root.textContent).toContain('first');
        expect(root.textContent).toContain('Not confirmed');

        // A prompt typed during the outage waits in the outbox: nothing is
        // written and nothing is lost.
        expect(chat.send('second')).toBe(true);
        expect(promptTexts(socket)).toEqual(['first']);
        expect(root.textContent).toContain('second');

        // Redial: only the never-written prompt is replayed, and it goes out
        // before the reconnect resync. The advance stays below the dial
        // watchdog, so the first redial is the one that opens.
        await vi.advanceTimersByTimeAsync(5_000);
        const redialed = FakeWebSocket.instances[1];
        redialed.open();
        expect(promptTexts(redialed)).toEqual(['second']);
        const frameCases = redialed.sent
            .map((frame) => frame.payload?.$case)
            .filter(Boolean);
        expect(frameCases.slice(0, 2)).toEqual(['hello', 'call']);
        expect(redialed.sent[1].payload.value.call.$case).toBe('prompt');
        expect(redialed.sent[2].payload.value.call.$case).toBe('hydrate');

        // The accepted prompt settles; the idle snapshot does not contain the
        // unconfirmed one, so its text must stay visible.
        reply(redialed, calls(redialed, 'prompt')[0].id, {
            $case: 'prompt',
            value: { accepted: true },
        });
        reply(redialed, calls(redialed, 'hydrate')[0].id, {
            $case: 'hydrate',
            value: { session: { messages: [], lastSeq: 0n } },
        });
        await settle();
        redialed.receive({
            payload: {
                $case: 'event',
                value: {
                    sid: 's1',
                    seq: 1n,
                    event: {
                        $case: 'stateChanged',
                        value: {
                            change: {
                                $case: 'state',
                                value: controlState({ busy: false }),
                            },
                        },
                    },
                },
            },
        });
        await settle();
        expect(root.textContent).toContain('first');
        expect(root.textContent).toContain('Not confirmed');
        // The acknowledged prompt is retired at the turn boundary.
        expect(root.textContent).not.toContain('second');

        chat.destroy();
        expect(promptTexts(redialed)).toEqual(['second']);
        client.close();
    });

    it('waits for a due refresh before dialing with the current token', async () => {
        vi.stubGlobal('WebSocket', FakeWebSocket);
        const previousBridge = window.phiAccessAuth;
        let releaseRefresh;
        const refresh = new Promise((resolve) => {
            releaseRefresh = resolve;
        });
        window.phiAccessAuth = {
            refreshAccessIfDue: vi.fn(() => refresh),
            webSocketURL: (url) => {
                url.searchParams.set('token', 'refreshed');
                return url;
            },
        };

        const client = connectControl();
        try {
            expect(
                window.phiAccessAuth.refreshAccessIfDue,
            ).toHaveBeenCalledOnce();
            expect(FakeWebSocket.instances).toHaveLength(0);

            releaseRefresh();
            await settle();
            expect(FakeWebSocket.instances).toHaveLength(1);
            expect(
                new URL(FakeWebSocket.instances[0].url).searchParams.get(
                    'token',
                ),
            ).toBe('refreshed');
        } finally {
            client.close();
            if (previousBridge === undefined) delete window.phiAccessAuth;
            else window.phiAccessAuth = previousBridge;
        }
    });
});
