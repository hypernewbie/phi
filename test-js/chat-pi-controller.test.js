// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../web/chat-pi/client.js', () => ({
    connectControl: vi.fn(),
    CompactCallTimeout: 605_000,
}));
vi.mock('../web/chat-pi/persist.js', () => ({
    savePersisted: vi.fn(),
}));
vi.mock('../web/review-transcript.js', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        createReviewTranscriptView: vi.fn(actual.createReviewTranscriptView),
    };
});

import { connectControl } from '../web/chat-pi/client.js';
import { createReviewTranscriptView } from '../web/review-transcript.js';
import { savePersisted } from '../web/chat-pi/persist.js';
import {
    destroyRpcChat,
    getPiRpcControls,
    getPiRpcStatus,
    mountRpcChat,
    rpcChatInterrupt,
    rpcChatCompact,
    rpcChatSetName,
    subscribePiRpcStatus,
} from '../web/chat-pi/controller.js';
import { mountChatPi } from '../web/chat-pi/index.js';

// Test double for the control transport. Production is call()-only; this
// fake keeps the frame-shaped assertions the suite already makes by mapping
// each operation to the id the old transport used.
function fakeClient() {
    const sent = [];
    const pending = new Map();
    let listener = () => {};
    let accepted = null;
    let hydrateSeq = 0;
    let promptSeq = 0;
    const stateListeners = new Set();
    const legacyId = (op) => {
        switch (op) {
            case 'hydrate':
                return hydrateSeq++ === 0 ? 'hyd' : `hyd-${hydrateSeq - 1}`;
            case 'prompt':
                return `p${++promptSeq}`;
            case 'spawn':
                return 'sp';
            case 'newSession':
                return 'reset';
            case 'setModel':
                return 'set-model';
            case 'setThinking':
                return 'set-thinking';
            case 'setSessionName':
                return 'snm';
            case 'abort':
                return 'abort';
            case 'compact':
                return 'compact';
            case 'getAvailableModels':
                return 'models';
            case 'getAvailableThinkingLevels':
                return 'thinking';
            default:
                return op;
        }
    };
    return {
        sent,
        client: {
            call(op, sid, args) {
                const id = legacyId(op);
                sent.push({ t: 'call', id, op, sid, args });
                return new Promise((resolve, reject) => {
                    pending.set(id, { resolve, reject });
                });
            },
            onMessage(callback) {
                accepted = callback;
                listener = callback;
                return () => {
                    listener = () => {};
                };
            },
            onState(callback) {
                stateListeners.add(callback);
                return () => stateListeners.delete(callback);
            },
            close() {},
        },
        emit(frame) {
            if (frame?.t === 'res') {
                const call = pending.get(frame.id);
                if (call) {
                    pending.delete(frame.id);
                    if (frame.ok) call.resolve(frame.data);
                    else call.reject(new Error(String(frame.error)));
                    return;
                }
            }
            listener(frame);
        },
        setConnected(connected) {
            for (const callback of [...stateListeners]) callback(connected);
        },
        // Delivers even after the controller unsubscribed, to prove a late
        // completion cannot publish after destroy.
        emitAfterUnsubscribe(frame) {
            if (frame?.t === 'res') {
                const call = pending.get(frame.id);
                if (call) {
                    pending.delete(frame.id);
                    if (frame.ok) call.resolve(frame.data);
                    else call.reject(new Error(String(frame.error)));
                    return;
                }
            }
            accepted?.(frame);
        },
    };
}

function canonicalState(overrides = {}) {
    const state = {
        sid: 's1',
        title: 'demo',
        cwd: '/work/demo',
        status: 'live',
        busy: false,
        queueDepth: 0,
        inputTokens: 0,
        outputTokens: 0,
        contextUsedTokens: null,
        contextWindowTokens: null,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        skills: null,
        commands: null,
    };
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete state[key];
        else state[key] = value;
    }
    return state;
}

describe('Pi RPC transcript controller', () => {
    it('sends slash commands raw, sends prompts, and renders bubbles', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/demo', wire.client);
        expect(chat.send('before bootstrap')).toBe(true);
        expect(wire.sent[0]).toMatchObject({
            op: 'spawn',
            args: { cwd: '/work/demo' },
        });
        expect(wire.sent[0].args.sessionPath).toBeUndefined();
        // Queued locally: no prompt frame exists before the sid does.
        expect(wire.sent.some((frame) => frame.op === 'prompt')).toBe(false);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'Pi RPC · demo',
                snapshot: {
                    lastSeq: 0,
                    messages: [{ role: 'user', content: 'saved text' }],
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain the microtask-coalesced paint()
        expect(createReviewTranscriptView).toHaveBeenCalledWith(
            root,
            expect.objectContaining({ title: 'Pi RPC', coder: '/work/demo' }),
        );
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setStructuredMessages = vi.spyOn(view, 'setStructuredMessages');
        const setStructuredPartial = vi.spyOn(view, 'setStructuredPartial');

        expect(root.querySelector('.user-message')?.textContent).toContain(
            'saved text',
        );
        // The prompt typed before bootstrap went out as soon as the sid
        // arrived; drain its ack so the one-at-a-time queue is free.
        const queuedPrompt = wire.sent.find((frame) => frame.op === 'prompt');
        expect(queuedPrompt.args.message).toBe('before bootstrap');
        wire.emit({
            t: 'res',
            id: queuedPrompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('/clear')).toBe(true);
        expect(wire.sent.at(-1)).toMatchObject({
            op: 'prompt',
            sid: 's1',
            args: { message: '/clear' },
        });
        expect(wire.sent.at(-1).args.streamingBehavior).toBeUndefined();
        // Prompts go out one at a time, so the next one waits for this ack.
        wire.emit({
            t: 'res',
            id: wire.sent.at(-1).id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('hello')).toBe(true);
        expect(wire.sent.at(-1)).toMatchObject({
            op: 'prompt',
            sid: 's1',
            args: { message: 'hello', streamingBehavior: 'steer' },
        });

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'hello' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'world' } },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain paint() microtasks
        expect(
            [...root.querySelectorAll('.user-message')].some((node) =>
                node.textContent?.includes('hello'),
            ),
        ).toBe(true);
        expect(root.querySelector('.assistant-message')?.textContent).toContain(
            'world',
        );
        expect(setStructuredMessages).toHaveBeenCalledWith(
            expect.objectContaining({
                length: expect.any(Number),
                slice: expect.any(Function),
            }),
            '',
            expect.any(Map),
        );

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'messageStart',
            data: { message: { role: 'assistant' } },
        });
        const frames = [];
        const raf = vi
            .spyOn(window, 'requestAnimationFrame')
            .mockImplementation((fn) => frames.push(fn));
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 4,
            evt: 'messageUpdate',
            data: {
                assistantMessageEvent: {
                    type: 'text_delta',
                    delta: 'streaming',
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain paint() microtask
        // Milestone 2: streaming `text_delta` no longer triggers a full
        // structured repaint. The narrow live-text path uses
        // setStructuredPartial instead, leaving setStructuredMessages
        // untouched for partials.
        const structuredCallsBeforeStreaming =
            setStructuredMessages.mock.calls.length;
        raf.mockRestore();
        for (const frame of frames) frame(0);
        expect(setStructuredPartial).toHaveBeenLastCalledWith('streaming');
        expect(root.querySelector('.pi-partial')?.textContent).toBe(
            'streaming',
        );
        expect(setStructuredMessages.mock.calls.length).toBe(
            structuredCallsBeforeStreaming,
        );
        // Settling the partial via messageEnd runs the normal full paint
        // and clears the live block.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 5,
            evt: 'messageEnd',
            data: {
                message: {
                    role: 'assistant',
                    content: [{ type: 'text', text: 'streaming world' }],
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setStructuredMessages.mock.calls.length).toBe(
            structuredCallsBeforeStreaming + 1,
        );
        expect(root.querySelector('.pi-streaming')).toBeNull();
    });

    it('reconciles an accepted prompt when Pi emits the user event first', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/event-first', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');
        expect(chat.send('event first')).toBe(true);
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'event first' } },
        });
        await Promise.resolve();
        // The transcript row is proof the prompt landed, so the turn reads as
        // sent even before the control ack arrives.
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({ stateLabel: 'Sent to Pi' }),
        );
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({ stateLabel: 'Sent to Pi' }),
        );
    });

    it('keeps an accepted prompt sent when its response arrives before the user event', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/response-first', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');
        expect(chat.send('response first')).toBe(true);
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({ stateLabel: 'Sent to Pi' }),
        );
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'response first' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({ stateLabel: 'Sent to Pi' }),
        );
    });

    it('interrupts an active Pi session through the abort control call', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/interrupt', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        const interrupted = chat.interrupt();
        const abort = wire.sent.find((frame) => frame.op === 'abort');
        expect(abort).toMatchObject({ op: 'abort', sid: 's1', args: {} });
        wire.emit({
            t: 'res',
            id: abort.id,
            ok: true,
            data: { aborted: true },
        });
        await expect(interrupted).resolves.toEqual({
            aborted: true,
            restored: [],
        });
    });

    it('restores turn prompts in send order through reconciliation and abort settlement', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/restore-order', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('first')).toBe(true);
        const [first] = wire.sent.filter((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'first' } },
        });
        wire.emit({
            t: 'res',
            id: first.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('same')).toBe(true);
        expect(chat.send('same')).toBe(true);
        const interrupted = chat.interrupt();
        const abort = wire.sent.find((frame) => frame.op === 'abort');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { busy: false },
        });
        wire.emit({
            t: 'res',
            id: abort.id,
            ok: true,
            data: { aborted: true },
        });

        await expect(interrupted).resolves.toEqual({
            aborted: true,
            restored: ['first', 'same', 'same'],
        });
    });

    it('publishes CWD synchronously and hydrates after spawn', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        mountChatPi(root, '/work/sync', wire.client, undefined, (status) =>
            statuses.push(status),
        );

        expect(statuses).toEqual([{ cwd: '/work/sync' }]);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
            },
        });
        await Promise.resolve();
        expect(wire.sent.at(-1)).toMatchObject({ op: 'hydrate', sid: 's1' });
    });

    it('merges hydrate state without replacing the transcript snapshot', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        let latestStatus;
        mountChatPi(root, '/work/demo', wire.client, undefined, (status) => {
            if (status) latestStatus = status;
        });
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [{ role: 'user', content: 'spawned' }],
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain spawn paint()
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 1,
                messages: [{ role: 'assistant', content: 'hydrated' }],
                state: {
                    cwd: '/work/other',
                    model: 'pi-4',
                    thinking: 'high',
                    inputTokens: 0,
                    outputTokens: 1200,
                    contextUsedTokens: 42000,
                    contextWindowTokens: 200000,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    skills: ['review'],
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain hydrate paint()

        expect(latestStatus).toEqual({
            cwd: '/work/other',
            model: 'pi-4',
            thinking: 'high',
            inputTokens: 0,
            outputTokens: 1200,
            contextUsedTokens: 42000,
            contextWindowTokens: 200000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            skills: ['review'],
        });
        expect(root.textContent).toContain('hydrated');
        expect(root.textContent).not.toContain('spawned');
    });

    it('retains the backend sessionPath and drops it only on an accepted reset', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => {
                if (status) statuses.push(status);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { sessionPath: '/w/.pi/live.jsonl' },
            },
        });
        await Promise.resolve();
        expect(statuses.at(-1)?.sessionPath).toBe('/w/.pi/live.jsonl');
        // A settle-boundary stateChanged promotes a newly published path...
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { sessionPath: '/w/.pi/settled.jsonl' },
        });
        expect(statuses.at(-1)?.sessionPath).toBe('/w/.pi/settled.jsonl');
        // ...and an empty value must not wipe it.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { sessionPath: '' },
        });
        expect(statuses.at(-1)?.sessionPath).toBe('/w/.pi/settled.jsonl');

        // A cancelled reset keeps the cached status path.
        const cancelled = chat.resetChat();
        wire.emit({
            t: 'res',
            id: 'reset',
            ok: true,
            data: { cancelled: true },
        });
        await cancelled;
        expect(statuses.at(-1)?.sessionPath).toBe('/w/.pi/settled.jsonl');

        // An accepted reset removes it before the promise resolves, so a
        // later control repaint cannot promote the old path again.
        const accepted = chat.resetChat();
        wire.emit({
            t: 'res',
            id: 'reset',
            ok: true,
            data: { cancelled: false, reset: true },
        });
        await accepted;
        expect(statuses.at(-1)?.sessionPath).toBeUndefined();
        expect('sessionPath' in statuses.at(-1)).toBe(false);
    });

    it('keeps typed metadata across error-only and malformed state events', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        mountChatPi(root, '/work/demo', wire.client, undefined, (status) => {
            if (status) statuses.push(status);
        });
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 0,
                messages: [],
                state: {
                    model: 'pi-4',
                    thinking: 'high',
                    inputTokens: 10,
                    outputTokens: 20,
                    contextUsedTokens: 42000,
                    contextWindowTokens: 200000,
                    cacheReadTokens: 30,
                    cacheWriteTokens: 40,
                    skills: ['review'],
                },
            },
        });
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: {
                contextUsedTokens: null,
                contextWindowTokens: 200000,
            },
        });
        expect(statuses.at(-1)).toMatchObject({
            contextUsedTokens: null,
            contextWindowTokens: 200000,
        });
        const valid = statuses.at(-1);
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { error: 'temporary failure' },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'stateChanged',
            data: {
                model: 42,
                thinking: null,
                inputTokens: 'bad',
                outputTokens: Infinity,
                contextUsedTokens: {},
                contextWindowTokens: 'bad',
                cacheReadTokens: 'bad',
                cacheWriteTokens: Infinity,
                skills: ['ok', 7],
            },
        });

        expect(statuses.at(-1)).toEqual(valid);
        expect(statuses.at(-1)).toEqual({
            cwd: '/work/demo',
            model: 'pi-4',
            thinking: 'high',
            inputTokens: 10,
            outputTokens: 20,
            contextUsedTokens: null,
            contextWindowTokens: 200000,
            cacheReadTokens: 30,
            cacheWriteTokens: 40,
            skills: ['review'],
        });
    });

    it('resumes with a session path and hydrates after a sequence gap', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            '/work/demo/.pi/resume.jsonl',
        );

        expect(wire.sent[0]).toMatchObject({
            op: 'spawn',
            args: {
                cwd: '/work/demo',
                sessionPath: '/work/demo/.pi/resume.jsonl',
            },
        });
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 3, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain spawn paint()
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 5,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'gap' } },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain paint() + hydrate request
        expect(wire.sent.at(-1)).toMatchObject({ op: 'hydrate', sid: 's1' });

        const latestHydrate = wire.sent.at(-1);
        wire.emit({
            t: 'res',
            id: latestHydrate.id,
            ok: true,
            data: {
                lastSeq: 5,
                messages: [{ role: 'assistant', content: 'hydrated' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain hydrate paint()
        expect(root.querySelector('.assistant-message')?.textContent).toContain(
            'hydrated',
        );
        expect(chat.send('after hydrate')).toBe(true);
    });

    it('keeps input disabled and shows a bootstrap error without a snapshot', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/demo', wire.client);
        wire.emit({ t: 'res', id: 'sp', ok: true, data: { sid: 's1' } });
        await Promise.resolve();
        await Promise.resolve();

        // No sid will ever arrive, so the draft stays in the composer rather
        // than queueing into a dead pane.
        expect(chat.send('blocked')).toBe(false);
        expect(root.textContent).toContain(
            'bootstrap snapshot missing or malformed',
        );
    });

    it('stops accepting sends after rpcExited', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/demo', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({ t: 'evt', sid: 's1', seq: 1, evt: 'rpcExited', data: {} });
        expect(chat.send('after exit')).toBe(false);
    });

    it('queues a prompt until the session exists, then delivers it in order', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/demo', wire.client);
        expect(chat.send('first')).toBe(true);
        expect(chat.send('second')).toBe(true);
        // Nothing was written: no sid exists yet, so both wait locally.
        const prompts = () =>
            wire.sent
                .filter((frame) => frame.op === 'prompt')
                .map((frame) => frame.args.message);
        expect(prompts()).toEqual([]);
        expect(root.textContent).toContain('Queued: first');

        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        // One at a time: the server runs calls in separate goroutines, so the
        // second prompt waits for the first acknowledgement.
        expect(prompts()).toEqual(['first']);
        wire.emit({
            t: 'res',
            id: wire.sent.filter((frame) => frame.op === 'prompt').at(-1).id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(prompts()).toEqual(['first', 'second']);
    });

    it('resyncs after a reconnect and reports the outage in the status line', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        const hydrates = wire.sent.filter(
            (frame) => frame.op === 'hydrate',
        ).length;

        wire.setConnected(false);
        expect(root.textContent).toContain('Reconnecting…');
        wire.setConnected(true);
        // The dropped span is adopted from the server on every reconnect.
        expect(wire.sent.filter((frame) => frame.op === 'hydrate').length).toBe(
            hydrates + 1,
        );
    });

    it('keeps a rejected setter/reset on the ready sid and still sends the next prompt', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/demo', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();

        const setter = chat.setModel('provider', 'model');
        wire.emit({
            t: 'res',
            id: 'set-model',
            ok: false,
            error: 'setter rejected',
        });
        await expect(setter).rejects.toThrow('setter rejected');
        const reset = chat.resetChat();
        wire.emit({
            t: 'res',
            id: 'reset',
            ok: false,
            error: 'reset rejected',
        });
        await expect(reset).rejects.toThrow('reset rejected');
        expect(chat.send('still ready')).toBe(true);
        expect(wire.sent.at(-1)).toMatchObject({
            op: 'prompt',
            sid: 's1',
            args: { message: 'still ready' },
        });
    });

    it('does not let an older overlapping hydrate overwrite the latest snapshot', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'gap-one' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 4,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'gap-two' } },
        });
        const hydrateCalls = wire.sent.filter(
            (frame) => frame.op === 'hydrate',
        );
        expect(hydrateCalls.map((frame) => frame.id)).toEqual([
            'hyd',
            'hyd-1',
            'hyd-2',
        ]);
        wire.emit({
            t: 'res',
            id: 'hyd-1',
            ok: true,
            data: {
                lastSeq: 2,
                messages: [{ role: 'assistant', content: 'old hydrate' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain hydrate paint()
        expect(root.textContent).not.toContain('old hydrate');
        wire.emit({
            t: 'res',
            id: 'hyd-2',
            ok: true,
            data: {
                lastSeq: 4,
                messages: [{ role: 'assistant', content: 'latest hydrate' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve(); // drain hydrate paint()
        expect(root.textContent).toContain('latest hydrate');
        expect(root.textContent).not.toContain('old hydrate');
    });

    it('reports a refused stream even when no call is pending', () => {
        // Streaming output leaves nothing pending, so a rejection alone would
        // not tell the view that delivery stopped.
        let reportStreamFailure = null;
        const wire = fakeClient();
        connectControl.mockImplementationOnce((callback) => {
            reportStreamFailure = callback;
            return wire.client;
        });
        const root = document.createElement('div');
        mountRpcChat('pane-1', root, '/work/fail');
        expect(typeof reportStreamFailure).toBe('function');
        expect(getPiRpcControls('pane-1')).toMatchObject({ ready: false });

        reportStreamFailure('control event is malformed');

        expect(root.textContent).toContain('control event is malformed');
        expect(getPiRpcControls('pane-1')).toMatchObject({ ready: false });
        destroyRpcChat('pane-1');
    });

    it('keeps independent pane status and removes it before destroy notification', async () => {
        const first = fakeClient();
        const second = fakeClient();
        connectControl
            .mockReturnValueOnce(first.client)
            .mockReturnValueOnce(second.client);
        const notifications = [];
        const unsubscribe = subscribePiRpcStatus((paneId, status) => {
            notifications.push({
                paneId,
                status,
                observed: getPiRpcStatus(paneId),
            });
        });

        mountRpcChat('pane-1', document.createElement('div'), '/work/one');
        mountRpcChat('pane-2', document.createElement('div'), '/work/two');
        expect(getPiRpcStatus('pane-1')).toEqual({ cwd: '/work/one' });
        expect(getPiRpcStatus('pane-2')).toEqual({ cwd: '/work/two' });

        first.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 'one', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        first.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 0,
                messages: [],
                state: { model: 'model-one' },
            },
        });
        await Promise.resolve();
        expect(getPiRpcStatus('pane-1')).toMatchObject({
            cwd: '/work/one',
            model: 'model-one',
        });
        expect(getPiRpcStatus('pane-2')).toEqual({ cwd: '/work/two' });

        destroyRpcChat('pane-1');
        expect(getPiRpcStatus('pane-1')).toBeNull();
        expect(notifications.at(-1)).toEqual({
            paneId: 'pane-1',
            status: null,
            observed: null,
        });
        expect(getPiRpcStatus('pane-2')).toEqual({ cwd: '/work/two' });
        unsubscribe();
        destroyRpcChat('pane-2');
    });

    it('interrupt() rejects when sessionActive is false and sends no abort frame', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/idle', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        await expect(chat.interrupt()).rejects.toThrow('Pi RPC is not active');
        expect(wire.sent.some((frame) => frame.op === 'abort')).toBe(false);
    });

    it('interrupt() dedupes a concurrent second abort while the first is in flight and clears after completion', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/dedupe', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        const first = chat.interrupt();
        const aborts = wire.sent.filter((frame) => frame.op === 'abort');
        expect(aborts).toHaveLength(1);
        // Second concurrent call must be deduped — abortInFlight is true.
        await expect(chat.interrupt()).rejects.toThrow(
            'Pi interrupt is already pending',
        );
        expect(wire.sent.filter((frame) => frame.op === 'abort')).toHaveLength(
            1,
        );

        wire.emit({
            t: 'res',
            id: aborts[0].id,
            ok: true,
            data: { aborted: true },
        });
        await expect(first).resolves.toEqual({ aborted: true, restored: [] });

        // After the first abort completes, abortInFlight is cleared and a
        // fresh interrupt can send a new abort frame.
        const second = chat.interrupt();
        expect(wire.sent.filter((frame) => frame.op === 'abort')).toHaveLength(
            2,
        );
        const followUp = wire.sent.filter((frame) => frame.op === 'abort');
        wire.emit({
            t: 'res',
            id: followUp[1].id,
            ok: true,
            data: { aborted: true },
        });
        await expect(second).resolves.toEqual({ aborted: true, restored: [] });
    });

    it('interrupt() clears abortInFlight after the abort call fails', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/fail', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        const first = chat.interrupt();
        const [abort] = wire.sent.filter((frame) => frame.op === 'abort');
        wire.emit({
            t: 'res',
            id: abort.id,
            ok: false,
            error: 'Pi rejected abort',
        });
        await expect(first).rejects.toThrow('Pi rejected abort');

        // After failure, abortInFlight must be cleared so a retry can run.
        const second = chat.interrupt();
        expect(wire.sent.filter((frame) => frame.op === 'abort')).toHaveLength(
            2,
        );
        const [, followUp] = wire.sent.filter((frame) => frame.op === 'abort');
        wire.emit({
            t: 'res',
            id: followUp.id,
            ok: true,
            data: { aborted: true },
        });
        await expect(second).resolves.toEqual({ aborted: true, restored: [] });
    });

    it('rpcChatInterrupt forwards to mountChatPi.interrupt and rejects missing panes', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        connectControl.mockReturnValueOnce(wire.client);
        mountRpcChat('pane-1', root, '/work/forward');
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        const promise = rpcChatInterrupt('pane-1');
        const [abort] = wire.sent.filter((frame) => frame.op === 'abort');
        expect(abort).toMatchObject({ op: 'abort', sid: 's1', args: {} });
        wire.emit({
            t: 'res',
            id: abort.id,
            ok: true,
            data: { aborted: true },
        });
        await expect(promise).resolves.toEqual({ aborted: true, restored: [] });

        await expect(rpcChatInterrupt('unknown-pane')).rejects.toThrow(
            'unknown or destroyed Pi RPC pane: unknown-pane',
        );
    });

    it('rpcChatCompact forwards to mountChatPi.compact and rejects missing panes', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        connectControl.mockReturnValueOnce(wire.client);
        mountRpcChat('pane-1', root, '/work/compact');
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        const promise = rpcChatCompact('pane-1');
        const [compactFrame] = wire.sent.filter(
            (frame) => frame.op === 'compact',
        );
        expect(compactFrame).toMatchObject({
            op: 'compact',
            sid: 's1',
            args: {},
        });
        wire.emit({
            t: 'res',
            id: compactFrame.id,
            ok: true,
            data: { state: { model: 'm', thinking: 'high' } },
        });
        await expect(promise).resolves.toEqual({
            state: { model: 'm', thinking: 'high' },
        });

        await expect(rpcChatCompact('unknown-pane')).rejects.toThrow(
            'unknown or destroyed Pi RPC pane: unknown-pane',
        );
    });

    it('rpcChatSetName forwards to mountChatPi.setName and rejects missing panes and rejections', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        connectControl.mockReturnValueOnce(wire.client);
        mountRpcChat('pane-1', root, '/work/rename');
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();

        const promise = rpcChatSetName('pane-1', '  Audit auth module  ');
        const [rename] = wire.sent.filter(
            (frame) => frame.op === 'setSessionName',
        );
        expect(rename).toMatchObject({
            op: 'setSessionName',
            sid: 's1',
            args: { name: 'Audit auth module' },
        });
        wire.emit({
            t: 'res',
            id: rename.id,
            ok: true,
            data: { state: { title: 'Audit auth module' } },
        });
        await expect(promise).resolves.toEqual({
            state: { title: 'Audit auth module' },
        });

        await expect(
            rpcChatSetName('unknown-pane', 'anything'),
        ).rejects.toThrow('unknown or destroyed Pi RPC pane: unknown-pane');

        // Rejection from the backend surfaces to the caller.
        const rejectWire = fakeClient();
        connectControl.mockReturnValueOnce(rejectWire.client);
        mountRpcChat('pane-2', root, '/work/rename-reject');
        rejectWire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's2', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const rejected = rpcChatSetName('pane-2', 'Forbidden');
        const [rejectCall] = rejectWire.sent.filter(
            (frame) => frame.op === 'setSessionName',
        );
        rejectWire.emit({
            t: 'res',
            id: rejectCall.id,
            ok: false,
            error: 'name not allowed',
        });
        await expect(rejected).rejects.toThrow('name not allowed');
    });

    it('keeps a refused prompt visible and still delivers the one queued behind it', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/reject', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('first')).toBe(true);
        expect(chat.send('second')).toBe(true);
        // One at a time: only the first prompt is on the wire.
        const prompts = wire.sent.filter((frame) => frame.op === 'prompt');
        expect(prompts).toHaveLength(1);
        const [firstPrompt] = prompts;

        wire.emit({
            t: 'res',
            id: firstPrompt.id,
            ok: true,
            data: { accepted: false },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(root.textContent).toContain('Error: prompt was not accepted');
        // The refused text stays on screen, and the queue moves on.
        expect(root.textContent).toContain('Not confirmed: first');
        const secondPrompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        expect(secondPrompt.args.message).toBe('second');

        wire.emit({
            t: 'res',
            id: secondPrompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'second' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('second');
        // The delivered prompt reconciled; the refused one is still shown.
        const optimistics = root.querySelectorAll(
            '[data-pi-optimistic-message="true"]',
        );
        expect(optimistics).toHaveLength(1);
        expect(optimistics[0].textContent).toContain('Not confirmed: first');
    });

    it('keeps the text of a prompt that fails after the turn already settled', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/late-fail', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('late text')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        // The turn settles before the prompt is acknowledged.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: false },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        // The failure arrives after the boundary retired the record; its text
        // must come back rather than vanish.
        expect(root.textContent).toContain('Not confirmed: late text');
    });

    it('retires an unconfirmed prompt once the transcript contains it', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/unconfirmed', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('may have landed')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        // A transport drop leaves the prompt written but unacknowledged.
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: may have landed');

        // The authoritative transcript proves it landed; the row goes.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 1,
                messages: [{ role: 'user', content: 'may have landed' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        // The transcript (not the pinned prompt marker) must show the row once.
        const transcript = root.querySelector('.review-chat-wrapper');
        expect(transcript.textContent).not.toContain('Not confirmed');
        expect(transcript.textContent).toContain('may have landed');
    });

    it('renders one row per confirmed prompt, with no optimistic duplicate', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/one-row', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('only once')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'only once' } },
        });
        await Promise.resolve();
        await Promise.resolve();

        const rows = [...root.querySelectorAll('.user-message')].filter(
            (node) =>
                (node.textContent ?? '').includes('only once') &&
                node.closest('.review-chat-wrapper') !== null,
        );
        expect(rows).toHaveLength(1);
    });

    it('does not retire a new prompt against an identical row from history', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/history-match', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [{ role: 'user', content: 'retry' }],
                },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('retry')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        // The same text exists in history, but it was already there before
        // this prompt was typed, so it proves nothing about delivery.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 1,
                messages: [{ role: 'user', content: 'retry' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: retry');
    });

    it('does not confirm a pre-bootstrap prompt with history it never wrote', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/pre-bootstrap', wire.client);

        // Typed before the session exists: nothing about the transcript is
        // known yet, so its history must never count as this prompt landing.
        expect(chat.send('retry')).toBe(true);
        expect(wire.sent.some((frame) => frame.op === 'prompt')).toBe(false);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [{ role: 'user', content: 'retry' }],
                },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 1,
                messages: [{ role: 'user', content: 'retry' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: retry');
    });

    it('does not let one transcript row confirm two identical prompts', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/two-identical', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        // Both are typed before either is acknowledged, so both are queued
        // behind the same empty transcript.
        expect(chat.send('again')).toBe(true);
        expect(chat.send('again')).toBe(true);
        const first = wire.sent.filter((frame) => frame.op === 'prompt')[0];
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'again' } },
        });
        wire.emit({
            t: 'res',
            id: first.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        const second = wire.sent.filter((frame) => frame.op === 'prompt')[1];
        wire.emit({
            t: 'res',
            id: second.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        // The transcript still holds only the first prompt's row.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 2,
                messages: [{ role: 'user', content: 'again' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: again');
    });

    it('rebases pending prompts when a reconnect snapshot replaced the transcript', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/replaced', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [
                        { role: 'user', content: 'old one' },
                        { role: 'user', content: 'old two' },
                    ],
                },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('kept')).toBe(true);
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        // Compaction reset the transcript while the stream was down: the
        // reset event never arrived, and the reconnect snapshot is shorter
        // than the boundary the pending record recorded.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 3,
                messages: [{ role: 'user', content: 'kept' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).not.toContain('Not confirmed: kept');
    });

    it('dispatches a prompt queued during a reset hydrate as soon as it lands', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/reset-queue', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        // The transcript is about to be replaced, so its history is unknown
        // until the reset hydrate lands.
        wire.emit({ t: 'evt', sid: 's1', seq: 1, evt: 'transcriptReset' });
        await Promise.resolve();
        expect(chat.send('after reset')).toBe(true);
        expect(wire.sent.some((frame) => frame.op === 'prompt')).toBe(false);

        wire.emit({
            t: 'res',
            id: 'hyd-1',
            ok: true,
            data: {
                lastSeq: 2,
                messages: [],
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        expect(prompt.args.message).toBe('after reset');
    });

    it('retries the hydrate a failed reset left behind', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/reset-failed', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        wire.emit({ t: 'evt', sid: 's1', seq: 1, evt: 'transcriptReset' });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd-1',
            ok: false,
            error: 'control call timeout',
        });
        await Promise.resolve();
        await Promise.resolve();

        // Sending into an unknown transcript must ask for it again rather
        // than park the prompt until the next reconnect.
        expect(chat.send('retry hydrate')).toBe(true);
        await Promise.resolve();
        expect(
            wire.sent.filter((frame) => frame.op === 'hydrate'),
        ).toHaveLength(3);
        wire.emit({
            t: 'res',
            id: 'hyd-2',
            ok: true,
            data: {
                lastSeq: 3,
                messages: [],
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            wire.sent.find((frame) => frame.op === 'prompt')?.args.message,
        ).toBe('retry hydrate');
    });

    it('forgets row ownership when a reconnect replaced the transcript', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/empty-outgoing', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [],
                },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        // The first prompt is delivered, so no record remains to carry a
        // boundary, but its row is still owned by the ledger.
        expect(chat.send('first')).toBe(true);
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'first' } },
        });
        const first = wire.sent.find((frame) => frame.op === 'prompt');
        wire.emit({
            t: 'res',
            id: first.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();

        // Compaction reset the transcript while the stream was down.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 4,
                messages: [],
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('second')).toBe(true);
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 5,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'second' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const wrapper = root.querySelector('.review-chat-wrapper');
        expect(
            [...wrapper.querySelectorAll('.user-message')].filter((node) =>
                (node.textContent ?? '').includes('second'),
            ),
        ).toHaveLength(1);
        expect(root.textContent).not.toContain('secondsecond');
        chat.destroy();
    });

    it('does not resurrect a prompt its own idle hydrate retired', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/idle-hydrate', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('settled')).toBe(true);
        const prompt = wire.sent.find((frame) => frame.op === 'prompt');
        // The snapshot proves the prompt landed and that the turn is over.
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 2,
                messages: [{ role: 'user', content: 'settled' }],
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(root.textContent).not.toContain('Not confirmed');
        const wrapper = root.querySelector('.review-chat-wrapper');
        expect(
            [...wrapper.querySelectorAll('.user-message')].filter((node) =>
                (node.textContent ?? '').includes('settled'),
            ),
        ).toHaveLength(1);
    });

    it('does not resurrect a delivered prompt when its ack fails late', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/delivered', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('already there')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'already there' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { busy: false },
        });
        await Promise.resolve();
        // The rejected request lands after the transcript already has the
        // prompt: it may not add a second, doubting row.
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();

        const transcript = root.querySelector('.review-chat-wrapper');
        expect(transcript.textContent).not.toContain('Not confirmed');
        expect(transcript.textContent).not.toContain('Sent to Pi');
        expect(
            [...transcript.querySelectorAll('.user-message')].filter((node) =>
                (node.textContent ?? '').includes('already there'),
            ),
        ).toHaveLength(1);
    });

    it('non-matching authoritative user text leaves the optimistic record; identical texts reconcile via renderedUserText', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/reconcile', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        // 1. Non-matching authoritative user text does NOT consume the
        //    optimistic record. Distinct prompt text makes the
        //    optimistic marker unique, so we can track it across events.
        expect(chat.send('alpha')).toBe(true);
        const [firstPrompt] = wire.sent.filter(
            (frame) => frame.op === 'prompt',
        );
        wire.emit({
            t: 'res',
            id: firstPrompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            root.querySelectorAll('[data-pi-optimistic-prompt="true"]'),
        ).toHaveLength(1);
        // A different authoritative user text must not reconcile.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'beta' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            root.querySelectorAll('[data-pi-optimistic-prompt="true"]'),
        ).toHaveLength(1);

        // 2. Identical-text reconciliation: a matching authoritative
        //    user event consumes the optimistic record via the
        //    renderedUserText path.
        expect(chat.send('alpha')).toBe(true);
        const prompts = wire.sent.filter((frame) => frame.op === 'prompt');
        const [, secondPrompt] = prompts;
        wire.emit({
            t: 'res',
            id: secondPrompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            root.querySelectorAll('[data-pi-optimistic-prompt="true"]'),
        ).toHaveLength(2);
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'alpha' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        // One matching event reconciles ONE prompt (the oldest match by
        // renderedUserText). The second identical prompt remains
        // optimistic in the DOM.
        expect(
            root.querySelectorAll('[data-pi-optimistic-prompt="true"]'),
        ).toHaveLength(1);
    });

    it('stranded optimistic records clear on agent_settled and on prompt control failure', async () => {
        // 1. agent_settled (busy: false) clears the entire outgoing queue.
        const settledRoot = document.createElement('div');
        const settledWire = fakeClient();
        const settledChat = mountChatPi(
            settledRoot,
            '/work/stranded-settled',
            settledWire.client,
        );
        settledWire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(settledChat.send('alpha')).toBe(true);
        expect(settledChat.send('beta')).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        // Two stranded optimistic records are in the DOM before the
        // settled boundary. They differ by text but share the optimistic
        // prefix; the LATEST is the only one with the active marker.
        // Query the transcript only — the active-prompt overlay lives
        // in a sibling of the transcript and would inflate the count.
        const transcriptEl = settledRoot.querySelector('.review-chat-wrapper');
        const transcript = transcriptEl;
        const transcriptOptimisticCount = () =>
            [...transcript.querySelectorAll('.user-message')].filter((node) =>
                /^(Sending|Sent to Pi|Queued|Not confirmed): /u.test(
                    node.textContent ?? '',
                ),
            ).length;
        expect(transcriptOptimisticCount()).toBe(2);
        // Busy transitions to false (agent_settled). The written record is
        // retired; the queued one never left the browser, so the turn
        // boundary must not erase text the user still expects to send.
        settledWire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: false },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(transcriptOptimisticCount()).toBe(1);
        expect(transcript.textContent).toContain('Queued: beta');
        expect(transcript.textContent).not.toContain('alpha');
        // sessionActive is now false — interrupt() rejects.
        await expect(settledChat.interrupt()).rejects.toThrow(
            'Pi RPC is not active',
        );

        // 2. Prompt control failure (rejected prompt) clears only the
        //    matching optimistic record; surviving prompts are kept.
        const failRoot = document.createElement('div');
        const failWire = fakeClient();
        const failChat = mountChatPi(
            failRoot,
            '/work/stranded-fail',
            failWire.client,
        );
        failWire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(failChat.send('alpha')).toBe(true);
        expect(failChat.send('beta')).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        const prompts = failWire.sent.filter((frame) => frame.op === 'prompt');
        const [firstPrompt] = prompts;
        // One at a time: the second is still queued locally.
        expect(prompts).toHaveLength(1);
        // Reject the first prompt; the queued second one goes out next.
        failWire.emit({
            t: 'res',
            id: firstPrompt.id,
            ok: false,
            error: 'control connection closed',
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(failRoot.textContent).toContain(
            'Error: control connection closed',
        );
        const secondPrompt = failWire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        expect(secondPrompt.args.message).toBe('beta');
        // The unconfirmed "alpha" and the in-flight "beta" both stay on
        // screen until the transcript reconciles them.
        const failTranscript = failRoot.querySelector('.review-chat-wrapper');
        const optimistics = failTranscript.querySelectorAll(
            '[data-pi-optimistic-message="true"]',
        );
        expect(optimistics).toHaveLength(2);
        const labels = [...optimistics].map((node) => node.textContent ?? '');
        expect(labels.some((text) => text.includes('alpha'))).toBe(true);
        expect(labels.some((text) => text.includes('beta'))).toBe(true);
        // And the second prompt can still reconcile via renderedUserText.
        failWire.emit({
            t: 'res',
            id: secondPrompt.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        failWire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'beta' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            failTranscript.querySelector('[data-pi-optimistic-prompt="true"]'),
        ).toBeNull();
    });

    // Milestone 2: a long burst of streaming `text_delta` events must
    // NOT call setStructuredMessages at all. The live-text path uses
    // setStructuredPartial so each token avoids a full transcript
    // rebuild + savePersisted serialize+write. The settling messageEnd
    // runs the full structured repaint exactly once and clears the
    // .pi-streaming block.
    it('streams 100 text_delta events through setStructuredPartial without repainting', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/stream', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setStructuredMessages = vi.spyOn(view, 'setStructuredMessages');
        const setStructuredPartial = vi.spyOn(view, 'setStructuredPartial');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageStart',
            data: { message: { role: 'assistant' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        // messageStart with no prior partial is a 'none' disposition.
        expect(setStructuredPartial).not.toHaveBeenCalled();

        const frames = [];
        const raf = vi
            .spyOn(window, 'requestAnimationFrame')
            .mockImplementation((fn) => frames.push(fn));
        for (let i = 0; i < 100; i++) {
            wire.emit({
                t: 'evt',
                sid: 's1',
                seq: 2 + i,
                evt: 'messageUpdate',
                data: {
                    assistantMessageEvent: {
                        type: 'text_delta',
                        contentIndex: 0,
                        delta: ` t${i}`,
                    },
                },
            });
            await Promise.resolve();
            await Promise.resolve();
        }
        // No full repaint happened during the burst.
        expect(setStructuredMessages).not.toHaveBeenCalled();
        raf.mockRestore();
        expect(frames).toHaveLength(1);
        expect(root.querySelector('.pi-partial')).toBeNull();
        frames[0](0);
        expect(setStructuredPartial).toHaveBeenCalledTimes(100);
        const livePartial = root.querySelector('.pi-partial');
        expect(livePartial).not.toBeNull();
        const expected =
            ' t0 t1 t2 t3 t4 t5 t6 t7 t8 t9' +
            Array.from({ length: 90 }, (_, i) => ` t${i + 10}`).join('');
        expect(livePartial.textContent).toBe(expected);
        expect(root.querySelectorAll('.pi-streaming')).toHaveLength(1);

        // Settle: one messageEnd runs the full repaint and clears the
        // live block.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 102,
            evt: 'messageEnd',
            data: {
                message: {
                    role: 'assistant',
                    content: [{ type: 'text', text: expected }],
                },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setStructuredMessages).toHaveBeenCalledTimes(1);
        // setStructuredPartial is not called with '' on messageEnd; the
        // live block is cleared by the setStructuredMessages rebuild.
        // partial-clear only fires on a subsequent messageStart with a
        // still-open partial, which is not part of this burst.
        expect(
            setStructuredPartial.mock.calls.some(([text]) => text === ''),
        ).toBe(false);
        expect(root.querySelector('.pi-streaming')).toBeNull();

        // chat variable referenced to keep lint happy and to exercise
        // the early-return on destroyed state.
        void chat;
    });

    it('renders at most 100 settled messages and pages older history without duplicates', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/window', wire.client);
        const messages = Array.from({ length: 101 }, (_, i) => ({
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: `m-${i}`,
        }));
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages } },
        });
        await Promise.resolve();
        await Promise.resolve();

        const transcript = root.querySelector('.review-chat-wrapper');
        const blocks = () => [
            ...transcript.querySelectorAll(
                '.user-message, .assistant-message:not(.pi-streaming)',
            ),
        ];
        expect(blocks()).toHaveLength(100);
        expect(transcript.textContent).not.toContain('m-0');

        transcript.dispatchEvent(new Event('scroll'));
        const older = blocks();
        expect(older).toHaveLength(100);
        expect(older.map((node) => node.textContent)).toContain('m-0');
        expect(new Set(older.map((node) => node.textContent)).size).toBe(100);
    });

    it('batches settled persistence, skips streaming deltas, and flushes on teardown', async () => {
        vi.useFakeTimers();
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/persist', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const hydrate = wire.sent.find((frame) => frame.op === 'hydrate');
        wire.emit({
            t: 'res',
            id: hydrate.id,
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        await vi.runAllTimersAsync();
        savePersisted.mockClear();

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageStart',
            data: { message: { role: 'assistant' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'messageUpdate',
            data: {
                assistantMessageEvent: { type: 'text_delta', delta: 'a' },
            },
        });
        expect(savePersisted).not.toHaveBeenCalled();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'a' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 4,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'next' } },
        });
        await vi.advanceTimersByTimeAsync(249);
        expect(savePersisted).not.toHaveBeenCalled();
        chat.destroy();
        expect(savePersisted).toHaveBeenCalledTimes(1);
        expect(savePersisted).toHaveBeenLastCalledWith(
            's1',
            expect.arrayContaining([
                expect.objectContaining({ content: 'a' }),
                expect.objectContaining({ content: 'next' }),
            ]),
        );
        await vi.advanceTimersByTimeAsync(1);
        expect(savePersisted).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it('flushes a pending settled transcript once when Pi exits', async () => {
        vi.useFakeTimers();
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/exit-persist', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const hydrate = wire.sent.find((frame) => frame.op === 'hydrate');
        wire.emit({
            t: 'res',
            id: hydrate.id,
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        await vi.runAllTimersAsync();
        savePersisted.mockClear();

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'saved on exit' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'rpcExited',
            data: {},
        });
        expect(savePersisted).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(250);
        expect(savePersisted).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it('persists reset hydrates once and cancels stale pending saves for gap hydrates', async () => {
        vi.useFakeTimers();
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/reset-persist', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const initialHydrate = wire.sent.find(
            (frame) => frame.op === 'hydrate',
        );
        wire.emit({
            t: 'res',
            id: initialHydrate.id,
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        await vi.runAllTimersAsync();
        savePersisted.mockClear();

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'before-reset' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'transcriptReset',
            data: {},
        });
        const resetHydrate = wire.sent.at(-1);
        expect(resetHydrate).toMatchObject({ op: 'hydrate', sid: 's1' });
        wire.emit({
            t: 'res',
            id: resetHydrate.id,
            ok: true,
            data: {
                lastSeq: 2,
                messages: [{ role: 'assistant', content: 'after-reset' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(savePersisted).toHaveBeenCalledTimes(1);
        expect(savePersisted).toHaveBeenLastCalledWith('s1', [
            expect.objectContaining({ content: 'after-reset' }),
        ]);

        savePersisted.mockClear();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'messageEnd',
            data: { message: { role: 'assistant', content: 'pending' } },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 5,
            evt: 'stateChanged',
            data: {},
        });
        await vi.advanceTimersByTimeAsync(250);
        expect(savePersisted).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it('ignores a stale stateChanged event before applying UI state', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const controls = [];
        mountChatPi(
            root,
            '/work/stale-state',
            wire.client,
            undefined,
            undefined,
            (state) => controls.push(state),
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: false },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: true },
        });
        expect(controls.at(-1)).toEqual(
            expect.objectContaining({ busy: true }),
        );
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: false },
        });
        expect(controls.at(-1)).toEqual(
            expect.objectContaining({ busy: true }),
        );
    });

    it('does not reconcile an optimistic prompt from a stale user messageEnd', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/stale-user', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(chat.send('keep optimistic')).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 0,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'keep optimistic' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(
            root.querySelector('[data-pi-optimistic-prompt="true"]'),
        ).not.toBeNull();
    });

    it('keeps a pending prompt visible across a transcript reset and re-anchors it', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/reset-pending', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: {
                    lastSeq: 0,
                    messages: [{ role: 'user', content: 'old history' }],
                },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(chat.send('still pending')).toBe(true);
        const prompt = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'res',
            id: prompt.id,
            ok: false,
            error: 'control connection lost',
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: still pending');

        // The reset clears the transcript; the text stays, and its anchor
        // restarts at the empty history.
        wire.emit({ t: 'evt', sid: 's1', seq: 1, evt: 'transcriptReset' });
        const resetHydrate = wire.sent.at(-1);
        expect(resetHydrate).toMatchObject({ op: 'hydrate' });
        wire.emit({
            t: 'res',
            id: resetHydrate.id,
            ok: true,
            data: { lastSeq: 1, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Not confirmed: still pending');

        // A row in the new transcript proves it landed after all.
        wire.emit({ t: 'evt', sid: 's1', seq: 2, evt: 'hydrate' });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'messageEnd',
            data: { message: { role: 'user', content: 'still pending' } },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).not.toContain('Not confirmed');
    });

    it('does not request reset hydrate for a stale transcriptReset event', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/stale-reset', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const hydratesBefore = wire.sent.filter(
            (frame) => frame.op === 'hydrate',
        ).length;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 0,
            evt: 'transcriptReset',
            data: {},
        });
        expect(
            wire.sent.filter((frame) => frame.op === 'hydrate'),
        ).toHaveLength(hydratesBefore);
    });

    it('uses the active-turn update path when valid stateChanged becomes idle', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/idle-state', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setStructuredMessages = vi.spyOn(view, 'setStructuredMessages');
        expect(root.querySelector('.pi-active-turn.hidden')).toBeNull();
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');
        const replaceChildren = vi.spyOn(view.transcript, 'replaceChildren');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: false },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setStructuredMessages).not.toHaveBeenCalled();
        expect(replaceChildren).not.toHaveBeenCalled();
        expect(setActiveTurn).toHaveBeenLastCalledWith(null);
    });

    it('updates optimistic prompt send and response state without rebuilding the transcript', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const chat = mountChatPi(root, '/work/narrow-prompt', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
                state: { busy: true },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setStructuredMessages = vi.spyOn(view, 'setStructuredMessages');
        const replaceChildren = vi.spyOn(view.transcript, 'replaceChildren');

        expect(chat.send('accepted prompt')).toBe(true);
        expect(root.textContent).toContain('Sending: accepted prompt');
        expect(setStructuredMessages).not.toHaveBeenCalled();
        expect(replaceChildren).not.toHaveBeenCalled();
        const accepted = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'res',
            id: accepted.id,
            ok: true,
            data: { accepted: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Sent to Pi: accepted prompt');
        expect(setStructuredMessages).not.toHaveBeenCalled();
        expect(replaceChildren).not.toHaveBeenCalled();

        expect(chat.send('rejected prompt')).toBe(true);
        const rejected = wire.sent
            .filter((frame) => frame.op === 'prompt')
            .at(-1);
        wire.emit({
            t: 'res',
            id: rejected.id,
            ok: true,
            data: { accepted: false },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('Error: prompt was not accepted');
        // A refused prompt keeps its text on screen; it is never dropped.
        expect(root.textContent).toContain('rejected prompt');
        expect(setStructuredMessages).not.toHaveBeenCalled();
        expect(replaceChildren).not.toHaveBeenCalled();
    });
});

describe('Pi RPC transcript controller (pi error surfaces — Milestone 4)', () => {
    async function bootReady(wire) {
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                snapshot: { lastSeq: 0, messages: [] },
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
    }

    it('autoRetryStart stashes retry state and updates the working label without an active prompt', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 2, maxAttempts: 5 },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({
                active: false,
                retry: { attempt: 2, maxAttempts: 5 },
            }),
        );
        const working = root.querySelector('.pi-working-label');
        expect(working.textContent).toBe('Retrying · attempt 2 of 5');
        expect(
            root.querySelector('.pi-active-turn').classList.contains('hidden'),
        ).toBe(false);
    });

    it('autoRetryEnd clears retry state and hides the working row', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 1, maxAttempts: 3 },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'autoRetryEnd',
            data: { success: true },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(null);
        expect(
            root.querySelector('.pi-active-turn').classList.contains('hidden'),
        ).toBe(true);
    });

    it('autoRetryEnd {success:false} sets the "Retry failed after N attempts: ..." status bar', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 1, maxAttempts: 3 },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'autoRetryEnd',
            data: { success: false, attempt: 3, finalError: 'rate limit' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe(
            'Retry failed after 3 attempts: rate limit',
        );
    });

    it('autoRetryEnd {success:false} uses "attempt" singular when N=1', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 1, maxAttempts: 1 },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'autoRetryEnd',
            data: { success: false, attempt: 1, finalError: 'boom' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe(
            'Retry failed after 1 attempt: boom',
        );
    });

    it('autoRetryEnd {success:false} with no finalError falls back to "Unknown error"', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 1, maxAttempts: 3 },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'autoRetryEnd',
            data: { success: false, attempt: 3 },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe(
            'Retry failed after 3 attempts: Unknown error',
        );
    });

    it('autoRetryStart with non-numeric attempt is ignored (no stray retry state)', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'autoRetryStart',
            data: { attempt: 'one', maxAttempts: 3 },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).not.toHaveBeenCalled();
    });

    it('summarizationRetryScheduled sets retry state AND status bar; summarizationRetryFinished clears', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'summarizationRetryScheduled',
            data: { attempt: 1, maxAttempts: 4, errorMessage: 'transient' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({
                active: false,
                retry: { attempt: 1, maxAttempts: 4 },
            }),
        );
        expect(view.status.textContent).toBe('pi: transient');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'summarizationRetryFinished',
            data: {},
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(null);
    });

    it('extensionError sets "pi extension error: ..." status bar', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'extensionError',
            data: { error: 'extension exploded' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe(
            'pi extension error: extension exploded',
        );
    });

    it('compactionEnd {aborted:true,reason:"manual"} shows "Compaction cancelled"', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { aborted: true, reason: 'manual' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe('Compaction cancelled');
        // aborted branches never set an ephemeral row.
        expect(setEphemeralError).not.toHaveBeenCalledWith(expect.any(String));
    });

    it('compactionEnd {aborted:true,reason:"auto"} shows "Auto-compaction cancelled"', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { aborted: true, reason: 'auto' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe('Auto-compaction cancelled');
    });

    it('compactionEnd {reason:"manual",errorMessage:"..."} routes to status bar', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'manual', errorMessage: 'compaction boom' },
        });
        await Promise.resolve();
        expect(view.status.textContent).toBe('pi: compaction boom');
        expect(setEphemeralError).not.toHaveBeenCalledWith(expect.any(String));
    });

    it('compactionEnd {reason:"auto",errorMessage:"..."} appends an ephemeral red row', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'auto', errorMessage: 'provider 500' },
        });
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith('provider 500');
    });

    it('compactionEnd {reason:"auto",errorMessage:null} clears any stale ephemeral row', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'auto', errorMessage: 'first failure' },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'compactionEnd',
            data: { reason: 'auto' },
        });
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith(null);
    });

    it('applyState busy→false clears any stranded retry state (gap-loss guard)', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire, root);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setActiveTurn = vi.spyOn(view, 'setActiveTurn');

        // Enter busy=true via stateChanged so the next busy=false
        // actually crosses the busy→false edge (busy starts false;
        // a stateChanged {busy:false} alone is a no-op).
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { busy: true },
        });
        await Promise.resolve();

        // Enter a retry state via autoRetryStart.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'autoRetryStart',
            data: { attempt: 1, maxAttempts: 3 },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(
            expect.objectContaining({
                retry: { attempt: 1, maxAttempts: 3 },
            }),
        );

        // A later state event flips busy→false WITHOUT a matching
        // autoRetryEnd. The guard in applyState must clear the retry
        // state so the working row hides.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'stateChanged',
            data: { busy: false },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setActiveTurn).toHaveBeenLastCalledWith(null);
        expect(
            root.querySelector('.pi-active-turn').classList.contains('hidden'),
        ).toBe(true);
    });
});

describe('Pi RPC transcript controller (compactionEnd regression pinning)', () => {
    async function bootReady(wire) {
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
    }

    // Regression pin for Finding 1 (review-correctness blocker 1):
    // rpc.md says compaction_end is emitted whether manual or
    // automatic, and on success carries `result` with no
    // errorMessage. The plan's contract row pins the manual
    // status-bar error on errorMessage being present. A successful
    // manual /compact therefore must NOT render "pi: compaction
    // error" in the status bar.
    it('successful manual compactionEnd (no errorMessage) leaves the status bar unchanged', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const statusBefore = view.status.textContent;

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'manual' },
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(view.status.textContent).toBe(statusBefore);
        expect(view.status.textContent).not.toBe('pi: compaction error');
    });

    // Regression pin for Finding 2 (review-correctness blocker 2):
    // The handler must call setEphemeralError(nonManual && errorMessage
    // ? text : null) UNCONDITIONALLY, so aborted compactionEnds
    // (which carry no errorMessage per rpc.md) clear any stale row
    // left by a previous failed auto-compaction.
    it('aborted compactionEnd clears a stale ephemeral row from a prior failed auto-compaction', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');

        // Failed auto-compaction sets the ephemeral row.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'auto', errorMessage: 'provider 500' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith('provider 500');

        // Aborted compactionEnd (no errorMessage, manual reason)
        // must clear the stale row.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'compactionEnd',
            data: { aborted: true, reason: 'manual' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith(null);
    });

    // Sibling pin for the manual branch (also clears the stale row,
    // since nonManual is false for reason='manual').
    it('successful manual compactionEnd (no errorMessage) also clears a stale ephemeral row', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/demo', wire.client);
        await bootReady(wire);
        const view = createReviewTranscriptView.mock.results.at(-1).value;
        const setEphemeralError = vi.spyOn(view, 'setEphemeralError');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'compactionEnd',
            data: { reason: 'auto', errorMessage: 'first failure' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith('first failure');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'compactionEnd',
            data: { reason: 'manual' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(setEphemeralError).toHaveBeenLastCalledWith(null);
    });
    it('keeps newer event metadata when delayed model, thinking, and compact responses arrive', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => {
                if (status) statuses.push(status);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 0,
                messages: [],
                state: { model: 'old-model', thinking: 'low' },
            },
        });
        await Promise.resolve();

        const model = chat.setModel('provider', 'event-model');
        const thinking = chat.setThinking('max');
        const compact = chat.compact();
        // Sequenced events win: they describe the current server state.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: { model: 'event-model', thinking: 'max' },
        });
        // The unversioned responses land afterwards with an older state.
        wire.emit({
            t: 'res',
            id: 'set-model',
            ok: true,
            data: { state: { model: 'old-model', thinking: 'low' } },
        });
        wire.emit({
            t: 'res',
            id: 'set-thinking',
            ok: true,
            data: { state: { model: 'old-model', thinking: 'low' } },
        });
        wire.emit({
            t: 'res',
            id: 'compact',
            ok: true,
            data: {
                state: { model: 'old-model', thinking: 'low' },
                stateWarning: 'stats refresh failed',
            },
        });
        await Promise.all([model, thinking, compact]);
        expect(statuses.at(-1)?.model).toBe('event-model');
        expect(statuses.at(-1)?.thinking).toBe('max');
        expect(root.textContent).toContain('stats refresh failed');
    });

    it('clears the resume path from a canonical snapshot and keeps a newer promotion', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => {
                if (status) statuses.push(status);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'demo',
                snapshot: { lastSeq: 0, messages: [] },
                state: { sessionPath: '/w/old.jsonl' },
            },
        });
        await Promise.resolve();
        expect(statuses.at(-1)?.sessionPath).toBe('/w/old.jsonl');

        // Canonical State omits sessionPath, so the reset clear is visible
        // before any reset response can arrive.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: canonicalState({ sessionPath: undefined }),
        });
        expect(statuses.at(-1)?.sessionPath).toBeUndefined();
        expect('sessionPath' in statuses.at(-1)).toBe(false);

        // A path promoted by a newer event must survive the late response.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: canonicalState({ sessionPath: '/w/new.jsonl' }),
        });
        expect(statuses.at(-1)?.sessionPath).toBe('/w/new.jsonl');
        const reset = chat.resetChat();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'stateChanged',
            data: canonicalState({ sessionPath: '/w/new.jsonl' }),
        });
        wire.emit({
            t: 'res',
            id: 'reset',
            ok: true,
            data: { cancelled: false, reset: true },
        });
        await reset;
        expect(statuses.at(-1)?.sessionPath).toBe('/w/new.jsonl');

        // A partial payload that omits the path clears nothing.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 4,
            evt: 'stateChanged',
            data: { model: 'pi-4' },
        });
        expect(statuses.at(-1)?.sessionPath).toBe('/w/new.jsonl');
    });

    it('applies the resolved backend title and never clears it', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/title', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'Native name',
                snapshot: { lastSeq: 0, messages: [] },
                state: canonicalState({ title: 'Native name' }),
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        const header = root.querySelector('.review-header-title');
        expect(header.textContent).toBe('Native name');

        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: canonicalState({ title: 'Renamed natively', queueDepth: 1 }),
        });
        await Promise.resolve();
        expect(header.textContent).toBe('Renamed natively');

        // An empty title never clears the known one.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: canonicalState({ title: '', queueDepth: 2 }),
        });
        await Promise.resolve();
        expect(header.textContent).toBe('Renamed natively');

        // A whitespace-only title never clears it either.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 3,
            evt: 'stateChanged',
            data: canonicalState({ title: '  \t ', queueDepth: 3 }),
        });
        await Promise.resolve();
        expect(header.textContent).toBe('Renamed natively');
    });

    it('treats a canonical exited snapshot as terminal and never revives it', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const controls = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            undefined,
            (value) => {
                if (value) controls.push(value);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'demo',
                snapshot: {
                    lastSeq: 0,
                    messages: [
                        { role: 'assistant', content: 'retained history' },
                    ],
                },
                state: canonicalState({
                    status: 'exited',
                    title: 'Native exited name',
                }),
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        // The retained snapshot must still render; only readiness is skipped.
        expect(root.textContent).toContain('retained history');
        expect(controls.at(-1)).toMatchObject({ exited: true, ready: false });
        // The canonical title still lands in the header for a terminal pane.
        expect(root.querySelector('.review-header-title').textContent).toBe(
            'Native exited name',
        );
        expect(chat.send('after exit')).toBe(false);

        // The queued exit event is stale at this cursor, and a late hydrate
        // completion must not restore readiness.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'rpcExited',
            data: { reason: 'done' },
        });
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 1,
                messages: [],
                state: canonicalState({ status: 'live' }),
            },
        });
        await Promise.resolve();
        expect(controls.at(-1)).toMatchObject({ exited: true, ready: false });
        expect(chat.send('still exited')).toBe(false);
    });

    it('applies a reset hydrate when only metadata advanced past the reset', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        mountChatPi(root, '/work/reset-cursor', wire.client);
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: { sid: 's1', snapshot: { lastSeq: 0, messages: [] } },
        });
        await Promise.resolve();
        await Promise.resolve();
        const initial = wire.sent.find((frame) => frame.op === 'hydrate');
        wire.emit({
            t: 'res',
            id: initial.id,
            ok: true,
            data: {
                lastSeq: 0,
                messages: [{ role: 'assistant', content: 'before-reset' }],
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).toContain('before-reset');

        // A metadata event after the reset cannot block the reset snapshot:
        // the buffer is gapped there, so its cursor stays at the reset seq.
        wire.emit({ t: 'evt', sid: 's1', seq: 1, evt: 'transcriptReset' });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { model: 'newer-model' },
        });
        const resetHydrate = wire.sent.at(-1);
        expect(resetHydrate).toMatchObject({ op: 'hydrate' });
        wire.emit({
            t: 'res',
            id: resetHydrate.id,
            ok: true,
            data: { lastSeq: 1, messages: [] },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(root.textContent).not.toContain('before-reset');
    });

    it('ignores a hydrate older than the accepted cursor', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => {
                if (status) statuses.push(status);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'demo',
                snapshot: { lastSeq: 0, messages: [] },
            },
        });
        await Promise.resolve();
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'messageEnd',
            data: {
                message: {
                    role: 'user',
                    content: [{ type: 'text', text: 'accepted turn' }],
                },
            },
        });
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: { model: 'newer-model' },
        });
        await Promise.resolve();
        expect(root.textContent).toContain('accepted turn');
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: {
                lastSeq: 0,
                messages: [
                    {
                        role: 'user',
                        content: [{ type: 'text', text: 'older history' }],
                    },
                ],
                state: { model: 'older-model' },
            },
        });
        // Two microtask turns: the response handler and the queued paint.
        await Promise.resolve();
        await Promise.resolve();
        // Both the transcript and the sibling metadata stay at the accepted
        // cursor: the hydrate is older than what the events already delivered.
        expect(root.textContent).toContain('accepted turn');
        expect(root.textContent).not.toContain('older history');
        expect(statuses.at(-1)?.model).toBe('newer-model');
        expect(chat.send('next')).toBe(true);
    });

    it('publishes nothing after destroy while a reset response is in flight', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const controls = [];
        const chat = mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => statuses.push(status),
            (value) => controls.push(value),
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'demo',
                snapshot: { lastSeq: 0, messages: [] },
            },
        });
        await Promise.resolve();
        wire.emit({
            t: 'res',
            id: 'hyd',
            ok: true,
            data: { lastSeq: 0, messages: [] },
        });
        await Promise.resolve();
        const reset = chat.resetChat();
        chat.destroy();
        expect(statuses.at(-1)).toBeNull();
        expect(controls.at(-1)).toBeNull();
        const statusCount = statuses.length;
        const controlCount = controls.length;
        wire.emitAfterUnsubscribe({
            t: 'res',
            id: 'reset',
            ok: true,
            data: { cancelled: false, reset: true },
        });
        await reset;
        expect(statuses.length).toBe(statusCount);
        expect(controls.length).toBe(controlCount);
    });
});

// The optional typed catalog rides the canonical state: a state that
// carries one publishes the rows, and a newer canonical state without
// one clears them while the legacy skill names survive. An absent field
// is a clear, never a merge that retains old rows.
describe('Pi RPC command catalog state', () => {
    it('publishes, clears, and retains legacy skills across canonical states', async () => {
        const root = document.createElement('div');
        const wire = fakeClient();
        const statuses = [];
        const controls = [];
        mountChatPi(
            root,
            '/work/demo',
            wire.client,
            undefined,
            (status) => {
                if (status) statuses.push(status);
            },
            (state) => {
                if (state) controls.push(state);
            },
        );
        wire.emit({
            t: 'res',
            id: 'sp',
            ok: true,
            data: {
                sid: 's1',
                title: 'demo',
                snapshot: { lastSeq: 0, messages: [] },
                state: canonicalState({
                    skills: ['demo-skill'],
                    commands: [
                        {
                            name: 'skill:demo-skill',
                            description: 'demo',
                            source: 'skill',
                        },
                        {
                            name: 'ext-cmd',
                            description: '',
                            source: 'extension',
                        },
                    ],
                }),
            },
        });
        await Promise.resolve();
        expect(statuses.at(-1)?.commands).toEqual([
            { name: 'skill:demo-skill', description: 'demo', source: 'skill' },
            { name: 'ext-cmd', description: '', source: 'extension' },
        ]);
        expect(controls.at(-1)?.commands).toEqual([
            { name: 'skill:demo-skill', description: 'demo', source: 'skill' },
            { name: 'ext-cmd', description: '', source: 'extension' },
        ]);
        expect(statuses.at(-1)?.skills).toEqual(['demo-skill']);

        // A newer canonical state without the catalog clears the rows
        // and retains the legacy skills.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 1,
            evt: 'stateChanged',
            data: canonicalState({ skills: ['demo-skill'] }),
        });
        expect(statuses.at(-1)?.commands).toBeNull();
        expect(controls.at(-1)?.commands).toBeNull();
        expect(statuses.at(-1)?.skills).toEqual(['demo-skill']);

        // An absent catalog is distinct from a successful empty list.
        wire.emit({
            t: 'evt',
            sid: 's1',
            seq: 2,
            evt: 'stateChanged',
            data: canonicalState({ skills: ['demo-skill'], commands: [] }),
        });
        expect(statuses.at(-1)?.commands).toEqual([]);
    });
});
