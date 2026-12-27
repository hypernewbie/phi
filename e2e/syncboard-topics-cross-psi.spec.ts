import {
    appendFileSync,
    mkdirSync,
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
    agent: Agent,
    provider: TopicsProvider,
    coordinator?: PhiServer,
) {
    const config = {
        auto_reconnect: 'off',
        sync_topics_peer_id: PEER,
        sync_topics_peer_secret: SECRET,
        ...(coordinator && { sync_coordinator: coordinator.url }),
    };
    if (agent === 'Pi') {
        return startPhi({
            config,
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
            setup(dir) {
                if (!coordinator) allowPeerSetup(dir);
                seedTopicsPi(dir, provider.port);
            },
        });
    }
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
}

test('follower Psi receives a coordinator topic post', async ({ request }) => {
    test.skip(!PSI_BIN, 'PSI_E2E_BIN must name the built psi binary');
    test.setTimeout(180_000);
    let coordinator: PhiServer | undefined;
    let follower: PhiServer | undefined;
    let provider: TopicsProvider | undefined;
    try {
        coordinator = await startPhi({
            config: {
                auto_reconnect: 'off',
                sync_topics_peer_id: PEER,
                sync_topics_peer_secret: SECRET,
            },
            setup: allowPeerSetup,
        });
        provider = await startTopicsProvider();
        follower = await startHost('Psi', provider, coordinator);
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
        await follower?.stop();
        await coordinator?.stop();
        await provider?.close();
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
                coordinator = await startHost(
                    fromCoordinator ? sender : receiver,
                    fromCoordinator ? publisher : subscriber,
                );
                follower = await startHost(
                    fromCoordinator ? receiver : sender,
                    fromCoordinator ? subscriber : publisher,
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
                await follower?.stop();
                await coordinator?.stop();
                await subscriber?.close();
                await publisher?.close();
            }
        });
    }
}
