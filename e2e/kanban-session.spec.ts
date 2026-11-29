import { expect, test } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startPhi, type PhiServer } from './_server.js';

// The Kanban session belongs to the server.
//
// The browser used to log in to Vikunja itself: one login per view, four
// logins for one board open when the token was stale, and three clicks
// enough to reach the instance's ten-logins-a-minute limit - which the user
// saw as "Saved login failed: {"message":"Too Many Requests"}".
//
// This spec pins the contract: the server logs in once and every client of
// that backend shares the session. The mock counts the logins, so a
// regression that moves the login back into the browser fails here.

interface MockVikunja {
    server: Server;
    url: string;
    logins: () => number;
    // attempts counts every login request, refused or not: a rate-limit
    // test must see the request that was turned away.
    attempts: () => number;
    // rejectAuth makes the next n bearer requests answer 401, as a
    // restarted instance does when it forgets a session token.
    rejectAuth: (n: number) => void;
    // rateLimitLogin makes the login endpoint answer the way Vikunja does
    // after ten attempts in a minute.
    rateLimitLogin: (on: boolean) => void;
    // revoke makes every bearer request 401, so the next board request
    // forces a server-side refresh.
    revoke: (on: boolean) => void;
}

async function startMockVikunja(): Promise<MockVikunja> {
    let logins = 0;
    let attempts = 0;
    let rejectAuth = 0;
    let rateLimited = false;
    let revoked = false;
    const server = createServer((req, res) => {
        const path = (req.url ?? '').split('?')[0];
        if (path === '/api/v1/login') {
            attempts++;
            if (rateLimited) {
                res.writeHead(429, {
                    'Content-Type': 'application/json',
                    'Retry-After': '42',
                    'X-Ratelimit-Limit': '10',
                    'X-Ratelimit-Remaining': '0',
                });
                res.end(JSON.stringify({ message: 'Too Many Requests' }));
                return;
            }
            logins++;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ token: 'mock-token' }));
            return;
        }
        const bearer = (req.headers.authorization ?? '').startsWith('Bearer ');
        if (bearer && (revoked || rejectAuth > 0)) {
            if (rejectAuth > 0) rejectAuth--;
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'unauthorized' }));
            return;
        }
        if (path === '/api/v1/projects') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([{ id: 1, title: 'Demo' }]));
            return;
        }
        if (path === '/api/v1/projects/1/views') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([{ id: 10, view_kind: 'kanban' }]));
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('[]');
    });
    await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve()),
    );
    const port = (server.address() as AddressInfo).port;
    return {
        server,
        url: `http://127.0.0.1:${port}`,
        logins: () => logins,
        attempts: () => attempts,
        rejectAuth: (n: number) => {
            rejectAuth = n;
        },
        rateLimitLogin: (on: boolean) => {
            rateLimited = on;
        },
        revoke: (on: boolean) => {
            revoked = on;
        },
    };
}

let phi: PhiServer;
let vikunja: MockVikunja;

test.beforeAll(async () => {
    vikunja = await startMockVikunja();
    phi = await startPhi();
    // The server owns the credentials: the client never sees the password.
    const saved = await fetch(`${phi.url}/api/config/kanban-vault`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            password: 'mock-password',
            username: 'tester',
            url: vikunja.url,
        }),
    });
    expect(saved.ok).toBe(true);
});

test.afterAll(async () => {
    await phi.stop();
    await new Promise<void>((resolve) => vikunja.server.close(() => resolve()));
});

test('the board asks the server for a session, and the server logs in once', async ({
    page,
}) => {
    await page.goto(phi.url);
    await page.locator('#header-kanban-btn').click();
    await expect(page.locator('.kanban-toolbar')).toBeVisible({
        timeout: 30_000,
    });
    // The server logged in once. The browser never did.
    expect(vikunja.logins()).toBe(1);

    // A reload is a new page: the board opens again, and the session is
    // still the server's. No second login.
    await page.reload();
    await expect(page.locator('.kanban-toolbar')).toBeVisible({
        timeout: 30_000,
    });
    expect(vikunja.logins()).toBe(1);

    // Clicking the board again must not ask the instance for anything.
    await page.locator('#header-kanban-btn').click();
    await page.waitForTimeout(1_000);
    expect(vikunja.logins()).toBe(1);
});

test('a second view shares the session instead of logging in again', async ({
    browser,
}) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(phi.url);
    await page.locator('#header-kanban-btn').click();
    await expect(page.locator('.kanban-toolbar')).toBeVisible({
        timeout: 30_000,
    });
    // A new view is a new browser storage: the client has no session of
    // its own, so it asks the server - and the server's session is still
    // valid.
    expect(vikunja.logins()).toBe(1);
    await context.close();
});

test('one fresh login repairs a stale session, and the token stays server-side', async ({
    browser,
}) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(phi.url);
    // The instance forgot the session: the board's next request is refused.
    vikunja.rejectAuth(1);
    const before = vikunja.logins();
    await page.locator('#header-kanban-btn').click();
    await expect(page.locator('.kanban-toolbar')).toBeVisible({
        timeout: 30_000,
    });
    // Exactly one refresh: the 401 dropped the server's token, and the
    // replay of the refused request used the new one.
    expect(vikunja.logins()).toBe(before + 1);
    // The browser holds no Vikunja credential of any kind.
    const stored = await page.evaluate(() => JSON.stringify(localStorage));
    expect(stored).not.toContain('mock-token');
    expect(stored).not.toContain('mock-password');
    await context.close();
});

test('a rate limit is a sentence with its wait, and every client shares it', async ({
    browser,
}) => {
    // The instance is out of logins and says how long to wait.
    vikunja.rateLimitLogin(true);
    vikunja.revoke(true);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(phi.url);
    const before = vikunja.attempts();
    await page.locator('#header-kanban-btn').click();
    const panel = page.locator('.kanban-panel');
    // The upstream's envelope is never shown as the message, and the
    // wait the instance asked for travels with the message.
    await expect(panel).toContainText(/rate-limiting/i, { timeout: 30_000 });
    await expect(panel).toContainText(/Retry in 4[0-2]s/);
    expect(await panel.textContent()).not.toContain('{"message"');

    // Another client inside the wait is answered from the server's
    // cooldown: the instance sees no further login attempt.
    const afterFirst = vikunja.attempts();
    expect(afterFirst).toBe(before + 1);
    const second = await browser.newContext();
    const secondPage = await second.newPage();
    await secondPage.goto(phi.url);
    await secondPage.locator('#header-kanban-btn').click();
    await expect(secondPage.locator('.kanban-panel')).toContainText(
        /rate-limiting/i,
        { timeout: 30_000 },
    );
    expect(vikunja.attempts()).toBe(afterFirst);

    // A retry from the error panel does not walk into the limit either.
    const retry = page.locator('.kanban-panel #kanban-retry-btn');
    if (await retry.count()) {
        await retry.click();
        await expect(panel).toContainText(/rate-limiting/i);
        expect(vikunja.attempts()).toBe(afterFirst);
    }
    vikunja.rateLimitLogin(false);
    vikunja.revoke(false);
    await second.close();
    await context.close();
});
