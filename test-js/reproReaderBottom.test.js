// @vitest-environment jsdom
// GATE REPRO (green): reader-eviction toast with no scrolling. The user
// sits at the bottom while thinking output pours; no scroll-up, no
// gestures. Expected: no reader anchor is ever captured (nothing to
// anchor), no eviction toast, viewport stays at the bottom.
// Green means bottom-plus-flow alone does NOT reproduce the prod toast:
// the real trigger needs a preceding action (search, resize, diff,
// tab-switch) still to be identified. Kept running so it stays true.
// Do not "fix" by editing web-src/terminal.ts or pkg/ws.
import { describe, expect, it } from 'vitest';
import { setupDomHarness } from './_dom.js';
import { createHeadlessSandbox } from './_xtermHeadless.js';
import { encode, replayHarness } from './_terminalReplayHarness.js';

setupDomHarness();
createHeadlessSandbox();

const EVICTION =
    'Reading position evicted; showing the oldest retained output.';

function streamLines(n, prefix) {
    let out = '';
    for (let i = 0; i < n; i++) out += `${prefix}${i}\n`;
    return encode(out);
}

describe('gate repro: reader eviction with no scrolling', () => {
    it('RED: pouring 12000 lines at the bottom captures no anchor and toasts nothing', async () => {
        const h = replayHarness(streamLines(12000, 'think-'));
        try {
            h.term.resize(80, 24);
            const toasts = [];
            h.manager.app = {
                showToast: (message, opts) => {
                    toasts.push({ message, opts });
                },
            };
            h.pty.ws.head({ epoch: 7, oldest: 0, head: 12000 * 8 });
            await h.settle();
            const buffer = h.term.buffer.active;
            expect(buffer.viewportY).toBe(buffer.baseY);
            expect(toasts.filter((t) => t.message === EVICTION)).toEqual([]);
        } finally {
            h.dispose();
        }
    });
});
