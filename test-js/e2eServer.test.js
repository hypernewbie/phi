import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    appendFileSync,
    chmodSync,
    copyFileSync,
    existsSync,
    mkdtempSync,
    mkdirSync,
    rmSync,
    accessSync,
    statSync,
    writeFileSync,
    readFileSync,
    realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { startPhi } from '../e2e/_server.ts';

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        chmodSync: vi.fn(),
        copyFileSync: vi.fn(),
        existsSync: vi.fn(),
        mkdtempSync: vi.fn(),
        mkdirSync: vi.fn(),
        writeFileSync: vi.fn(),
        appendFileSync: vi.fn(),
        readFileSync: vi.fn(),
        // The fixture asks for the native form, the one that expands a
        // Windows 8.3 alias.
        realpathSync: Object.assign(vi.fn(), { native: vi.fn() }),
        rmSync: vi.fn(),
        accessSync: vi.fn(),
        statSync: vi.fn(),
    };
});

vi.mock('node:os', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, tmpdir: vi.fn() };
});

vi.mock('node:net', () => ({
    default: { createServer: vi.fn() },
    createServer: vi.fn(),
}));

vi.mock('node:child_process', () => ({
    execFile: vi.fn(),
    execFileSync: vi.fn(),
    spawn: vi.fn(),
}));

let nextPid = 100;
const fakeChildren = new Map();

class FakeChild {
    constructor(executable) {
        this.pid = nextPid++;
        this.executable = executable;
        fakeChildren.set(this.pid, this);
        this.exitCode = null;
        this.signalCode = null;
        this.killCalls = [];
        this.handlers = new Map();
        this.stdout = { on: vi.fn() };
        this.stderr = { on: vi.fn() };
    }

    on(event, cb) {
        const list = this.handlers.get(event) || [];
        list.push(cb);
        this.handlers.set(event, list);
        return this;
    }

    once(event, cb) {
        const wrapped = (...args) => {
            this.off(event, wrapped);
            cb(...args);
        };
        return this.on(event, wrapped);
    }

    off(event, cb) {
        this.handlers.set(
            event,
            (this.handlers.get(event) || []).filter(
                (handler) => handler !== cb,
            ),
        );
        return this;
    }

    emit(event, ...args) {
        for (const cb of [...(this.handlers.get(event) || [])]) cb(...args);
    }

    kill(signal) {
        const sig = signal === undefined ? 'SIGTERM' : signal;
        this.killCalls.push(sig);
        // Like Node: a signal kill leaves exitCode null and sets
        // signalCode; killing a dead child emits nothing.
        if (this.exitCode === null && this.signalCode === null) {
            this.signalCode = sig;
            this.emit('exit', null, sig);
        }
        return true;
    }
}

// Native join: the fixture builds these with node:path, so the
// expectations must use native separators on Windows too.
const DIR = join('/fake-tmp', 'pe-ABCDEF');
const HOME = join(DIR, 'home');
const RUNTMP = join(DIR, 't');

function powershellReply(script) {
    if (script.includes('Get-CimInstance')) {
        const pid = Number(/ProcessId = (\d+)/.exec(script)?.[1]);
        const child = fakeChildren.get(pid);
        return JSON.stringify({
            CreationDate: `start-${pid}`,
            ExecutablePath: child?.executable ?? '',
        });
    }
    if (script.includes('Get-NetTCPConnection')) {
        const port = Number(/-LocalPort (\d+)/.exec(script)?.[1]);
        const child = [...fakeChildren.values()].find(
            (entry) =>
                entry.executable !== 'go' &&
                entry.exitCode === null &&
                entry.signalCode === null &&
                entry.port === port,
        );
        return JSON.stringify(
            child
                ? [
                      {
                          OwningProcess: child.pid,
                          LocalAddress: '127.0.0.1',
                          LocalPort: port,
                      },
                  ]
                : [],
        );
    }
    throw new Error(`unexpected PowerShell script: ${script}`);
}

let realFetch;

beforeEach(() => {
    vi.clearAllMocks();
    fakeChildren.clear();
    nextPid = 100;
    realFetch = global.fetch;
    nextPid = 100;
    tmpdir.mockReturnValue('/fake-tmp');
    mkdtempSync.mockImplementation((prefix) => `${prefix}ABCDEF`);
    mkdirSync.mockReturnValue(undefined);
    accessSync.mockReturnValue(undefined);
    statSync.mockReturnValue({ isDirectory: () => true, mode: 0o40700 });
    readFileSync.mockReturnValue(Buffer.from('fixture binary'));
    realpathSync.mockImplementation((path) => path);
    realpathSync.native.mockImplementation((path) => path);
    execFileSync.mockImplementation((cmd, args) => {
        if (cmd === 'ps') return `start-${args[1]}\n`;
        if (cmd === 'lsof' && args.includes('-d')) {
            const pid = Number(args[args.indexOf('-p') + 1]);
            const child = fakeChildren.get(pid);
            return child ? `p${pid}\nf txt\nn${child.executable}\n` : '';
        }
        if (cmd === 'lsof' && args.includes('-Fp')) {
            const pid = Number(args[args.indexOf('-p') + 1]);
            return fakeChildren.has(pid) ? `p${pid}\n` : '';
        }
        if (cmd === 'powershell.exe') return powershellReply(args.at(-1));
        throw new Error(`unexpected execFileSync: ${cmd}`);
    });
    net.createServer.mockImplementation(() => ({
        listen: (_port, _host, cb) => cb(),
        address: () => ({ port: 45678 }),
        close: (cb) => cb(),
    }));
    execFile.mockImplementation((cmd, args, _options, callback) => {
        let stdout = '';
        let error = null;
        if (cmd === 'git' && args[0] === 'rev-parse') {
            stdout = 'fixture-revision\n';
        } else if (cmd === 'git' && args[0] === 'status') {
            stdout = '';
        } else if (cmd === 'go' && args[0] === 'version') {
            stdout = 'go version go1.27.2 fixture\n';
        } else if (cmd === 'ps') {
            const pid = Number(args[1]);
            stdout = `start-${pid}\n`;
        } else if (cmd === 'lsof' && args.includes('-d')) {
            const pid = Number(args[args.indexOf('-p') + 1]);
            const child = fakeChildren.get(pid);
            stdout = child ? `p${pid}\nf txt\nn${child.executable}\n` : '';
            if (!stdout)
                error = Object.assign(new Error('no process'), { code: 1 });
        } else if (cmd === 'lsof' && args.includes('-Fp')) {
            const portArg = args.find((arg) =>
                arg.startsWith('-iTCP@127.0.0.1:'),
            );
            const port = Number(portArg?.split(':').at(-1));
            const child = [...fakeChildren.values()].find(
                (entry) =>
                    entry.executable !== 'go' &&
                    entry.exitCode === null &&
                    entry.signalCode === null &&
                    entry.port === port,
            );
            stdout = child ? `p${child.pid}\n` : '';
            if (!stdout)
                error = Object.assign(new Error('no listener'), { code: 1 });
        } else if (cmd === 'lsof' && args.includes('-sTCP:LISTEN')) {
            const pid = Number(args[args.indexOf('-p') + 1]);
            const child = fakeChildren.get(pid);
            stdout = child
                ? `p${pid}\nf3\nn127.0.0.1:${args
                      .find((arg) => arg.startsWith('-iTCP@'))
                      ?.split(':')
                      .at(-1)}\n`
                : '';
            if (!stdout)
                error = Object.assign(new Error('no listener'), { code: 1 });
        } else if (cmd === 'powershell.exe') {
            stdout = powershellReply(args.at(-1));
        }
        if (error) callback(error, '', '');
        else callback(null, stdout, '');
        return {};
    });
    spawn.mockImplementation((cmd, args = []) => {
        const child = new FakeChild(cmd);
        if (cmd === 'go') queueMicrotask(() => child.emit('exit', 0));
        else child.port = Number(args[args.indexOf('--port') + 1]);
        return child;
    });
    global.fetch = vi.fn().mockResolvedValue({ ok: true });
});

afterEach(() => {
    global.fetch = realFetch;
    delete process.env.F1_PROBE_OUTER;
    delete process.env.PHI_E2E_PREBUILT_BIN;
    delete process.env.PHI_E2E_PREBUILT_REVISION;
    delete process.env.PHI_E2E_PREBUILT_FINGERPRINT;
    vi.useRealTimers();
});

function serverSpawn() {
    const call = spawn.mock.calls.find(([cmd]) => cmd !== 'go');
    expect(call).toBeDefined();
    return call;
}

describe('startPhi fixture isolation', () => {
    test('setup failure retains the dir and spawns nothing', async () => {
        const boom = new Error('setup boom');
        await expect(
            startPhi({ setup: () => Promise.reject(boom) }),
        ).rejects.toThrow('setup boom');
        expect(spawn).not.toHaveBeenCalled();
        expect(rmSync).not.toHaveBeenCalled();
        rmSync(DIR, { recursive: true, force: true });
        expect(rmSync).toHaveBeenCalledWith(
            DIR,
            expect.objectContaining({ recursive: true }),
        );
    });

    test('build failure retains the dir and never launches', async () => {
        spawn.mockImplementation((cmd) => {
            const child = new FakeChild(cmd);
            if (cmd === 'go') queueMicrotask(() => child.emit('exit', 1));
            return child;
        });
        await expect(startPhi()).rejects.toThrow('go exited 1');
        expect(spawn.mock.calls.every(([cmd]) => cmd === 'go')).toBe(true);
        expect(rmSync).not.toHaveBeenCalled();
        rmSync(DIR, { recursive: true, force: true });
    });

    // Unix-only: Windows uses named pipes with no socket budget.
    test.skipIf(process.platform === 'win32')(
        'long temp root rejects before any spawn',
        async () => {
            tmpdir.mockReturnValue(`/${'l'.repeat(200)}`);
            await expect(startPhi()).rejects.toThrow(
                /cannot host a 100-byte bridge socket/,
            );
            expect(spawn).not.toHaveBeenCalled();
            expect(rmSync).not.toHaveBeenCalled();
            rmSync(DIR, { recursive: true, force: true });
        },
    );

    test('Windows passes the canonical temp path to setup and skips Unix socket checks', async () => {
        const realPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
            const alias = join('/PHIUSE~1/Temp', 'pe-ABCDEF');
            const canonical = join(
                '/Phi User/Temp',
                'l'.repeat(200),
                'pe-ABCDEF',
            );
            tmpdir.mockReturnValue('/PHIUSE~1/Temp');
            realpathSync.native.mockReturnValue(canonical);
            // This mode and the expanded path length would fail on Unix.
            statSync.mockReturnValue({
                isDirectory: () => true,
                mode: 0o40755,
            });
            const setup = vi.fn();
            const phi = await startPhi({ setup });
            expect(realpathSync.native).toHaveBeenCalledExactlyOnceWith(alias);
            expect(setup).toHaveBeenCalledExactlyOnceWith(canonical);
            expect(phi.dir).toBe(canonical);
            const [, , options] = serverSpawn();
            expect(options.cwd).toBe(canonical);
            expect(options.env.HOME).toBe(join(canonical, 'home'));
            await phi.stop();
            expect(rmSync).toHaveBeenCalledWith(canonical, {
                recursive: true,
                force: true,
            });
            expect(statSync).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(process, 'platform', {
                value: realPlatform,
            });
        }
    });

    test('unwritable temp root rejects before any spawn', async () => {
        accessSync.mockImplementation(() => {
            throw new Error('EACCES');
        });
        await expect(startPhi()).rejects.toThrow('EACCES');
        expect(spawn).not.toHaveBeenCalled();
        expect(rmSync).not.toHaveBeenCalled();
        rmSync(DIR, { recursive: true, force: true });
    });

    // Unix-only: Windows has no POSIX privacy bit.
    test.skipIf(process.platform === 'win32')(
        'non-private temp root rejects before any spawn',
        async () => {
            statSync.mockReturnValue({
                isDirectory: () => true,
                mode: 0o40755,
            });
            await expect(startPhi()).rejects.toThrow(/not a private dir/);
            expect(spawn).not.toHaveBeenCalled();
            expect(rmSync).not.toHaveBeenCalled();
            rmSync(DIR, { recursive: true, force: true });
        },
    );

    test('health failure reaps the child and retains the dir without a handle', async () => {
        vi.useFakeTimers();
        global.fetch = vi.fn().mockRejectedValue(new Error('down'));
        const pending = startPhi();
        const assertion = expect(pending).rejects.toThrow(
            'phi server never came up',
        );
        await vi.advanceTimersByTimeAsync(91_000);
        await assertion;
        const [, , opts] = serverSpawn();
        expect(opts.cwd).toBe(DIR);
        const child = spawn.mock.results
            .map((r) => r.value)
            .find((c) => c.killCalls.length > 0);
        expect(child).toBeDefined();
        expect(child.killCalls).toEqual(['SIGTERM']);
        expect(rmSync).not.toHaveBeenCalled();
        rmSync(DIR, { recursive: true, force: true });
    });

    test('startup child exit retains evidence without signaling', async () => {
        let serverChild;
        spawn.mockImplementation((cmd, args = []) => {
            const child = new FakeChild(cmd);
            if (cmd === 'go') queueMicrotask(() => child.emit('exit', 0));
            else {
                child.port = Number(args[args.indexOf('--port') + 1]);
                serverChild = child;
                // The OS reaped the child before identity capture:
                // signalCode is set and the exit event has fired.
                queueMicrotask(() => {
                    child.signalCode = 'SIGTERM';
                    child.emit('exit', null, 'SIGTERM');
                });
            }
            return child;
        });
        const pending = startPhi();
        await expect(pending).rejects.toThrow('fixture server exited');
        expect(serverChild.killCalls).toEqual([]);
        expect(rmSync).not.toHaveBeenCalled();
        rmSync(DIR, { recursive: true, force: true });
    });

    test('server env is allowlisted with owned paths winning', async () => {
        process.env.F1_PROBE_OUTER = 'leak';
        const phi = await startPhi({
            env: {
                PHI_SHUTDOWN_GRACE: '1s',
                HOME: '/evil',
                TMPDIR: '/evil',
            },
        });
        const [executable, args, opts] = serverSpawn();
        const child = spawn.mock.results[1].value;
        expect(phi.identity).toMatchObject({
            pid: child.pid,
            executable,
            binaryPath: executable,
            binaryHash: phi.identity.binarySha256,
            dirtyBuild: false,
            dir: DIR,
            buildRevision: 'fixture-revision',
            buildDirty: false,
            goVersion: 'go version go1.27.2 fixture',
            bindAddress: '127.0.0.1',
            port: Number(args[args.indexOf('--port') + 1]),
            directory: DIR,
        });
        expect(phi.identity.binarySha256).toMatch(/^[a-f0-9]{64}$/);
        const identityRecord = writeFileSync.mock.calls.find(([path]) =>
            String(path).endsWith('server-identity.json'),
        );
        expect(identityRecord).toBeDefined();
        expect(JSON.parse(identityRecord[1])).toEqual(phi.identity);
        expect(identityRecord[2]).toEqual({ mode: 0o600 });
        expect(opts.env.PATH).toBe(process.env.PATH);
        expect(opts.env.F1_PROBE_OUTER).toBeUndefined();
        expect(opts.env.PHI_SHUTDOWN_GRACE).toBe('1s');
        expect(opts.env.HOME).toBe(HOME);
        expect(opts.env.USERPROFILE).toBe(HOME);
        expect(opts.env.APPDATA).toBe(HOME);
        expect(opts.env.TMPDIR).toBe(RUNTMP);
        expect(opts.env.TMP).toBe(RUNTMP);
        expect(opts.env.TEMP).toBe(RUNTMP);
        const buildCall = spawn.mock.calls.find(([cmd]) => cmd === 'go');
        expect(buildCall).toBeDefined();
        expect(buildCall[1]).toContain('-buildvcs=true');
        expect('env' in buildCall[2]).toBe(false);
        await phi.stop();
    });

    test('env callback receives the owned directory', async () => {
        const env = vi.fn((dir) => ({
            PHI_FIXTURE_DIR: dir,
            HOME: '/evil',
            TMPDIR: '/evil',
        }));
        const phi = await startPhi({ env });
        const [, , options] = serverSpawn();
        expect(env).toHaveBeenCalledWith(DIR);
        expect(options.env.PHI_FIXTURE_DIR).toBe(DIR);
        expect(options.env.HOME).toBe(HOME);
        expect(options.env.TMPDIR).toBe(RUNTMP);
        await phi.stop();
    });

    test('owned build record reaches the server log', async () => {
        const phi = await startPhi();
        const child = spawn.mock.results[1].value;
        phi.verify();
        await phi.stop();
        const log = appendFileSync.mock.calls
            .map(([, chunk]) => String(chunk))
            .join('');
        expect(JSON.parse(log)).toMatchObject({
            revision: 'fixture-revision',
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            pid: child.pid,
            start: `start-${child.pid}`,
            binary: join(DIR, process.platform === 'win32' ? 'phi.exe' : 'phi'),
            bind: '127.0.0.1:45678',
        });
    });

    test('pid and verify follow the owned child across restart', async () => {
        const phi = await startPhi();
        const first = spawn.mock.results[1].value;
        expect(phi.pid()).toBe(first.pid);
        expect(() => phi.verify()).not.toThrow();
        await phi.restart();
        const second = spawn.mock.results[2].value;
        expect(phi.pid()).toBe(second.pid);
        expect(() => phi.verify()).not.toThrow();
        await phi.stop();
        expect(phi.pid()).toBeUndefined();
        expect(() => phi.verify()).toThrow('phi fixture is not running');
    });

    test('Windows verify rejects a foreign row even if the owned listener is present', async () => {
        const realPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
            const phi = await startPhi();
            const runCommand = execFileSync.getMockImplementation();
            expect(() => phi.verify()).not.toThrow();
            execFileSync.mockImplementation((cmd, args, options) => {
                const raw = runCommand(cmd, args, options);
                if (!args.at(-1).includes('Get-NetTCPConnection')) return raw;
                const rows = JSON.parse(raw);
                return JSON.stringify([
                    ...rows,
                    { ...rows[0], OwningProcess: 9999 },
                ]);
            });
            expect(() => phi.verify()).toThrow('foreign listener PID 9999');
            await phi.stop();
        } finally {
            Object.defineProperty(process, 'platform', { value: realPlatform });
        }
    });

    test('stop terminates the child and removes the dir exactly once', async () => {
        const phi = await startPhi();
        const child = serverSpawn() && spawn.mock.results[1].value;
        await phi.stop();
        await phi.stop();
        expect(child.killCalls).toEqual(['SIGTERM']);
        expect(rmSync).toHaveBeenCalledTimes(1);
    });

    test('restart replaces the child and stop still cleans once', async () => {
        const phi = await startPhi();
        const first = spawn.mock.results[1].value;
        expect(phi.pid()).toBe(first.pid);
        expect(phi.identity.pid).toBe(first.pid);
        const before = phi.identity;
        await phi.restart();
        expect(first.killCalls).toEqual(['SIGTERM']);
        expect(spawn).toHaveBeenCalledTimes(3);
        const second = spawn.mock.results[2].value;
        expect(phi.pid()).toBe(second.pid);
        expect(phi.identity).toEqual({
            ...before,
            pid: second.pid,
            startTime: `start-${second.pid}`,
        });
        expect(second.exitCode).toBeNull();
        expect(phi.identity.pid).toBe(second.pid);
        await phi.stop();
        expect(second.killCalls).toEqual(['SIGTERM']);
        expect(rmSync).toHaveBeenCalledTimes(1);
    });

    test('failed restart reaps the new child and retains the dir until stop', async () => {
        const phi = await startPhi();
        vi.useFakeTimers();
        global.fetch = vi.fn().mockRejectedValue(new Error('down'));
        const pending = phi.restart();
        const assertion = expect(pending).rejects.toThrow(
            'phi server never came up',
        );
        await vi.advanceTimersByTimeAsync(91_000);
        await assertion;
        const second = spawn.mock.results[2].value;
        expect(second.killCalls).toEqual(['SIGTERM']);
        expect(rmSync).not.toHaveBeenCalled();
        await phi.stop();
        expect(rmSync).toHaveBeenCalledTimes(1);
        await expect(phi.restart()).rejects.toThrow('already disposed');
    });

    test.skipIf(process.platform === 'win32')(
        'foreign listener cannot pass readiness',
        async () => {
            const runCommand = execFile.getMockImplementation();
            execFile.mockImplementation((cmd, args, options, callback) => {
                if (cmd === 'lsof' && args.includes('-Fp')) {
                    callback(null, 'p9999\n', '');
                    return {};
                }
                return runCommand(cmd, args, options, callback);
            });
            await expect(startPhi()).rejects.toThrow(/foreign listener/);
            expect(global.fetch).not.toHaveBeenCalled();
            expect(spawn.mock.results[1].value.killCalls).toEqual([]);
            expect(rmSync).not.toHaveBeenCalled();
        },
    );

    test.skipIf(process.platform === 'win32')(
        'identity change prevents cleanup from signaling or deleting',
        async () => {
            const phi = await startPhi();
            const runCommand = execFile.getMockImplementation();
            execFile.mockImplementation((cmd, args, options, callback) => {
                if (cmd === 'ps') {
                    callback(null, 'reused-pid-start', '');
                    return {};
                }
                return runCommand(cmd, args, options, callback);
            });
            await expect(phi.stop()).rejects.toThrow(/identity mismatch/);
            expect(spawn.mock.results[1].value.killCalls).toEqual([]);
            expect(rmSync).not.toHaveBeenCalled();
        },
    );

    test('child exit while health is in flight cannot pass readiness', async () => {
        global.fetch = vi.fn().mockImplementation(async () => {
            const child = spawn.mock.results[1].value;
            child.signalCode = 'SIGTERM';
            child.emit('exit', null, 'SIGTERM');
            return { ok: true };
        });
        await expect(startPhi()).rejects.toThrow(/exited before health/);
        expect(rmSync).not.toHaveBeenCalled();
    });

    test('restart after stop fails fast without spawning', async () => {
        const phi = await startPhi();
        await phi.stop();
        const calls = spawn.mock.calls.length;
        await expect(phi.restart()).rejects.toThrow('already disposed');
        expect(spawn.mock.calls.length).toBe(calls);
    });

    test('reuses prebuilt binary when revision and fingerprint match', async () => {
        existsSync.mockReturnValue(true);
        process.env.PHI_E2E_PREBUILT_BIN = '/fake-tmp/prebuilt-phi';
        process.env.PHI_E2E_PREBUILT_REVISION = 'fixture-revision';
        process.env.PHI_E2E_PREBUILT_FINGERPRINT = 'clean:fixture-revision';

        const phi = await startPhi();
        expect(copyFileSync).toHaveBeenCalledWith(
            '/fake-tmp/prebuilt-phi',
            join(DIR, process.platform === 'win32' ? 'phi.exe' : 'phi'),
        );
        expect(spawn.mock.calls.some(([cmd]) => cmd === 'go')).toBe(false);
        expect(phi.identity.buildRevision).toBe('fixture-revision');
        expect(phi.identity.buildDirty).toBe(false);
        await phi.stop();
    });

    test('rebuilds binary when prebuilt fingerprint does not match', async () => {
        existsSync.mockReturnValue(true);
        process.env.PHI_E2E_PREBUILT_BIN = '/fake-tmp/prebuilt-phi';
        process.env.PHI_E2E_PREBUILT_REVISION = 'fixture-revision';
        process.env.PHI_E2E_PREBUILT_FINGERPRINT = 'dirty:stale';

        const phi = await startPhi();
        expect(copyFileSync).not.toHaveBeenCalled();
        expect(spawn.mock.calls.some(([cmd]) => cmd === 'go')).toBe(true);
        await phi.stop();
    });
});
