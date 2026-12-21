// @vitest-environment node
/**
 * Fake-Electron lifecycle coverage for DesktopHost. These tests exercise a
 * real host instance while keeping every Electron object recording-only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { safeStorage } from 'electron';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fake = vi.hoisted(() => {
  type Listener = (...args: any[]) => void;
  class Events {
    readonly listeners = new Map<string, Listener[]>();
    on(event: string, listener: Listener): this {
      this.listeners.set(event, [
        ...(this.listeners.get(event) ?? []),
        listener,
      ]);
      return this;
    }
    once(event: string, listener: Listener): this {
      const once: Listener = (...args) => {
        this.removeListener(event, once);
        listener(...args);
      };
      return this.on(event, once);
    }
    removeListener(event: string, listener: Listener): this {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((item) => item !== listener),
      );
      return this;
    }
    emit(event: string, ...args: any[]): void {
      for (const listener of [...(this.listeners.get(event) ?? [])])
        listener(...args);
    }
  }

  class FakeWebContents extends Events {
    destroyed = false;
    readonly sent: Array<[string, unknown]> = [];
    /** Recorded cookie-jar traffic: the body asset handle is the only cookie
     *  a renderer may receive, so tests assert the exact writes. */
    readonly cookies = {
      setCalls: [] as Array<Record<string, unknown>>,
      removeCalls: [] as Array<[string, string]>,
      set(details: Record<string, unknown>): Promise<void> {
        this.setCalls.push(details);
        return Promise.resolve();
      },
      remove(url: string, name: string): Promise<void> {
        this.removeCalls.push([url, name]);
        return Promise.resolve();
      },
    };
    readonly session = { cookies: this.cookies };
    zoom = 0;
    loadFileCalls: string[] = [];
    url = '';
    send(channel: string, payload: unknown): void {
      this.sent.push([channel, payload]);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    close(): void {
      this.destroyed = true;
    }
    loadFile(file: string): Promise<void> {
      this.loadFileCalls.push(file);
      return Promise.resolve();
    }
    loadURL(url?: string): Promise<void> {
      if (typeof url === 'string') this.url = url;
      return Promise.resolve();
    }
    getURL(): string {
      return this.url;
    }
    executeJavaScript(
      _code?: string,
      _userGesture?: boolean,
    ): Promise<unknown> {
      return Promise.resolve(null);
    }
    focus(): void {}
    reload(): void {}
    reloadIgnoringCache(): void {}
    getZoomLevel(): number {
      return this.zoom;
    }
    setZoomLevel(level: number): void {
      this.zoom = level;
    }
    setZoomMode(): void {}
    setZoomFactor(): void {}
    setWindowOpenHandler(): void {}
  }

  class FakeBrowserWindow extends Events {
    static instances: FakeBrowserWindow[] = [];
    readonly webContents = new FakeWebContents();
    readonly contentView = {
      children: new Set<unknown>(),
      addCalls: 0,
      removeCalls: 0,
      addChildView: (view: unknown) => {
        this.contentView.children.add(view);
        this.contentView.addCalls++;
      },
      removeChildView: (view: unknown) => {
        this.contentView.children.delete(view);
        this.contentView.removeCalls++;
      },
    };
    destroyed = false;
    deferClose = false;
    closing = false;
    hidden = false;
    minimized = false;
    maximized = false;
    showCalls = 0;
    focusCalls = 0;
    constructor(_options: unknown) {
      super();
      FakeBrowserWindow.instances.push(this);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isFullScreen(): boolean {
      return false;
    }
    close(): void {
      if (this.closing) return;
      let prevented = false;
      this.emit('close', { preventDefault: () => (prevented = true) });
      if (prevented) return;
      if (this.deferClose) {
        this.closing = true;
        return;
      }
      this.finishClose();
    }
    finishClose(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      this.webContents.destroyed = true;
      this.emit('closed');
    }
    hide(): void {
      this.hidden = true;
    }
    show(): void {
      this.hidden = false;
      this.showCalls++;
    }
    focus(): void {
      this.focusCalls++;
    }
    isMinimized(): boolean {
      return this.minimized;
    }
    isVisible(): boolean {
      return !this.hidden && !this.minimized && !this.destroyed;
    }
    restore(): void {
      this.minimized = false;
    }
    minimize(): void {
      this.minimized = true;
    }
    isMaximized(): boolean {
      return this.maximized;
    }
    maximize(): void {
      this.maximized = true;
    }
    unmaximize(): void {
      this.maximized = false;
    }
    isFocused(): boolean {
      return true;
    }
    flashFrame(): void {}
    setProgressBar(): void {}
    setTitle(): void {}
    setIcon(): void {}
    loadFile(file: string): Promise<void> {
      return this.webContents.loadFile(file);
    }
    getContentBounds(): {
      x: number;
      y: number;
      width: number;
      height: number;
    } {
      return { x: 0, y: 0, width: 1200, height: 800 };
    }
  }

  class FakeWebContentsView {
    static instances: FakeWebContentsView[] = [];
    readonly webContents = new FakeWebContents();
    closeCalls = 0;
    constructor() {
      FakeWebContentsView.instances.push(this);
      const close = this.webContents.close.bind(this.webContents);
      this.webContents.close = () => {
        this.closeCalls++;
        close();
      };
    }
    setBounds(): void {}
    setVisible(): void {}
    destroy(): void {}
  }

  const appEvents = new Events();
  const powerMonitor = new Events();
  const ipcEvents = new Map<string, Listener>();
  const ipcHandlers = new Map<string, Listener>();
  let userData = '';
  const app = {
    on: appEvents.on.bind(appEvents),
    emit: appEvents.emit.bind(appEvents),
    getPath: (name: string) => (name === 'userData' ? userData : os.tmpdir()),
    getAppPath: () => process.cwd(),
    getVersion: () => 'test',
    quit: vi.fn(),
    setAboutPanelOptions: vi.fn(),
    dock: { setIcon: vi.fn() },
  };
  const ipcMain = {
    on: (channel: string, listener: Listener) =>
      ipcEvents.set(channel, listener),
    handle: (channel: string, listener: Listener) =>
      ipcHandlers.set(channel, listener),
  };
  // Controllable safeStorage for credential-persistence tests. The
  // "ciphertext" is a prefix plus base64 so a test can prove the plaintext
  // bearer never reaches the file.
  const safeStorage = {
    available: false,
    backend: 'keychain',
    failEncrypt: false,
    isEncryptionAvailable: () => safeStorage.available,
    getSelectedStorageBackend: () => safeStorage.backend,
    encryptString: (value: string) => {
      if (safeStorage.failEncrypt) throw new Error('encrypt failed');
      return Buffer.from(`enc:${Buffer.from(value).toString('base64')}`);
    },
    decryptString: (value: Buffer) => {
      const text = value.toString();
      if (!text.startsWith('enc:')) throw new Error('decrypt failed');
      return Buffer.from(text.slice(4), 'base64').toString();
    },
  };
  return {
    FakeBrowserWindow,
    FakeWebContentsView,
    app,
    ipcMain,
    powerMonitor,
    ipcEvents,
    ipcHandlers,
    safeStorage,
    setUserData: (value: string) => (userData = value),
    reset: () => {
      FakeBrowserWindow.instances.length = 0;
      FakeWebContentsView.instances.length = 0;
      appEvents.listeners.clear();
      powerMonitor.listeners.clear();
      ipcEvents.clear();
      ipcHandlers.clear();
      safeStorage.available = false;
      safeStorage.backend = 'keychain';
      safeStorage.failEncrypt = false;
    },
  };
});

vi.mock('electron', () => ({
  app: fake.app,
  ipcMain: fake.ipcMain,
  clipboard: { writeText: vi.fn(), readText: vi.fn(() => '') },
  BrowserWindow: fake.FakeBrowserWindow,
  WebContentsView: fake.FakeWebContentsView,
  screen: {
    getDisplayNearestPoint: (_point: { x: number; y: number }) => ({
      bounds: { x: 0, y: 0, width: 1680, height: 1050 },
      workArea: { x: 0, y: 31, width: 1680, height: 1019 },
    }),
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
  Notification: class {
    show(): void {}
  },
  safeStorage: fake.safeStorage,
  session: { defaultSession: {} },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  Tray: class {
    setToolTip(): void {}
    setContextMenu(): void {}
    on(): void {}
    destroy(): void {}
  },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  globalShortcut: { register: () => true, unregister: () => {} },
  powerMonitor: fake.powerMonitor,
}));

import {
  AccessAuth,
  type StoredCredential,
  type V2Bundle,
} from '../src/access-auth.js';
import { Controller } from '../src/controller.js';
import { EMBEDDED_ORIGIN } from '../src/embedded-transport.js';
import {
  attachNavGuard,
  DesktopHost,
  type CredentialStoreFs,
  isAllowedNavigationTarget,
  realCredentialStoreFs,
  resolveV2BodyAuthTarget,
} from '../src/desktop.js';
import { FORWARD_CHANNEL } from '../src/single-instance.js';
import { WAKE_PAGE_SCRIPT, headerActionClickScript } from '../src/injected.js';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const primary = {
  primary: true,
  acquire: () => ({ lost: false, forwarded: false }),
  installListener: vi.fn(),
};

/**
 * The rail view owns the server selection, so a launch forward lands
 * there and not on the main window page.
 */
function railSent(host: unknown): unknown[][] {
  const rail = (
    host as {
      railView: { webContents: { sent: unknown[][] } } | null;
    }
  ).railView;
  return rail?.webContents.sent ?? [];
}

describe('DesktopHost fake-Electron lifecycle', () => {
  let temp = '';
  let originalFetch: typeof fetch;
  let previousLowMemory: string | undefined;

  beforeEach(() => {
    fake.reset();
    primary.installListener.mockClear();
    temp = mkdtempSync(path.join(os.tmpdir(), 'phi-desktop-lifecycle-'));
    fake.setUserData(temp);
    originalFetch = globalThis.fetch;
    // The low-memory mode is decided by the machine's RAM, so the same
    // test ran a different code path on a small laptop than on a CI
    // runner. The mode is pinned here; the tests that need the embedded
    // mode set it themselves.
    previousLowMemory = process.env.PHI_DESKTOP_LOW_MEMORY;
    process.env.PHI_DESKTOP_LOW_MEMORY = '0';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    rmSync(temp, { recursive: true, force: true });
    if (previousLowMemory === undefined) {
      delete process.env.PHI_DESKTOP_LOW_MEMORY;
    } else {
      process.env.PHI_DESKTOP_LOW_MEMORY = previousLowMemory;
    }
  });

  it.each(['config.toml', 'config.json'])(
    'ignores %s server config during credential lookup and bootstrap',
    async (filename) => {
      const phiDir = path.join(temp, '.phi');
      mkdirSync(phiDir, { recursive: true });
      vi.spyOn(os, 'homedir').mockReturnValue(temp);
      const verifier = Buffer.alloc(32, 1).toString('base64url');
      const salt = Buffer.alloc(16, 2).toString('base64url');
      const hash = `v1.pbkdf2-sha256.100000.${salt}.${verifier}`;
      writeFileSync(
        path.join(phiDir, filename),
        filename === 'config.toml'
          ? `access_password_hash = "${hash}"\n`
          : JSON.stringify({ access_password_hash: hash, password_hash: hash }),
      );
      const host = new DesktopHost();
      const recovery = host as unknown as {
        getOrRecoverCredential(origin: string): unknown;
        storedCredentials: Map<string, unknown>;
      };
      const origin = 'http://localhost:7070';
      host.controller = new Controller({
        persistPath: path.join(temp, 'profiles.json'),
      });
      host.controller.add(origin);
      const fetcher = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error('offline'));
      globalThis.fetch = fetcher;

      expect(recovery.getOrRecoverCredential(origin) === null).toBe(true);
      expect(recovery.storedCredentials.size).toBe(0);
      await host.bootstrapStoredCredentials(new AccessAuth(fetcher), 0);
      expect(recovery.storedCredentials.size).toBe(0);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  describe('cached credentials', () => {
    const origin = 'http://localhost:7070';
    let host: DesktopHost;
    let credential: StoredCredential;
    let cache: {
      storedCredentials: Map<string, StoredCredential>;
      getOrRecoverCredential(origin: string): StoredCredential | null;
      persistVerifierAfterUnlock(
        origin: string,
        auth: AccessAuth,
        generation: number,
      ): void;
      persistTokenAfterUnlock(
        origin: string,
        auth: AccessAuth,
        generation: number,
      ): void;
    };

    beforeEach(() => {
      host = new DesktopHost();
      cache = host as unknown as typeof cache;
      credential = {
        version: 'v1',
        algorithm: 'pbkdf2-sha256',
        iterations: 100_000,
        salt: Buffer.from('synthetic-salt'),
        verifier: Buffer.alloc(32, 1),
      };
    });

    it('looks up an in-memory credential by canonical origin', () => {
      cache.storedCredentials.set(origin, credential);
      expect(cache.getOrRecoverCredential('http://LOCALHOST:7070/')).toBe(
        credential,
      );
    });

    it('persists a password unlock and reloads it from the desktop credential file', async () => {
      // Exercise serialization and disk I/O; safeStorage encryption is faked above.
      vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(true);
      const auth = new AccessAuth(async (input) => {
        const url = input.toString();
        if (url.endsWith('/api/auth/status')) {
          return new Response(
            JSON.stringify({
              enabled: true,
              authenticated: false,
              version: 'v1',
              algorithm: credential.algorithm,
              iterations: credential.iterations,
              salt: credential.salt.toString('base64url'),
              challenge: 'synthetic-challenge',
            }),
          );
        }
        if (url.endsWith('/api/auth/login')) {
          return new Response(null, {
            headers: {
              'set-cookie': 'phi_access_session=synthetic; Path=/; HttpOnly',
            },
          });
        }
        return new Response('{}');
      });
      expect((await auth.tryUnlock(origin, 'synthetic-password')).kind).toBe(
        'ok',
      );
      cache.persistVerifierAfterUnlock(origin, auth, 0);
      const saved = cache.getOrRecoverCredential(origin);
      expect(saved).not.toBeNull();
      expect(saved?.verifier.length).toBe(32);

      const restarted = new DesktopHost() as unknown as typeof cache;
      expect(restarted.getOrRecoverCredential(`${origin}/`)).toEqual(saved);
    });

    it('persists a v1 unlock at native-auth OK even when the body install fails', async () => {
      // FUNDAMENTAL CONTRACT: a password the user proved once must survive
      // to the next launch. The body install can fail for reasons that
      // have nothing to do with the password (a slow load, a navigation
      // race); when it does, the host takes the coalesced retry chain and
      // never reaches the body-OK persist call. The native-auth-OK persist
      // is the one that must hold.
      vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(true);
      const auth = new AccessAuth(async (input) => {
        const url = input.toString();
        if (url.endsWith('/api/auth/status')) {
          return new Response(
            JSON.stringify({
              enabled: true,
              authenticated: false,
              version: 'v1',
              algorithm: credential.algorithm,
              iterations: credential.iterations,
              salt: credential.salt.toString('base64url'),
              challenge: 'synthetic-challenge',
            }),
          );
        }
        if (url.endsWith('/api/auth/login')) {
          return new Response(null, {
            headers: {
              'set-cookie': 'phi_access_session=synthetic; Path=/; HttpOnly',
            },
          });
        }
        return new Response('{}');
      });
      expect((await auth.tryUnlock(origin, 'synthetic-password')).kind).toBe(
        'ok',
      );
      // The host's native-auth-OK persist (the call the unlock handler
      // makes before authenticateBodyView). No body install has happened.
      cache.persistTokenAfterUnlock(origin, auth, 0);
      const saved = cache.getOrRecoverCredential(origin);
      expect(saved).not.toBeNull();
      expect(saved?.verifier.length).toBe(32);

      // And it survives a restart.
      const restarted = new DesktopHost() as unknown as typeof cache;
      expect(restarted.getOrRecoverCredential(origin)).toEqual(saved);
    });

    it('falls back to the v1 verifier when v2 is selected but v2 cannot be stored', async () => {
      // FUNDAMENTAL CONTRACT: a proven password always leaves a durable
      // trace. When the session selected v2 but the platform's storage
      // backend cannot hold a bearer (Linux basic_text), the v2 entry is
      // dropped at save — and the v1 verifier must take its place, or
      // every launch prompts again.
      vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(true);
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      const fakeStorage = fake.safeStorage as {
        backend: string;
      };
      const prevBackend = fakeStorage.backend;
      Object.defineProperty(process, 'platform', { value: 'linux' });
      try {
        fakeStorage.backend = 'basic_text';
        const auth = new AccessAuth(async () => new Response('{}'));
        const asAny = auth as unknown as {
          selectedProtocols: Map<string, string>;
          lastVerifier: Map<string, Buffer>;
          lastCredential: Map<string, unknown>;
        };
        asAny.selectedProtocols.set(origin, 'v2');
        asAny.lastVerifier.set(origin, Buffer.alloc(32, 7));
        asAny.lastCredential.delete(origin);
        globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
          new Response(
            JSON.stringify({
              enabled: true,
              algorithm: 'pbkdf2-sha256',
              iterations: credential.iterations,
              salt: credential.salt.toString('base64url'),
            }),
          ),
        );
        cache.persistVerifierAfterUnlock(origin, auth, 0);
        await new Promise((r) => setTimeout(r, 20));
        const saved = cache.getOrRecoverCredential(origin);
        expect(saved).not.toBeNull();
        expect(saved?.version).toBe('v1');
      } finally {
        fakeStorage.backend = prevBackend;
        if (platform) Object.defineProperty(process, 'platform', platform);
      }
    });

    it.each([
      'ok',
      'offline',
      'http-error',
      'unavailable',
      'rate-limited',
      'invalid-password',
      'rotated-salt',
    ] as const)(
      'handles %s during cached startup reauthentication',
      async (outcome) => {
        cache.storedCredentials.set(origin, credential);
        const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
          if (outcome === 'offline') throw new TypeError('offline');
          if (outcome === 'http-error')
            return new Response(null, { status: 503 });
          return new Response(
            JSON.stringify({
              enabled: true,
              algorithm: credential.algorithm,
              iterations: credential.iterations,
              salt: (outcome === 'rotated-salt'
                ? Buffer.from('rotated-salt')
                : credential.salt
              ).toString('base64url'),
            }),
          );
        });
        globalThis.fetch = fetcher;
        const auth = new AccessAuth(fetcher);
        const unlock = vi
          .spyOn(auth, 'tryUnlockWithVerifier')
          .mockImplementation(async () => {
            if (outcome === 'ok') return { kind: 'ok', config: null };
            if (outcome === 'invalid-password')
              return { kind: 'invalid-password', message: 'rejected' };
            if (outcome === 'rate-limited')
              return { kind: 'rate-limited', message: 'retry later' };
            return { kind: 'unavailable', message: 'offline' };
          });

        await host.bootstrapStoredCredentials(auth, 0);
        const cleared =
          outcome === 'invalid-password' || outcome === 'rotated-salt';
        expect(cache.storedCredentials.has(origin)).toBe(!cleared);
        expect(credential.verifier.equals(Buffer.alloc(32, 1))).toBe(true);
        const skipped =
          outcome === 'offline' ||
          outcome === 'http-error' ||
          outcome === 'rotated-salt';
        expect(unlock).toHaveBeenCalledTimes(skipped ? 0 : 1);
        if (!skipped) {
          expect(unlock.mock.calls[0][0]).toBe(origin);
          expect(unlock.mock.calls[0][1].equals(Buffer.alloc(32))).toBe(true);
        }
      },
    );
  });

  it('keeps a timed-out identity read from queuing poll scripts', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const profile = ctrl.add('http://alpha.example.test:7070/');
    host.profileViews!.addProfile(profile.id, profile.origin);
    ctrl.setActive(profile.id);
    const view = host.viewByOrigin.get(profile.origin)!;
    // Every read hangs until the test releases it: an identity
    // observation first asks the page whose data it paints (the
    // attribution gate), then reads the identity DOM, and a hung read
    // must never queue the poll scripts behind it.
    let finish: (value: unknown) => void = () => {};
    const execute = vi
      .spyOn(view.webContents, 'executeJavaScript')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );

    vi.useFakeTimers();
    try {
      const identity = host.observeProfileIdentity(view, profile.origin);
      await flush();
      // Call 0 is the attribution gate probe; the identity DOM read
      // waits behind it.
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0][0]).toContain('__phiEmbed.current');
      await vi.advanceTimersByTimeAsync(1000);
      expect(await identity).toBeNull();

      host.pollCpu();
      host.pollCpu();
      host.pollFileAction();
      host.pollFileAction();
      expect(execute).toHaveBeenCalledTimes(1);

      // Drain the poll ticks' identity catch-ups while the hung read still
      // holds the page's read slot; otherwise they fire the moment it clears.
      await flush();
      expect(execute).toHaveBeenCalledTimes(1);
      // The probe answers with the page's painted profile. The
      // observeProfileIdentity call already returned null on its timeout
      // (its identity DOM read was dropped while the probe held the
      // slot), so no follow-on read starts; the slot simply frees.
      finish(profile.id);
      await flush();
      expect(execute).toHaveBeenCalledTimes(1);

      host.pollFileAction();
      host.pollFileAction();
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[1][0]).toContain('__phiFileAction');
      finish(null);
      await flush();

      host.pollCpu();
      expect(execute).toHaveBeenCalledTimes(3);
      // The CPU read keeps the page's single read slot; the identity catch-up
      // waits for it to settle, so an unreported identity never starves the
      // poll.
      expect(execute.mock.calls[2][0]).toContain('cpu:');
      finish({
        cpu: 62,
        activity: true,
        workspace: '/alpha/code',
        profile: profile.id,
      });
      await flush();
      expect(host.observedCpu.get(profile.id)).toBe(62);
      // Identity was never cached, so the poll's catch-up fires after the
      // CPU read settles: the gate probe first, then the identity DOM.
      expect(execute).toHaveBeenCalledTimes(4);
      expect(execute.mock.calls[3][0]).toContain('__phiEmbed.current');
      finish(profile.id);
      await flush();
      expect(execute).toHaveBeenCalledTimes(5);
      expect(execute.mock.calls[4][0]).toContain('hostname-display');
      finish({ hostname: 'ALPHA', accent: '#123456' });
      await flush();
      expect(host.observedIdentity.get(profile.id)?.accent).toBe('#123456');
    } finally {
      vi.useRealTimers();
    }
  });

  it('seeds observed server identity and colors into UI from stored profile on startup', async () => {
    const profilesPath = path.join(temp, 'profiles.json');
    writeFileSync(
      profilesPath,
      JSON.stringify({
        profiles: [
          {
            id: 'stored-server',
            name: 'CALLISTO',
            origin: 'http://callisto.example.test:7070/',
            accent: '#e76f51',
            themeColor: 'rust',
          },
        ],
      }),
    );
    const host = new DesktopHost();
    await host.start(primary);
    expect(host.observedIdentity.has('stored-server')).toBe(true);
    const identity = host.observedIdentity.get('stored-server');
    expect(identity?.hostname).toBe('CALLISTO');
    expect(identity?.accent).toBe('#e76f51');
    expect(identity?.themeColor).toBe('rust');

    // Rail state was pushed with the seeded identity immediately on startup.
    const sent = railSent(host);
    const railState = sent.find((s) => s[0] === 'phi:rail-state');
    expect(railState).toBeDefined();
    const profileOnRail = (
      railState![1] as {
        profiles: Array<{ id: string; hostname: string; accent: string }>;
      }
    ).profiles[0];
    expect(profileOnRail.hostname).toBe('CALLISTO');
    expect(profileOnRail.accent).toBe('#e76f51');
  });

  it('seeds a custom local name with its persisted observed hostname separately', async () => {
    const profilesPath = path.join(temp, 'profiles.json');
    writeFileSync(
      profilesPath,
      JSON.stringify({
        profiles: [
          {
            id: 'apollo-7070',
            name: 'My Apollo',
            origin: 'http://apollo.example.test:7070/',
            accent: '#7c6af7',
            themeColor: 'indigo',
            hostname: 'APOLLO',
            customName: true,
          },
          {
            id: 'plain-7070',
            name: 'plain.example.test:7070',
            origin: 'http://plain.example.test:7070/',
          },
        ],
      }),
    );
    const host = new DesktopHost();
    await host.start(primary);
    // The server's reported hostname seeds the identity, not the custom
    // label the user typed for the profile.
    expect(host.observedIdentity.get('apollo-7070')).toEqual({
      hostname: 'APOLLO',
      accent: '#7c6af7',
      themeColor: 'indigo',
    });
    // A never-observed profile with only its default host:port name invents
    // no identity; the live observation fills it in.
    expect(host.observedIdentity.has('plain-7070')).toBe(false);

    const sent = railSent(host);
    const railState = sent.find((s) => s[0] === 'phi:rail-state');
    expect(railState).toBeDefined();
    const profilesOnRail = (
      railState![1] as {
        profiles: Array<{
          id: string;
          name: string;
          hostname: string;
          accent: string;
        }>;
      }
    ).profiles;
    const apollo = profilesOnRail.find((p) => p.id === 'apollo-7070');
    expect(apollo?.name).toBe('My Apollo');
    expect(apollo?.hostname).toBe('APOLLO');
    expect(apollo?.accent).toBe('#7c6af7');
  });

  it('catches up live server identity on poll even when seeded from disk at startup', async () => {
    const profilesPath = path.join(temp, 'profiles.json');
    writeFileSync(
      profilesPath,
      JSON.stringify({
        profiles: [
          {
            id: 'hammond-7070',
            name: 'JUPITER',
            origin: 'http://hammond.example.test:7070/',
            accent: '#06b6d4',
            themeColor: 'cyan',
          },
        ],
      }),
    );
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();

    expect(host.observedIdentity.get('hammond-7070')?.hostname).toBe('JUPITER');
    expect(host.liveObservedIdentity.has('hammond-7070')).toBe(false);

    const view = host.viewByOrigin.get('http://hammond.example.test:7070/')!;
    const execute = vi
      .spyOn(view.webContents, 'executeJavaScript')
      .mockImplementation((code?: string) => {
        const script = String(code);
        if (script.includes('cpu:'))
          return Promise.resolve({
            cpu: 12,
            activity: false,
            workspace: null,
            profile: 'hammond-7070',
          });
        if (script.includes('__phiEmbed.current'))
          return Promise.resolve('hammond-7070');
        return Promise.resolve({
          hostname: 'HAMMOND',
          accent: '#06b6d4',
          themeColor: 'cyan',
        });
      });

    host.pollCpu();
    await flush();
    await flush();
    await flush();

    expect(host.liveObservedIdentity.has('hammond-7070')).toBe(true);
    expect(host.observedIdentity.get('hammond-7070')?.hostname).toBe('HAMMOND');
    expect(host.controller?.state().profiles[0].name).toBe('HAMMOND');

    // Subsequent polls do not re-run identity catch-up once live-observed.
    host.pollCpu();
    await flush();
    await flush();
    expect(
      execute.mock.calls.filter((call) =>
        String(call[0]).includes('hostname-display'),
      ),
    ).toHaveLength(1);
  });

  it('retries a skipped identity read on the poll cadence so the active chip keeps its accent', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const profile = ctrl.add('http://alpha.example.test:7070/');
    host.profileViews!.addProfile(profile.id, profile.origin);
    ctrl.setActive(profile.id);
    const view = host.viewByOrigin.get(profile.origin)!;
    // The title event fired while the page was still loading, so
    // executeRendererRead dropped that observation; the rail then has no
    // accent for the active entry.
    expect(host.observedIdentity.has(profile.id)).toBe(false);
    const execute = vi
      .spyOn(view.webContents, 'executeJavaScript')
      .mockImplementation((code?: string) => {
        const script = String(code);
        if (script.includes('cpu:'))
          return Promise.resolve({
            cpu: null,
            activity: false,
            workspace: null,
            profile: profile.id,
          });
        // The attribution gate probe: the page reports its own profile.
        if (script.includes('__phiEmbed.current'))
          return Promise.resolve(profile.id);
        return Promise.resolve({ hostname: 'ALPHA', accent: '#123456' });
      });

    host.pollCpu();
    await flush();
    await flush();
    await flush();
    expect(String(execute.mock.calls[0][0])).toContain('cpu:');
    // The identity catch-up asks the gate probe before the identity DOM.
    expect(String(execute.mock.calls[1][0])).toContain('__phiEmbed.current');
    expect(String(execute.mock.calls[2][0])).toContain('hostname-display');
    expect(host.observedIdentity.get(profile.id)?.accent).toBe('#123456');

    // Observed once: the cadence returns to the CPU poll alone.
    host.pollCpu();
    await flush();
    await flush();
    expect(String(execute.mock.calls[3][0])).toContain('cpu:');
    expect(
      execute.mock.calls.filter((call) =>
        String(call[0]).includes('hostname-display'),
      ),
    ).toHaveLength(1);
  });

  it('keeps polling CPU while a page never reports an identity', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const profile = ctrl.add('http://alpha.example.test:7070/');
    host.profileViews!.addProfile(profile.id, profile.origin);
    ctrl.setActive(profile.id);
    const view = host.viewByOrigin.get(profile.origin)!;
    let cpu = 10;
    vi.spyOn(view.webContents, 'executeJavaScript').mockImplementation(
      (code?: string) => {
        const script = String(code);
        if (script.includes('cpu:'))
          return Promise.resolve({
            cpu: cpu++,
            activity: false,
            workspace: null,
            profile: profile.id,
          });
        // The gate probe: the page knows its own profile even while the
        // identity DOM (hostname/accent) reports nothing.
        if (script.includes('__phiEmbed.current'))
          return Promise.resolve(profile.id);
        return Promise.resolve({ hostname: '', accent: '' });
      },
    );

    host.pollCpu();
    await flush();
    await flush();
    await flush();
    expect(host.observedCpu.get(profile.id)).toBe(10);

    host.pollCpu();
    await flush();
    await flush();
    // The identity read never lands (empty page), but it must not hold the
    // page's read slot: the CPU reading still advances every tick.
    expect(host.observedCpu.get(profile.id)).toBe(11);
    expect(host.observedIdentity.has(profile.id)).toBe(false);
  });

  it('power resume wakes only the active retained view and tolerates absent/destroyed views', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    expect(fake.powerMonitor.listeners.get('resume')).toHaveLength(1);
    const ctrl = host.controller!;
    const a = ctrl.add('http://alpha.example.test:7070/');
    const b = ctrl.add('http://beta.example.test:7070/');
    host.profileViews!.addProfile(a.id, a.origin);
    host.profileViews!.addProfile(b.id, b.origin);
    ctrl.setActive(a.id);
    const first = host.profileViews!.getView(a.id)!;
    ctrl.setActive(b.id);
    const active = host.profileViews!.getView(b.id)!;
    await flush();
    const inactiveExecute = vi.spyOn(first.webContents, 'executeJavaScript');
    const activeExecute = vi.spyOn(active.webContents, 'executeJavaScript');
    fake.powerMonitor.emit('resume');
    expect(activeExecute).toHaveBeenCalledExactlyOnceWith(WAKE_PAGE_SCRIPT);
    expect(inactiveExecute).not.toHaveBeenCalled();
    activeExecute.mockClear();
    vi.spyOn(active.webContents, 'isDestroyed').mockReturnValue(true);
    expect(() => fake.powerMonitor.emit('resume')).not.toThrow();
    host.profileViews!.setActive(null);
    expect(() => fake.powerMonitor.emit('resume')).not.toThrow();
    expect(activeExecute).not.toHaveBeenCalled();
  });

  it('pins config/workspace requests and header actions to the requested server', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const a = ctrl.add('http://alpha.example.test:7070/');
    const b = ctrl.add('http://beta.example.test:7070/');
    host.profileViews!.addProfile(a.id, a.origin);
    host.profileViews!.addProfile(b.id, b.origin);
    // Activate A first so its lazy view exists and can be spied on while
    // inactive; only B may receive the relayed action.
    ctrl.setActive(a.id);
    await flush();
    const inactive = host.profileViews!.getView(a.id)!;
    ctrl.setActive(b.id);
    const view = host.profileViews!.getView(b.id)!;
    const execute = vi
      .spyOn(view.webContents, 'executeJavaScript')
      .mockResolvedValue('/beta/code');
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ hostname: 'BETA', workspaces: ['/beta/code'] }),
          { status: 200 },
        ),
    );
    globalThis.fetch = fetcher;
    const event = { sender: win.webContents };
    expect(
      await fake.ipcHandlers.get('phi:server-config')!(event, a.id),
    ).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      await fake.ipcHandlers.get('phi:active-workspace')!(event, a.id),
    ).toBeNull();
    execute.mockClear();
    fake.ipcHandlers.get('phi:header-action')!(event, {
      kind: 'workspace',
      value: '/alpha/code',
      profileId: a.id,
    });
    expect(execute).not.toHaveBeenCalled();
    fake.ipcHandlers.get('phi:header-action')!(event, {
      kind: 'workspace',
      value: '/beta/code',
      profileId: b.id,
    });
    expect(execute).toHaveBeenCalledTimes(1);

    execute.mockClear();
    const focus = vi.spyOn(view.webContents, 'focus');
    const headerAction = fake.ipcHandlers.get('phi:header-action')!;
    headerAction(event, {
      kind: 'click',
      id: 'header-notifications-btn',
      profileId: b.id,
    });
    expect(focus).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toContain('header-notifications-btn');

    headerAction(event, {
      kind: 'click',
      id: 'header-notifications-btn',
      profileId: a.id,
    });
    headerAction(event, { kind: 'click', id: 'unknown-header-action' });
    headerAction(
      { sender: view.webContents },
      {
        kind: 'click',
        id: 'header-notifications-btn',
        profileId: b.id,
      },
    );
    expect(focus).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledTimes(1);
    headerAction(event, {
      kind: 'click',
      id: 'header-config-pill',
      profileId: b.id,
    });
    expect(focus).toHaveBeenCalledTimes(2);

    // The shell's workspace-manager button relays to the active body with
    // native focus handed over before the injected click.
    const inactiveExecute = vi.spyOn(inactive.webContents, 'executeJavaScript');
    const inactiveFocus = vi.spyOn(inactive.webContents, 'focus');
    const managerScript = headerActionClickScript('ws-manager-btn');
    execute.mockClear();
    focus.mockClear();
    headerAction(event, {
      kind: 'click',
      id: 'ws-manager-btn',
      profileId: b.id,
    });
    expect(execute).toHaveBeenCalledExactlyOnceWith(managerScript);
    expect(focus).toHaveBeenCalledOnce();
    expect(focus.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0],
    );
    expect(inactiveFocus).not.toHaveBeenCalled();
    expect(inactiveExecute).not.toHaveBeenCalled();

    // Each guard rejects on its own: stale profile, unknown id, body sender.
    execute.mockClear();
    focus.mockClear();
    headerAction(event, {
      kind: 'click',
      id: 'ws-manager-btn',
      profileId: a.id,
    });
    headerAction(event, { kind: 'click', id: 'ws-manager-modal' });
    headerAction(
      { sender: view.webContents },
      { kind: 'click', id: 'ws-manager-btn', profileId: b.id },
    );
    expect(focus).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(inactiveFocus).not.toHaveBeenCalled();
    expect(inactiveExecute).not.toHaveBeenCalled();

    // A destroyed target is skipped without focus, dispatch, or throw.
    const destroyed = vi
      .spyOn(view.webContents, 'isDestroyed')
      .mockReturnValue(true);
    expect(() =>
      headerAction(event, {
        kind: 'click',
        id: 'ws-manager-btn',
        profileId: b.id,
      }),
    ).not.toThrow();
    expect(focus).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    destroyed.mockRestore();

    // A rejected dispatch stays a one-shot: no retry, no fallback to A.
    execute.mockRejectedValueOnce(new Error('renderer unavailable'));
    headerAction(event, {
      kind: 'click',
      id: 'ws-manager-btn',
      profileId: b.id,
    });
    await flush();
    expect(focus).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledExactlyOnceWith(managerScript);
    expect(inactiveFocus).not.toHaveBeenCalled();
    expect(inactiveExecute).not.toHaveBeenCalled();
    execute.mockResolvedValue('/beta/code');

    host.pushHeaderState(0, false, '/beta/code');
    expect(
      win.webContents.sent
        .filter(([channel]) => channel === 'phi:header-state')
        .at(-1)?.[1],
    ).toMatchObject({ profileId: b.id, workspace: '/beta/code' });
    ctrl.setActive(a.id);
    host.pushHeaderState(0, false, '/beta/code');
    expect(
      win.webContents.sent
        .filter(([channel]) => channel === 'phi:header-state')
        .at(-1)?.[1],
    ).toMatchObject({ profileId: a.id });
  });

  it('discards config from an earlier A visit after switching A → B → A', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const a = ctrl.add('http://alpha.example.test:7070/');
    const b = ctrl.add('http://beta.example.test:7070/');
    host.profileViews!.addProfile(a.id, a.origin);
    host.profileViews!.addProfile(b.id, b.origin);
    ctrl.setActive(a.id);
    let finish: (response: Response) => void = () => {};
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = fake.ipcHandlers.get('phi:server-config')!(
      { sender: win.webContents },
      a.id,
    );
    ctrl.setActive(b.id);
    ctrl.setActive(a.id);
    finish(
      new Response(
        JSON.stringify({ hostname: 'OLD A', workspaces: ['/old/a'] }),
        { status: 200 },
      ),
    );
    expect(await pending).toBeNull();
  });

  it('applies the saved power profile to desktop chrome on load and on tray changes', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    const rail = fake.FakeWebContentsView.instances[0];
    const mainExecute = vi.spyOn(win.webContents, 'executeJavaScript');
    const railExecute = vi.spyOn(rail.webContents, 'executeJavaScript');
    host.controller?.setLowPowerMode(true);
    expect(mainExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = true;'),
    );
    expect(railExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = true;'),
    );
    mainExecute.mockClear();
    railExecute.mockClear();
    win.webContents.emit('did-finish-load');
    rail.webContents.emit('did-finish-load');
    expect(mainExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = true;'),
    );
    expect(railExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = true;'),
    );
    host.controller?.setLowPowerMode(false);
    expect(mainExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = false;'),
    );
    expect(railExecute).toHaveBeenCalledWith(
      expect.stringContaining('const enabled = false;'),
    );
  });

  it('installs the second-instance listener exactly once during host.start (listener singleton)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    expect(primary.installListener).toHaveBeenCalledTimes(1);
  });

  it('retains a tray-hidden shell and foregrounds it without recreating the window (notif-fg)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    // Default close-to-tray hides without disposing the current native shell.
    first.close();
    expect(first.isDestroyed()).toBe(false);
    expect(host.window()).toBe(first as never);
    host.foreground();
    await flush();
    expect(fake.FakeBrowserWindow.instances).toHaveLength(1);
    expect(first.showCalls).toBeGreaterThan(0);
  });

  it('serializes a true close with recreation: tears down session children and rail, then permits a fresh replacement (true close & recreate)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    // Create a session child before an asynchronously-completing native
    // close. The close event must fence launch delivery immediately, tear
    // down child/rail state, then permit a fresh replacement.
    const openPicker = fake.ipcEvents.get('phi:open-picker');
    if (!openPicker) throw new Error('picker handler missing');
    openPicker({ sender: first.webContents });
    const picker = fake.FakeBrowserWindow.instances[1];
    first.deferClose = true;
    host.controller?.setCloseToTray(false);
    first.close();
    expect(first.isDestroyed()).toBe(false);
    expect(host.window()).toBeNull();
    host.handleLaunch([
      { kind: 'server', value: 'https://replacement.example.test/' },
      { kind: 'deep-link', value: 'phi://profile/new' },
    ]);
    await flush();
    // The first native window is still completing its close, but its
    // session children and rail have been disposed before recreation.
    expect(picker.isDestroyed()).toBe(true);
    expect(first.contentView.removeCalls).toBeGreaterThan(0);
    expect(fake.FakeWebContentsView.instances[0]?.closeCalls).toBeGreaterThan(
      0,
    );
    const second = fake.FakeBrowserWindow.instances[2];
    expect(second).toBeDefined();
    expect(railSent(host)).not.toContainEqual([
      FORWARD_CHANNEL,
      { kind: 'deep-link', value: 'phi://profile/new' },
    ]);

    // Bring the replacement's main page to ready so the late launch below
    // can drain into it (drainLaunchPayloads requires mainPageReady).
    second.webContents.emit('did-finish-load');
    await flush();

    // After first.finishClose() a queued second-instance/activate must NOT
    // touch the destroyed window; the replacement's host state (profileViews,
    // railView) must remain bound so subsequent launches still deliver to it.
    const profileViewsBefore = (host as unknown as { profileViews: unknown })
      .profileViews;
    const railViewBefore = (host as unknown as { railView: unknown }).railView;
    const sentBeforeLate = railSent(host).length;
    const firstSentBefore = first.webContents.sent.length;
    first.finishClose();
    host.handleLaunch([{ kind: 'deep-link', value: 'phi://profile/late' }]);
    await flush();
    // The destroyed window must not receive any new IPC after the late
    // 'closed' event from first.finishClose().
    expect(first.webContents.sent.length).toBe(firstSentBefore);
    expect((host as unknown as { profileViews: unknown }).profileViews).toBe(
      profileViewsBefore,
    );
    expect((host as unknown as { railView: unknown }).railView).toBe(
      railViewBefore,
    );
    // And the replacement still receives the subsequent launch payload
    // (without the stale-closed guard the dispose would nullify profileViews
    // and drainLaunchPayloads would no-op).
    expect(railSent(host).length).toBeGreaterThan(sentBeforeLate);
    expect(railSent(host)).toContainEqual([
      FORWARD_CHANNEL,
      { kind: 'deep-link', value: 'phi://profile/late' },
    ]);
  });

  it('closes the add-server picker without touching the destroyed window (picker closed cleanup)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    const openPicker = fake.ipcEvents.get('phi:open-picker');
    if (!openPicker) throw new Error('picker handler missing');
    openPicker({ sender: first.webContents });
    const picker = fake.FakeBrowserWindow.instances[1];
    const contents = picker.webContents;
    // Real Electron throws "Object has been destroyed" when webContents
    // is read off a closed BrowserWindow; mimic that so this test pins
    // the cleanup against the real post-destroy contract. Emit 'closed'
    // directly: the fake's finishClose teardown itself reads webContents,
    // which the native side owns in production.
    picker.webContents.destroyed = true;
    Object.defineProperty(picker, 'webContents', {
      configurable: true,
      get(): never {
        throw new TypeError('Object has been destroyed');
      },
    });
    // This is the add-PC dialog close that used to pop the "JavaScript
    // error in the main process" box while still adding the server.
    expect(() => picker.emit('closed')).not.toThrow();
    const internals = host as unknown as {
      trustedSessionSenders: Set<unknown>;
      sessionChildren: Set<unknown>;
    };
    expect(internals.trustedSessionSenders.has(contents)).toBe(false);
    expect(internals.sessionChildren.has(picker)).toBe(false);
  });

  it('closes the rail server menu without touching the destroyed window (menu closed cleanup)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    const profile = host.controller?.add('https://menu.example.test/');
    if (!profile) throw new Error('controller missing');
    const profileId = profile.id;
    (
      host as unknown as {
        openRailMenu: (id: string, x: number, y: number) => void;
      }
    ).openRailMenu(profileId, 0, 0);
    const menu = fake.FakeBrowserWindow.instances[1];
    const contents = menu.webContents;
    menu.webContents.destroyed = true;
    Object.defineProperty(menu, 'webContents', {
      configurable: true,
      get(): never {
        throw new TypeError('Object has been destroyed');
      },
    });
    expect(() => menu.emit('closed')).not.toThrow();
    const internals = host as unknown as {
      trustedSessionSenders: Set<unknown>;
      sessionChildren: Set<unknown>;
    };
    expect(internals.trustedSessionSenders.has(contents)).toBe(false);
    expect(internals.sessionChildren.has(menu)).toBe(false);
  });

  it('drains queued launch payloads only after the replacement main view is ready (queue drain)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    first.deferClose = true;
    host.controller?.setCloseToTray(false);
    first.close();
    host.handleLaunch([
      { kind: 'server', value: 'https://replacement.example.test/' },
      { kind: 'deep-link', value: 'phi://profile/new' },
    ]);
    await flush();

    const second = fake.FakeBrowserWindow.instances[1];
    expect(second).toBeDefined();
    expect(railSent(host)).not.toContainEqual([
      FORWARD_CHANNEL,
      { kind: 'deep-link', value: 'phi://profile/new' },
    ]);

    second.webContents.emit('did-finish-load');
    await flush();
    expect(railSent(host)).toContainEqual([
      FORWARD_CHANNEL,
      { kind: 'deep-link', value: 'phi://profile/new' },
    ]);
    expect(second.showCalls).toBeGreaterThan(0);
    expect(second.focusCalls).toBeGreaterThan(0);
    expect(host.controller?.state().activeId).toBe('replacement-example-test');
    // Server activation runs before the following deep-link delivery in the
    // queued payload order; the controller's active id is the direct server
    // side effect and the renderer receives the deep link only afterward.
    const deepLinkPush = railSent(host).findIndex(
      ([channel, payload]) =>
        channel === FORWARD_CHANNEL &&
        (payload as { value?: string }).value === 'phi://profile/new',
    );
    expect(deepLinkPush).toBeGreaterThan(-1);

    first.finishClose();
  });

  it('does not trigger auth in the new session when an old-session config request resolves 401 after recreation (auth generation capture)', async () => {
    // One resolver PER URL: the desktop also probes a server's API
    // capability (/api/version) when a profile is activated, and a single
    // shared resolver let that probe steal the config request's resolver.
    // The test resolves the request it cares about by URL.
    const resolvers = new Map<string, (value: Response) => void>();
    globalThis.fetch = vi.fn(
      (input: unknown) =>
        new Promise<Response>((resolve) => {
          resolvers.set(
            String((input as { url?: string })?.url ?? input),
            resolve,
          );
        }),
    );
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    // Begin an old-session config request, then truly close. Resolving its
    // 401 after recreation must not create an auth prompt in the new shell.
    const profile = host.controller?.add('https://old.example.test/');
    if (!profile) throw new Error('controller missing');
    host.controller?.setActive(profile.id);
    const config = fake.ipcHandlers.get('phi:server-config');
    if (!config) throw new Error('server-config handler missing');
    const oldConfig = config({ sender: first.webContents });

    first.deferClose = true;
    host.controller?.setCloseToTray(false);
    first.close();
    host.handleLaunch([
      { kind: 'server', value: 'https://replacement.example.test/' },
    ]);
    await flush();

    const second = fake.FakeBrowserWindow.instances[1];
    expect(second).toBeDefined();
    second.webContents.emit('did-finish-load');
    await flush();

    const oldConfigUrl = 'https://old.example.test/api/config';
    expect(resolvers.has(oldConfigUrl)).toBe(true);
    resolvers.get(oldConfigUrl)?.({ status: 401, ok: false } as Response);
    await oldConfig;
    expect(
      second.webContents.sent.some(
        ([channel]) => channel === 'phi:auth-required',
      ),
    ).toBe(false);

    first.finishClose();
  });

  it('dismisses the prompt after a typed unlock in single-tab mode (shared embedded view)', async () => {
    // The embedded page serves every server, so ONE view is the body for
    // all of them. The unlock path must find that view: when it did not,
    // a correct password left the prompt on screen and asked again.
    const previous = process.env.PHI_DESKTOP_LOW_MEMORY;
    process.env.PHI_DESKTOP_LOW_MEMORY = '1';
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const saltB64 = salt.toString('base64url');

    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      // Only the server answers: a request addressed to anything else (the
      // embedded app's own origin, for instance) fails, so a wrong origin
      // cannot pass by accident.
      if (!u.startsWith('https://minerva.example.test')) {
        return {
          status: 404,
          ok: false,
          text: async () => 'not found',
          json: async () => ({}),
        } as Response;
      }
      if (u.includes('/api/auth/status')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            enabled: true,
            authenticated: false,
            version: 'v1',
            algorithm: 'pbkdf2-sha256',
            iterations: 600_000,
            salt: saltB64,
            challenge: 'test-challenge',
          }),
        } as Response;
      }
      if (u.includes('/api/auth/login')) {
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'set-cookie':
              'phi_access_session=mock-session-cookie; Path=/; HttpOnly',
          }),
          json: async () => ({ ok: true }),
        } as unknown as Response;
      }
      if (u.includes('/api/config')) {
        const headers = (init?.headers as Record<string, string>) ?? {};
        const cookie = headers.Cookie || headers.cookie || '';
        if (cookie.includes('phi_access_session')) {
          return {
            status: 200,
            ok: true,
            text: async () =>
              JSON.stringify({
                hostname: 'minerva',
                workspaces: ['/Users/minerva/project'],
                active_cwd: '/Users/minerva/project',
              }),
            json: async () => ({
              hostname: 'minerva',
              workspaces: ['/Users/minerva/project'],
              active_cwd: '/Users/minerva/project',
            }),
          } as Response;
        }
        return {
          status: 401,
          ok: false,
          text: async () => 'access authentication required',
        } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({}),
      } as Response;
    });

    try {
      const host = new DesktopHost();
      await host.start(primary);
      const win = fake.FakeBrowserWindow.instances[0];
      win.webContents.emit('did-finish-load');
      await flush();

      const profile = host.controller?.add('https://minerva.example.test/');
      if (!profile) throw new Error('controller missing');
      host.profileViews!.addProfile(profile.id, profile.origin);
      host.controller?.setActive(profile.id);
      await flush();
      expect(host.profileViews!.isSingleTab()).toBe(true);
      // The embedded body view reports its load like the real one does.
      const bodyViews = fake.FakeWebContentsView.instances;
      const bodyView = bodyViews[bodyViews.length - 1];
      bodyView.webContents.executeJavaScript = async (script: string) => {
        if (script.includes('/api/auth/login')) return 200;
        // The embedded page handles the switch itself (no reload).
        if (script.includes('__phiEmbed')) return true;
        return null;
      };
      bodyView.webContents.emit('did-finish-load');
      await flush();

      // The config poll answers 401: the desktop asks for the password.
      const configHandler = fake.ipcHandlers.get('phi:server-config');
      if (!configHandler) throw new Error('server-config handler missing');
      await configHandler({ sender: win.webContents });
      await flush();

      const required = win.webContents.sent.filter(
        ([channel]) => channel === 'phi:auth-required',
      );
      expect(required.length).toBeGreaterThan(0);
      const requestId = (
        required[required.length - 1][1] as { requestId: string }
      ).requestId;
      expect(requestId).toBeTruthy();

      const unlockHandler = fake.ipcHandlers.get('phi:auth-unlock');
      if (!unlockHandler) throw new Error('auth-unlock handler missing');
      const result = (await unlockHandler(
        { sender: win.webContents },
        { requestId, password: 'a long enough password' },
      )) as unknown as { ok: boolean; code?: string };
      expect(result).toEqual({ ok: true, config: expect.anything() });

      // The prompt is dismissed: the body is no longer obscured.
      const obscuring = win.webContents.sent.filter(
        ([channel]) => channel === 'phi:body-obscuring',
      );
      expect(obscuring).toContainEqual(['phi:body-obscuring', false]);
      const resolved = win.webContents.sent.filter(
        ([channel]) => channel === 'phi:auth-resolved',
      );
      expect(resolved.length).toBeGreaterThan(0);
    } finally {
      if (previous === undefined) {
        delete process.env.PHI_DESKTOP_LOW_MEMORY;
      } else {
        process.env.PHI_DESKTOP_LOW_MEMORY = previous;
      }
      vi.unstubAllGlobals();
    }
  });

  it.each([
    'remote',
    'embedded',
    'embedded-rejected',
    'embedded-cancelled',
    'embedded-destroyed',
  ])('completes the v2 body handoff without a v1 proof: %s', async (mode) => {
    const embedded = mode !== 'remote';
    process.env.PHI_DESKTOP_LOW_MEMORY = embedded ? '1' : '0';
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      if (!u.startsWith('https://minerva.example.test')) {
        return { status: 404, ok: false, json: async () => ({}) } as Response;
      }
      if (u.includes('/api/auth/status')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            enabled: true,
            authenticated: false,
            protocols: ['v1', 'v2'],
            version: 'v1',
            algorithm: 'pbkdf2-sha256',
            iterations: 600_000,
            salt: salt.toString('base64url'),
            challenge: 'test-challenge',
          }),
        } as Response;
      }
      if (u.includes('/api/auth/v2/login')) {
        // A v2 success is the credential bundle plus the rotating refresh
        // cookie; a bare token is not a success this host may accept.
        const handle = Buffer.alloc(32, 0x5a).toString('base64url');
        const body = JSON.stringify({
          token: 'host-token',
          expires_at: 1_700_003_600,
          expires_in: 3_600,
          refresh_idle_expires_at: 1_702_592_000,
          refresh_absolute_expires_at: 1_707_776_000,
        });
        return {
          status: 200,
          ok: true,
          text: async () => body,
          json: async () => JSON.parse(body),
          headers: {
            getSetCookie: () => [
              `phi_access_refresh=${handle}; Path=/api/auth/v2/refresh; HttpOnly; SameSite=Strict`,
            ],
            get: (name: string) =>
              name.toLowerCase() === 'set-cookie'
                ? `phi_access_refresh=${handle}; Path=/api/auth/v2/refresh; HttpOnly; SameSite=Strict`
                : null,
          },
        } as unknown as Response;
      }
      if (u.includes('/api/config')) {
        const headers = (init?.headers as Record<string, string>) ?? {};
        const authorization = headers.Authorization || headers.authorization;
        if (authorization === 'Bearer host-token') {
          const body = JSON.stringify({
            hostname: 'minerva',
            workspaces: ['/Users/minerva/project'],
            active_cwd: '/Users/minerva/project',
          });
          return {
            status: 200,
            ok: true,
            text: async () => body,
            json: async () => JSON.parse(body),
          } as Response;
        }
        return {
          status: 401,
          ok: false,
          text: async () => 'access authentication required',
        } as Response;
      }
      return { status: 200, ok: true, json: async () => ({}) } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();

    const profile = host.controller?.add('https://minerva.example.test/');
    if (!profile) throw new Error('controller missing');
    host.profileViews!.addProfile(profile.id, profile.origin);
    host.controller?.setActive(profile.id);
    await flush();

    const bodyViews = fake.FakeWebContentsView.instances;
    const bodyView = bodyViews[bodyViews.length - 1];
    const scripts: string[] = [];
    bodyView.webContents.executeJavaScript = async (script: string) => {
      scripts.push(script);
      if (script.includes('completeHostSession')) {
        if (mode === 'embedded-destroyed')
          bodyView.webContents.destroyed = true;
        if (mode === 'embedded-cancelled') {
          const cancel = fake.ipcHandlers.get('phi:auth-unlock');
          if (!cancel) throw new Error('auth-unlock handler missing');
          await cancel(
            { sender: win.webContents },
            { requestId, password: null },
          );
        }
        return mode !== 'embedded-rejected';
      }
      if (script.includes('installToken')) return 200;
      return null;
    };
    bodyView.webContents.emit('did-finish-load');
    await flush();

    const configHandler = fake.ipcHandlers.get('phi:server-config');
    if (!configHandler) throw new Error('server-config handler missing');
    await configHandler({ sender: win.webContents });
    await flush();

    const required = win.webContents.sent.filter(
      ([channel]) => channel === 'phi:auth-required',
    );
    expect(required.length).toBeGreaterThan(0);
    const requestId = (
      required[required.length - 1][1] as { requestId: string }
    ).requestId;

    const unlockHandler = fake.ipcHandlers.get('phi:auth-unlock');
    if (!unlockHandler) throw new Error('auth-unlock handler missing');
    const result = (await unlockHandler(
      { sender: win.webContents },
      { requestId, password: 'a long enough password' },
    )) as unknown as { ok: boolean; code?: string };
    if (embedded) {
      expect(result).toMatchObject(
        mode === 'embedded'
          ? { ok: true }
          : {
              ok: false,
              code: mode === 'embedded-rejected' ? 'unavailable' : 'stale',
            },
      );
      expect(scripts).toContain(
        'window.phiAccessAuth?.completeHostSession?.()',
      );
      expect(
        scripts.some(
          (script) =>
            script.includes('host-token') ||
            script.includes('installToken') ||
            script.includes('/api/auth/login'),
        ),
      ).toBe(false);
      expect(bodyView.webContents.cookies.setCalls).toEqual([]);
      expect(
        win.webContents.sent.some(
          ([channel]) => channel === 'phi:auth-resolved',
        ),
      ).toBe(mode === 'embedded');
      return;
    }
    expect(result).toEqual({ ok: true, config: expect.anything() });

    // The v2 body receives the bearer; the legacy one-time proof is never
    // used, and the page is not reloaded (a reload would discard it).
    expect(
      scripts.some(
        (script) =>
          script.includes('installToken') && script.includes('"host-token"'),
      ),
    ).toBe(true);
    expect(scripts.some((script) => script.includes('/api/auth/login'))).toBe(
      false,
    );
    // The foreground install also gives that body the scoped asset cookie and
    // nothing else: the refresh handle stays host-side.
    expect(bodyView.webContents.cookies.setCalls.at(-1)).toMatchObject({
      name: 'phi_access_asset',
      value: 'host-token',
      path: '/api',
    });
  });

  it('rejects stale old-session main-frame senders for controller mutations and window-minimize (sender trust)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    first.deferClose = true;
    host.controller?.setCloseToTray(false);
    first.close();
    host.handleLaunch([
      { kind: 'server', value: 'https://replacement.example.test/' },
    ]);
    await flush();

    const second = fake.FakeBrowserWindow.instances[1];
    second.webContents.emit('did-finish-load');
    await flush();

    // A stale old main-frame sender cannot mutate the current controller;
    // the new session's local main-frame sender can.
    const add = fake.ipcEvents.get('phi:add-server');
    if (!add) throw new Error('add-server handler missing');
    const before = host.controller?.state().profiles.length;
    add({ sender: first.webContents }, 'https://forbidden.example.test/');
    expect(host.controller?.state().profiles.length).toBe(before);
    add({ sender: second.webContents }, 'https://allowed.example.test/');
    expect(host.controller?.state().profiles.length).toBe((before ?? 0) + 1);
    const minimize = fake.ipcHandlers.get('phi:window-minimize');
    if (!minimize) throw new Error('window minimize handler missing');
    minimize({ sender: first.webContents });
    expect(second.minimized).toBe(false);
    minimize({ sender: second.webContents });
    expect(second.minimized).toBe(true);

    first.finishClose();
  });

  it('resets the header-state snapshot during disposal so the replacement does not inherit a stale value (header-state reset)', async () => {
    const host = new DesktopHost();
    await host.start(primary);
    const first = fake.FakeBrowserWindow.instances[0];
    first.webContents.emit('did-finish-load');
    await flush();

    // A fresh main view must not inherit a stale CPU/activity header snapshot.
    (host as unknown as { lastHeaderState: unknown }).lastHeaderState = {
      cpu: 99,
      activity: true,
    };
    first.deferClose = true;
    host.controller?.setCloseToTray(false);
    first.close();
    host.handleLaunch([
      { kind: 'server', value: 'https://replacement.example.test/' },
    ]);
    await flush();

    expect(
      (host as unknown as { lastHeaderState: unknown }).lastHeaderState,
    ).toBeNull();

    first.finishClose();
  });

  it('resolves server config directly from authenticated body view on 401 fallback without prompting', async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('/api/config')) {
        return {
          status: 401,
          ok: false,
          text: async () => 'access authentication required',
        } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ enabled: true, version: 'v1' }),
      } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    host.handleLaunch([
      { kind: 'server', value: 'https://minerva.example.test/' },
    ]);
    await flush();

    // Body view is authenticated and returns its rendered config
    const bodyViews = fake.FakeWebContentsView.instances;
    expect(bodyViews.length).toBeGreaterThan(0);
    const bodyView = bodyViews[bodyViews.length - 1];
    bodyView.webContents.executeJavaScript = async (script: string) => {
      if (script.includes('workspace-select')) {
        return {
          hostname: 'minerva',
          workspaces: ['/Users/minerva/code/project'],
          active_cwd: '/Users/minerva/code/project',
          theme_color: 'amber',
        };
      }
      return null;
    };

    const fetchConfigHandler = fake.ipcHandlers.get('phi:server-config');
    expect(fetchConfigHandler).toBeDefined();
    const config = await fetchConfigHandler?.({ sender: win.webContents });

    expect(config).toEqual({
      hostname: 'minerva',
      workspaces: ['/Users/minerva/code/project'],
      active_cwd: '/Users/minerva/code/project',
      theme_color: 'amber',
    });

    // phi:auth-required must NOT have been sent because the body view resolved the config
    expect(
      win.webContents.sent.some(([channel]) => channel === 'phi:auth-required'),
    ).toBe(false);

    win.finishClose();
  });

  it('strips trailing .local when syncing server hostname from /api/config', async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('/api/config')) {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              hostname: 'CALLISTO.LOCAL',
              workspaces: ['/Users/callisto/code/phi'],
              active_cwd: '/Users/callisto/code/phi',
              theme_color: 'indigo',
            }),
        } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ enabled: false }),
      } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    host.handleLaunch([{ kind: 'server', value: 'http://callisto:7070/' }]);
    await flush();

    const fetchConfigHandler = fake.ipcHandlers.get('phi:server-config');
    expect(fetchConfigHandler).toBeDefined();
    await fetchConfigHandler?.({ sender: win.webContents });

    const profile = host.controller
      ?.state()
      .profiles.find((p) => p.origin === 'http://callisto:7070/');
    expect(profile).toBeDefined();
    expect(profile?.name).toBe('CALLISTO');
    expect(profile?.hostname).toBe('CALLISTO');
    expect(host.observedIdentity.get(profile!.id)?.hostname).toBe('CALLISTO');

    win.finishClose();
  });

  it('silently authenticates and syncs TBAR by recovering credentials from body view localStorage on 401', async () => {
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const verifier = Buffer.alloc(32, 0x42);
    const saltB64 = salt.toString('base64url');
    const verifierB64 = verifier.toString('base64url');

    let hasSessionCookie = false;
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      if (u.includes('/api/auth/status')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            enabled: true,
            authenticated: false,
            version: 'v1',
            algorithm: 'pbkdf2-sha256',
            iterations: 600_000,
            salt: saltB64,
            challenge: 'test-challenge',
          }),
        } as Response;
      }
      if (u.includes('/api/auth/login')) {
        hasSessionCookie = true;
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'set-cookie':
              'phi_access_session=mock-session-cookie; Path=/; HttpOnly',
          }),
          json: async () => ({ ok: true }),
        } as unknown as Response;
      }
      if (u.includes('/api/config')) {
        const headers = (init?.headers as Record<string, string>) ?? {};
        const cookie = headers.Cookie || headers.cookie || '';
        if (hasSessionCookie || cookie.includes('phi_access_session')) {
          return {
            status: 200,
            ok: true,
            text: async () =>
              JSON.stringify({
                hostname: 'minerva',
                workspaces: ['/Users/minerva/project'],
                active_cwd: '/Users/minerva/project',
                theme_color: 'cyan',
              }),
            json: async () => ({
              hostname: 'minerva',
              workspaces: ['/Users/minerva/project'],
              active_cwd: '/Users/minerva/project',
              theme_color: 'cyan',
            }),
          } as Response;
        }
        return {
          status: 401,
          ok: false,
          text: async () => 'access authentication required',
        } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ enabled: true, version: 'v1' }),
      } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    host.handleLaunch([
      { kind: 'server', value: 'https://minerva.example.test/' },
    ]);
    await flush();

    const bodyViews = fake.FakeWebContentsView.instances;
    expect(bodyViews.length).toBeGreaterThan(0);
    const bodyView = bodyViews[bodyViews.length - 1];

    // Mock localStorage credential in the body view
    bodyView.webContents.executeJavaScript = async (script: string) => {
      if (script.includes('phi_access_credential_v1')) {
        return JSON.stringify({
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          salt: saltB64,
          verifier: verifierB64,
        });
      }
      return null;
    };

    const fetchConfigHandler = fake.ipcHandlers.get('phi:server-config');
    expect(fetchConfigHandler).toBeDefined();
    const config = await fetchConfigHandler?.({ sender: win.webContents });

    expect(config).toEqual({
      hostname: 'minerva',
      workspaces: ['/Users/minerva/project'],
      active_cwd: '/Users/minerva/project',
      theme_color: 'cyan',
    });

    // phi:auth-required must NOT have been sent because localStorage verifier auto-unlocked
    expect(
      win.webContents.sent.some(([channel]) => channel === 'phi:auth-required'),
    ).toBe(false);

    win.finishClose();
  });

  it('auto-recovers credential on body view did-finish-load to resolve pending unlock and push active server', async () => {
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const verifier = Buffer.alloc(32, 0x42);
    const saltB64 = salt.toString('base64url');
    const verifierB64 = verifier.toString('base64url');

    vi.stubGlobal('fetch', async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('/api/auth/status')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            enabled: true,
            authenticated: false,
            version: 'v1',
            algorithm: 'pbkdf2-sha256',
            iterations: 600_000,
            salt: saltB64,
            challenge: 'test-challenge',
          }),
        } as Response;
      }
      if (u.includes('/api/auth/login')) {
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'set-cookie':
              'phi_access_session=mock-session-cookie; Path=/; HttpOnly',
          }),
          json: async () => ({ ok: true }),
        } as unknown as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ enabled: true }),
      } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    host.handleLaunch([
      { kind: 'server', value: 'https://minerva.example.test/' },
    ]);
    await flush();

    const bodyViews = fake.FakeWebContentsView.instances;
    const bodyView = bodyViews[bodyViews.length - 1];

    bodyView.webContents.executeJavaScript = async (script: string) => {
      if (script.includes('phi_access_credential_v1')) {
        return JSON.stringify({
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          salt: saltB64,
          verifier: verifierB64,
        });
      }
      return null;
    };

    // Emit did-finish-load on the body view
    bodyView.webContents.emit('did-finish-load');
    await flush();

    // Verify phi:active-server was sent with the profile info
    const activeServerSent = win.webContents.sent.filter(
      ([channel]) => channel === 'phi:active-server',
    );
    expect(activeServerSent.length).toBeGreaterThan(0);

    win.finishClose();
  });

  it('successfully resolves TBAR auth for server with trailing slash when config is polled before and after body view load', async () => {
    // The single-tab (embedded) mode and the legacy one-page-per-server
    // mode are different code paths. The mode used to depend on the
    // machine's RAM, so the same test covered a different path on a
    // laptop than on a CI runner. Both modes run here.
    for (const mode of ['0', '1']) {
      await runTbarAuthScenario(mode);
    }
  });

  const runTbarAuthScenario = async (mode: string): Promise<void> => {
    fake.reset();
    process.env.PHI_DESKTOP_LOW_MEMORY = mode;
    // A fresh user-data directory per mode: the first run persists its
    // settings, and the second run must not inherit them.
    rmSync(temp, { recursive: true, force: true });
    temp = mkdtempSync(path.join(os.tmpdir(), 'phi-desktop-lifecycle-'));
    fake.setUserData(temp);
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const verifier = Buffer.alloc(32, 0x42);
    const saltB64 = salt.toString('base64url');
    const verifierB64 = verifier.toString('base64url');

    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      if (u.includes('/api/auth/status')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            enabled: true,
            authenticated: false,
            version: 'v1',
            algorithm: 'pbkdf2-sha256',
            iterations: 600_000,
            salt: saltB64,
            challenge: 'test-challenge',
          }),
        } as Response;
      }
      if (u.includes('/api/auth/login')) {
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'set-cookie':
              'phi_access_session=mock-session-cookie; Path=/; HttpOnly',
          }),
          json: async () => ({ ok: true }),
        } as unknown as Response;
      }
      if (u.includes('/api/config')) {
        const headers = (init?.headers as Record<string, string>) ?? {};
        const cookie = headers.Cookie || headers.cookie || '';
        if (cookie.includes('phi_access_session')) {
          return {
            status: 200,
            ok: true,
            text: async () =>
              JSON.stringify({
                hostname: 'minerva',
                workspaces: ['/Users/minerva/project'],
                active_cwd: '/Users/minerva/project',
                theme_color: 'cyan',
              }),
            json: async () => ({
              hostname: 'minerva',
              workspaces: ['/Users/minerva/project'],
              active_cwd: '/Users/minerva/project',
              theme_color: 'cyan',
            }),
          } as Response;
        }
        return {
          status: 401,
          ok: false,
          text: async () => 'access authentication required',
        } as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ enabled: true }),
      } as Response;
    });

    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    host.handleLaunch([
      { kind: 'server', value: 'https://minerva.example.test/' },
    ]);
    await flush();

    const fetchConfigHandler = fake.ipcHandlers.get('phi:server-config');
    expect(fetchConfigHandler).toBeDefined();

    // 1. Initial poll while bodyView is loading
    const config1 = await fetchConfigHandler?.({ sender: win.webContents });
    expect(config1).toBeNull(); // Expected: 401 prompt triggered pendingUnlock

    const bodyViews = fake.FakeWebContentsView.instances;
    const bodyView = bodyViews[bodyViews.length - 1];

    const credentialScripts: string[] = [];
    bodyView.webContents.executeJavaScript = async (script: string) => {
      if (script.includes('phi_access_credential_v1')) {
        credentialScripts.push(script);
        return JSON.stringify({
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          salt: saltB64,
          verifier: verifierB64,
        });
      }
      return null;
    };

    // 2. Body view finishes loading and triggers auto-recover
    bodyView.webContents.emit('did-finish-load');
    await flush();
    await flush();

    // The page and the desktop must agree on the credential key: the
    // embedded page serves every server from one localStorage, so the key
    // is namespaced per server there and plain in a browser tab.
    expect(
      credentialScripts.some((script) =>
        mode === '1'
          ? script.includes('phi_access_credential_v1:')
          : script.includes('phi_access_credential_v1') &&
            !script.includes('phi_access_credential_v1:'),
      ),
    ).toBe(true);

    // With the canonical origin and prompt resolution fix:
    // makeView's did-finish-load matches canonical origins, unlocks with verifier,
    // clears pendingUnlock, sends sendBodyObscuring(false), and sends phi:auth-resolved.
    const obscuringEvents = win.webContents.sent.filter(
      ([channel]) => channel === 'phi:body-obscuring',
    );
    expect(obscuringEvents).toEqual([
      ['phi:body-obscuring', true],
      ['phi:body-obscuring', false],
    ]);

    const resolvedEvents = win.webContents.sent.filter(
      ([channel]) => channel === 'phi:auth-resolved',
    );
    expect(resolvedEvents.length).toBeGreaterThan(0);

    // Furthermore, did-finish-load called accessAuth.tryUnlockWithVerifier with the canonical origin,
    // storing the session cookie under 'https://minerva.example.test' and persisting the verifier.
    // The subsequent TBAR poll (phi:server-config) looks up 'https://minerva.example.test',
    // finds the session cookie (or stored credential) and returns the real server config!
    bodyView.webContents.executeJavaScript = async () => null; // Simulate view unable to run recovery again
    const config2 = await fetchConfigHandler?.({ sender: win.webContents });
    expect(config2).not.toBeNull();
    expect((config2 as unknown as { hostname: string }).hostname).toBe(
      'minerva',
    );

    win.finishClose();
  };
});

describe('DesktopHost credential persistence (v1 + v2)', () => {
  const originA = 'https://a.example.test';
  const originB = 'https://b.example.test';
  const v1Entry = {
    version: 'v1' as const,
    algorithm: 'pbkdf2-sha256' as const,
    iterations: 600_000,
    salt: Buffer.alloc(16, 0x11),
    verifier: Buffer.alloc(32, 0x22),
  };
  /** A stored v2 entry: the whole rotating bundle, never a bare token. */
  const v2Entry = (
    jwt: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    version: 'v2',
    jwt,
    expiresAt: 1_900_000_000,
    expiresIn: 3600,
    refreshHandle: Buffer.alloc(32, 0x33).toString('base64url'),
    refreshIdleExpiresAt: 1_900_500_000,
    refreshAbsoluteExpiresAt: 1_900_900_000,
    ...overrides,
  });
  /** The body-renderer surface these tests observe: its recorded cookie jar
   *  and script calls, cast off the fake Electron WebContents. */
  type BodyContents = {
    url: string;
    destroyed: boolean;
    executeJavaScript: (script: string) => Promise<unknown>;
    cookies: {
      setCalls: Array<Record<string, unknown>>;
      removeCalls: Array<[string, string]>;
    };
  };
  const newBodyContents = (): BodyContents =>
    new fake.FakeBrowserWindow({}).webContents as unknown as BodyContents;

  type TestHost = {
    storedCredentials: Map<string, unknown>;
    saveStoredCredentials(): void;
    loadStoredCredentials(): void;
    bootstrapV2Token(
      origin: string,
      jwt: string,
      auth: AccessAuth,
      generation: number,
    ): Promise<void>;
    sessionGeneration: number;
    credentialsPath: string;
    credentialFs: CredentialStoreFs;
    watchBundles(auth: AccessAuth): AccessAuth;
    persistBundle(origin: string, bundle: V2Bundle | null): void;
    bodyTokens: Map<string, string>;
    viewByOrigin: Map<string, { webContents: BodyContents }>;
    installBodyToken(
      contents: unknown,
      origin: string,
      auth: AccessAuth,
      generation: number,
    ): void;
    tryReauthWithStoredCredential(
      origin: string,
      auth: AccessAuth,
      generation: number,
    ): Promise<boolean>;
  };
  const hostOf = (): TestHost => new DesktopHost() as unknown as TestHost;
  const encrypted = (origins: Record<string, unknown>): Buffer =>
    fake.safeStorage.encryptString(JSON.stringify({ origins }));

  let temp = '';

  beforeEach(() => {
    fake.reset();
    temp = mkdtempSync(path.join(os.tmpdir(), 'phi-desktop-creds-'));
    fake.setUserData(temp);
    fake.safeStorage.available = true;
  });

  afterEach(() => {
    rmSync(temp, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it('round-trips mixed v1/v2 entries without writing the v2 plaintext', () => {
    const host = hostOf();
    host.storedCredentials.set(originA, v1Entry);
    host.storedCredentials.set(originB, v2Entry('jwt-secret'));
    host.saveStoredCredentials();

    const onDisk = readFileSync(host.credentialsPath);
    expect(onDisk.toString()).not.toContain('jwt-secret');
    expect(onDisk.toString()).not.toContain(
      v1Entry.verifier.toString('base64url'),
    );

    const reloaded = hostOf();
    reloaded.loadStoredCredentials();
    expect(reloaded.storedCredentials.size).toBe(2);
    expect(reloaded.storedCredentials.get(originA)).toMatchObject({
      version: 'v1',
      iterations: 600_000,
    });
    expect(reloaded.storedCredentials.get(originB)).toEqual(
      v2Entry('jwt-secret'),
    );
  });

  it('loads a legacy v1-only file', () => {
    const host = hostOf();
    writeFileSync(
      host.credentialsPath,
      encrypted({
        [originA]: {
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          saltBase64: v1Entry.salt.toString('base64url'),
          verifierBase64: v1Entry.verifier.toString('base64url'),
        },
      }),
    );
    host.loadStoredCredentials();
    expect(host.storedCredentials.get(originA)).toMatchObject({
      version: 'v1',
      iterations: 600_000,
    });
  });

  it('drops malformed entries independently', () => {
    const host = hostOf();
    writeFileSync(
      host.credentialsPath,
      encrypted({
        [originA]: {
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          saltBase64: v1Entry.salt.toString('base64url'),
          verifierBase64: v1Entry.verifier.toString('base64url'),
        },
        'https://bad-v1.example.test': {
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          saltBase64: '',
          verifierBase64: 'AAAA',
        },
        [originB]: v2Entry('ok-token'),
        'https://bad-v2.example.test': { ...v2Entry('bad'), expiresAt: 'soon' },
        'not a url': v2Entry('ignored'),
      }),
    );
    host.loadStoredCredentials();
    expect(Array.from(host.storedCredentials.keys()).sort()).toEqual(
      [originA, originB].sort(),
    );
  });

  it('clears the store when the file cannot be decrypted', () => {
    const host = hostOf();
    writeFileSync(host.credentialsPath, Buffer.from('not encrypted'));
    host.storedCredentials.set(originA, v1Entry);
    host.loadStoredCredentials();
    expect(host.storedCredentials.size).toBe(0);
  });

  it('neither reads nor writes when encryption is unavailable', () => {
    fake.safeStorage.available = false;
    const host = hostOf();
    writeFileSync(
      host.credentialsPath,
      encrypted({ [originA]: v2Entry('tok') }),
    );
    host.loadStoredCredentials();
    expect(host.storedCredentials.size).toBe(0);

    const before = readFileSync(host.credentialsPath);
    host.storedCredentials.set(originA, v2Entry('new-tok') as never);
    host.saveStoredCredentials();
    expect(readFileSync(host.credentialsPath)).toEqual(before);
  });

  it('refuses v2 writes and v2 loads on the Linux basic_text backend', () => {
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'linux' },
      }) as NodeJS.Process,
    );
    fake.safeStorage.backend = 'basic_text';
    const host = hostOf();
    writeFileSync(
      host.credentialsPath,
      encrypted({
        [originA]: {
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          saltBase64: v1Entry.salt.toString('base64url'),
          verifierBase64: v1Entry.verifier.toString('base64url'),
        },
        [originB]: v2Entry('tok'),
      }),
    );
    host.loadStoredCredentials();
    expect(host.storedCredentials.has(originA)).toBe(true);
    expect(host.storedCredentials.has(originB)).toBe(false);

    const before = readFileSync(host.credentialsPath);
    host.storedCredentials.set(originB, v2Entry('new-tok') as never);
    host.saveStoredCredentials();
    expect(readFileSync(host.credentialsPath)).toEqual(before);

    // A v1-only store still writes through the legacy backend.
    host.storedCredentials.delete(originB);
    host.saveStoredCredentials();
    expect(readFileSync(host.credentialsPath)).not.toEqual(before);
  });

  it('leaves the old file intact when encryption throws', () => {
    const host = hostOf();
    host.storedCredentials.set(originA, v1Entry);
    host.saveStoredCredentials();
    const before = readFileSync(host.credentialsPath);
    fake.safeStorage.failEncrypt = true;
    host.storedCredentials.set(originB, v2Entry('tok') as never);
    host.saveStoredCredentials();
    expect(readFileSync(host.credentialsPath)).toEqual(before);
  });

  it('swallows a write failure without losing memory state', () => {
    const host = hostOf();
    mkdirSync(host.credentialsPath);
    host.storedCredentials.set(originB, v2Entry('tok') as never);
    expect(() => host.saveStoredCredentials()).not.toThrow();
    expect(host.storedCredentials.get(originB)).toEqual(v2Entry('tok'));
    expect(existsSync(host.credentialsPath)).toBe(true);
  });

  it('keeps a valid token and clears only the rejected one', async () => {
    const host = hostOf();
    const auth = new AccessAuth((async (url: URL) => {
      if (url.pathname === '/api/auth/v2/status') {
        return new Response(
          JSON.stringify({ enabled: true, authenticated: true }),
          {
            status: 200,
          },
        );
      }
      throw new Error('unexpected');
    }) as unknown as typeof fetch);
    host.storedCredentials.set(originA, v2Entry('good') as never);
    await host.bootstrapV2Token(originA, 'good', auth, host.sessionGeneration);
    expect(auth.getToken(originA)).toBe('good');
    expect(host.storedCredentials.has(originA)).toBe(true);

    const rejecting = new AccessAuth(
      (async () =>
        new Response('', { status: 401 })) as unknown as typeof fetch,
    );
    host.storedCredentials.set(originB, v2Entry('bad') as never);
    await host.bootstrapV2Token(
      originB,
      'bad',
      rejecting,
      host.sessionGeneration,
    );
    expect(rejecting.getToken(originB)).toBeNull();
    expect(rejecting.getSelectedProtocol(originB)).toBe('v2');
    expect(host.storedCredentials.has(originB)).toBe(false);
  });

  it('withholds a restored bearer from the body until the server validates it', async () => {
    const host = hostOf() as TestHost & { bodyTokens: Map<string, string> };
    const transient = new AccessAuth(
      (async () =>
        new Response('', { status: 503 })) as unknown as typeof fetch,
    );
    host.storedCredentials.set(originA, v2Entry('restored') as never);
    await host.bootstrapV2Token(
      originA,
      'restored',
      transient,
      host.sessionGeneration,
    );
    // Native retries keep the token; a renderer must not receive an
    // unconfirmed bearer.
    expect(transient.getToken(originA)).toBe('restored');
    expect(host.bodyTokens.has(originA)).toBe(false);

    const valid = new AccessAuth(
      (async () =>
        new Response(JSON.stringify({ enabled: true, authenticated: true }), {
          status: 200,
        })) as unknown as typeof fetch,
    );
    await host.bootstrapV2Token(
      originB,
      'checked',
      valid,
      host.sessionGeneration,
    );
    expect(host.bodyTokens.get(originB)).toBe('checked');
  });

  it('installs the host bearer into a popout only after the origin authorized it', () => {
    const host = hostOf() as TestHost & {
      bodyTokens: Map<string, string>;
      installPopoutToken(
        contents: unknown,
        origin: string,
        auth: AccessAuth,
        generation: number,
        isCurrent: () => boolean,
      ): void;
    };
    const auth = new AccessAuth();
    auth.installToken(originA, 'popout-token');
    const child = new fake.FakeBrowserWindow({}).webContents;
    child.url = `${originA}/md.html`;
    const scripts: string[] = [];
    child.executeJavaScript = async (script: string) => {
      scripts.push(script);
      return null;
    };
    host.installPopoutToken(
      child,
      originA,
      auth,
      host.sessionGeneration,
      () => true,
    );

    // A popout has no cookie to inherit, but an unconfirmed bearer must not
    // reach a renderer either.
    child.emit('did-finish-load');
    expect(scripts).toHaveLength(0);
    host.bodyTokens.set(originA, 'popout-token');
    child.emit('did-finish-load');
    expect(scripts.some((s) => s.includes('"popout-token"'))).toBe(true);
  });

  it('keeps a token on a transient failure and never overwrites a newer one', async () => {
    const host = hostOf();
    const transient = new AccessAuth(
      (async () =>
        new Response('', { status: 503 })) as unknown as typeof fetch,
    );
    host.storedCredentials.set(originA, v2Entry('kept') as never);
    await host.bootstrapV2Token(
      originA,
      'kept',
      transient,
      host.sessionGeneration,
    );
    expect(transient.getToken(originA)).toBe('kept');
    expect(host.storedCredentials.has(originA)).toBe(true);

    const newer = new AccessAuth();
    newer.installToken(originB, 'newer');
    host.storedCredentials.set(originB, v2Entry('older') as never);
    await host.bootstrapV2Token(
      originB,
      'older',
      newer,
      host.sessionGeneration,
    );
    expect(newer.getToken(originB)).toBe('newer');
    expect(host.storedCredentials.get(originB)).toEqual(v2Entry('older'));
  });

  it('keeps a native unlock ready when a stale token is accepted late', async () => {
    const host = hostOf() as TestHost & { bodyTokens: Map<string, string> };
    let release!: (res: Response) => void;
    const auth = new AccessAuth(
      (async () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        })) as unknown as typeof fetch,
    );
    host.storedCredentials.set(originA, v2Entry('restored') as never);
    const pending = host.bootstrapV2Token(
      originA,
      'restored',
      auth,
      host.sessionGeneration,
    );
    // The native unlock finishes while the restored token is still checking.
    auth.installToken(originA, 'fresh');
    host.bodyTokens.set(originA, 'fresh');
    release(
      new Response(JSON.stringify({ enabled: true, authenticated: true }), {
        status: 200,
      }),
    );
    await pending;
    expect(auth.getToken(originA)).toBe('fresh');
    expect(host.bodyTokens.get(originA)).toBe('fresh');
  });

  it('keeps a native unlock ready when a stale token is rejected late', async () => {
    const host = hostOf() as TestHost & { bodyTokens: Map<string, string> };
    let release!: (res: Response) => void;
    const auth = new AccessAuth(
      (async () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        })) as unknown as typeof fetch,
    );
    host.storedCredentials.set(originA, v2Entry('restored') as never);
    const pending = host.bootstrapV2Token(
      originA,
      'restored',
      auth,
      host.sessionGeneration,
    );
    auth.installToken(originA, 'fresh');
    host.bodyTokens.set(originA, 'fresh');
    release(new Response('', { status: 401 }));
    await pending;
    expect(auth.getToken(originA)).toBe('fresh');
    expect(host.bodyTokens.get(originA)).toBe('fresh');
  });
  it('round-trips the whole rotating bundle and writes no plaintext', () => {
    const host = hostOf();
    const bundle: V2Bundle = {
      token: 'jwt-roundtrip',
      expiresAt: 1_900_000_000,
      expiresIn: 3600,
      refreshHandle: Buffer.alloc(32, 0x44).toString('base64url'),
      refreshIdleExpiresAt: 1_900_500_000,
      refreshAbsoluteExpiresAt: 1_900_900_000,
    };
    host.persistBundle(originA, bundle);

    const raw = readFileSync(host.credentialsPath);
    expect(raw.toString()).not.toContain('jwt-roundtrip');
    expect(raw.toString()).not.toContain(bundle.refreshHandle);

    const reloaded = hostOf();
    reloaded.loadStoredCredentials();
    expect(reloaded.storedCredentials.get(originA)).toEqual({
      version: 'v2',
      jwt: 'jwt-roundtrip',
      expiresAt: 1_900_000_000,
      expiresIn: 3600,
      refreshHandle: bundle.refreshHandle,
      refreshIdleExpiresAt: 1_900_500_000,
      refreshAbsoluteExpiresAt: 1_900_900_000,
    });
  });

  it('drops a legacy jwt-only entry while keeping v1 entries', () => {
    const host = hostOf();
    writeFileSync(
      host.credentialsPath,
      encrypted({
        [originA]: {
          version: 'v1',
          algorithm: 'pbkdf2-sha256',
          iterations: 600_000,
          saltBase64: v1Entry.salt.toString('base64url'),
          verifierBase64: v1Entry.verifier.toString('base64url'),
        },
        [originB]: { version: 'v2', jwt: 'old-bare-token' },
      }),
    );
    host.loadStoredCredentials();
    expect(host.storedCredentials.has(originA)).toBe(true);
    // A bare token has no refresh handle, so it cannot be restored.
    expect(host.storedCredentials.has(originB)).toBe(false);
    const rewritten = JSON.parse(
      fake.safeStorage.decryptString(readFileSync(host.credentialsPath)),
    ) as { origins: Record<string, unknown> };
    expect(Object.keys(rewritten.origins)).toEqual([originA]);
  });

  it('renews an expired access token from a live refresh family', async () => {
    const host = hostOf();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const oldHandle = Buffer.alloc(32, 0x55).toString('base64url');
    const newHandle = Buffer.alloc(32, 0x66).toString('base64url');
    host.storedCredentials.set(
      originA,
      v2Entry('expired-access', {
        expiresAt: nowSeconds - 10,
        expiresIn: 0,
        refreshHandle: oldHandle,
      }) as never,
    );
    const calls: string[] = [];
    const auth = host.watchBundles(
      new AccessAuth((async (url: URL) => {
        calls.push(url.pathname);
        if (url.pathname === '/api/auth/v2/refresh') {
          return new Response(
            JSON.stringify({
              token: 'renewed-access',
              expires_at: nowSeconds + 3600,
              expires_in: 3600,
              refresh_idle_expires_at: nowSeconds + 2_592_000,
              refresh_absolute_expires_at: nowSeconds + 7_776_000,
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'set-cookie': `phi_access_refresh=${newHandle}; Path=/api/auth/v2/refresh; HttpOnly; SameSite=Strict`,
              },
            },
          );
        }
        return new Response(
          JSON.stringify({ enabled: true, authenticated: true }),
          { status: 200 },
        );
      }) as unknown as typeof fetch),
    );

    await host.bootstrapV2Token(
      originA,
      'expired-access',
      auth,
      host.sessionGeneration,
    );

    // A live family renews: no prompt, and the store now holds the rotation.
    expect(calls).toContain('/api/auth/v2/refresh');
    expect(auth.getToken(originA)).toBe('renewed-access');
    expect(host.storedCredentials.get(originA)).toMatchObject({
      version: 'v2',
      jwt: 'renewed-access',
      refreshHandle: newHandle,
    });
  });

  it('requires a fresh login when the stored handle is already dead', async () => {
    const host = hostOf();
    const nowSeconds = Math.floor(Date.now() / 1000);
    host.storedCredentials.set(
      originA,
      v2Entry('stale-access', {
        expiresAt: nowSeconds - 10,
        expiresIn: 0,
      }) as never,
    );
    const auth = host.watchBundles(
      new AccessAuth(
        (async () =>
          new Response('', { status: 401 })) as unknown as typeof fetch,
      ),
    );

    await host.bootstrapV2Token(
      originA,
      'stale-access',
      auth,
      host.sessionGeneration,
    );

    // Terminal: the family is gone, so the stored bundle goes away and the
    // next launch asks for the password. v2 stays selected: no v1 fallback.
    expect(auth.getToken(originA)).toBeNull();
    expect(auth.getSelectedProtocol(originA)).toBe('v2');
    expect(host.storedCredentials.has(originA)).toBe(false);
  });

  it('keeps the bundle through a non-401 refresh failure', async () => {
    const host = hostOf();
    const nowSeconds = Math.floor(Date.now() / 1000);
    host.storedCredentials.set(
      originA,
      v2Entry('stale-access', {
        expiresAt: nowSeconds - 10,
        expiresIn: 0,
      }) as never,
    );
    const auth = host.watchBundles(
      new AccessAuth(
        (async () =>
          new Response('', { status: 503 })) as unknown as typeof fetch,
      ),
    );

    await host.bootstrapV2Token(
      originA,
      'stale-access',
      auth,
      host.sessionGeneration,
    );

    expect(host.storedCredentials.get(originA)).toMatchObject({
      version: 'v2',
      jwt: 'stale-access',
    });
    expect(auth.getBundle(originA)).not.toBeNull();
  });

  it('keeps the newest bundle in memory when the store write fails', () => {
    const host = hostOf();
    host.persistBundle(originA, {
      token: 'first-token',
      expiresAt: 1_900_000_000,
      expiresIn: 3600,
      refreshHandle: Buffer.alloc(32, 0x77).toString('base64url'),
      refreshIdleExpiresAt: 1_900_500_000,
      refreshAbsoluteExpiresAt: 1_900_900_000,
    });
    const before = readFileSync(host.credentialsPath);

    host.credentialFs = {
      ...realCredentialStoreFs,
      rename: () => {
        throw new Error('rename refused');
      },
    };
    host.persistBundle(originA, {
      token: 'rotated-token',
      expiresAt: 1_900_003_600,
      expiresIn: 3600,
      refreshHandle: Buffer.alloc(32, 0x88).toString('base64url'),
      refreshIdleExpiresAt: 1_900_500_000,
      refreshAbsoluteExpiresAt: 1_900_900_000,
    });

    // The old handle is consumed server-side, so the disk copy is stale; the
    // in-memory bundle is the newest truth and must survive the failed save.
    expect(host.storedCredentials.get(originA)).toMatchObject({
      jwt: 'rotated-token',
    });
    expect(readFileSync(host.credentialsPath)).toEqual(before);
    expect(existsSync(`${host.credentialsPath}.tmp`)).toBe(false);
  });

  it('reports each credential-store failure and keeps the old file', () => {
    const host = hostOf();
    host.storedCredentials.set(originA, v1Entry);
    host.saveStoredCredentials();
    const before = readFileSync(host.credentialsPath);
    host.storedCredentials.set(originA, v2Entry('newer') as never);

    const failures: Array<[string, Partial<CredentialStoreFs>]> = [
      [
        'writeNew',
        {
          writeNew: () => {
            throw new Error('disk full');
          },
        },
      ],
      [
        'syncFile',
        {
          syncFile: () => {
            throw new Error('sync refused');
          },
        },
      ],
      [
        'rename',
        {
          rename: () => {
            throw new Error('rename refused');
          },
        },
      ],
    ];
    for (const [label, override] of failures) {
      host.credentialFs = { ...realCredentialStoreFs, ...override };
      expect(host.saveStoredCredentials(), label).toBe(false);
      expect(readFileSync(host.credentialsPath), label).toEqual(before);
      expect(existsSync(`${host.credentialsPath}.tmp`), label).toBe(false);
    }

    // A post-rename durability failure is an ambiguous commit: reported, but
    // the new file is already in place.
    host.credentialFs = {
      ...realCredentialStoreFs,
      syncDir: () => {
        throw new Error('directory sync refused');
      },
    };
    expect(host.saveStoredCredentials()).toBe(false);
    expect(readFileSync(host.credentialsPath)).not.toEqual(before);
  });

  it('propagates a real directory-sync failure instead of claiming a commit', () => {
    // The real adapter decides what is durable. A platform that cannot open a
    // directory handle has nothing to claim, but a real I/O failure must reach
    // the caller so an ambiguous commit is never reported as a durable one.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'phi-fsync-'));
    try {
      // A supported directory syncs and stays silent.
      expect(() => realCredentialStoreFs.syncDir(dir)).not.toThrow();
      // A directory that cannot be opened is a genuine failure, not a
      // platform limitation: it must throw so saveStoredCredentials() takes
      // its ambiguous-commit branch.
      expect(() =>
        realCredentialStoreFs.syncDir(path.join(dir, 'missing')),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a v2 write through the Linux basic_text backend after a rotation', () => {
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'linux' },
      }) as NodeJS.Process,
    );
    fake.safeStorage.backend = 'basic_text';
    const host = hostOf();
    host.persistBundle(originA, {
      token: 'never-written',
      expiresAt: 1_900_000_000,
      expiresIn: 3600,
      refreshHandle: Buffer.alloc(32, 0x99).toString('base64url'),
      refreshIdleExpiresAt: 1_900_500_000,
      refreshAbsoluteExpiresAt: 1_900_900_000,
    });
    expect(existsSync(host.credentialsPath)).toBe(false);
    // Memory keeps the credential; only the disk copy is refused.
    expect(host.storedCredentials.get(originA)).toMatchObject({
      jwt: 'never-written',
    });
  });

  describe('trusted body credential scope (M3c)', () => {
    // A fixed clock makes a receipt-relative deadline assertable at all.
    const FIXED_NOW = 1_900_000_000_000;
    beforeEach(() => {
      vi.useFakeTimers({ now: FIXED_NOW });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A host with one authorized v2 bundle whose body may be installed. */
    const authorizedHost = (
      origin: string,
      token: string,
      overrides: Record<string, unknown> = {},
    ): { host: TestHost; auth: AccessAuth; contents: BodyContents } => {
      const host = hostOf();
      const auth = host.watchBundles(new AccessAuth());
      const entry = v2Entry(token, overrides);
      auth.installBundle(origin, {
        token: entry.jwt as string,
        expiresAt: entry.expiresAt as number,
        expiresIn: entry.expiresIn as number,
        refreshHandle: entry.refreshHandle as string,
        refreshIdleExpiresAt: entry.refreshIdleExpiresAt as number,
        refreshAbsoluteExpiresAt: entry.refreshAbsoluteExpiresAt as number,
      });
      host.bodyTokens.set(origin, token);
      const contents = newBodyContents();
      contents.url = `${origin}/index.html`;
      return { host, auth, contents };
    };

    it('installs only the scoped asset cookie, never the refresh handle', () => {
      const { host, auth, contents } = authorizedHost(originA, 'body-token');
      const scripts: string[] = [];
      contents.executeJavaScript = async (script: string) => {
        scripts.push(script);
        return 200;
      };

      host.installBodyToken(contents, originA, auth, host.sessionGeneration);

      // Exactly one cookie, with the server's own attributes. Its deadline is
      // the receipt time plus the server's remaining duration: the absolute
      // timestamp never meets this machine's clock.
      expect(contents.cookies.setCalls).toEqual([
        {
          url: `${originA}/api`,
          name: 'phi_access_asset',
          value: 'body-token',
          path: '/api',
          httpOnly: true,
          sameSite: 'strict',
          secure: true,
          expirationDate: Math.floor(FIXED_NOW / 1000) + 3600,
        },
      ]);
      expect(contents.cookies.removeCalls).toEqual([]);
      // The memory install carries the same token; the rotating handle is
      // host-side only, in the cookie and in every renderer script.
      expect(scripts).toHaveLength(1);
      expect(scripts[0]).toContain('"body-token"');
      const handle = v2Entry('unused').refreshHandle as string;
      expect(scripts[0]).not.toContain(handle);
      expect(JSON.stringify(contents.cookies.setCalls)).not.toContain(handle);
    });

    it('drops the asset cookie when the credential is cleared', () => {
      const { host, auth, contents } = authorizedHost(originA, 'body-token');
      host.viewByOrigin.set(originA, { webContents: contents });
      contents.executeJavaScript = async () => 200;
      host.installBodyToken(contents, originA, auth, host.sessionGeneration);
      expect(contents.cookies.setCalls).toHaveLength(1);

      // A terminal rejection clears the bundle: the asset handle must not
      // outlive the session it belongs to.
      auth.rejectToken(originA, 'body-token');
      expect(contents.cookies.removeCalls).toEqual([
        [`${originA}/api`, 'phi_access_asset'],
      ]);
    });

    it('renews the asset cookie deadline with the rotated token', () => {
      const { host, auth, contents } = authorizedHost(originA, 'body-token');
      contents.executeJavaScript = async () => 200;
      host.installBodyToken(contents, originA, auth, host.sessionGeneration);

      // A host refresh rotates the bundle; the next install mirrors the new
      // token and its later deadline instead of leaving the old one behind.
      // `expiresAt` here is a server clock that disagrees with this machine,
      // and it must make no difference.
      vi.setSystemTime(FIXED_NOW + 60_000);
      auth.installBundle(originA, {
        token: 'rotated-token',
        expiresAt: 1_000_000,
        expiresIn: 3600,
        refreshHandle: Buffer.alloc(32, 0x44).toString('base64url'),
        refreshIdleExpiresAt: 1_900_500_000,
        refreshAbsoluteExpiresAt: 1_900_900_000,
      });
      host.bodyTokens.set(originA, 'rotated-token');
      host.installBodyToken(contents, originA, auth, host.sessionGeneration);

      expect(contents.cookies.setCalls.at(-1)).toMatchObject({
        value: 'rotated-token',
        expirationDate: Math.floor((FIXED_NOW + 60_000) / 1000) + 3600,
      });
      vi.useRealTimers();
    });

    it('writes no body credential for a redirected, destroyed, or unauthorized frame', () => {
      const { host, auth, contents } = authorizedHost(originA, 'body-token');
      const scripts: string[] = [];
      contents.executeJavaScript = async (script: string) => {
        scripts.push(script);
        return 200;
      };

      // Redirected main frame: the origin check refuses before the mutation.
      contents.url = `${originB}/index.html`;
      host.installBodyToken(contents, originA, auth, host.sessionGeneration);
      expect(contents.cookies.setCalls).toEqual([]);
      expect(scripts).toEqual([]);

      // Destroyed view: nothing is written either.
      contents.url = `${originA}/index.html`;
      contents.destroyed = true;
      host.installBodyToken(contents, originA, auth, host.sessionGeneration);
      expect(contents.cookies.setCalls).toEqual([]);

      // An unconfirmed token never authorized a native request, so no frame
      // receives it.
      const fresh = newBodyContents();
      fresh.url = `${originA}/index.html`;
      host.bodyTokens.delete(originA);
      host.installBodyToken(fresh, originA, auth, host.sessionGeneration);
      expect(fresh.cookies.setCalls).toEqual([]);
    });

    it('never falls back to the v1 verifier after a selected-v2 rejection', async () => {
      const host = hostOf();
      const auth = host.watchBundles(new AccessAuth());
      auth.installBundle(originA, {
        token: 'body-token',
        expiresAt: 1_900_000_000,
        expiresIn: 3600,
        refreshHandle: Buffer.alloc(32, 0x55).toString('base64url'),
        refreshIdleExpiresAt: 1_900_500_000,
        refreshAbsoluteExpiresAt: 1_900_900_000,
      });
      // A terminal rejection drops the token but keeps v2 selected, so the
      // legacy cookie and saved verifier stay off the table.
      auth.rejectToken(originA, 'body-token');
      expect(auth.getToken(originA)).toBeNull();
      expect(auth.getSelectedProtocol(originA)).toBe('v2');
      host.storedCredentials.set(originA, v1Entry);
      await expect(
        host.tryReauthWithStoredCredential(
          originA,
          auth,
          host.sessionGeneration,
        ),
      ).resolves.toBe(false);
    });
  });
});

/**
 * The one navigation rule for a retained view. The embedded shell reports
 * origin "null", so these cases pin the scheme/host identity a browser-only
 * origin comparison cannot express, and the deny path that also covers
 * `will-redirect` targets.
 */
describe('isAllowedNavigationTarget', () => {
  const embedded = EMBEDDED_ORIGIN;
  const ownOrigin = 'https://phi.example';
  const sameServerOnly = (target: URL): boolean => target.origin === ownOrigin;

  const allows = (
    target: string,
    allowedOrigin: string,
    same = sameServerOnly,
  ) => isAllowedNavigationTarget(new URL(target), allowedOrigin, same);

  it('allows only the embedded app routes inside the embedded shell', () => {
    for (const route of [
      '/',
      '/index.html',
      '/md.html',
      '/config.html',
      '/input.html',
    ]) {
      expect(allows(`phi-app://app${route}`, embedded)).toBe(true);
    }
  });

  it('denies every other embedded-shell target', () => {
    // A different host on the same scheme, a foreign scheme that also reports
    // origin "null" (file://), and a non-app route all fail.
    expect(allows('phi-app://other/index.html', embedded)).toBe(false);
    expect(allows('file:///index.html', embedded)).toBe(false);
    expect(allows('phi-app://app/tokens.json', embedded)).toBe(false);
    expect(allows('https://evil.example/', embedded)).toBe(false);
    expect(allows('javascript:alert(1)', embedded)).toBe(false);
  });

  it('allows the bound profile origin in a remote view and nothing else', () => {
    expect(allows(`${ownOrigin}/`, ownOrigin)).toBe(true);
    expect(allows(`${ownOrigin}/md.html`, ownOrigin)).toBe(true);
    expect(allows('https://evil.example/', ownOrigin)).toBe(false);
    expect(allows('https://evil.example/md.html', ownOrigin)).toBe(false);
    expect(allows('phi-app://app/', ownOrigin)).toBe(false);
  });
});

describe('resolveV2BodyAuthTarget', () => {
  const origin = 'https://phi.example';

  it('accepts the embedded shell without injecting a credential into it', () => {
    // Single-tab mode: one phi-app://app view serves every profile. The host
    // proxy attaches the bearer per request, so a host-authorized sign-in is
    // already complete and no token install is needed.
    expect(
      resolveV2BodyAuthTarget(`${EMBEDDED_ORIGIN}/index.html?x=1`, origin),
    ).toBe('embedded');
    expect(resolveV2BodyAuthTarget(EMBEDDED_ORIGIN, origin)).toBe('embedded');
  });

  it('refuses a body that is not exactly the authenticated origin', () => {
    // Everything here reports origin "null" or a foreign origin; none of it may
    // receive the bearer.
    expect(resolveV2BodyAuthTarget('file:///index.html', origin)).toBe(
      'refuse',
    );
    expect(resolveV2BodyAuthTarget('phi-app://evil/index.html', origin)).toBe(
      'refuse',
    );
    expect(resolveV2BodyAuthTarget('https://evil.example/', origin)).toBe(
      'refuse',
    );
    expect(resolveV2BodyAuthTarget('', origin)).toBe('refuse');
    // A loopback spelling of the same server is a different origin.
    expect(resolveV2BodyAuthTarget('http://127.0.0.1:8080/', origin)).toBe(
      'refuse',
    );
  });

  it('installs into a body whose origin is exactly the credential origin', () => {
    // The credential origin is canonical by contract (`toCanonicalAuthOrigin`),
    // so the view's own origin must match it exactly.
    expect(resolveV2BodyAuthTarget(`${origin}/index.html`, origin)).toBe(
      'exact',
    );
    expect(resolveV2BodyAuthTarget(`${origin}/md.html?x=1`, origin)).toBe(
      'exact',
    );
  });
});

describe('attachNavGuard', () => {
  /** Records what a fake WebContents registered and what it loaded. */
  const guardTarget = () => {
    const listeners = new Map<string, (event: any, url: string) => void>();
    const loaded: string[] = [];
    const contents = {
      on: (event: string, listener: (event: any, url: string) => void) => {
        listeners.set(event, listener);
      },
      loadURL: async (url: string) => {
        loaded.push(url);
      },
    };
    const fire = (event: string, url: string) => {
      const listener = listeners.get(event);
      if (!listener) throw new Error(`no listener for ${event}`);
      let prevented = false;
      listener({ preventDefault: () => (prevented = true) }, url);
      return prevented;
    };
    return { contents, fire, loaded, listeners };
  };

  const embeddedAllow = (target: URL): boolean =>
    isAllowedNavigationTarget(target, EMBEDDED_ORIGIN, () => false);

  it('denies a file:// or foreign phi-app redirect in the embedded shell', () => {
    const { contents, fire, loaded } = guardTarget();
    const handedOff: string[] = [];
    attachNavGuard(contents, embeddedAllow, (url) => handedOff.push(url));

    for (const event of ['will-navigate', 'will-redirect']) {
      // Both report origin "null", exactly like the shell does. Scheme and
      // host are the only usable identity.
      expect(fire(event, 'file:///index.html'), event).toBe(true);
      expect(fire(event, 'phi-app://evil/index.html'), event).toBe(true);
      // A permitted in-app target is never intercepted.
      expect(fire(event, 'phi-app://app/index.html'), event).toBe(false);
    }
    // A denied target is never loaded in-app. It is offered to the OS opener,
    // which itself only opens web and mail URLs, so a denied scheme stays
    // nowhere; the permitted in-app navigation is not offered at all.
    expect(loaded).toEqual([]);
    expect(handedOff).toEqual([
      'file:///index.html',
      'phi-app://evil/index.html',
      'file:///index.html',
      'phi-app://evil/index.html',
    ]);
  });

  it('validates a main-process loadURL even though it emits no event', async () => {
    const { contents, loaded, listeners } = guardTarget();
    attachNavGuard(
      contents,
      (target) =>
        isAllowedNavigationTarget(
          target,
          'https://phi.example',
          (candidate) => candidate.origin === 'https://phi.example',
        ),
      () => {},
    );
    // loadURL emits neither will-navigate nor will-redirect.
    expect(listeners.size).toBe(2);
    await contents.loadURL('file:///index.html');
    await contents.loadURL('https://evil.example/');
    expect(loaded).toEqual([]);
    await contents.loadURL('https://phi.example/index.html');
    expect(loaded).toEqual(['https://phi.example/index.html']);
  });
});

// FUNDAMENTAL CONTRACT — DO NOT CHANGE.
//
// The taskbar bar, the header CPU tier and the rail intensity describe
// exactly one server: the one the retained page shows. In low-memory
// (single-tab) mode the origin-to-view map moves at the click while the
// page keeps rendering the old server until it has painted the new one —
// a reading taken in that window belongs to the OLD server, and handing
// it to the new server's taskbar/rail/header is a defect, never a
// trade-off. Attribution follows the page: the page reports the profile
// it has painted, and a reading whose reported profile does not match
// the polled profile is dropped. A page that reports no profile (a
// legacy surface, or a boot still loading) attributes through the
// origin-to-view map, which is exact for dedicated views.
describe('DesktopHost TBAR attribution', () => {
  let temp = '';
  let originalFetch: typeof fetch;

  beforeEach(() => {
    fake.reset();
    primary.installListener.mockClear();
    temp = mkdtempSync(path.join(os.tmpdir(), 'phi-desktop-tbar-'));
    fake.setUserData(temp);
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    rmSync(temp, { recursive: true, force: true });
    delete process.env.PHI_DESKTOP_LOW_MEMORY;
  });

  interface PollAnswer {
    cpu: number | null;
    activity: boolean;
    workspace: string | null;
    /** The profile id the page reports as painted; null = no identity. */
    profile: string | null;
  }

  /** Builds a single-tab host with profiles A and B, the retained view
   *  showing A, and a controllable page: the switch to B is held open so
   *  tests observe the window between the click and the paint. The fetch
   *  mock is installed before start so the transport binds it (the
   *  compatibility probe must succeed for the in-page switch path). */
  async function switchWindow() {
    process.env.PHI_DESKTOP_LOW_MEMORY = '1';
    globalThis.fetch = (async (url: string | URL) => {
      const href = url.toString();
      if (href.endsWith('/api/version')) {
        return new Response(
          JSON.stringify({ api: '1', terminal_protocol: '3' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (href.endsWith('/healthz')) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected fetch ${href}`);
    }) as unknown as typeof fetch;
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();
    const ctrl = host.controller!;
    const a = ctrl.add('http://alpha.example.test:7070/');
    const b = ctrl.add('http://beta.example.test:7071/');
    host.profileViews!.addProfile(a.id, a.origin);
    host.profileViews!.addProfile(b.id, b.origin);
    ctrl.setActive(a.id);
    await flush();
    const view = host.viewByOrigin.get(a.origin)!;
    expect(view).toBeTruthy();

    // The page under the test's control: the in-page switchTo is held so
    // the paint never happens until the test releases it, and each poll
    // read is answered from `answers` — whatever the (still old) page
    // would truthfully report.
    let answers: PollAnswer[] = [];
    let releaseSwitch: () => void = () => {};
    const held = new Promise<boolean>((resolve) => {
      releaseSwitch = () => resolve(true);
    });
    const execute = vi
      .spyOn(view.webContents, 'executeJavaScript')
      .mockImplementation((code?: string) => {
        const script = String(code);
        if (script.includes('__phiEmbed.switchTo')) return held;
        if (script.includes('cpu:')) {
          const answer = answers.shift();
          return Promise.resolve(
            answer ?? {
              cpu: null,
              activity: false,
              workspace: null,
              profile: null,
            },
          );
        }
        // The attribution gate probe reports the same profile the page's
        // polls report; the identity DOM read follows only when the gate
        // opens.
        if (script.includes('__phiEmbed.current'))
          return Promise.resolve(answers[0]?.profile ?? null);
        return Promise.resolve({ hostname: 'ALPHA', accent: '#123456' });
      });
    const progress = vi.spyOn(win, 'setProgressBar');
    return {
      host,
      ctrl,
      win,
      view,
      execute,
      progress,
      a,
      b,
      setAnswers(next: PollAnswer[]): void {
        answers = next;
      },
      clickB(): void {
        ctrl.setActive(b.id);
      },
      releaseSwitch,
    };
  }

  it('never hands the old page reading to the clicked profile during the switch window', async () => {
    const t = await switchWindow();
    // The page has painted A and says so.
    t.setAnswers([
      { cpu: 81, activity: false, workspace: null, profile: t.a.id },
    ]);
    t.host.pollCpu();
    await flush();
    expect(t.host.observedCpu.get(t.a.id)).toBe(81);

    // The user clicks B. The map moves at the click; the page keeps
    // showing A until it paints — and keeps reporting A.
    t.clickB();
    await flush();
    expect(t.host.viewByOrigin.get(t.b.origin)).toBeTruthy();
    expect(
      t.execute.mock.calls.some((c) =>
        String(c[0]).includes('__phiEmbed.switchTo'),
      ),
    ).toBe(true);

    // A poll tick inside the window reads the OLD page (81%, A's
    // reading). It must not become B's reading: no map entry, no
    // taskbar bar for B.
    t.progress.mockClear();
    t.setAnswers([
      { cpu: 81, activity: false, workspace: null, profile: t.a.id },
    ]);
    t.host.pollCpu();
    await flush();
    expect(t.host.observedCpu.has(t.b.id)).toBe(false);
    expect(t.progress).not.toHaveBeenCalledWith(expect.any(Number));

    // The page paints B and reports it; the next tick attributes to B
    // and the taskbar bar describes B.
    t.releaseSwitch();
    await flush();
    t.setAnswers([
      { cpu: 62, activity: true, workspace: null, profile: t.b.id },
    ]);
    t.host.pollCpu();
    await flush();
    expect(t.host.observedCpu.get(t.b.id)).toBe(62);
    expect(t.progress).toHaveBeenCalledWith(0.62);
  });

  it('attributes through the origin map when the page reports no profile', async () => {
    const t = await switchWindow();
    // A legacy surface has no embed API and reports nothing. The map
    // is the only identity signal, and in single-entry mode it points
    // at the clicked profile — the reading describes that server.
    t.clickB();
    await flush();
    t.setAnswers([
      { cpu: 30, activity: false, workspace: null, profile: null },
    ]);
    t.host.pollCpu();
    await flush();
    expect(t.host.observedCpu.get(t.b.id)).toBe(30);
  });

  it('the taskbar bar shows every reading it is given — the gate at 50% hides real load', async () => {
    const t = await switchWindow();
    // The page has painted B; a 30% reading is real load and the bar
    // must describe it. The old ">50% or nothing" rule left the bar
    // absent for most servers, which reads as a broken bar.
    t.clickB();
    await flush();
    t.releaseSwitch();
    await flush();
    t.setAnswers([
      { cpu: 30, activity: false, workspace: null, profile: t.b.id },
    ]);
    t.host.pollCpu();
    await flush();
    expect(t.host.observedCpu.get(t.b.id)).toBe(30);
    expect(t.progress).toHaveBeenCalledWith(0.3);
  });

  it('restoring the window re-polls immediately instead of waiting out the tick', async () => {
    const t = await switchWindow();
    t.clickB();
    await flush();
    t.releaseSwitch();
    await flush();
    // Minimized: no header to drive, the reading is kept.
    t.win.minimized = true;
    t.setAnswers([
      { cpu: 40, activity: false, workspace: null, profile: t.b.id },
    ]);
    t.host.pollCpu();
    await flush();
    expect(
      t.execute.mock.calls.filter((c) => String(c[0]).includes('cpu:')).length,
    ).toBe(0);

    // Restore: the bar must refresh on the restore event, not on the
    // next 10s tick.
    t.win.minimized = false;
    t.win.emit('restore');
    await flush();
    expect(
      t.execute.mock.calls.filter((c) => String(c[0]).includes('cpu:')).length,
    ).toBeGreaterThan(0);
    expect(t.host.observedCpu.get(t.b.id)).toBe(40);
  });

  it('rapid server switching in single-tab mode updates rail accent to the active server color without retaining old accent', async () => {
    process.env.PHI_DESKTOP_LOW_MEMORY = '1';
    globalThis.fetch = (async (url: string | URL) => {
      const href = url.toString();
      if (href.endsWith('/api/version')) {
        return new Response(
          JSON.stringify({ api: '1', terminal_protocol: '3' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();

    const ctrl = host.controller!;
    const pA = ctrl.add('http://alpha.example.test:7070/');
    const pB = ctrl.add('http://beta.example.test:7071/');
    const pC = ctrl.add('http://charlie.example.test:7072/');
    host.profileViews!.addProfile(pA.id, pA.origin);
    host.profileViews!.addProfile(pB.id, pB.origin);
    host.profileViews!.addProfile(pC.id, pC.origin);

    // Initial server A has been observed with green accent
    ctrl.updateServerStatus(pA.id, {
      hostname: 'ALPHA',
      accent: '#10b981',
      themeColor: 'green',
    });
    ctrl.setActive(pA.id);
    await flush();

    const view = host.viewByOrigin.get(pA.origin)!;
    expect(view).toBeTruthy();

    let pageActiveProfile = pA.id;
    let pageAccent = '#10b981';
    let pageTheme = 'green';
    let pageHostname = 'ALPHA';

    vi.spyOn(view.webContents, 'executeJavaScript').mockImplementation(
      (code?: string) => {
        const script = String(code);
        if (script.includes('__phiEmbed.switchTo')) {
          if (script.includes(pC.id)) {
            pageActiveProfile = pC.id;
            pageHostname = 'CHARLIE';
            pageAccent = '#2952ff';
            pageTheme = 'arc';
          } else if (script.includes(pB.id)) {
            pageActiveProfile = pB.id;
            pageHostname = 'BETA';
            pageAccent = '#f97316';
            pageTheme = 'orange';
          }
          return Promise.resolve(true);
        }
        if (script.includes('__phiEmbed.current')) {
          return Promise.resolve(pageActiveProfile);
        }
        if (script.includes('hostname-display')) {
          return Promise.resolve({
            hostname: pageHostname,
            accent: pageAccent,
            themeColor: pageTheme,
          });
        }
        return Promise.resolve(null);
      },
    );

    // Rapidly switch from A -> B -> C
    ctrl.setActive(pB.id);
    ctrl.setActive(pC.id);
    await flush();
    await flush();
    await flush();

    // After in-page switch to C settles, the rail must reflect C's active accent (#2952ff),
    // NOT retain A's old accent (#10b981) or empty
    const sent = railSent(host);
    const lastRailState = sent
      .filter((s) => s[0] === 'phi:rail-state')
      .pop()?.[1] as {
      activeId: string;
      profiles: Array<{ id: string; accent: string }>;
    };
    expect(lastRailState.activeId).toBe(pC.id);
    const activeProfile = lastRailState.profiles.find((p) => p.id === pC.id);
    expect(activeProfile?.accent).toBe('#2952ff');
  });

  it('server named zephyrus preserves its reported theme/arc color and is not overwritten by old or fallback accent in single-tab mode', async () => {
    process.env.PHI_DESKTOP_LOW_MEMORY = '1';
    globalThis.fetch = (async (url: string | URL) => {
      const href = url.toString();
      if (href.endsWith('/api/version')) {
        return new Response(
          JSON.stringify({ api: '1', terminal_protocol: '3' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const host = new DesktopHost();
    await host.start(primary);
    const win = fake.FakeBrowserWindow.instances[0];
    win.webContents.emit('did-finish-load');
    await flush();

    const ctrl = host.controller!;
    // Alpha is active with green accent (#10b981)
    const pA = ctrl.add('http://alpha.example.test:7070/');
    ctrl.updateServerStatus(pA.id, {
      hostname: 'ALPHA',
      accent: '#10b981',
      themeColor: 'green',
    });
    host.profileViews!.addProfile(pA.id, pA.origin);
    ctrl.setActive(pA.id);
    await flush();

    // Zephyrus is a newly added server that will report theme 'arc' (#2952ff)
    const pZephyrus = ctrl.add('http://zephyrus.example.test:7070/');
    host.profileViews!.addProfile(pZephyrus.id, pZephyrus.origin);

    const view = host.viewByOrigin.get(pA.origin)!;
    expect(view).toBeTruthy();

    let pageActiveProfile = pA.id;
    let pageAccent = '#10b981'; // Green from Alpha initially
    let pageTheme = 'green';
    let pageHostname = 'ALPHA';

    let releaseSwitch: () => void = () => {};
    const held = new Promise<boolean>((resolve) => {
      releaseSwitch = () => resolve(true);
    });

    vi.spyOn(view.webContents, 'executeJavaScript').mockImplementation(
      (code?: string) => {
        const script = String(code);
        if (script.includes('__phiEmbed.switchTo')) {
          return held;
        }
        if (script.includes('__phiEmbed.current')) {
          return Promise.resolve(pageActiveProfile);
        }
        if (script.includes('hostname-display')) {
          return Promise.resolve({
            hostname: pageHostname,
            accent: pageAccent,
            themeColor: pageTheme,
          });
        }
        return Promise.resolve(null);
      },
    );

    // Switch to zephyrus
    ctrl.setActive(pZephyrus.id);
    await flush();

    // While switch is still in flight (page still showing Alpha), identity probe must not attribute Alpha's green to Zephyrus
    const inFlightIdentity = await host.observeProfileIdentity(
      view,
      pZephyrus.origin,
    );
    expect(inFlightIdentity).toBeNull();
    expect(host.observedIdentity.get(pZephyrus.id)).toBeUndefined();

    // Now release in-page switch and paint zephyrus with theme arc (#2952ff)
    pageActiveProfile = pZephyrus.id;
    pageHostname = 'ZEPHYRUS';
    pageAccent = '#2952ff';
    pageTheme = 'arc';
    releaseSwitch();
    await flush();
    await flush();
    await flush();

    // Zephyrus on rail must have accent '#2952ff' (arc), NOT Alpha's green '#10b981'
    const sent = railSent(host);
    const lastRailState = sent
      .filter((s) => s[0] === 'phi:rail-state')
      .pop()?.[1] as {
      activeId: string;
      profiles: Array<{ id: string; accent: string; hostname: string }>;
    };
    expect(lastRailState.activeId).toBe(pZephyrus.id);
    const zephyrusOnRail = lastRailState.profiles.find(
      (p) => p.id === pZephyrus.id,
    );
    expect(zephyrusOnRail?.accent).toBe('#2952ff');
  });
});
