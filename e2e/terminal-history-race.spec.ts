import { expect, test } from '@playwright/test';
import { startPhi, type PhiServer } from './_server.js';

// A pane that outruns the retained window must still paint its history.
//
// The server keeps a bounded window of recent output per pane. A client
// that attaches while the pane produces faster than the window holds asks
// for a prefix the window has already dropped. The server refuses that
// prefix and certifies the floor it can still serve; the client comes
// back for that floor.
//
// The server must keep its word. The certified bytes stay servable while
// the client is on its way, otherwise the client is one round trip behind
// a moving floor forever: it gives up on the history and shows live
// output only.
test('a pane that outruns the retained window still paints its history', async ({
    page,
    request,
}) => {
    test.setTimeout(180_000);
    const owner: PhiServer = await startPhi({
        config: { replay_buffer_bytes: 64 * 1024 },
    });
    try {
        const spawn = await request.post(`${owner.url}/api/terminals`, {
            data: {
                coder: 'bash',
                cwd: owner.dir,
                extra_args: ['-c', 'yes'],
                cols: 100,
                rows: 30,
                title: 'history race',
            },
        });
        expect(spawn.ok()).toBe(true);
        await spawn.json();

        const statuses: number[] = [];
        page.on('response', (res) => {
            if (res.url().includes('/replay')) statuses.push(res.status());
        });
        // Every toast the page shows, kept after it expires.
        await page.addInitScript(() => {
            const w = window as unknown as { phiToasts: string[] };
            w.phiToasts = [];
            const seen = new Set<string>();
            const observer = new MutationObserver(() => {
                for (const el of document.querySelectorAll('.toast')) {
                    const text = (el.textContent || '').trim();
                    if (!text || seen.has(text)) continue;
                    seen.add(text);
                    w.phiToasts.push(text);
                }
            });
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
            });
        });

        await page.goto(owner.url, { waitUntil: 'domcontentloaded' });

        // The pane outruns the window, so the first read is refused.
        await expect
            .poll(() => statuses.filter((s) => s === 409).length, {
                timeout: 60_000,
            })
            .toBeGreaterThan(0);
        // The client comes back for the certified floor and the server
        // keeps its word: the page is served.
        await expect
            .poll(() => statuses.filter((s) => s === 200).length, {
                timeout: 60_000,
            })
            .toBeGreaterThan(0);
        // The history was never given up on.
        const lost = await page.evaluate(() =>
            (window as unknown as { phiToasts: string[] }).phiToasts.filter(
                (text) =>
                    /could not be recovered|history unavailable/i.test(text),
            ),
        );
        expect(lost).toEqual([]);
    } finally {
        await owner.stop();
    }
});
