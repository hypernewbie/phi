import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { startPhi, type PhiServer } from './_server.js';
import {
    readSyncboardObserver,
    seedSyncboardPi,
    startSyncboardProvider,
    SYNCBOARD_KEY,
    SYNCBOARD_MODEL,
    SYNCBOARD_PROVIDER,
    type SyncboardFollowupStep,
    type SyncboardProvider,
} from './_pi-syncboard.js';

interface BridgeView {
    state: string;
    connected?: boolean;
    model?: string;
    generation?: string;
    capabilities?: string[];
}

const OWNER_A_VALUE = {
    marker: 'PHI_SYNCBOARD_OWNER_A_91d4',
    count: 3,
};
const OWNER_B_VALUE = {
    marker: 'PHI_SYNCBOARD_OWNER_B_3a62',
    count: 8,
};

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

async function spawnPi(
    request: APIRequestContext,
    owner: PhiServer,
    title: string,
): Promise<string> {
    const response = await request.post(`${owner.url}/api/terminals`, {
        data: { coder: 'pi', cwd: realpathSync(owner.dir), title },
    });
    expect(response.ok()).toBe(true);
    return ((await response.json()) as { pane_id: string }).pane_id;
}

async function waitForTool(
    request: APIRequestContext,
    owner: PhiServer,
    paneID: string,
    observerPath: string,
    observerOffset = 0,
): Promise<void> {
    await expect
        .poll(() => paneBridge(request, owner.url, paneID), { timeout: 30_000 })
        .toMatchObject({
            state: 'managed',
            connected: true,
            model: `${SYNCBOARD_PROVIDER}/${SYNCBOARD_MODEL}`,
            capabilities: expect.arrayContaining(['pi.syncboard.v1']),
        });
    await expect
        .poll(() => readSyncboardObserver(observerPath).slice(observerOffset), {
            timeout: 30_000,
        })
        .toContainEqual(expect.objectContaining({ available: true }));
}

function expectedMessage(value: unknown) {
    return {
        key: SYNCBOARD_KEY,
        value: JSON.stringify(value),
        created_at: expect.any(String),
        updated_at: expect.any(String),
    };
}

// Only owner A uses this listener when configured for B. A connection here
// proves contact even if it never reaches the coordinator's board handler.
async function observeCoordinatorConnections(coordinator: PhiServer) {
    let connections = 0;
    const relay = createServer((client) => {
        connections += 1;
        const upstream = createConnection(
            coordinator.identity.port,
            '127.0.0.1',
        );
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        client.on('close', () => upstream.destroy());
        upstream.on('close', () => client.destroy());
        client.pipe(upstream).pipe(client);
    });
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const address = relay.address();
    if (!address || typeof address === 'string')
        throw new Error('coordinator relay did not bind TCP');
    return {
        url: `http://127.0.0.1:${address.port}`,
        connections: () => connections,
        close: () =>
            new Promise<void>((resolve, reject) => {
                relay.close((error) => (error ? reject(error) : resolve()));
            }),
    };
}

test('real Pi routes to its own coordinator; switching requires a Phi restart', async ({
    request,
}) => {
    test.setTimeout(180_000);
    const providers: SyncboardProvider[] = [];
    const servers: PhiServer[] = [];
    let fixtureA: ReturnType<typeof seedSyncboardPi> | undefined;
    let fixtureB: ReturnType<typeof seedSyncboardPi> | undefined;
    let relayB:
        | Awaited<ReturnType<typeof observeCoordinatorConnections>>
        | undefined;
    try {
        const providerA = await startSyncboardProvider({
            value: OWNER_A_VALUE,
        });
        providers.push(providerA);
        const providerB = await startSyncboardProvider({
            value: OWNER_B_VALUE,
        });
        providers.push(providerB);

        const coordinatorA = await startPhi({
            config: { auto_reconnect: 'off' },
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
        });
        servers.push(coordinatorA);
        const coordinatorB = await startPhi({
            config: { auto_reconnect: 'off' },
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
        });
        servers.push(coordinatorB);
        relayB = await observeCoordinatorConnections(coordinatorB);
        const ownerA = await startPhi({
            config: {
                auto_reconnect: 'off',
                sync_coordinator: coordinatorA.url,
            },
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
            setup(dir) {
                fixtureA = seedSyncboardPi(dir, providerA.port);
            },
        });
        servers.push(ownerA);
        const ownerB = await startPhi({
            config: {
                auto_reconnect: 'off',
                sync_coordinator: coordinatorB.url,
            },
            env: { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
            setup(dir) {
                fixtureB = seedSyncboardPi(dir, providerB.port);
            },
        });
        servers.push(ownerB);
        if (!fixtureA || !fixtureB)
            throw new Error('Syncboard Pi fixture was not seeded');

        const identities = [
            coordinatorA.identity,
            coordinatorB.identity,
            ownerA.identity,
            ownerB.identity,
        ];
        expect(new Set(identities.map((identity) => identity.pid)).size).toBe(
            4,
        );
        expect(new Set(identities.map((identity) => identity.port)).size).toBe(
            4,
        );
        expect(new Set(identities.map((identity) => identity.dir)).size).toBe(
            4,
        );

        const [paneA, paneB] = await Promise.all([
            spawnPi(request, ownerA, 'Pi Syncboard owner A'),
            spawnPi(request, ownerB, 'Pi Syncboard owner B'),
        ]);
        await Promise.all([
            waitForTool(request, ownerA, paneA, fixtureA.observerPath),
            waitForTool(request, ownerB, paneB, fixtureB.observerPath),
        ]);
        const initialBridgeB = await paneBridge(request, ownerB.url, paneB);
        expect(initialBridgeB).toMatchObject({
            state: 'managed',
            connected: true,
            capabilities: expect.arrayContaining(['pi.syncboard.v1']),
        });

        const [promptA, promptB] = await Promise.all([
            request.post(`${ownerA.url}/api/terminals/${paneA}/input`, {
                data: { text: `Upsert ${SYNCBOARD_KEY}, then list Syncboard.` },
            }),
            request.post(`${ownerB.url}/api/terminals/${paneB}/input`, {
                data: { text: `Upsert ${SYNCBOARD_KEY}, then list Syncboard.` },
            }),
        ]);
        expect(promptA.status()).toBe(204);
        expect(promptB.status()).toBe(204);
        await Promise.all([
            providerA.waitForRequestCount(3, 30_000),
            providerB.waitForRequestCount(3, 30_000),
        ]);
        await expect
            .poll(() => providerA.resultChecks(), { timeout: 10_000 })
            .toMatchObject({ upsert: true, list: true, error: '' });
        await expect
            .poll(() => providerB.resultChecks(), { timeout: 10_000 })
            .toMatchObject({ upsert: true, list: true, error: '' });
        expect(providerA.requestCount()).toBe(3);
        expect(providerB.requestCount()).toBe(3);

        const changedKey = 'pi-native-syncboard-owner-a-after-switch';
        const changedValue = {
            marker: 'PHI_SYNCBOARD_AFTER_COORDINATOR_SWITCH_6f2c',
            count: 5,
        };
        const coordinatorBefore = await Promise.all(
            [coordinatorA, coordinatorB].map((server) =>
                request.get(`${server.url}/api/sync/messages`),
            ),
        );
        expect(coordinatorBefore.map((response) => response.status())).toEqual([
            200, 200,
        ]);
        const [boardA, boardB] = await Promise.all(
            coordinatorBefore.map((response) => response.json()),
        );
        expect(boardA).toEqual([expectedMessage(OWNER_A_VALUE)]);
        expect(boardB).toEqual([expectedMessage(OWNER_B_VALUE)]);

        const ownerABeforeRestart = ownerA.identity;
        const beforeChange = await paneBridge(request, ownerA.url, paneA);
        expect(beforeChange?.generation).toBeTruthy();
        const setTarget = async (target: string) => {
            const changed = await request.post(
                `${ownerA.url}/api/config/sync-coordinator`,
                {
                    data: { sync_coordinator: target },
                },
            );
            expect(changed.status()).toBe(200);
            const config = await request.get(`${ownerA.url}/api/config`);
            expect(config.status()).toBe(200);
            expect(await config.json()).toMatchObject({
                sync_coordinator: target,
            });
        };
        const refusedSteps: SyncboardFollowupStep[] = [
            {
                operation: 'list',
                expectedKey: SYNCBOARD_KEY,
                expectedNotSent: 'invalid-config',
            },
            {
                operation: 'upsert',
                key: changedKey,
                value: changedValue,
                expectedKey: changedKey,
                expectedNotSent: 'invalid-config',
            },
        ];
        const modelRefusals = [];
        for (const target of [relayB.url, coordinatorA.url]) {
            await setTarget(target);
            expect(
                (await request.get(`${ownerA.url}/api/sync/messages`)).status(),
            ).toBe(503);
            expect(await paneBridge(request, ownerA.url, paneA)).toMatchObject({
                state: 'managed',
                connected: true,
                generation: beforeChange?.generation,
                capabilities: expect.arrayContaining(['pi.syncboard.v1']),
            });
            const expectedCalls =
                providerA.requestCount() + 1 + refusedSteps.length;
            providerA.queueFollowup(refusedSteps);
            const prompt = await request.post(
                `${ownerA.url}/api/terminals/${paneA}/input`,
                {
                    data: {
                        text: 'List Syncboard, then upsert the new owner key.',
                    },
                },
            );
            expect(prompt.status()).toBe(204);
            await providerA.waitForRequestCount(expectedCalls, 30_000);
            const results = providerA.resultChecks();
            expect(results).toMatchObject({
                followup: [true, true],
                error: '',
            });
            expect(providerA.requestCount()).toBe(expectedCalls);
            expect(relayB.connections()).toBe(0);
            modelRefusals.push({ target, passed: results.followup });
        }
        const contactsBeforeRestart = relayB.connections();

        const restartSteps: SyncboardFollowupStep[] = [
            {
                operation: 'list',
                expectedKey: SYNCBOARD_KEY,
                expectedValue: OWNER_B_VALUE,
            },
            {
                operation: 'upsert',
                key: changedKey,
                value: changedValue,
                expectedKey: changedKey,
                expectedValue: changedValue,
            },
            {
                operation: 'get',
                key: changedKey,
                expectedKey: changedKey,
                expectedValue: changedValue,
            },
            {
                operation: 'get',
                key: `${changedKey}-missing`,
                expectedKey: `${changedKey}-missing`,
                expectedFound: false,
            },
            {
                operation: 'delete',
                key: changedKey,
                expectedKey: changedKey,
                expectedAlreadyAbsent: false,
            },
            {
                operation: 'delete',
                key: changedKey,
                expectedKey: changedKey,
                expectedAlreadyAbsent: true,
            },
        ];
        const providerAfterRestart = await startSyncboardProvider({
            firstTurn: restartSteps,
        });
        providers.push(providerAfterRestart);
        await setTarget(relayB.url);
        expect(
            (await request.get(`${ownerA.url}/api/sync/messages`)).status(),
        ).toBe(503);
        expect(relayB.connections()).toBe(0);
        const observerOffset = readSyncboardObserver(
            fixtureA.observerPath,
        ).length;
        await ownerA.restart(() => {
            seedSyncboardPi(ownerA.dir, providerAfterRestart.port);
        });
        expect(ownerA.identity.pid).not.toBe(ownerABeforeRestart.pid);
        const restartedPane = await spawnPi(
            request,
            ownerA,
            'Pi Syncboard owner A after restart',
        );
        await waitForTool(
            request,
            ownerA,
            restartedPane,
            fixtureA.observerPath,
            observerOffset,
        );
        const restartedPrompt = await request.post(
            `${ownerA.url}/api/terminals/${restartedPane}/input`,
            {
                data: {
                    text: 'List Syncboard, then upsert, read, and delete the new owner key.',
                },
            },
        );
        expect(restartedPrompt.status()).toBe(204);
        await providerAfterRestart.waitForRequestCount(
            1 + restartSteps.length,
            30_000,
        );
        expect(providerAfterRestart.resultChecks()).toMatchObject({
            followup: restartSteps.map(() => true),
            error: '',
        });
        expect(providerAfterRestart.requestCount()).toBe(
            1 + restartSteps.length,
        );
        expect(relayB.connections()).toBeGreaterThan(contactsBeforeRestart);
        expect(providerB.requestCount()).toBe(3);
        const [configBResponse, bridgeBAfterSwitch] = await Promise.all([
            request.get(`${ownerB.url}/api/config`),
            paneBridge(request, ownerB.url, paneB),
        ]);
        expect(configBResponse.status()).toBe(200);
        expect(
            ((await configBResponse.json()) as Record<string, unknown>)[
                'sync_coordinator'
            ],
        ).toBe(coordinatorB.url);
        expect(bridgeBAfterSwitch).toMatchObject({
            state: initialBridgeB?.state,
            connected: initialBridgeB?.connected,
            model: initialBridgeB?.model,
            generation: initialBridgeB?.generation,
            capabilities: expect.arrayContaining(['pi.syncboard.v1']),
        });

        const [remoteA, remoteB, localA, localB] = await Promise.all([
            request.get(`${coordinatorA.url}/api/sync/messages`),
            request.get(`${coordinatorB.url}/api/sync/messages`),
            request.get(`${ownerA.url}/api/sync/messages`),
            request.get(`${ownerB.url}/api/sync/messages`),
        ]);
        expect([remoteA.ok(), remoteB.ok(), localA.ok(), localB.ok()]).toEqual([
            true,
            true,
            true,
            true,
        ]);
        const remoteMessagesA = (await remoteA.json()) as Array<{
            key: string;
        }>;
        const remoteMessagesB = (await remoteB.json()) as Array<{
            key: string;
        }>;
        const localMessagesA = (await localA.json()) as Array<{ key: string }>;
        const localMessagesB = (await localB.json()) as Array<{ key: string }>;
        expect(remoteMessagesA).toEqual(boardA);
        expect(remoteMessagesB).toEqual(boardB);
        expect(localMessagesA).toEqual(remoteMessagesB);
        expect(localMessagesB).toEqual(remoteMessagesB);

        await test.info().attach('syncboard-routing-evidence.json', {
            body: Buffer.from(
                JSON.stringify(
                    {
                        coordinatorA: coordinatorA.identity,
                        coordinatorB: coordinatorB.identity,
                        ownerABeforeRestart,
                        ownerAAfterRestart: ownerA.identity,
                        ownerB: ownerB.identity,
                        capability: 'pi.syncboard.v1',
                        piToolAvailabilityA: readSyncboardObserver(
                            fixtureA.observerPath,
                        ),
                        piToolAvailabilityB: readSyncboardObserver(
                            fixtureB.observerPath,
                        ),
                        providerCalls: {
                            ownerA: providerA.requestCount(),
                            ownerB: providerB.requestCount(),
                            ownerAAfterRestart:
                                providerAfterRestart.requestCount(),
                        },
                        ownerATargetAfterRestart: relayB.url,
                        contactsBeforeRestart,
                        contactsAfterRestart: relayB.connections(),
                        modelRefusals,
                        toolResults: {
                            ownerA: providerA.resultChecks(),
                            ownerB: providerB.resultChecks(),
                            ownerAAfterRestart:
                                providerAfterRestart.resultChecks(),
                        },
                        coordinatorMessagesA: remoteMessagesA,
                        coordinatorMessagesB: remoteMessagesB,
                        ownerLocalMessagesA: localMessagesA,
                        ownerLocalMessagesB: localMessagesB,
                    },
                    null,
                    2,
                ),
            ),
            contentType: 'application/json',
        });
    } finally {
        try {
            await Promise.all(servers.reverse().map((server) => server.stop()));
        } finally {
            await Promise.all([
                ...providers.map((provider) => provider.close()),
                relayB?.close(),
            ]);
        }
    }
});
