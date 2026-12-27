import {
    appendFileSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { startPhi, type PhiServer } from './_server.js';
import {
    readTopicsObserver,
    seedTopicsPi,
    startTopicsProvider,
    TOPICS_KEY,
    TOPICS_LARGE,
    TOPICS_MARKER,
    TOPICS_MODEL,
    TOPICS_PROVIDER,
    type TopicsProvider,
} from './_pi-syncboard-topics.js';

const PSI_BIN = process.env.PSI_E2E_BIN ?? '';
const PEER = 'sync-f1';
const SECRET = 'a'.repeat(64);

function allowPeerSetup(dir: string) {
    appendFileSync(
        join(dir, 'home', '.phi', 'config.toml'),
        `\n[sync_topics_allowed_peers]\n"${PEER}" = "${SECRET}"\n`,
    );
}

async function waitForPeer(request: APIRequestContext, follower: PhiServer) {
    await expect
        .poll(
            async () => {
                const r = await request.get(
                    `${follower.url}/api/sync/topics/status`,
                );
                if (!r.ok()) return false;
                return ((await r.json()) as { peer_connected?: boolean })
                    .peer_connected;
            },
            { timeout: 30_000 },
        )
        .toBe(true);
}

async function waitForAgent(
    request: APIRequestContext,
    owner: PhiServer,
    pane: string,
) {
    await expect
        .poll(
            async () => {
                const r = await request.get(`${owner.url}/api/terminals`);
                const tabs = (await r.json()) as Array<{
                    id: string;
                    pi_bridge?: { state?: string; capabilities?: string[] };
                }>;
                return tabs.find((tab) => tab.id === pane)?.pi_bridge;
            },
            { timeout: 30_000 },
        )
        .toMatchObject({
            state: 'managed',
            capabilities: expect.arrayContaining([
                'pi.syncboard.topics.v1',
                'pi.syncboard.v1',
            ]),
        });
}

type Agent = 'Pi' | 'Psi';

function startHost(
    providers: Partial<Record<Agent, TopicsProvider>>,
    coordinator?: PhiServer,
) {
    const config = {
        auto_reconnect: 'off',
        sync_topics_peer_id: PEER,
        sync_topics_peer_secret: SECRET,
        ...(coordinator && { sync_coordinator: coordinator.url }),
    };
    if (!providers.Psi) {
        return startPhi({
            config,
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
            setup(dir) {
                if (!coordinator) allowPeerSetup(dir);
                if (providers.Pi) seedTopicsPi(dir, providers.Pi.port);
            },
        });
    }
    const provider = providers.Psi;
    return startPhi({
        config: { ...config, psi_command: PSI_BIN },
        env: (dir) => ({
            PSI_CODING_AGENT_DIR: join(dir, 'psi-agent'),
            PI_CODING_AGENT_SESSION_DIR: join(dir, 'psi-sessions'),
            PI_OFFLINE: '1',
            PI_SKIP_VERSION_CHECK: '1',
        }),
        setup(dir) {
            if (!coordinator) allowPeerSetup(dir);
            if (providers.Pi) seedTopicsPi(dir, providers.Pi.port);
            const agent = join(dir, 'psi-agent');
            const work = join(dir, 'work');
            mkdirSync(agent, { recursive: true });
            mkdirSync(work, { recursive: true });
            writeFileSync(
                join(agent, 'settings.json'),
                JSON.stringify({
                    defaultProvider: TOPICS_PROVIDER,
                    defaultModel: TOPICS_MODEL,
                    defaultThinkingLevel: 'off',
                    defaultProjectTrust: 'never',
                    quietStartup: true,
                    compaction: { enabled: false },
                    retry: { enabled: false },
                }),
            );
            writeFileSync(
                join(agent, 'models.json'),
                JSON.stringify({
                    providers: {
                        [TOPICS_PROVIDER]: {
                            baseUrl: `http://127.0.0.1:${provider.port}`,
                            api: 'anthropic-messages',
                            apiKey: 'syncboard-topics-psi-fixture-key',
                            models: [
                                {
                                    id: TOPICS_MODEL,
                                    name: 'Topics fixture',
                                    contextWindow: 64_000,
                                    maxTokens: 16384,
                                },
                            ],
                        },
                    },
                }),
            );
        },
    });
}

// Preserve only owned process records and model-visible messages. Do not
// copy HTTP headers, provider settings, system prompts or raw Phi logs.
async function finishCase(
    coordinator: PhiServer | undefined,
    follower: PhiServer | undefined,
    providers: Partial<Record<Agent, TopicsProvider | undefined>>,
) {
    try {
        const processes = [coordinator, follower].map((host) => {
            if (!host) return [];
            const log = readFileSync(host.logPath, 'utf8');
            if (log.includes(SECRET))
                throw new Error('Peer secret appeared in a fixture log');
            return log
                .split('\n')
                .filter((line) => line.startsWith('{"revision":'))
                .map((line) => {
                    const { revision, dirty, sha256, pid, start, bind } =
                        JSON.parse(line);
                    return { revision, dirty, sha256, pid, start, bind };
                });
        });
        const requests = Object.entries(providers).map(([agent, provider]) => ({
            agent,
            requests: provider?.bodies().map((body) => {
                if (body.includes(SECRET))
                    throw new Error('Peer secret appeared in a model request');
                const { messages, tools } = JSON.parse(body);
                return {
                    messages,
                    tools: tools?.map((tool: { name: string }) => tool.name),
                };
            }),
        }));
        writeFileSync(
            test.info().outputPath('topics.json'),
            JSON.stringify({ processes, requests }),
            { mode: 0o600 },
        );
    } finally {
        try {
            await Promise.all([follower?.stop(), coordinator?.stop()]);
        } finally {
            await Promise.all(
                Object.values(providers).map((provider) => provider?.close()),
            );
        }
    }
}

async function callTool(
    request: APIRequestContext,
    owner: PhiServer,
    agent: Agent,
    provider: TopicsProvider,
    tool: 'subscribe' | 'publish',
) {
    const cwd = realpathSync(
        agent === 'Psi' ? join(owner.dir, 'work') : owner.dir,
    );
    const created = await request.post(`${owner.url}/api/terminals`, {
        data: {
            coder: 'pi',
            pi_psi: agent === 'Psi',
            cwd,
            title: `Topics ${agent}`,
        },
    });
    expect(created.ok()).toBe(true);
    const pane = ((await created.json()) as { pane_id: string }).pane_id;
    await waitForAgent(request, owner, pane);
    if (agent === 'Pi') {
        const observer = join(owner.dir, 'syncboard-topics-observer.jsonl');
        await expect
            .poll(() => readTopicsObserver(observer), { timeout: 30_000 })
            .toContainEqual(expect.objectContaining({ available: true }));
    }
    const prompt = await request.post(
        `${owner.url}/api/terminals/${pane}/input`,
        {
            data: {
                text: `Call syncboard_${tool} once for topic ${TOPICS_KEY}. Do not call any other tool.`,
            },
        },
    );
    expect(prompt.status()).toBe(204);
    await provider.waitForResult();
    expect(provider.resultChecked()).toBe(true);
    return pane;
}

test('follower Psi receives a coordinator topic post', async ({ request }) => {
    test.skip(!PSI_BIN, 'PSI_E2E_BIN must name the built psi binary');
    test.setTimeout(180_000);
    let coordinator: PhiServer | undefined;
    let follower: PhiServer | undefined;
    let provider: TopicsProvider | undefined;
    try {
        coordinator = await startHost({});
        provider = await startTopicsProvider();
        follower = await startHost({ Psi: provider }, coordinator);
        await waitForPeer(request, follower);
        await callTool(request, follower, 'Psi', provider, 'subscribe');

        const posted = await request.post(
            `${coordinator.url}/api/sync/messages`,
            {
                data: {
                    key: TOPICS_KEY,
                    value: { marker: TOPICS_MARKER, text: TOPICS_LARGE },
                },
            },
        );
        expect(posted.ok()).toBe(true);
        await provider.waitForRequestCount(3, 30_000);
        expect(provider.deliveryChecked()).toBe(true);
        expect(provider.error()).toBe('');
    } finally {
        await finishCase(coordinator, follower, { Psi: provider });
    }
});

async function topicStatus(request: APIRequestContext, host: PhiServer) {
    const response = await request.get(`${host.url}/api/sync/topics/status`);
    expect(response.ok()).toBe(true);
    return response.json();
}

async function nativeOwners(
    request: APIRequestContext,
    follower: PhiServer,
    panes: string[],
) {
    const response = await request.get(`${follower.url}/api/terminals`);
    expect(response.ok()).toBe(true);
    const tabs = (await response.json()) as Array<{
        id: string;
        pi_bridge?: { state: string; process_id: string; generation: string };
    }>;
    // The lease and generation pin both runtime and session IDs.
    // See TestSyncTopicLeaseGenerationPinsRuntimeAndSession.
    return panes.map((pane) => {
        const bridge = tabs.find((tab) => tab.id === pane)?.pi_bridge;
        expect(bridge?.state).toBe('managed');
        expect(bridge?.process_id).toBeTruthy();
        expect(bridge?.generation).toMatch(/^[1-9][0-9]*$/);
        return {
            pid: follower.identity.pid,
            pane,
            process: bridge?.process_id,
            generation: bridge?.generation,
        };
    });
}

test('epoch invalidation: follower Pi and Psi explicitly rebind after only the coordinator restarts', async ({
    request,
}) => {
    test.skip(!PSI_BIN, 'PSI_E2E_BIN must name the built psi binary');
    test.setTimeout(180_000);
    const pi = await startTopicsProvider();
    const psi = await startTopicsProvider();
    let coordinator: PhiServer | undefined;
    let follower: PhiServer | undefined;
    try {
        coordinator = await startHost({});
        follower = await startHost({ Pi: pi, Psi: psi }, coordinator);
        await waitForPeer(request, follower);
        const panes = [
            await callTool(request, follower, 'Pi', pi, 'subscribe'),
            await callTool(request, follower, 'Psi', psi, 'subscribe'),
        ];
        const providers = [pi, psi];
        const before = await nativeOwners(request, follower, panes);
        writeFileSync(
            test.info().outputPath('owners.json'),
            JSON.stringify(before),
            { mode: 0o600 },
        );
        expect(before[0]?.process).not.toBe(before[1]?.process);
        const first = await topicStatus(request, coordinator);
        expect(first).toMatchObject({
            owners: 2,
            subscriptions: 2,
            batches: 0,
        });
        for (const provider of providers)
            expect(provider.subscribeEpochs()).toEqual([first.epoch]);
        const messagesURL = `${coordinator.url}/api/sync/messages`;
        const post = async (value: string) => {
            const response = await request.post(messagesURL, {
                data: { key: TOPICS_KEY, value },
            });
            expect(response.ok()).toBe(true);
        };
        await post(`before-restart:${TOPICS_LARGE}`);
        for (const provider of providers) {
            await provider.waitForRequestCount(3);
            expect(provider.deliveryCount()).toBe(1);
            expect(provider.bodies()[2]).toContain('before-restart:');
        }
        const oldPID = coordinator.identity.pid;
        await coordinator.restart();
        expect(coordinator.identity.pid).not.toBe(oldPID);
        const next = await topicStatus(request, coordinator);
        expect(next.epoch).toBeTruthy();
        expect(next.epoch).not.toBe(first.epoch);
        const liveFollower = follower;
        await expect
            .poll(() => topicStatus(request, liveFollower), { timeout: 30_000 })
            .toMatchObject({
                epoch: next.epoch,
                peer_connected: true,
            });
        expect(await nativeOwners(request, follower, panes)).toEqual(before);
        const gap = 'GAP_NOT_FOR_REPLAY_5e03';
        await post(gap);
        expect(await topicStatus(request, coordinator)).toMatchObject({
            owners: 0,
            subscriptions: 0,
            batches: 0,
        });
        for (const [index, provider] of providers.entries()) {
            const input = await request.post(
                `${follower.url}/api/terminals/${panes[index]}/input`,
                {
                    data: { text: `Subscribe to ${TOPICS_KEY} again.` },
                },
            );
            expect(input.status()).toBe(204);
            await provider.waitForRequestCount(5);
            expect(provider.subscribeEpochs()).toEqual([
                first.epoch,
                next.epoch,
            ]);
        }
        expect(await topicStatus(request, coordinator)).toMatchObject({
            owners: 2,
            subscriptions: 2,
            batches: 0,
        });
        const after = `after-restart:${TOPICS_LARGE}`;
        await post(after);
        for (const provider of providers) {
            await provider.waitForRequestCount(6);
            expect(provider.deliveryCount()).toBe(2);
            const messages = JSON.parse(provider.bodies()[5] ?? '{}').messages;
            expect(JSON.stringify(messages.at(-1))).toContain(after);
            expect(provider.bodies().join('')).not.toContain(gap);
        }
        expect(await nativeOwners(request, follower, panes)).toEqual(before);
    } finally {
        await finishCase(coordinator, follower, { Pi: pi, Psi: psi });
    }
});

for (const sender of ['Pi', 'Psi'] as const) {
    const receiver = sender === 'Pi' ? 'Psi' : 'Pi';
    for (const origin of ['coordinator', 'follower'] as const) {
        test(`cross-Phi MVP: ${origin} ${sender} publishes to ${receiver}`, async ({
            request,
            page,
        }) => {
            test.skip(!PSI_BIN, 'PSI_E2E_BIN must name the built psi binary');
            test.setTimeout(180_000);
            let coordinator: PhiServer | undefined;
            let follower: PhiServer | undefined;
            let publisher: TopicsProvider | undefined;
            let subscriber: TopicsProvider | undefined;
            try {
                publisher = await startTopicsProvider({
                    publishValue: TOPICS_LARGE,
                });
                subscriber = await startTopicsProvider();
                const fromCoordinator = origin === 'coordinator';
                const source = { [sender]: publisher };
                const target = { [receiver]: subscriber };
                coordinator = await startHost(
                    fromCoordinator ? source : target,
                );
                follower = await startHost(
                    fromCoordinator ? target : source,
                    coordinator,
                );
                await waitForPeer(request, follower);
                await callTool(
                    request,
                    fromCoordinator ? follower : coordinator,
                    receiver,
                    subscriber,
                    'subscribe',
                );
                for (const host of [coordinator, follower]) {
                    const empty = await request.get(
                        `${host.url}/api/sync/messages/${TOPICS_KEY}`,
                    );
                    expect(empty.status()).toBe(404);
                }
                await callTool(
                    request,
                    fromCoordinator ? coordinator : follower,
                    sender,
                    publisher,
                    'publish',
                );
                await subscriber.waitForRequestCount(3);
                expect(subscriber.error()).toBe('');
                expect(subscriber.deliveryCount()).toBe(1);
                expect(subscriber.bodies()[1]).not.toContain(TOPICS_MARKER);
                expect(subscriber.bodies()[2]).toContain(TOPICS_LARGE);
                expect(publisher.error()).toBe('');
                expect(publisher.requestCount()).toBe(2);
                const rows = await Promise.all(
                    [coordinator, follower].map(async (host) => {
                        const result = await request.get(
                            `${host.url}/api/sync/messages/${TOPICS_KEY}`,
                        );
                        expect(result.status()).toBe(200);
                        return result.json();
                    }),
                );
                expect(rows[0]).toMatchObject({
                    key: TOPICS_KEY,
                    value: TOPICS_LARGE,
                });
                expect(rows[1]).toEqual(rows[0]);
                for (const host of [coordinator, follower]) {
                    await page.goto(host.url);
                    await page
                        .locator('#diff-term-container .xterm')
                        .first()
                        .waitFor({ state: 'attached' });
                    if (
                        await page
                            .locator('#diff-panel')
                            .evaluate((el) => el.classList.contains('hidden'))
                    )
                        await page.locator('#header-diff-toggle-btn').click();
                    await page
                        .locator('.diff-tab-btn[data-tab="sync"]')
                        .click();
                    const card = page.locator('#sync-messages-list .sync-card');
                    await expect(card).toBeVisible();
                    await expect(card.locator('.sync-card-key')).toHaveText(
                        TOPICS_KEY,
                    );
                    await expect(card.locator('.sync-card-value')).toHaveText(
                        TOPICS_LARGE,
                    );
                }
            } finally {
                await finishCase(coordinator, follower, {
                    [receiver]: subscriber,
                    [sender]: publisher,
                });
            }
        });
    }
}
