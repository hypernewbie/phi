// @vitest-environment jsdom
// GATE REPRO (parked red): switch-return retention loss. Do not "fix"
// by editing web-src/terminal.ts or pkg/ws: these cases are input to the
// terminal review process. An edit needs the checklist, the
// justification, and re-iteration per edit.
//
// Parked with describe.skip so main stays green. Unskip (and only
// unskip) as part of the approved one-edit gate iteration: the moment a
// describe goes red again it is the proof the fix must answer.
//
// What the user lives through on desktop low-memory A → B → A (or a fresh
// client meeting an old pane): the server window starts at a floor above
// the resume cursor. The attach resets the pane buffer, replays only the
// retained window, announces the loss, and nothing heals the screen.
// Each test below pins one facet of that as red.
import { describe, expect, it, vi } from 'vitest';
import { setupDomHarness } from './_dom.js';
import { createHeadlessSandbox } from './_xtermHeadless.js';
import { encode, replayHarness } from './_terminalReplayHarness.js';

setupDomHarness();
createHeadlessSandbox();

const TRUNCATION = 'Older output is no longer retained on the server.';

function certifiedHead(socket, { epoch = 7, oldest, head }) {
    socket.ws.head({
        epoch,
        oldest,
        head,
        floorEventCursor: `v1.${epoch}.${oldest}.0`,
        floorCols: 80,
        floorRows: 24,
    });
}

function screenText(term) {
    const buffer = term.buffer.active;
    const lines = [];
    for (let y = 0; y < buffer.length; y++) {
        const line = buffer.getLine(y);
        if (line) lines.push(line.translateToString(true));
    }
    return lines.join('\n');
}

function attachToasts(harness) {
    const calls = [];
    harness.manager.app = {
        showToast: (message, opts) => {
            calls.push({ message, opts });
        },
    };
    return calls;
}

async function attachEmptyGap() {
    const h = replayHarness(encode(''));
    h.term.resize(80, 24);
    const toasts = attachToasts(h);
    const resize = vi.spyOn(h.pty, 'sendResize');
    certifiedHead(h.pty, { oldest: 100, head: 100 });
    await h.settle();
    return { h, toasts, resize };
}

function sourceLines(n) {
    let out = '';
    for (let i = 0; i < n; i++) out += `L${String(i).padStart(3, '0')}\n`;
    return encode(out);
}

// A returning tab resumes from a fresh cursor the way prod does on a
// backend switch (new tab object, no drained frontier); the rows already
// painted stand in for the saved snapshot the return path repaints.
async function attachGapOverRows() {
    const h = replayHarness(sourceLines(300));
    h.term.resize(80, 24);
    const toasts = attachToasts(h);
    h.pty.ws.head({ epoch: 7, oldest: 0, head: 1500 });
    await h.settle();
    h.tab.drainedSeq = 0;
    h.tab.queuedSeq = 0;
    const ret = h.socket();
    const resize = vi.spyOn(ret, 'sendResize');
    certifiedHead(ret, { oldest: 1200, head: 1500 });
    await h.settle();
    return { h, toasts, resize };
}

describe.skip('gate repro: gap return on an empty window', () => {
    it('RED: the pane shows something instead of a blank screen', async () => {
        const { h } = await attachEmptyGap();
        try {
            expect(screenText(h.term).trim()).not.toBe('');
        } finally {
            h.dispose();
        }
    });

    it('RED: no truncation announcement is shown', async () => {
        const { h, toasts } = await attachEmptyGap();
        try {
            expect(toasts.filter((t) => t.message === TRUNCATION)).toEqual([]);
        } finally {
            h.dispose();
        }
    });

    it('RED: a recovery poke follows the attach resize', async () => {
        const { h, resize } = await attachEmptyGap();
        try {
            expect(resize.mock.calls).toEqual([
                [80, 24],
                [80, 24],
            ]);
        } finally {
            h.dispose();
        }
    });
});

describe.skip('gate repro: gap return over painted rows', () => {
    it('RED: rows below the floor survive the return', async () => {
        const { h } = await attachGapOverRows();
        try {
            expect(screenText(h.term)).toContain('L000');
        } finally {
            h.dispose();
        }
    });

    it('RED: no truncation announcement is shown', async () => {
        const { h, toasts } = await attachGapOverRows();
        try {
            expect(toasts.filter((t) => t.message === TRUNCATION)).toEqual([]);
        } finally {
            h.dispose();
        }
    });
});
