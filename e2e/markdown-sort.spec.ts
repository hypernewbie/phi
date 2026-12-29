import { mkdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { TerminalServerFrame } from '../web/proto/terminal.js';
import type {
    MessageFns,
    TerminalServerFrame as TerminalServerMessage,
} from '../web-src/proto/terminal.js';
import { startPhi, type PhiServer } from './_server.js';

// Real-server gate for the markdown panel's name/modified sort. The first
// milestone must see a real filesystem write, a real watcher notification on
// the selected pane socket, a subsequent listing GET, and the rendered
// reorder without a page reload.

const ServerCodec: MessageFns<TerminalServerMessage> =
    TerminalServerFrame as unknown as MessageFns<TerminalServerMessage>;

let phi: PhiServer;

test.beforeEach(async () => {
    phi = await startPhi({
        config: {
            markdown_dirs: ['./first', './second'],
            auto_reconnect: 'visible',
        },
        setup(dir) {
            const first = join(dir, 'first');
            const second = join(dir, 'second');
            mkdirSync(first, { recursive: true });
            mkdirSync(second, { recursive: true });
            const early = new Date('2024-01-01T00:00:00Z');
            const late = new Date('2024-02-01T00:00:00Z');
            writeFileSync(join(first, 'alpha.md'), '# alpha\n');
            writeFileSync(join(first, 'bravo.md'), '# bravo\n');
            writeFileSync(join(second, 'charlie.md'), '# charlie\n');
            writeFileSync(join(second, 'delta.md'), '# delta\n');
            utimesSync(join(first, 'alpha.md'), early, early);
            utimesSync(join(first, 'bravo.md'), late, late);
            utimesSync(join(second, 'charlie.md'), early, early);
            utimesSync(join(second, 'delta.md'), late, late);
            for (const worktree of ['wt-a', 'wt-b']) {
                for (const sub of ['first', 'second']) {
                    const subdir = join(dir, worktree, sub);
                    mkdirSync(subdir, { recursive: true });
                    const name = `${worktree}-${sub}.md`;
                    writeFileSync(join(subdir, name), `# ${name}\n`);
                    utimesSync(join(subdir, name), early, early);
                }
            }
        },
    });
});

test.afterEach(async () => {
    await phi.stop();
});

interface GroupView {
    label: string;
    names: string[];
}

async function readGroups(page: Page): Promise<GroupView[]> {
    return page
        .locator('#markdown-file-list .md-file-group')
        .evaluateAll((groups) =>
            groups.map((group) => ({
                label:
                    group.querySelector('.md-dir-label > span')?.textContent ??
                    '',
                names: Array.from(
                    group.querySelectorAll('.md-file-name'),
                    (name) => name.textContent ?? '',
                ),
            })),
        );
}

function listingResponse(page: Page, cwd: string) {
    return page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
            url.pathname === '/api/markdown/files' &&
            url.searchParams.get('cwd') === cwd
        );
    });
}

function sameDir(a: string, b: string): boolean {
    try {
        return realpathSync(a) === realpathSync(b);
    } catch {
        return a === b;
    }
}

function trackListings(page: Page) {
    const listings: string[] = [];
    page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/api/markdown/files') {
            listings.push(url.searchParams.get('cwd') ?? '');
        }
    });
    return listings;
}

function markdownChangeDir(message: string | Buffer): string | undefined {
    if (!Buffer.isBuffer(message)) return;
    try {
        const { payload } = ServerCodec.decode(message);
        if (
            payload?.$case === 'notification' &&
            payload.value.kind?.$case === 'markdownChanged'
        ) {
            return payload.value.kind.value.dir;
        }
    } catch {
        // Evidence decoding must not interfere with the real pane stream.
    }
}

async function watchMarkdown(page: Page, paneId: string) {
    const listings = trackListings(page);
    const notifications: Array<{ dir: string; listingCount: number }> = [];
    await page.routeWebSocket(`**/ws/pane/${paneId}?*`, (socket) => {
        const backend = socket.connectToServer();
        backend.onMessage((message) => {
            const dir = markdownChangeDir(message);
            if (dir) notifications.push({ dir, listingCount: listings.length });
            socket.send(message);
        });
    });
    return {
        listings,
        // Capture the boundary before writing. Even events in the same
        // millisecond must arrive in write -> notification -> GET order.
        nextRefresh(dir: string, cwd: string) {
            const start = notifications.length;
            return () => {
                const change = notifications
                    .slice(start)
                    .find((event) => sameDir(event.dir, dir));
                if (!change) return 'waiting for watcher';
                return listings
                    .slice(change.listingCount)
                    .some((path) => sameDir(path, cwd))
                    ? 'refreshed'
                    : 'waiting for listing';
            };
        },
    };
}

async function openMarkdownPanel(page: Page) {
    const panel = page.locator('#diff-panel');
    const closed = await panel.evaluate((element) =>
        element.classList.contains('hidden'),
    );
    if (closed) await page.locator('#header-diff-toggle-btn').click();
    await page.locator('.diff-tab-btn[data-tab="markdown"]').click();
}

async function selectPane(page: Page, paneId: string) {
    await page.locator(`.tab[data-pane-id="${paneId}"]`).click();
    await page
        .locator(`#term-${paneId} .xterm`)
        .waitFor({ state: 'attached', timeout: 30_000 });
}

function fileRow(page: Page, name: string) {
    return page.locator('#markdown-file-list .md-file-row', {
        has: page.locator('.md-file-name', { hasText: name }),
    });
}

test('live sort MVP: watcher write reorders the selected pane list', async ({
    page,
}, testInfo) => {
    test.setTimeout(120_000);
    const fixtureCwd = realpathSync(phi.dir);
    const spawned = await page.request.post(`${phi.url}/api/terminals`, {
        data: {
            coder: 'bash',
            cwd: fixtureCwd,
            title: 'Markdown sort',
        },
    });
    expect(spawned.ok()).toBe(true);
    const paneId = ((await spawned.json()) as { pane_id: string }).pane_id;

    const watcher = await watchMarkdown(page, paneId);

    await page.setViewportSize({ width: 1400, height: 850 });
    await page.goto(phi.url);
    await page.locator(`.tab[data-pane-id="${paneId}"]`).click();
    await page
        .locator(`#term-${paneId} .xterm`)
        .waitFor({ state: 'attached', timeout: 30_000 });

    const initial = listingResponse(page, fixtureCwd);
    await openMarkdownPanel(page);
    const initialReply = await initial;
    expect(initialReply.ok()).toBe(true);
    await expect
        .poll(async () => readGroups(page), { timeout: 20_000 })
        .toEqual([
            { label: './first', names: ['alpha.md', 'bravo.md'] },
            { label: './second', names: ['charlie.md', 'delta.md'] },
        ]);

    await page.locator('.md-sort-btn').click();
    const modified = page.locator('.md-sort-option[data-sort="modified"]');
    await expect(modified).toHaveAttribute('aria-checked', 'false');
    await modified.click();
    await expect(page.locator('.md-sort-btn')).toHaveAttribute(
        'aria-expanded',
        'false',
    );
    await expect
        .poll(async () => readGroups(page), { timeout: 20_000 })
        .toEqual([
            { label: './first', names: ['bravo.md', 'alpha.md'] },
            { label: './second', names: ['delta.md', 'charlie.md'] },
        ]);
    expect(await page.evaluate(() => localStorage.getItem('phi-md-sort'))).toBe(
        'modified',
    );

    const changedPath = join(fixtureCwd, 'first', 'alpha.md');
    const refresh = watcher.nextRefresh(join(fixtureCwd, 'first'), fixtureCwd);
    writeFileSync(changedPath, '# alpha changed by the live sort gate\n');
    await expect.poll(refresh, { timeout: 20_000 }).toBe('refreshed');

    await expect
        .poll(async () => readGroups(page), { timeout: 20_000 })
        .toEqual([
            { label: './first', names: ['alpha.md', 'bravo.md'] },
            { label: './second', names: ['delta.md', 'charlie.md'] },
        ]);
    expect(await page.locator('#markdown-file-list').textContent()).not.toMatch(
        /\d{4}-\d{2}-\d{2}/,
    );

    await page.screenshot({
        path: testInfo.outputPath('md-sort-live-desktop.png'),
        fullPage: true,
    });

    await page.reload();
    await page.locator(`.tab[data-pane-id="${paneId}"]`).click();
    await page
        .locator(`#term-${paneId} .xterm`)
        .waitFor({ state: 'attached', timeout: 30_000 });
    await openMarkdownPanel(page);
    await expect
        .poll(async () => readGroups(page), { timeout: 20_000 })
        .toEqual([
            { label: './first', names: ['alpha.md', 'bravo.md'] },
            { label: './second', names: ['delta.md', 'charlie.md'] },
        ]);
    await page.locator('.md-sort-btn').click();
    await expect(
        page.locator('.md-sort-option[data-sort="modified"]'),
    ).toHaveAttribute('aria-checked', 'true');

    await page.setViewportSize({ width: 420, height: 850 });
    await page.screenshot({
        path: testInfo.outputPath('md-sort-live-mobile.png'),
        fullPage: true,
    });
    console.log(`phi identity: ${JSON.stringify(phi.identity)}`);
});

test('pane reconnect catches up a missed markdown change', async ({ page }) => {
    test.setTimeout(150_000);
    const fixtureCwd = realpathSync(phi.dir);

    const spawned = await page.request.post(`${phi.url}/api/terminals`, {
        data: {
            coder: 'bash',
            cwd: fixtureCwd,
            title: 'Markdown recovery',
        },
    });
    expect(spawned.ok()).toBe(true);
    const paneId = ((await spawned.json()) as { pane_id: string }).pane_id;

    const notifications: string[] = [];
    const listings = trackListings(page);

    let phase: 'live' | 'blocked' = 'live';
    let liveConnections = 0;
    let blockedRedials = 0;
    let stopForwarding: (() => void) | undefined;
    let firstRoute: WebSocketRoute | undefined;
    let firstBackend: WebSocketRoute | undefined;
    const liveRoutes: WebSocketRoute[] = [];
    const liveBackends: WebSocketRoute[] = [];
    try {
        await page.routeWebSocket(`**/ws/pane/${paneId}?*`, async (socket) => {
            if (phase === 'blocked') {
                blockedRedials++;
                await socket.close({
                    code: 1000,
                    reason: 'blocked by recovery gate',
                });
                return;
            }
            liveConnections++;
            const backend = socket.connectToServer();
            liveRoutes.push(socket);
            liveBackends.push(backend);
            let closed = false;
            if (!firstRoute) {
                firstRoute = socket;
                firstBackend = backend;
                stopForwarding = () => {
                    closed = true;
                };
            }
            socket.onMessage((message) => {
                if (!closed) backend.send(message);
            });
            socket.onClose(() => {
                // Retain the server-side proxy so the watcher event can
                // be observed while the page is disconnected.
                closed = true;
            });
            backend.onMessage((message) => {
                const dir = markdownChangeDir(message);
                if (dir) notifications.push(dir);
                if (!closed) socket.send(message);
            });
        });

        await page.setViewportSize({ width: 1400, height: 850 });
        await page.goto(phi.url);
        await selectPane(page, paneId);
        await openMarkdownPanel(page);
        await expect(fileRow(page, 'delta.md')).toBeVisible({
            timeout: 20_000,
        });
        await page.locator('.md-sort-btn').click();
        await page.locator('.md-sort-option[data-sort="modified"]').click();
        const baseline = [
            { label: './first', names: ['bravo.md', 'alpha.md'] },
            { label: './second', names: ['delta.md', 'charlie.md'] },
        ];
        await expect
            .poll(async () => readGroups(page), { timeout: 20_000 })
            .toEqual(baseline);

        expect(liveConnections).toBe(1);
        phase = 'blocked';
        if (!firstRoute) throw new Error('pane socket was not routed');
        const listingsBeforeBlock = listings.length;
        stopForwarding?.();
        await firstRoute.close({
            code: 1001,
            reason: 'recovery gate outage',
        });
        await expect(page.locator('.reconnect-overlay')).toBeVisible({
            timeout: 20_000,
        });

        const notificationCountBefore = notifications.length;
        writeFileSync(
            join(fixtureCwd, 'second', 'charlie.md'),
            '# charlie caught up after reconnect\n',
        );
        const charlieDir = join(fixtureCwd, 'second');
        await expect
            .poll(
                () =>
                    notifications
                        .slice(notificationCountBefore)
                        .some((dir) => sameDir(dir, charlieDir)),
                { timeout: 30_000 },
            )
            .toBe(true);

        // A blocked redial after the real notification gives pending
        // debounced refreshes time to run, without an arbitrary sleep.
        const redialsAfterWrite = blockedRedials;
        await expect
            .poll(() => blockedRedials, { timeout: 30_000 })
            .toBeGreaterThan(redialsAfterWrite);
        expect(
            listings
                .slice(listingsBeforeBlock)
                .filter((cwd) => sameDir(cwd, fixtureCwd)),
        ).toEqual([]);
        await expect
            .poll(async () => readGroups(page), { timeout: 20_000 })
            .toEqual(baseline);

        phase = 'live';
        const listingsBeforeRestore = listings.length;
        if (firstBackend) {
            await firstBackend.close({
                code: 1001,
                reason: 'recovery gate restore',
            });
        }
        await expect
            .poll(() => liveConnections, { timeout: 30_000 })
            .toBeGreaterThan(1);
        await expect
            .poll(
                () =>
                    listings
                        .slice(listingsBeforeRestore)
                        .some((cwd) => sameDir(cwd, fixtureCwd)),
                { timeout: 30_000 },
            )
            .toBe(true);
        await expect
            .poll(async () => readGroups(page), { timeout: 30_000 })
            .toEqual([
                { label: './first', names: ['bravo.md', 'alpha.md'] },
                { label: './second', names: ['charlie.md', 'delta.md'] },
            ]);
    } finally {
        for (const backend of liveBackends) {
            try {
                await backend.close({
                    code: 1000,
                    reason: 'recovery gate cleanup',
                });
            } catch {}
        }
        for (const route of liveRoutes) {
            try {
                await route.close({
                    code: 1000,
                    reason: 'recovery gate cleanup',
                });
            } catch {}
        }
    }
});

test('hidden cwd round-trip avoids a background listing', async ({ page }) => {
    test.setTimeout(120_000);
    const fixtureCwd = realpathSync(phi.dir);
    const cwdA = join(fixtureCwd, 'wt-a');
    const cwdB = join(fixtureCwd, 'wt-b');
    const paneA = await page.request.post(`${phi.url}/api/terminals`, {
        data: { coder: 'bash', cwd: cwdA, title: 'Markdown A' },
    });
    const paneB = await page.request.post(`${phi.url}/api/terminals`, {
        data: { coder: 'bash', cwd: cwdB, title: 'Markdown B' },
    });
    expect(paneA.ok()).toBe(true);
    expect(paneB.ok()).toBe(true);
    const paneAId = ((await paneA.json()) as { pane_id: string }).pane_id;
    const paneBId = ((await paneB.json()) as { pane_id: string }).pane_id;

    const listings = trackListings(page);

    await page.setViewportSize({ width: 1400, height: 850 });
    await page.goto(phi.url);
    await selectPane(page, paneAId);
    await openMarkdownPanel(page);
    await expect(fileRow(page, 'wt-a-first.md')).toBeVisible({
        timeout: 20_000,
    });
    expect(await fileRow(page, 'wt-b-first.md').count()).toBe(0);

    await page.locator('#close-diff-btn').click();
    await expect(page.locator('#diff-panel')).toHaveClass(/hidden/);
    const listingsBeforeSwitch = listings.length;

    await selectPane(page, paneBId);
    await selectPane(page, paneAId);
    await expect(page.locator(`.tab[data-pane-id="${paneAId}"]`)).toHaveClass(
        /active/,
    );
    expect(listings.slice(listingsBeforeSwitch)).toEqual([]);

    const resumed = listingResponse(page, cwdA);
    await openMarkdownPanel(page);
    await resumed;
    await expect(fileRow(page, 'wt-a-first.md')).toBeVisible({
        timeout: 20_000,
    });
    expect(await fileRow(page, 'wt-b-first.md').count()).toBe(0);
});
