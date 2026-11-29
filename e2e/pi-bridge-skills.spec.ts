import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    expect,
    test,
    type APIRequestContext,
    type BrowserContext,
    type Page,
} from '@playwright/test';
import { startPhi } from './_server.js';
import { tabList } from './_tabs.js';
import { startSkillProvider } from './_pi-skill-provider.js';
import { TerminalClientFrame } from '../web/proto/terminal.js';
import type {
    MessageFns,
    TerminalClientFrame as TerminalClientMessage,
} from '../web-src/proto/terminal.js';

// Real pinned Pi, one fixture skill, and a loopback provider: no
// credential, no network, no model call outside the fixture.
const shellQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const MARKER = 'PHI_SKILL_MARKER_9f2a';
const SKILL_NAME = 'demo-skill';
const SKILL_DESCRIPTION = 'Demo skill for the phi bridge skills spec.';

interface BridgeView {
    state: string;
    connected?: boolean;
    capabilities?: string[];
}

async function paneBridge(
    request: APIRequestContext,
    url: string,
    paneID: string,
): Promise<BridgeView | undefined> {
    const response = await request.get(`${url}/api/terminals`);
    if (!response.ok()) return undefined;
    const tabs = (await response.json()) as Array<{
        id: string;
        pi_bridge?: BridgeView;
    }>;
    return tabs.find((tab) => tab.id === paneID)?.pi_bridge;
}

// The recorded body is JSON: the skill body lives in a message text
// field, so the assertion reads the decoded text, not the raw bytes.
function requestText(body: string): string {
    const parsed = JSON.parse(body) as {
        messages?: Array<{ content?: Array<{ text?: string }> }>;
    };
    return (parsed.messages ?? [])
        .map((message) =>
            (message.content ?? []).map((part) => part.text ?? '').join('\n'),
        )
        .join('\n');
}

// One fixture for every spec: a real pinned Pi with one skill and a
// loopback provider, so a click is proven by the request Pi sends.
async function startSkillPhi() {
    const provider = await startSkillProvider();
    const phi = await startPhi({
        config: { auto_reconnect: 'off' },
        env: {
            PI_OFFLINE: '1',
            PI_SKIP_VERSION_CHECK: '1',
        },
        setup(dir) {
            const agent = join(dir, 'home', '.pi', 'agent');
            mkdirSync(agent, { recursive: true });
            writeFileSync(
                join(agent, 'settings.json'),
                JSON.stringify({
                    defaultProjectTrust: 'never',
                    quietStartup: true,
                    enableInstallTelemetry: false,
                    cacheWarming: 'off',
                }),
            );
            // The fixture provider: a loopback Anthropic-Messages
            // endpoint, so Pi needs no real credential.
            writeFileSync(
                join(agent, 'models.json'),
                JSON.stringify({
                    providers: {
                        'phi-fixture': {
                            baseUrl: `http://127.0.0.1:${provider.port}`,
                            api: 'anthropic-messages',
                            apiKey: 'fixture-key',
                            models: [{ id: 'fixture-model' }],
                        },
                    },
                }),
            );

            const skillDir = join(dir, 'skills', SKILL_NAME);
            mkdirSync(skillDir, { recursive: true });
            writeFileSync(
                join(skillDir, 'SKILL.md'),
                [
                    '---',
                    `name: ${SKILL_NAME}`,
                    `description: ${SKILL_DESCRIPTION}`,
                    '---',
                    '',
                    '# Demo skill',
                    '',
                    `Follow the demo instructions. ${MARKER}`,
                    '',
                ].join('\n'),
            );

            const command = join(dir, 'native-pi');
            const binary = join(process.cwd(), 'node_modules', '.bin', 'pi');
            // --no-extensions blocks user extensions; Phi still appends
            // its explicit --extension bundle for managed panes. Skills
            // stay enabled and the fixture skill is loaded explicitly.
            writeFileSync(
                command,
                `#!/bin/sh\nexec ${shellQuote(binary)} --no-extensions --no-prompt-templates --no-context-files --no-approve --skill ${shellQuote(join(dir, 'skills'))} --model phi-fixture/fixture-model "$@"\n`,
                { mode: 0o755 },
            );
            const backends = join(dir, 'home', '.phi', 'backends');
            mkdirSync(backends, { recursive: true });
            writeFileSync(
                join(backends, 'pi.json'),
                JSON.stringify({ id: 'pi', command }),
            );
        },
    });
    return { provider, phi };
}

// The commands fixture is the same real pinned Pi, but prompt
// templates stay enabled so the host registry carries a non-skill
// command too: the catalog must show extensions, templates, and
// skills together.
async function startCommandsPhi() {
    const provider = await startSkillProvider();
    const phi = await startPhi({
        config: { auto_reconnect: 'off' },
        env: {
            PI_OFFLINE: '1',
            PI_SKIP_VERSION_CHECK: '1',
        },
        setup(dir) {
            const agent = join(dir, 'home', '.pi', 'agent');
            const prompts = join(agent, 'prompts');
            mkdirSync(prompts, { recursive: true });
            writeFileSync(
                join(agent, 'settings.json'),
                JSON.stringify({
                    defaultProjectTrust: 'never',
                    quietStartup: true,
                    enableInstallTelemetry: false,
                    cacheWarming: 'off',
                }),
            );
            writeFileSync(
                join(agent, 'models.json'),
                JSON.stringify({
                    providers: {
                        'phi-fixture': {
                            baseUrl: `http://127.0.0.1:${provider.port}`,
                            api: 'anthropic-messages',
                            apiKey: 'fixture-key',
                            models: [{ id: 'fixture-model' }],
                        },
                    },
                }),
            );
            writeFileSync(
                join(prompts, 'phi-autocomplete-fixture.md'),
                [
                    '---',
                    'description: Fixture prompt for the phi commands catalog',
                    '---',
                    '',
                    'Fixture prompt body for autocomplete.',
                    '',
                ].join('\n'),
            );

            const skillDir = join(dir, 'skills', SKILL_NAME);
            mkdirSync(skillDir, { recursive: true });
            writeFileSync(
                join(skillDir, 'SKILL.md'),
                [
                    '---',
                    `name: ${SKILL_NAME}`,
                    `description: ${SKILL_DESCRIPTION}`,
                    '---',
                    '',
                    '# Demo skill',
                    '',
                    `Follow the demo instructions. ${MARKER}`,
                    '',
                ].join('\n'),
            );

            const command = join(dir, 'native-pi');
            const binary = join(process.cwd(), 'node_modules', '.bin', 'pi');
            writeFileSync(
                command,
                `#!/bin/sh\nexec ${shellQuote(binary)} --no-extensions --no-context-files --no-approve --skill ${shellQuote(join(dir, 'skills'))} --model phi-fixture/fixture-model "$@"\n`,
                { mode: 0o755 },
            );
            const backends = join(dir, 'home', '.phi', 'backends');
            mkdirSync(backends, { recursive: true });
            writeFileSync(
                join(backends, 'pi.json'),
                JSON.stringify({ id: 'pi', command }),
            );
        },
    });
    return { provider, phi };
}

const ClientCodec: MessageFns<TerminalClientMessage> =
    TerminalClientFrame as unknown as MessageFns<TerminalClientMessage>;

// ── M1 proof instrumentation ──
// e2e/mobile-keyboard-shift.spec.ts owns the original geometry and wire
// helpers and must not change from this workstream, so this file owns
// adapted copies: a dynamic pane id, one live pane, and the same
// protobuf frame decode. Rounding here would hide subpixel resizes.

interface AcFitAddon {
    proposeDimensions?(): { cols: number; rows: number } | undefined;
    fit?(): void;
}

interface AcTerminal {
    element?: HTMLElement;
    cols: number;
    rows: number;
    fit?: AcFitAddon;
    loadAddon(addon: AcFitAddon): void;
    resize(cols: number, rows: number): void;
    refresh(start: number, end: number): void;
    write(data: string | Uint8Array, callback?: () => void): void;
}

interface AcWindow {
    Terminal: new (options: Record<string, unknown>) => AcTerminal;
    geometryTerms: AcTerminal[];
    geometryFits: number;
    geometryGridEvents: { cols: number; rows: number }[];
    geometryPendingWrites: number;
}

interface AcBox {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

interface AcGeometry {
    composer: AcBox | null;
    textarea: AcBox | null;
    term: AcBox | null;
    viewport: AcBox | null;
    cols: number | null;
    rows: number | null;
    gridEvents: number;
    fits: number;
}

interface AcWire {
    resize: { cols: number; rows: number }[];
    input: string[];
}

function captureAcGeometry(page: Page | BrowserContext) {
    return page.addInitScript(() => {
        const win = window as unknown as AcWindow;
        win.geometryTerms = [];
        win.geometryFits = 0;
        win.geometryGridEvents = [];
        win.geometryPendingWrites = 0;
        let Constructor: typeof win.Terminal;
        Object.defineProperty(window, 'Terminal', {
            configurable: true,
            get: () => Constructor,
            set: (Base: typeof win.Terminal) => {
                Constructor = class extends Base {
                    constructor(options: Record<string, unknown>) {
                        super(options);
                        win.geometryTerms.push(this);
                    }
                    loadAddon(addon: AcFitAddon) {
                        if (addon.proposeDimensions) {
                            this.fit = addon;
                            const fit = addon.fit?.bind(addon);
                            if (fit) {
                                addon.fit = () => {
                                    win.geometryFits++;
                                    fit();
                                };
                            }
                        }
                        super.loadAddon(addon);
                    }
                    resize(cols: number, rows: number) {
                        win.geometryGridEvents.push({ cols, rows });
                        super.resize(cols, rows);
                    }
                    write(data: string | Uint8Array, callback?: () => void) {
                        win.geometryPendingWrites++;
                        super.write(data, () => {
                            win.geometryPendingWrites--;
                            callback?.();
                        });
                    }
                };
            },
        });
    });
}

function watchPaneWire(page: Page, paneId: string): AcWire {
    const counters: AcWire = { resize: [], input: [] };
    page.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname !== `/ws/pane/${paneId}`) return;
        socket.on('framesent', (event) => {
            if (typeof event.payload === 'string') return;
            try {
                const frame = ClientCodec.decode(new Uint8Array(event.payload));
                const payload = frame.payload;
                if (payload?.$case === 'resize') {
                    counters.resize.push({
                        cols: payload.value.cols ?? 0,
                        rows: payload.value.rows ?? 0,
                    });
                } else if (payload?.$case === 'input') {
                    counters.input.push(
                        Buffer.from(payload.value).toString('utf8'),
                    );
                }
            } catch {
                /* non-terminal frames are not counted */
            }
        });
    });
    return counters;
}

async function acGeometrySample(
    page: Page,
    paneId: string,
): Promise<AcGeometry> {
    return page.evaluate((id) => {
        const win = window as unknown as AcWindow;
        const box = (element: Element | null): AcBox | null => {
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
            };
        };
        const term = win.geometryTerms.find((candidate) =>
            candidate.element?.closest(`#term-${id}`),
        );
        const viewport = term?.element?.querySelector('.xterm-viewport');
        return {
            composer: box(document.getElementById('input-bar-container')),
            textarea: box(document.getElementById('input-textarea')),
            term: box(term?.element ?? null),
            viewport: box(viewport ?? null),
            cols: term?.cols ?? null,
            rows: term?.rows ?? null,
            gridEvents: win.geometryGridEvents.length,
            fits: win.geometryFits,
        };
    }, paneId);
}

async function acTwoFrames(page: Page) {
    await page.evaluate(
        () =>
            new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                ),
            ),
    );
}

// A real layout change legitimately fits the grid, and the app may
// debounce that fit. Baselines and post-action samples wait until the
// fit, refresh, grid and pending-write counters stop moving, so a
// legitimate late fit can never be counted as a menu-driven one.
async function waitForAcQuiet(page: Page, label: string): Promise<void> {
    const quietMs = 500;
    const deadline = Date.now() + 15_000;
    const counters = () =>
        page.evaluate(() => {
            const win = window as unknown as AcWindow;
            return {
                fits: win.geometryFits,
                gridEvents: win.geometryGridEvents.length,
                pendingWrites: win.geometryPendingWrites,
            };
        });
    let last = await counters();
    let lastChange = Date.now();
    while (Date.now() < deadline) {
        await acTwoFrames(page);
        const current = await counters();
        if (
            current.fits !== last.fits ||
            current.gridEvents !== last.gridEvents ||
            current.pendingWrites !== last.pendingWrites
        ) {
            last = current;
            lastChange = Date.now();
            continue;
        }
        if (Date.now() - lastChange >= quietMs) return;
    }
    throw new Error(`${label}: geometry counters never went quiet`);
}

const acBoxesEqual = (a: AcBox | null, b: AcBox | null) =>
    JSON.stringify(a) === JSON.stringify(b);

// xterm answers device-status queries that arrive in the PTY output
// stream (DA/DSR/CPR reports) with outbound input frames. Those are
// terminal protocol, not menu-driven sends: Pi can emit a query at any
// time, so the apply-only proof counts every other byte as a send and
// requires zero. Same definition terminal.ts uses for protocol replies.
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI control-sequence reply
const isTerminalProtocolReply = (data: string) =>
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI control-sequence reply
    /^(?:\x1b\[<\d+;\d+;\d+[Mm])+$/.test(data) ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI control-sequence reply
    /^\x1b\[\??[\d;:]*[cnRu]$/.test(data);

const acGeometryUnchanged = (baseline: AcGeometry, after: AcGeometry) =>
    acBoxesEqual(baseline.composer, after.composer) &&
    acBoxesEqual(baseline.textarea, after.textarea) &&
    acBoxesEqual(baseline.term, after.term) &&
    acBoxesEqual(baseline.viewport, after.viewport) &&
    baseline.cols === after.cols &&
    baseline.rows === after.rows &&
    baseline.gridEvents === after.gridEvents &&
    baseline.fits === after.fits;

async function startM1Pane(
    request: APIRequestContext,
    phi: { url: string },
    cwd: string,
) {
    const spawn = await request.post(`${phi.url}/api/terminals`, {
        data: { coder: 'pi', cwd, title: 'Pi ac' },
    });
    expect(spawn.ok()).toBe(true);
    const paneId = ((await spawn.json()) as { pane_id: string }).pane_id;
    // Confirm the real skills capability before navigation: the proof
    // must not depend on Pi process startup time.
    await expect
        .poll(() => paneBridge(request, phi.url, paneId), {
            timeout: 30_000,
        })
        .toMatchObject({
            state: 'managed',
            connected: true,
            capabilities: expect.arrayContaining(['pi.skills.v1']),
        });
    return paneId;
}

// The phone proof needs the negotiated pi.commands.v1 before
// navigation, so the tap proof never races Pi process startup.
async function startM2Pane(
    request: APIRequestContext,
    phi: { url: string },
    cwd: string,
) {
    const spawn = await request.post(`${phi.url}/api/terminals`, {
        data: { coder: 'pi', cwd, title: 'Pi cmds' },
    });
    expect(spawn.ok()).toBe(true);
    const paneId = ((await spawn.json()) as { pane_id: string }).pane_id;
    await expect
        .poll(() => paneBridge(request, phi.url, paneId), {
            timeout: 30_000,
        })
        .toMatchObject({
            state: 'managed',
            connected: true,
            capabilities: expect.arrayContaining(['pi.commands.v1']),
        });
    return paneId;
}

test('M2 lists live Pi commands without resizing on a phone', async ({
    browser,
    request,
}, testInfo) => {
    test.setTimeout(240_000);
    const { provider, phi } = await startCommandsPhi();
    const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
    });
    try {
        const cwd = realpathSync(phi.dir);
        const livePane = await startM2Pane(request, phi, cwd);

        // Arm the observers before navigation.
        captureAcGeometry(context);
        const page = await context.newPage();
        const wire = watchPaneWire(page, livePane);
        const commandsFetches: string[] = [];
        const commandsReplies: unknown[] = [];
        await page.route('**/api/pi-bridge/commands?*', (route) => {
            commandsFetches.push(route.request().url());
            return route.continue();
        });
        page.on('response', (response) => {
            if (response.url().includes('/api/pi-bridge/commands')) {
                void response
                    .json()
                    .then((body) => commandsReplies.push(body))
                    .catch(() => {});
            }
        });
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        await page.goto(phi.url);
        await page.evaluate(() => document.fonts.ready);
        // The phone layout selects tabs through the hostname dropdown.
        await page.locator('#hostname-display').click();
        const dropdown = tabList(page);
        await expect(dropdown).toBeVisible({ timeout: 10_000 });
        await dropdown
            .locator(
                `.hostname-dropdown-row[data-pane-id="${livePane}"] .hostname-dropdown-select-btn`,
            )
            .click();
        await expect(page.locator('.tab.active')).toHaveAttribute(
            'data-pane-id',
            livePane,
        );
        const textarea = page.locator('#input-textarea');
        await expect(textarea).toBeVisible({ timeout: 15_000 });
        await waitForAcQuiet(page, 'initial layout');
        await expect
            .poll(() => wire.resize.length, { timeout: 20_000 })
            .toBeGreaterThan(0);
        await textarea.tap();
        const baseline = await acGeometrySample(page, livePane);
        expect(baseline.cols).toBeGreaterThan(0);
        expect(baseline.rows).toBeGreaterThan(0);
        const baselineResizes = wire.resize.length;

        // The single startup lookup ran on the commands route and its
        // reply named the peer origin.
        await expect
            .poll(() => commandsFetches.length, { timeout: 15_000 })
            .toBe(1);
        expect(commandsFetches[0]).toContain(`pane=${livePane}`);
        await expect
            .poll(() => commandsReplies.length, { timeout: 15_000 })
            .toBe(1);

        // Type the template prefix: the row appears above the composer.
        await textarea.pressSequentially('/phi');
        const menu = page.locator('#slash-ac');
        await expect(menu).toBeVisible();
        await expect(menu).toContainText('/phi-autocomplete-fixture');
        const menuBox = await menu.boundingBox();
        const textareaBox = await textarea.boundingBox();
        expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(
            textareaBox!.y + 0.5,
        );
        // The open menu stays inside the phone viewport.
        const vp = await page.viewportSize();
        expect(menuBox!.x).toBeGreaterThanOrEqual(0);
        expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(vp!.width);
        await page.screenshot({
            path: testInfo.outputPath('pi-compact-open.png'),
        });

        // Narrowing past every match closes the menu; reopening by
        // editing fires no new catalog request.
        await textarea.pressSequentially('zzz-no-match');
        await expect(menu).toBeHidden();
        for (let i = 0; i < 'zzz-no-match'.length; i++) {
            await textarea.press('Backspace');
        }
        await expect(menu).toBeVisible();
        expect(menu).toContainText('/phi-autocomplete-fixture');
        expect(commandsFetches).toHaveLength(1);

        // The skill row is in the same catalog: one source, both rows.
        for (let i = 0; i < 'phi'.length; i++) {
            await textarea.press('Backspace');
        }
        await textarea.pressSequentially('skill:demo');
        await expect(menu).toContainText('/skill:demo-skill');
        for (let i = 0; i < 'skill:demo'.length; i++) {
            await textarea.press('Backspace');
        }
        await textarea.pressSequentially('phi');

        // Dark theme and a larger supported font keep the menu
        // readable and inside the viewport.
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.evaluate(() => {
            document.body.style.fontSize = '20px';
        });
        await expect(menu).toBeVisible();
        const darkColors = await page.evaluate(() => {
            const menuEl = document.getElementById('slash-ac');
            const row = menuEl?.querySelector<HTMLElement>('.slash-ac-row');
            if (!menuEl || !row) return null;
            return {
                background: getComputedStyle(menuEl).backgroundColor,
                name: getComputedStyle(row).color,
            };
        });
        expect(darkColors).not.toBeNull();
        expect(darkColors!.name).toMatch(/^rgba?\(/);
        expect(darkColors!.background).toMatch(/^rgba?\(/);
        const darkBox = await menu.boundingBox();
        expect(darkBox!.x + darkBox!.width).toBeLessThanOrEqual(vp!.width);
        await page.screenshot({
            path: testInfo.outputPath('pi-compact-dark.png'),
        });

        // A tap on the row stages the template without moving focus,
        // sending input, or resizing anything.
        await page.emulateMedia({ colorScheme: 'light' });
        await menu.locator('.slash-ac-row.active').tap();
        await expect(textarea).toHaveValue('/phi-autocomplete-fixture');
        await expect(textarea).toBeFocused();
        expect(
            wire.input.filter((data) => !isTerminalProtocolReply(data)),
        ).toHaveLength(0);
        expect(wire.resize.length).toBe(baselineResizes);
        expect(provider.requests).toHaveLength(0);
        expect(commandsFetches).toHaveLength(1);
        await page.screenshot({
            path: testInfo.outputPath('pi-compact-focus.png'),
        });

        // Run the real success path: the Send control submits the
        // staged template, and the expanded prompt reaches the
        // loopback provider.
        await page.locator('#send-input-btn').tap();
        const [sent] = await provider.waitForRequests(1);
        expect(requestText(sent!)).toContain('Fixture prompt body');
        expect(pageErrors).toEqual([]);

        // Keep the observers armed through the quiet window: bounds
        // and grid unchanged, no xterm resize, no outbound resize
        // frame, still exactly one catalog request.
        await waitForAcQuiet(page, 'post-send');
        const after = await acGeometrySample(page, livePane);
        expect(acGeometryUnchanged(baseline, after)).toBe(true);
        expect(wire.resize.length).toBe(baselineResizes);
        expect(commandsFetches).toHaveLength(1);

        testInfo.attach('geometry-and-counters', {
            body: JSON.stringify(
                { baseline, after, wire, baselineResizes, commandsFetches },
                null,
                2,
            ),
            contentType: 'application/json',
        });
    } finally {
        await context.close();
        await phi.stop();
        await provider.close();
    }
});

test('M1 stages a real Pi skill without resizing', async ({
    page,
    request,
}, testInfo) => {
    test.setTimeout(240_000);
    const { provider, phi } = await startSkillPhi();

    try {
        const cwd = realpathSync(phi.dir);
        const livePane = await startM1Pane(request, phi, cwd);

        // Arm the observers before navigation: a startup resize frame,
        // outbound input frames, and every geometry mutation must be
        // visible from the first byte.
        captureAcGeometry(page);
        const wire = watchPaneWire(page, livePane);
        // The pane may negotiate pi.commands.v1 (newer Pi) or only
        // pi.skills.v1 (older peers, Psi): the one-lookup assertion
        // counts whichever route the client selects, never both.
        const skillsFetches: string[] = [];
        await page.route('**/api/pi-bridge/skills?*', (route) => {
            skillsFetches.push(route.request().url());
            return route.continue();
        });
        await page.route('**/api/pi-bridge/commands?*', (route) => {
            skillsFetches.push(route.request().url());
            return route.continue();
        });
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(phi.url);
        await page.evaluate(() => document.fonts.ready);
        await page.locator(`.tab[data-pane-id="${livePane}"]`).click();
        const textarea = page.locator('#input-textarea');
        await expect(textarea).toBeVisible({ timeout: 15_000 });
        await waitForAcQuiet(page, 'initial layout');

        // The observer needs a real baseline resize frame on this
        // socket: without one, a wrong socket filter would pass
        // silently and the zero-resize proof would be vacuous.
        await expect
            .poll(() => wire.resize.length, { timeout: 20_000 })
            .toBeGreaterThan(0);
        await textarea.click();
        const baseline = await acGeometrySample(page, livePane);
        expect(baseline.cols).toBeGreaterThan(0);
        expect(baseline.rows).toBeGreaterThan(0);
        const baselineResizes = wire.resize.length;

        // Type the prefix: the menu opens on the staged draft, and the
        // startup lookup has fetched the live skill exactly once.
        await textarea.pressSequentially('/skill:de');
        const menu = page.locator('#slash-ac');
        await expect(menu).toBeVisible();
        await expect(menu).toContainText('/skill:demo-skill');
        const menuBox = await menu.boundingBox();
        const textareaBox = await textarea.boundingBox();
        expect(menuBox).not.toBeNull();
        expect(textareaBox).not.toBeNull();
        expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(
            textareaBox!.y + 0.5,
        );
        await acTwoFrames(page);
        const openMid = await acGeometrySample(page, livePane);
        expect(acGeometryUnchanged(baseline, openMid)).toBe(true);
        await page.screenshot({
            path: testInfo.outputPath('pi-desktop-open.png'),
        });

        // Dismiss once, then reopen by editing.
        await textarea.press('Escape');
        await expect(menu).toBeHidden();
        await textarea.pressSequentially('m');
        await expect(menu).toBeVisible();
        await expect(menu).toContainText('/skill:demo-skill');

        // Tab stages the selected name only: no send, focus retained.
        await page.keyboard.press('Tab');
        await expect(textarea).toHaveValue('/skill:demo-skill');
        await expect(textarea).toBeFocused();
        expect(
            wire.input.filter((data) => !isTerminalProtocolReply(data)),
        ).toHaveLength(0);
        expect(provider.requests).toHaveLength(0);

        // Edit the prefix again, then stage with Enter. The key stays
        // down: the second keydown is a repeat and must be swallowed by
        // the repeat guard without sending or changing the draft.
        await textarea.press('Backspace');
        await expect(menu).toBeVisible();
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await expect(textarea).toHaveValue('/skill:demo-skill');
        await expect(textarea).toBeFocused();
        await page.keyboard.up('Enter');

        // Keep the observers armed through the post-accept render and
        // the resize quiet-counter window. The apply-only measurement
        // covers this window: zero input frames, no provider request,
        // unchanged bounds and grid, no xterm resize, no outbound
        // resize frames.
        await waitForAcQuiet(page, 'post-accept');
        const after = await acGeometrySample(page, livePane);
        expect(acGeometryUnchanged(baseline, after)).toBe(true);
        expect(
            wire.input.filter((data) => !isTerminalProtocolReply(data)),
        ).toHaveLength(0);
        expect(wire.resize.length).toBe(baselineResizes);
        expect(provider.requests).toHaveLength(0);
        expect(
            skillsFetches.filter((url) => url.includes(livePane)),
        ).toHaveLength(1);

        // The separate Enter takes the ordinary submit path: one normal
        // submission reaches the loopback provider with the expanded
        // skill body. It is not part of the apply-only measurement.
        const inputsBeforeSubmit = wire.input.length;
        await page.keyboard.press('Enter');
        const [sent] = await provider.waitForRequests(1);
        const sentText = requestText(sent!);
        expect(sentText).toContain(`<skill name="${SKILL_NAME}"`);
        expect(sentText).toContain(MARKER);
        // The staged send still travels as ordinary PTY input frames.
        expect(wire.input.length).toBeGreaterThan(inputsBeforeSubmit);
        expect(pageErrors).toEqual([]);

        testInfo.attach('geometry-and-counters', {
            body: JSON.stringify(
                { baseline, openMid, after, wire, baselineResizes },
                null,
                2,
            ),
            contentType: 'application/json',
        });
    } finally {
        await phi.stop();
        await provider.close();
    }
});

test('desktop slash suggestions can be clicked above the terminal', async ({
    page,
    request,
}) => {
    const { provider, phi } = await startSkillPhi();
    try {
        const pane = await startM1Pane(request, phi, realpathSync(phi.dir));
        const wire = watchPaneWire(page, pane);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(phi.url);
        await page.locator(`.tab[data-pane-id="${pane}"]`).click();
        const textarea = page.locator('#input-textarea');
        await textarea.pressSequentially('/ski');
        const suggestion = page.getByRole('option', {
            name: new RegExp(`/skill:${SKILL_NAME}\\b`),
        });
        // A row can have a bounding box and still be behind xterm.
        await suggestion.click({ timeout: 10_000 });
        await expect(textarea).toHaveValue(`/skill:${SKILL_NAME}`);
        await expect(textarea).toBeFocused();
        await expect(suggestion).toBeHidden();
        expect(
            wire.input.filter((data) => !isTerminalProtocolReply(data)),
        ).toHaveLength(0);
    } finally {
        await phi.stop();
        await provider.close();
    }
});

test('bridge-live Pi lists and sends skills, bridge-absent keeps the composer', async ({
    page,
    request,
}) => {
    test.setTimeout(240_000);
    const { provider, phi } = await startSkillPhi();

    try {
        const cwd = realpathSync(phi.dir);

        const liveSpawn = await request.post(`${phi.url}/api/terminals`, {
            data: { coder: 'pi', cwd, title: 'Pi live' },
        });
        expect(liveSpawn.ok()).toBe(true);
        const livePane = ((await liveSpawn.json()) as { pane_id: string })
            .pane_id;
        await expect
            .poll(() => paneBridge(request, phi.url, livePane), {
                timeout: 30_000,
            })
            .toMatchObject({
                state: 'managed',
                connected: true,
                capabilities: expect.arrayContaining(['pi.skills.v1']),
            });

        // The list endpoint serves the live session's skills.
        const listResponse = await request.get(
            `${phi.url}/api/pi-bridge/skills?pane=${encodeURIComponent(livePane)}`,
        );
        expect(listResponse.ok()).toBe(true);
        const list = (await listResponse.json()) as {
            skills: Array<{ name: string; description: string }>;
            truncated: boolean;
            unavailable: boolean;
            process_id: string;
            generation: string;
        };
        expect(list.unavailable).toBe(false);
        expect(list.skills.map((s) => s.name)).toContain(SKILL_NAME);
        const entry = list.skills.find((s) => s.name === SKILL_NAME);
        expect(entry?.description).toBe(SKILL_DESCRIPTION);
        // The answer names the peer that served it: a click must carry
        // that origin.
        expect(list.process_id).not.toBe('');
        expect(list.generation).not.toBe('');

        // Absent pane: disable injection, then spawn.
        const noInject = await request.post(
            `${phi.url}/api/config/pi-bridge-no-inject`,
            { data: { enabled: true } },
        );
        expect(noInject.ok()).toBe(true);
        const absentSpawn = await request.post(`${phi.url}/api/terminals`, {
            data: { coder: 'pi', cwd, title: 'Pi absent' },
        });
        expect(absentSpawn.ok()).toBe(true);
        const absentPane = ((await absentSpawn.json()) as { pane_id: string })
            .pane_id;
        await expect
            .poll(() => paneBridge(request, phi.url, absentPane), {
                timeout: 20_000,
            })
            .toMatchObject({ connected: false });

        const pageErrors: string[] = [];
        const failures: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        page.on('requestfailed', (req) => {
            if (req.url().includes('/api/pi-bridge/')) failures.push(req.url());
        });
        page.on('response', (response) => {
            if (
                response.url().includes('/api/pi-bridge/') &&
                response.status() >= 400
            )
                failures.push(`${response.status()} ${response.url()}`);
        });
        const skillsFetches: string[] = [];
        await page.route('**/api/pi-bridge/skills?*', (route) => {
            skillsFetches.push(route.request().url());
            return route.continue();
        });

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(phi.url);
        await page.locator(`.tab[data-pane-id="${livePane}"]`).click();

        const trigger = page.locator(
            '#presets-container button.pi-rpc-skills-trigger',
        );
        await expect(trigger).toBeVisible({ timeout: 15_000 });

        const dropup = page.locator('#pi-rpc-skills-dropup');
        await trigger.click();
        await expect(dropup).toBeVisible({ timeout: 10_000 });
        await expect(dropup).toContainText(SKILL_NAME, { timeout: 10_000 });
        await expect(dropup).toContainText(SKILL_DESCRIPTION);

        // The filter narrows the list, and Escape clears it.
        const filter = dropup.locator('.pi-rpc-model-search');
        await filter.fill('no-such-skill');
        await expect(dropup.locator('.dropup-model-btn')).toHaveCount(0);
        await filter.press('Escape');
        await expect(dropup.locator('.dropup-model-btn')).toHaveCount(1);

        // Narrow layout keeps the open picker with no horizontal
        // overflow.
        await page.setViewportSize({ width: 390, height: 844 });
        const overflow = await page.evaluate(() => ({
            inner: window.innerWidth,
            scroll: document.documentElement.scrollWidth,
        }));
        expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner);
        await page.setViewportSize({ width: 1440, height: 900 });

        // Clicking the skill dispatches it to Pi, and the provider
        // request Pi sends carries the expanded skill body.
        await dropup.locator('.dropup-model-btn').first().click();
        await expect(dropup).toBeHidden({ timeout: 10_000 });
        const [sent] = await provider.waitForRequests(1);
        const sentText = requestText(sent!);
        expect(sentText).toContain(`<skill name="${SKILL_NAME}"`);
        expect(sentText).toContain(MARKER);

        // A click that carries a stale origin is refused before any
        // dispatch: the skill never reaches the session.
        const stale = await request.post(`${phi.url}/api/pi-bridge/skill`, {
            data: {
                pane: livePane,
                name: SKILL_NAME,
                process_id: list.process_id,
                generation: '999',
            },
        });
        expect(stale.ok()).toBe(true);
        expect(await stale.json()).toEqual({
            ok: false,
            reason: 'unavailable',
        });
        await page.waitForTimeout(500);
        expect(provider.requests).toHaveLength(1);

        // Bridge-absent pane: no skills control, no skills request.
        await page.locator(`.tab[data-pane-id="${absentPane}"]`).click();
        await expect(
            page.locator('#presets-container button.pi-rpc-skills-trigger'),
        ).toHaveCount(0);
        const fetchesBefore = skillsFetches.length;
        await page.waitForTimeout(500);
        expect(
            skillsFetches
                .slice(fetchesBefore)
                .filter((url) => url.includes(absentPane)),
        ).toEqual([]);

        expect(pageErrors).toEqual([]);
        expect(failures).toEqual([]);
    } finally {
        await phi.stop();
        await provider.close();
    }
});

test('a busy agent queues the skill as a follow-up', async ({ request }) => {
    test.setTimeout(240_000);
    // The same fixture as the other specs: a real pinned Pi with one
    // skill and a loopback provider.
    const { provider, phi } = await startSkillPhi();

    try {
        const cwd = realpathSync(phi.dir);
        const liveSpawn = await request.post(`${phi.url}/api/terminals`, {
            data: { coder: 'pi', cwd, title: 'Pi busy' },
        });
        expect(liveSpawn.ok()).toBe(true);
        const livePane = ((await liveSpawn.json()) as { pane_id: string })
            .pane_id;
        await expect
            .poll(() => paneBridge(request, phi.url, livePane), {
                timeout: 30_000,
            })
            .toMatchObject({
                state: 'managed',
                connected: true,
                capabilities: expect.arrayContaining(['pi.skills.v1']),
            });

        // Keep the first answer open so the agent stays busy while the
        // skill is sent.
        const release = provider.hold();
        const prompt = await request.post(
            `${phi.url}/api/terminals/${livePane}/input`,
            { data: { text: 'hello fixture' } },
        );
        expect(prompt.ok()).toBe(true);
        await provider.waitForRequests(1);

        // The list names the peer that served it; the invoke carries
        // that origin so a moved session refuses the click.
        const listResponse = await request.get(
            `${phi.url}/api/pi-bridge/skills?pane=${encodeURIComponent(livePane)}`,
        );
        expect(listResponse.ok()).toBe(true);
        const list = (await listResponse.json()) as {
            process_id: string;
            generation: string;
        };
        const invoke = await request.post(`${phi.url}/api/pi-bridge/skill`, {
            data: {
                pane: livePane,
                name: SKILL_NAME,
                process_id: list.process_id,
                generation: list.generation,
            },
        });
        expect(invoke.ok()).toBe(true);
        expect(await invoke.json()).toEqual({ ok: true, reason: '' });

        // The queued follow-up leaves after the current turn ends.
        release();
        const requests = await provider.waitForRequests(2);
        expect(requests.length).toBeGreaterThanOrEqual(2);
        const lastText = requestText(requests[requests.length - 1]!);
        expect(lastText).toContain(`<skill name="${SKILL_NAME}"`);
        expect(lastText).toContain(MARKER);
    } finally {
        await phi.stop();
        await provider.close();
    }
});

// The phone context is its own check: the composer is cramped, the tab
// list collapses into the hostname dropdown, and every control is
// touched.
test('the skills picker lists, filters, and sends on a phone', async ({
    browser,
    request,
}) => {
    test.setTimeout(240_000);
    const { provider, phi } = await startSkillPhi();
    const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
    });
    try {
        const cwd = realpathSync(phi.dir);
        const spawn = await request.post(`${phi.url}/api/terminals`, {
            data: { coder: 'pi', cwd, title: 'Pi phone' },
        });
        expect(spawn.ok()).toBe(true);
        const livePane = ((await spawn.json()) as { pane_id: string }).pane_id;
        await expect
            .poll(() => paneBridge(request, phi.url, livePane), {
                timeout: 30_000,
            })
            .toMatchObject({
                state: 'managed',
                connected: true,
                capabilities: expect.arrayContaining(['pi.skills.v1']),
            });

        const page = await context.newPage();
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await page.goto(phi.url);
        // The phone layout selects tabs through the hostname dropdown.
        await page.locator('#hostname-display').click();
        const dropdown = tabList(page);
        await expect(dropdown).toBeVisible({ timeout: 10_000 });
        await dropdown
            .locator(
                `.hostname-dropdown-row[data-pane-id="${livePane}"] .hostname-dropdown-select-btn`,
            )
            .click();
        await expect(page.locator('.tab.active')).toHaveAttribute(
            'data-pane-id',
            livePane,
        );

        const trigger = page.locator(
            '#presets-container button.pi-rpc-skills-trigger',
        );
        await expect(trigger).toBeVisible({ timeout: 15_000 });
        const dropup = page.locator('#pi-rpc-skills-dropup');
        await trigger.tap();
        await expect(dropup).toBeVisible({ timeout: 10_000 });
        await expect(dropup).toContainText(SKILL_NAME, { timeout: 10_000 });
        await expect(dropup).toContainText(SKILL_DESCRIPTION);

        // The open picker keeps the phone layout free of overflow.
        const overflow = await page.evaluate(() => ({
            inner: window.innerWidth,
            scroll: document.documentElement.scrollWidth,
        }));
        expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner);

        // The filter narrows the list on touch.
        const filter = dropup.locator('.pi-rpc-model-search');
        await filter.fill('no-such-skill');
        await expect(dropup.locator('.dropup-model-btn')).toHaveCount(0);
        await filter.fill(SKILL_NAME);
        await expect(dropup.locator('.dropup-model-btn')).toHaveCount(1);

        // Tapping the skill dispatches it to Pi.
        await dropup.locator('.dropup-model-btn').first().tap();
        await expect(dropup).toBeHidden({ timeout: 10_000 });
        const [sent] = await provider.waitForRequests(1);
        const sentText = requestText(sent!);
        expect(sentText).toContain(`<skill name="${SKILL_NAME}"`);
        expect(sentText).toContain(MARKER);
        expect(pageErrors).toEqual([]);
    } finally {
        await context.close();
        await phi.stop();
        await provider.close();
    }
});
