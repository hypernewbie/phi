/**
 * phi-desktop host loop.
 *
 * DesktopHost owns every desktop-only orchestration concern: the main
 * window and its title-row chrome, the tray bridge, the retained
 * per-profile views and the rail renderer, controlled page-state
 * observation (identity, CPU, file gestures, divider layout),
 * notifications, taskbar state, native file actions, rail-selection
 * shortcuts and the close-to-tray lifecycle. The focused primitives
 * (controller.ts, views.ts, tray.ts, hotkeys.ts, injected.ts,
 * shortcuts.ts) stay separate; this class is the bridge that wires them
 * together. main.ts is the thin boot/wiring layer that owns the
 * protocol-registration flags, the single-instance gate and the
 * deeplink IPC relay, then hands control to `host.start()`.
 *
 * Security defaults (non-negotiable):
 *   - nodeIntegration: false
 *   - contextIsolation: true
 *   - sandbox: true
 *   - webSecurity: true
 *   - local pages load via `loadFile`; remote profile origins are
 *     sandboxed WebContentsView children with no preload bridge.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  net,
  ipcMain,
  Menu,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  WebContentsView,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ProfileViewManager } from './views.js';
import {
  EMBEDDED_HOST,
  EMBEDDED_ORIGIN,
  EMBEDDED_PARTITION,
  EMBEDDED_SCHEME,
  EmbeddedTransport,
} from './embedded-transport.js';
import { AccessAuth } from './access-auth.js';
import { parseStoredV2Bundle, toCanonicalAuthOrigin } from './access-auth.js';
import type { V2Bundle } from './access-auth.js';
import type {
  ActiveServer,
  HeaderAction,
  HeaderState,
  RailMenuState,
  RailState,
} from './electron.js';
import {
  classifyArgv,
  FORWARD_CHANNEL,
  type ForwardPayload,
  type SingleInstanceHandle,
} from './single-instance.js';
import { parseDeepLink, dispatchDeepLink } from './deeplink.js';
import { parseMainArgs } from './argv.js';
import {
  CONTENT_ZOOM_DEFAULT_PERCENT,
  CONTENT_ZOOM_LEVELS,
  Controller,
  parseEndpoint,
  PET_BASE_VISUAL_WIDTH_DIP,
  PET_ZOOM_DEFAULT_PERCENT,
  PET_ZOOM_MAX_PERCENT,
  PET_ZOOM_MIN_PERCENT,
  PET_ZOOM_STEP_PERCENT,
  type HealthChecker,
  type ProfileMeta,
} from './controller.js';
import {
  registerHotkey,
  resolveAccelerator,
  type GlobalShortcutLike,
  type HotkeyRegistration,
} from './hotkeys.js';
import {
  setupTray,
  TRAY_COMMAND_CHANNEL,
  TRAY_ICON_PATH,
  type TrayCommand,
  type TrayDeps,
  type TrayHandle,
} from './tray.js';
import {
  INSTALL_FILE_ACTION_SCRIPT,
  READ_FILE_ACTION_SCRIPT,
  parseFileAction,
  toastErrorScript,
  READ_DIVIDERS_SCRIPT,
  applyDividersScript,
  parseDividers,
  PLAY_ALARM_CHIME_SCRIPT,
  headerActionClickScript,
  setWorkspaceScript,
  READ_WORKSPACE_SCRIPT,
  bodyAuthLoginScript,
  bodyAuthTokenScript,
  WAKE_PAGE_SCRIPT,
  ACTIVE_PROFILE_SCRIPT,
  lowPowerApplyScript,
  switchToScript,
} from './injected.js';
import type { FileAction, Dividers } from './injected.js';
import { installDockSafeArea } from './dockSafeArea.js';
import { installFullscreenToggle } from './fullscreen.js';
import { DesktopHooksManager, type DesktopHookState } from './hooks.js';
import { installReloadShortcut } from './reload.js';
import {
  applyContentZoom,
  installZoomShortcuts,
  nextContentZoomPercent,
  type ZoomAction,
} from './zoom.js';
import {
  ALWAYS_SAFE_RAIL_CHORDS,
  TERMINAL_FOCUS_SCRIPT,
  resolveRailChord,
} from './shortcuts.js';
import { iconResolver } from './appicon.js';
import { discoverPetRoot, type PetDeps, type PetHandle } from './petLoader.js';
import { installPet, PET_INSTALL_LIMITS } from './petInstaller.js';
import { verifyInstalledRoot } from './petPackageTrust.js';

/**
 * Reads `response.body` chunks into a Uint8Array. The body is cancelled
 * as soon as cumulative bytes exceed `maxBytes`, regardless of any
 * declared `content-length`, and the call aborts after a 30-second
 * timeout to keep the tray from getting stuck on a stalled fetch.
 */
async function fetchWithBounds(
  url: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(
        `pet fetch exceeded ${PET_INSTALL_LIMITS.fetchTimeoutMs}ms timeout`,
      ),
    );
  }, PET_INSTALL_LIMITS.fetchTimeoutMs);
  try {
    const response = await net.fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`pet download failed: HTTP ${response.status}`);
    }
    const declared = Number.parseInt(
      response.headers?.get?.('content-length') ?? '',
      10,
    );
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(
        `pet download declared content-length ${declared} exceeds limit ${maxBytes}`,
      );
    }
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('pet download response body is not streamable');
    }
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel(
          new Error(`pet download exceeded ${maxBytes} byte limit`),
        );
        throw new Error(`pet download exceeded ${maxBytes} byte limit`);
      }
      chunks.push(Buffer.from(value));
    }
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** The Phi application/window icon. Windows shell surfaces (taskbar,
 *  Alt-Tab, shortcut overlays) prefer a multi-size .ico so the
 *  compositor can pick the closest pre-rendered size at every DPI
 *  rather than downscaling a single PNG, which is what causes the
 *  aliased look in the taskbar. The .ico ships with 16/24/32/48/64/
 *  128/256 entries rendered through GDI+ at native resolution, with
 *  proper antialiasing at each size. The 256x256 PNG is retained
 *  as the fallback for surfaces that don't accept .ico. */
function resolveAppIconPath(): string {
  const base =
    process.platform === 'win32'
      ? path.join(here, '..', 'assets', 'icon.ico')
      : path.join(here, '..', 'assets', 'icon.png');
  const unpacked = base.replace('app.asar', 'app.asar.unpacked');
  return existsSync(unpacked) ? unpacked : base;
}
const APP_ICON_PATH = resolveAppIconPath();

/** Smoke mode is driven by the e2e harness (test/smoke.test.ts, `pnpm run smoke`). */
const SMOKE = process.env.PHI_DESKTOP_SMOKE === '1';

let testHotkeyShortcut: GlobalShortcutLike | null = null;
let hotkeyRegistrationStarted = false;

/** Installs a fake shortcut API for isolated real-Electron tests before startup. */
export function setTestHotkeyShortcut(shortcut: GlobalShortcutLike): void {
  if (hotkeyRegistrationStarted || testHotkeyShortcut) {
    throw new Error('test hotkey shortcut must be set once before startup');
  }
  testHotkeyShortcut = shortcut;
}

/** Linux deliberately has no supported click-through pet implementation. */
export function isPetAvailable(root: string | null): boolean {
  return process.platform !== 'linux' && root !== null;
}

/** Only released, supported builds with no installed pet may offer installation. */
export function isPetInstallable(
  appIsPackaged: boolean,
  root: string | null,
  smoke: boolean,
  installing: boolean,
  platform = process.platform,
): boolean {
  return (
    appIsPackaged &&
    platform !== 'linux' &&
    root === null &&
    !smoke &&
    !installing
  );
}

/** The rail gutter width (px) — the rail view's width. */
export const RAIL_WIDTH = 72;

/** Single-row header height (px): the main view page's vendored header row. */
export const HEADER_HEIGHT = 48;

/** '● ' title prefix from the remote app signals unread on the selected profile. */
const TITLE_MARKER = '● ';

// Sync Board desktop-alert markers, observed as transient remote page
// titles (see web-src/sync.ts). The trailing space is part of the
// marker: the remote page writes 'PHI_NOTIF <key>' / 'PHI_ALARM <key>'.
const SYNC_NOTIF_MARKER = 'PHI_NOTIF ';
const SYNC_ALARM_MARKER = 'PHI_ALARM ';

/** Random unguessable id bound to one in-flight access-auth prompt. */
const randomRequestId = (): string => randomBytes(16).toString('hex');

/** The single cookie a trusted remote body is allowed to hold: the scoped asset
 *  handle the server itself sets for `/api` asset requests. Its value is the
 *  current access token, so a renderer can stream images and PDFs natively
 *  without the host babysitting every asset fetch. The refresh handle never
 *  enters a renderer's jar. */
const BODY_ASSET_COOKIE = 'phi_access_asset';
const BODY_ASSET_PATH = '/api';

/** The slice of Electron's cookie API the body asset handle needs. */
interface BodyCookieJar {
  set(details: {
    url: string;
    name: string;
    value: string;
    path: string;
    httpOnly: boolean;
    sameSite: 'strict';
    secure: boolean;
    expirationDate?: number;
  }): Promise<void>;
  remove(url: string, name: string): Promise<void>;
}

/** The cookie jar of the renderer that would receive the handle, or null when
 *  the environment has no jar (tests, a teardown-in-progress view). */
function bodyCookieJar(contents: WebContents): BodyCookieJar | null {
  const jar = (contents as unknown as { session?: { cookies?: BodyCookieJar } })
    .session?.cookies;
  return jar && typeof jar.set === 'function' ? jar : null;
}

/** Startup argv has one explicit --server winner; all other URL payloads keep order. */
function classifyInitialLaunch(argv: string[]): ForwardPayload[] {
  let explicit: string | undefined;
  const skipped = new Set<number>();
  const equals = argv.findIndex((arg) => arg.startsWith('--server='));
  if (equals >= 0) {
    explicit = argv[equals].slice('--server='.length);
    argv.forEach((arg, index) => {
      if (arg.startsWith('--server=')) skipped.add(index);
      if (arg === '--server') {
        skipped.add(index);
        if (index + 1 < argv.length) skipped.add(index + 1);
      }
    });
  } else {
    const spaced = argv.indexOf('--server');
    if (spaced >= 0) explicit = argv[spaced + 1];
    argv.forEach((arg, index) => {
      if (arg === '--server') {
        skipped.add(index);
        if (index + 1 < argv.length) skipped.add(index + 1);
      }
    });
  }
  const payloads: ForwardPayload[] = [];
  if (explicit !== undefined)
    payloads.push({ kind: 'server', value: explicit });
  payloads.push(
    ...classifyArgv(argv.filter((_arg, index) => !skipped.has(index))),
  );
  return payloads;
}

/** Main-view auth-required push payload — main process -> renderer. */
interface AuthRequired {
  requestId: string;
  profileId: string;
  origin: string;
  label: string;
  generation: number;
}

/** Trims trailing mDNS `.local` / `.local.` from an observed server hostname,
 *  matching web `displayHostname` so config-sync and DOM observation agree and
 *  do not churn `profiles.json` on macOS servers. */
function normalizeObservedHostname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\.local\.?$/i, '') || trimmed;
}

export interface RemoteIdentity {
  hostname: string;
  accent: string;
  themeColor?: string;
}

/** Fixed page-observation expression for remote Phi pages (never interpolated). */
const REMOTE_IDENTITY_SCRIPT = `(() => {
  const host = document.getElementById('hostname-display');
  const hostname = host ? (host.textContent || '').trim() : '';
  const root = getComputedStyle(document.documentElement);
  return {
    hostname,
    accent: hostname ? root.getPropertyValue('--accent').trim() : '',
    themeColor: hostname ? (document.documentElement.dataset.themeColor || '') : '',
  };
})()`;

const READ_REMOTE_CONFIG_SCRIPT = `(async () => {
  const currentProfile = (window.__phiEmbed && typeof window.__phiEmbed.current === 'function')
    ? (window.__phiEmbed.current() || '')
    : '';
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data === 'object' && Array.isArray(data.workspaces)) {
        return { ...data, __phiProfile: currentProfile };
      }
    }
  } catch {}
  const wsSelect = document.getElementById('workspace-select');
  const hostnameEl = document.getElementById('hostname-display');
  const theme = document.documentElement.dataset.themeColor || '';
  if (!wsSelect || !wsSelect.options || wsSelect.options.length === 0) return null;
  const workspaces = Array.from(wsSelect.options).map((o) => o.value).filter(Boolean);
  if (workspaces.length === 0) return null;
  const hostname = hostnameEl ? (hostnameEl.textContent || '').trim() : '';
  return {
    hostname,
    workspaces,
    active_cwd: wsSelect.value || workspaces[0] || '',
    theme_color: theme,
    __phiProfile: currentProfile,
  };
})()`;

/** Fixed page-observation expression for the remote page's CPU percent (never interpolated). */
const REMOTE_CPU_SCRIPT = `(() => {
  const raw = document.querySelector('.brand .logo')?.dataset.cpuPct;
  if (raw === undefined) return null;
  const cpu = Number(raw);
  return Number.isFinite(cpu) ? cpu : null;
})()`;

/** Fixed page-observation expression for the remote page's terminal-activity state. The
 *  `#terminal-activity-indicator` element is updated by `web/header-state.js`
 *  `applyTerminalActivityIndicator(hasActivity, hostnameKnown)`; reading the
 *  `is-active` class is enough — the body webContents owns the activity
 *  events, the desktop just mirrors them to the main view. */
const REMOTE_ACTIVITY_SCRIPT = `(() => {
  const indicator = document.getElementById('terminal-activity-indicator');
  return indicator ? indicator.classList.contains('is-active') : false;
})()`;

const REMOTE_PROFILE_POLL_SCRIPT = `(() => ({
  cpu: ${REMOTE_CPU_SCRIPT},
  activity: ${REMOTE_ACTIVITY_SCRIPT},
  workspace: ${READ_WORKSPACE_SCRIPT},
  // The profile whose data this page paints. A reading belongs to the
  // polled profile only when the page itself reports that profile: in
  // single-entry mode the origin-to-view map points at the clicked
  // profile before the page has switched, and without this field the
  // old server's CPU would ride the click into the new server's
  // taskbar bar, header tier and rail entry.
  profile: ${ACTIVE_PROFILE_SCRIPT},
}))()`;

/** Fixed page-observation expression: a guarded click on
 * #hostname-display — the in-page handler toggles the dropdown and
 * renders the active tabs. */
const OPEN_SESSIONS_SCRIPT = `(() => {
  const display = document.getElementById('hostname-display');
  if (!display) return false;
  display.click();
  return true;
})()`;

/** Absolute file:// URL of the alarm bell asset (the local rail page plays it; the desktop package has no web/). */
const ALARM_CHIME_URL = pathToFileURL(
  path.join(here, '..', 'assets', 'bell.wav'),
).href;

/** The full alarm burst window: a re-fire inside it is dropped so bursts never stack on the shared audio element. */
const ALARM_CHIME_BURST_MS = 3_000;

/** The poll cadence for a recorded desktop file-tree gesture. */
const FILE_ACTION_POLL_MS = 250;

/**
 * The real HTTP health checker: probes each profile origin's /healthz
 * endpoint with a 3s timeout — 'up' only on an HTTP ok response, 'down'
 * otherwise (any non-ok status, abort, or fetch/network failure). The
 * controller's default placeholder checker reports 'unknown' for every
 * origin.
 */
const realHealthChecker: HealthChecker = {
  check: async (origin) => {
    try {
      const res = await fetch(new URL('/healthz', origin), {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok ? 'up' : 'down';
    } catch {
      return 'down';
    }
  },
};

/** One persisted access credential. The outer file keeps `{origins}` so an
 *  older build still reads v1 entries; v2 entries are ignored by it.
 *
 *  A v2 entry carries the whole rotating bundle, not just the access token: a
 *  bare JWT has no refresh handle, so a restart could only replay it until it
 *  expired and would have to prompt for a password the user already gave. */
type StoredV2Credential = {
  version: 'v2';
  jwt: string;
  expiresAt: number;
  expiresIn: number;
  refreshHandle: string;
  refreshIdleExpiresAt: number;
  refreshAbsoluteExpiresAt: number;
};

type StoredCredential =
  | {
      version: 'v1';
      algorithm: 'pbkdf2-sha256';
      iterations: number;
      salt: Buffer;
      verifier: Buffer;
    }
  | StoredV2Credential;

/** The bundle a stored v2 entry describes. */
function storedBundle(entry: StoredV2Credential): V2Bundle {
  return {
    token: entry.jwt,
    expiresAt: entry.expiresAt,
    expiresIn: entry.expiresIn,
    refreshHandle: entry.refreshHandle,
    refreshIdleExpiresAt: entry.refreshIdleExpiresAt,
    refreshAbsoluteExpiresAt: entry.refreshAbsoluteExpiresAt,
  };
}

/** Filesystem operations the encrypted credential store uses. Split out so a
 *  test can prove the pre-rename, rename and durability failures without a
 *  broken disk; production passes the real ones. */
export interface CredentialStoreFs {
  writeNew(path: string, data: Buffer): void;
  syncFile(path: string): void;
  rename(from: string, to: string): void;
  syncDir(path: string): void;
  remove(path: string): void;
}

/** Directory-`fsync` failures that mean "this platform has no such claim to
 *  make", not "the write did not reach the disk". Anything else is a real I/O
 *  failure and must travel to the caller. */
const UNSUPPORTED_DIR_SYNC_CODES = new Set([
  'EISDIR',
  'EPERM',
  'EBADF',
  'EINVAL',
  'ENOSYS',
  'ENOTSUP',
]);

function isUnsupportedDirSync(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && UNSUPPORTED_DIR_SYNC_CODES.has(code);
}

/** Real credential-store filesystem. Directory fsync is POSIX-only: Windows
 *  refuses a directory handle, so no durability claim is made there. Every
 *  other failure propagates, so a caller never reports a durable commit that
 *  did not happen. */
export const realCredentialStoreFs: CredentialStoreFs = {
  writeNew: (file, data) => writeFileSync(file, data, { mode: 0o600 }),
  syncFile: (file) => {
    // Open with write access so fsync succeeds across platforms (Windows
    // FlushFileBuffers fails on handles opened with read-only access).
    const fd = openSync(file, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  rename: (from, to) => renameSync(from, to),
  syncDir: (dir) => {
    let fd: number;
    try {
      fd = openSync(dir, 'r');
    } catch (err) {
      if (isUnsupportedDirSync(err)) return;
      throw err;
    }
    try {
      fsyncSync(fd);
    } catch (err) {
      if (isUnsupportedDirSync(err)) return;
      throw err;
    } finally {
      closeSync(fd);
    }
  },
  remove: (file) => rmSync(file, { force: true }),
};

/** The in-app routes a retained view may navigate to. */
function isAppRoute(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/md.html' ||
    pathname === '/config.html' ||
    pathname === '/input.html'
  );
}

/**
 * The one navigation rule for a retained profile view: window opens,
 * will-navigate, will-redirect, and main-process loadURL all consult it. The
 * embedded shell reports origin "null" (a non-special scheme has no tuple
 * origin), so scheme and host are its only usable identity: an origin equality
 * test can never match phi-app://app and would wrongly match file://, which
 * reports "null" too. `isSameServer` is the caller's same-server comparison, so
 * the profile's own origin and its loopback fallback keep working.
 */
export function isAllowedNavigationTarget(
  target: URL,
  allowedOrigin: string,
  isSameServer: (target: URL) => boolean,
): boolean {
  // The embedded shell is identified by its scheme and host, never by origin:
  // a non-special scheme reports "null", which `file:` and every other
  // non-special URL also report. Returning here, without falling through to the
  // remote-origin predicate, is what keeps `file:///index.html` and
  // `phi-app://evil/index.html` out of the shell.
  if (allowedOrigin === EMBEDDED_ORIGIN) {
    return (
      target.protocol === `${EMBEDDED_SCHEME}:` &&
      target.host === EMBEDDED_HOST &&
      isAppRoute(target.pathname)
    );
  }
  // A remote profile view never navigates to a non-special URL either.
  if (target.origin === 'null') return false;
  return isSameServer(target) && isAppRoute(target.pathname);
}

/**
 * How the host authorizes one body view for a v2 credential. The embedded
 * single-tab shell is a different transport: its page holds no credential at
 * all (the main-process proxy attaches the host bearer per request), so a
 * host-authorized sign-in is already complete there and nothing is injected.
 * `new URL(EMBEDDED_ORIGIN).origin` is the string "null", which `file:` and
 * every other non-special URL also report, so the shell is identified by scheme
 * and host; a remote body must be exactly the canonical origin.
 */
export function resolveV2BodyAuthTarget(
  viewUrl: string,
  canonical: string,
): 'embedded' | 'exact' | 'refuse' {
  let url: URL;
  try {
    url = new URL(viewUrl);
  } catch {
    return 'refuse';
  }
  if (url.protocol === `${EMBEDDED_SCHEME}:` && url.host === EMBEDDED_HOST) {
    return 'embedded';
  }
  if (url.origin === 'null' || url.origin !== canonical) return 'refuse';
  return 'exact';
}

/** The slice of a WebContents the navigation guard touches. */
export interface NavGuardTarget {
  on(
    event: 'will-navigate' | 'will-redirect',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
  loadURL(url: string, options?: unknown): Promise<unknown>;
}

/**
 * Navigation guard (security): one predicate for will-navigate, will-redirect,
 * window opens, and main-process loadURL targets. A redirect is checked exactly
 * like a fresh navigation: a permitted URL that redirects to a foreign page must
 * not become a credential-bearing renderer (the proxy would inject host
 * credentials into it). A denied target is handed to the OS only when it is a
 * web or mail URL, and is never loaded in-app.
 */
export function attachNavGuard(
  contents: NavGuardTarget,
  isAllowedNavigation: (target: URL) => boolean,
  handOffExternal: (url: string) => void,
): void {
  const deny = (event: { preventDefault(): void }, url: string): void => {
    handOffExternal(url);
    event.preventDefault();
  };
  for (const event of ['will-navigate', 'will-redirect'] as const) {
    contents.on(event, (navigationEvent, url) => {
      try {
        if (isAllowedNavigation(new URL(url))) return;
      } catch {
        /* malformed URL: deny below */
      }
      deny(navigationEvent, url);
    });
  }
  // A main-process loadURL emits neither event, so its target is validated
  // explicitly instead of relying on that exemption.
  const loadURL = contents.loadURL.bind(contents);
  contents.loadURL = ((url: string, options?: unknown) => {
    let allowed = false;
    try {
      allowed = isAllowedNavigation(new URL(url));
    } catch {
      allowed = false;
    }
    if (!allowed) return Promise.resolve();
    return loadURL(url, options);
  }) as typeof contents.loadURL;
}

export class DesktopHost {
  // --- Host-loop state ---
  mainWindow: BrowserWindow | null = null;
  /** Current native-shell generation; async work from old shells is ignored. */
  private sessionGeneration = 0;
  /** Fenced at real-close initiation; never usable for launch delivery. */
  private closingWindow: BrowserWindow | null = null;
  private sessionChain: Promise<void> = Promise.resolve();
  /** These promises are native-shell scoped: old completions never join or clear a replacement's work. */
  private configOpInFlight = new Map<string, Promise<unknown>>();
  private bodyReauthInFlight = new Map<string, Promise<void>>();
  private buildWindowSession: ((win: BrowserWindow) => Promise<void>) | null =
    null;
  private readonly pendingLaunchPayloads: ForwardPayload[] = [];
  private launchForegroundPending = false;
  private mainPageReady = false;
  private readonly sessionChildren = new Set<BrowserWindow>();
  /** Same-server popup windows that follow global desktop-content zoom. */
  private readonly contentPopups = new Set<BrowserWindow>();
  /** Local current-session renderers permitted to mutate host state. */
  private readonly trustedSessionSenders = new Set<WebContents>();
  private abortCurrentAuth: (() => void) | null = null;
  private layoutCurrentSession: () => void = () => {};
  // The tray is a pure DI surface (src/tray.ts); the controller is a pure
  // TS surface (src/controller.ts). The host loop is the bridge: the tray
  // never imports the controller and the controller never imports
  // Electron.
  trayHandle: TrayHandle | null = null;
  controller: Controller | null = null;
  // Optional desktop/pet overlay package root (null when absent or smoke).
  petRoot: string | null = null;
  // The retained pet handle (null until the user first enables it).
  petHandle: PetHandle | null = null;
  private petRunningUnsubscribe: (() => void) | null = null;
  /** Invalidates an outstanding optional-package import on every toggle/quit. */
  petGeneration = 0;
  private petUnavailableLogged = false;
  private petInstalling = false;
  private petEnsurePromise: Promise<PetHandle | null> | null = null;
  private petStartRequested = false;
  // Interval handles (cleared in before-quit so no pending probe outlives
  // the retained views).
  healthInterval: ReturnType<typeof setInterval> | null = null;
  cpuInterval: ReturnType<typeof setInterval> | null = null;
  fileActionInterval: ReturnType<typeof setInterval> | null = null;
  // The retained per-profile view manager + the rail child view.
  profileViews: ProfileViewManager | null = null;
  embeddedTransport: EmbeddedTransport | null = null;
  railView: WebContentsView | null = null;
  hooks: DesktopHooksManager | null = null;
  private fullscreenOverride: boolean | null = null;
  private lastRecordedFullscreen = false;
  /** The desktop-sized rail context popup; the rail view itself is only 72px wide. */
  private railMenuWindow: BrowserWindow | null = null;
  private railMenuProfileId: string | null = null;
  private railMenuResize: ((height: number) => void) | null = null;
  // before-quit deferral guard: the first before-quit defers the quit
  // until destroyAll() (and the rail view teardown) completes, then
  // re-quits; the guard keeps the re-entrant before-quit from deferring
  // again.
  viewsTornDown = false;
  // Close-to-tray guard: set in before-quit (which fires before windows
  // close) so explicit quits are never intercepted into a hide-loop.
  quitting = false;
  hotkeyRegistrations: HotkeyRegistration[] = [];
  // Switch-time divider snapshot read from the outgoing active view and
  // applied to the incoming retained view once the switch lands (never
  // persisted — each view keeps its own localStorage).
  pendingDividers: Dividers | null = null;
  /** Retained views that have finished loading (the divider-sync loaded gate). */
  loadedViews = new WeakSet<WebContentsView>();
  /** Per-view '● ' marker state (the attention transition gate). */
  markerPresent = new WeakMap<WebContentsView, boolean>();
  /** In-memory per-profile keys already alerted (session-scoped sync-alert dedupe). */
  firedSyncKeys = new Map<string, Set<string>>();
  /** In-memory per-profile observed remote document title (never persisted). */
  observedTitle = new Map<string, string>();
  /** In-memory per-profile remote identity (never persisted). */
  observedIdentity = new Map<string, RemoteIdentity>();
  liveObservedIdentity = new Set<string>();
  /** Retained per-origin view lookup for the CPU poll (never persisted). */
  viewByOrigin = new Map<string, WebContentsView>();
  /** In-memory per-profile CPU percent from the remote page (never persisted). */
  observedCpu = new Map<string, number>();
  /** In-memory per-profile terminal-activity flag from the remote page
   *  (any tab producing output drives the brand-glow `▍` glyph and the
   *  `phi:header-state` push). Never persisted. */
  observedActivity = new Map<string, boolean>();
  /** At most one pending page read per remote renderer. */
  private readonly pendingRendererReads = new WeakSet<WebContents>();
  /** Path of the encrypted credential file. Holds the per-origin
   *  PBKDF2 verifiers (rotated server-side) so a subsequent launch can
   *  auto-reauthenticate without prompting for the password. The file
   *  is `safeStorage`-encrypted (DPAPI on Windows, Keychain on macOS,
   *  libsecret on Linux); the on-disk bytes are never usable without
   *  the host process. */
  readonly credentialsPath: string = path.join(
    app.getPath('userData'),
    'access-credentials.bin',
  );
  /** Credential-store filesystem seam; tests replace it to prove the failure
   *  and durability paths. */
  credentialFs: CredentialStoreFs = realCredentialStoreFs;
  /** Per-origin verifier persistence (in-memory mirror of the
   *  decrypted file). Cleared when the corresponding origin is removed
   *  or the stored credential fails a server-side rotation check. */
  private readonly storedCredentials = new Map<string, StoredCredential>();
  /** Tokens that already authorized a native request, so they may be
   *  installed into a renderer. A restored token waits for validation:
   *  a transient status failure keeps it for native retries but must not
   *  authorize body bootstrap. */
  private readonly bodyTokens = new Map<string, string>();
  /** Last CPU+activity+workspace push sent to the main view, for change-only
   *  emission. Null until the first push. */
  lastHeaderState: HeaderState | null = null;
  /** Last alarm-chime fire time (the burst rate-limit). */
  lastAlarmChimeAt = 0;

  /** The live main window, or null before/after it exists (the single-instance gate reads it lazily). */
  window(): BrowserWindow | null {
    return this.mainWindow;
  }

  private liveMainWindow(): BrowserWindow | null {
    const win = this.mainWindow;
    return win && win !== this.closingWindow && !win.isDestroyed() ? win : null;
  }

  private isCurrentWindowSession(
    win: BrowserWindow,
    generation: number,
  ): boolean {
    return (
      generation === this.sessionGeneration &&
      this.mainWindow === win &&
      this.closingWindow !== win &&
      !win.isDestroyed()
    );
  }

  /** Queues launch work until the current fresh shell and local preload exist. */
  handleLaunch(payloads: ForwardPayload[]): void {
    this.pendingLaunchPayloads.push(...payloads);
    this.launchForegroundPending = true;
    void this.ensureMainWindow().then(() => this.drainLaunchPayloads());
  }

  private async ensureMainWindow(): Promise<BrowserWindow> {
    const live = this.liveMainWindow();
    if (live) return live;
    const work = this.sessionChain.then(async () => {
      const existing = this.liveMainWindow();
      if (existing) return existing;
      const build = this.buildWindowSession;
      if (!build) throw new Error('desktop session builder is not ready');
      const win = this.createMainWindow();
      this.mainWindow = win;
      this.mainPageReady = false;
      this.sessionGeneration++;
      await build(win);
      return win;
    });
    this.sessionChain = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  /** Fence a true close before Electron has finished native teardown. */
  private beginWindowSessionTeardown(win: BrowserWindow): void {
    if (this.closingWindow === win) return;
    // Stale closed event for a window whose disposal already completed and
    // whose replacement now owns the host state. Touching mainPageReady,
    // railView, profileViews, ... here would corrupt the live session.
    // Reference equality on `win` (not just `mainWindow`) is the fence:
    // this window is destroyed and no longer the closing fence key.
    if (win.isDestroyed() && this.mainWindow !== win) return;
    this.closingWindow = win;
    if (this.mainWindow === win) {
      this.mainWindow = null;
      this.mainPageReady = false;
      this.sessionGeneration++;
      this.abortCurrentAuth?.();
    }
    void this.disposeWindowSession(win);
  }

  private async disposeWindowSession(win: BrowserWindow): Promise<void> {
    const work = this.sessionChain.then(async () => {
      if (this.closingWindow !== win) return;
      this.mainPageReady = false;
      // The close fence above invalidated all old asynchronous work before
      // this serialized native-child teardown begins.
      this.closeRailMenu();
      for (const child of this.sessionChildren) {
        try {
          if (!child.isDestroyed()) child.close();
        } catch {
          /* best effort during native teardown */
        }
      }
      this.sessionChildren.clear();
      this.contentPopups.clear();
      this.trustedSessionSenders.clear();
      const views = this.profileViews;
      const rail = this.railView;
      this.profileViews = null;
      this.railView = null;
      this.viewByOrigin.clear();
      this.loadedViews = new WeakSet<WebContentsView>();
      this.markerPresent = new WeakMap<WebContentsView, boolean>();
      this.pendingDividers = null;
      this.lastHeaderState = null;
      this.observedTitle.clear();
      this.observedIdentity.clear();
      this.liveObservedIdentity.clear();
      this.observedCpu.clear();
      this.observedActivity.clear();
      this.firedSyncKeys.clear();
      this.layoutCurrentSession = () => {};
      if (views) await views.destroyAll();
      if (rail) {
        try {
          if (!rail.webContents.isDestroyed()) rail.webContents.close();
          if (win.contentView) win.contentView.removeChildView(rail);
        } catch (err) {
          console.log(`phi-desktop: rail session teardown: ${String(err)}`);
        }
      }
      if (this.closingWindow === win) this.closingWindow = null;
    });
    this.sessionChain = work.then(
      () => undefined,
      () => undefined,
    );
    await work;
  }

  private drainLaunchPayloads(): void {
    const win = this.liveMainWindow();
    if (
      !win ||
      !this.profileViews ||
      !this.mainPageReady ||
      win.webContents.isDestroyed()
    )
      return;
    const payloads = this.pendingLaunchPayloads.splice(0);
    if (this.launchForegroundPending) {
      this.launchForegroundPending = false;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    for (const payload of payloads) {
      if (payload.kind === 'server') this.activateServerUrl(payload.value);
      else {
        // The rail owns the server selection, so the forward belongs to
        // the rail view. The main window page is the header and has no
        // listener for it.
        const target = this.railView?.webContents ?? win.webContents;
        if (!target.isDestroyed()) target.send(FORWARD_CHANNEL, payload);
      }
    }
  }

  /** Ensures then foregrounds the current shell; safe for tray/hotkey/activate. */
  foreground(): void {
    void this.ensureMainWindow().then((win) => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      // Tray, dock and hotkey foregrounds are focus returns the retained
      // body may never observe as a native focus event: wake its page so
      // dead terminals redial immediately instead of asking for a click.
      this.wakeActiveProfileView();
      this.drainLaunchPayloads();
    });
  }

  /** Dispatches an explicit wake and focus event to the active profile view. */
  wakeActiveProfileView(): void {
    const activeId = this.profileViews?.getActive() ?? null;
    if (activeId !== null) {
      const view = this.profileViews?.getView(activeId) ?? null;
      if (view?.webContents && !view.webContents.isDestroyed()) {
        view.webContents.focus();
        if (typeof view.webContents.executeJavaScript === 'function') {
          void view.webContents
            .executeJavaScript(WAKE_PAGE_SCRIPT)
            .catch(() => {});
        }
      }
    }
  }

  /**
   * Builds the system tray and starts its host loop. Never called in smoke
   * mode.
   */
  startTray(): TrayHandle {
    const deps: TrayDeps = {
      // Read lazily — the controller is built after the tray in start(),
      // so the menu snapshot is taken before the store is read.
      getProfiles: () => {
        const state = this.controller?.state();
        if (!state) return [];
        return state.profiles.map((p) => ({
          ...p,
          health: state.health.get(p.id) ?? 'unknown',
          unread: state.unread.get(p.id) ?? 0,
        }));
      },
      getActiveProfileId: () => this.controller?.state().activeId ?? '',
      getUnread: (id) => this.controller?.state().unread.get(id) ?? 0,
      getCloseToTray: () => this.controller?.state().closeToTray ?? true,
      getSyncAlerts: () => this.controller?.state().syncAlerts ?? true,
      getLowMemoryMode: () => this.controller?.state().lowMemoryMode ?? false,
      getLowPowerMode: () => this.controller?.state().lowPowerMode ?? false,
      getPetAvailable: () => isPetAvailable(this.petRoot),
      getPetInstallable: () =>
        isPetInstallable(
          app.isPackaged,
          this.petRoot,
          SMOKE,
          this.petInstalling,
        ),
      getPetInstalling: () => this.petInstalling,
      getPetEnabled: () => this.controller?.state().petEnabled ?? false,
      getPetZoomPercent: () =>
        this.controller?.state().petZoomPercent ?? PET_ZOOM_DEFAULT_PERCENT,
      getContentZoomPercent: () => this.getContentZoomPercent(),
      // The intent bridge (the host loop): show foregrounds the main
      // window; select-profile lands in the controller; quit is owned here
      // (log, notify the main window's renderer, then app.quit()).
      ipcSend: (channel, payload) => {
        if (channel !== TRAY_COMMAND_CHANNEL) return;
        const cmd = payload as TrayCommand;
        switch (cmd.kind) {
          case 'show':
            // foreground() performs mainWindow.restore() + mainWindow.focus();
            // a real close creates a fresh shell while a tray-hidden shell
            // is simply shown again.
            this.foreground();
            break;
          case 'select-profile': {
            // The Profiles submenu posts {kind:'select-profile', id};
            // unknown ids (a stale menu after a profile removal) are
            // logged and ignored.
            const ctrl = this.controller;
            if (!ctrl) break;
            try {
              ctrl.setActive(cmd.id);
            } catch (err) {
              console.log(
                `phi-desktop: tray select-profile ${cmd.id}: ${String(err)}`,
              );
            }
            break;
          }
          case 'toggle-close-to-tray': {
            // Flip the persisted preference; close-to-tray-changed
            // rebuilds the menu so the checkbox reflects the new state.
            const ctrl = this.controller;
            if (!ctrl) break;
            try {
              ctrl.setCloseToTray(!ctrl.getCloseToTray());
            } catch (err) {
              console.log(
                `phi-desktop: tray toggle-close-to-tray: ${String(err)}`,
              );
            }
            break;
          }
          case 'toggle-sync-alerts': {
            // Flip the persisted preference; sync-alerts-changed rebuilds
            // the menu so the checkbox reflects the new state.
            const ctrl = this.controller;
            if (!ctrl) break;
            try {
              ctrl.setSyncAlerts(!ctrl.getSyncAlerts());
            } catch (err) {
              console.log(
                `phi-desktop: tray toggle-sync-alerts: ${String(err)}`,
              );
            }
            break;
          }
          case 'toggle-low-memory': {
            const ctrl = this.controller;
            if (!ctrl) break;
            try {
              ctrl.setLowMemoryMode(!ctrl.getLowMemoryMode());
              // Apply immediately: hibernate or restore views
              this.applyLowMemoryMode(ctrl.getLowMemoryMode());
            } catch (err) {
              console.log(
                `phi-desktop: tray toggle-low-memory: ${String(err)}`,
              );
            }
            break;
          }
          case 'toggle-low-power': {
            const ctrl = this.controller;
            if (!ctrl) break;
            try {
              ctrl.setLowPowerMode(!ctrl.getLowPowerMode());
              // Apply immediately: one switch fans out to every server.
              // (The low-power-changed subscription below re-applies +
              // rebuilds the menu as well; both paths are idempotent.)
              this.applyLowPowerMode(ctrl.getLowPowerMode());
            } catch (err) {
              console.log(`phi-desktop: tray toggle-low-power: ${String(err)}`);
            }
            break;
          }
          case 'toggle-pet': {
            // Flip the persisted preference; pet-enabled-changed rebuilds
            // the menu and mirrors the window (start/stop).
            this.togglePet();
            break;
          }
          case 'install-pet':
            void this.handleInstallPet();
            break;
          case 'pet-zoom-in':
            this.setPetZoomFromTray(
              (this.controller?.getPetZoomPercent() ??
                PET_ZOOM_DEFAULT_PERCENT) + PET_ZOOM_STEP_PERCENT,
            );
            break;
          case 'pet-zoom-out':
            this.setPetZoomFromTray(
              (this.controller?.getPetZoomPercent() ??
                PET_ZOOM_DEFAULT_PERCENT) - PET_ZOOM_STEP_PERCENT,
            );
            break;
          case 'pet-reset-zoom':
            this.setPetZoomFromTray(PET_ZOOM_DEFAULT_PERCENT);
            break;
          case 'content-zoom-in':
            this.requestContentZoom('in');
            break;
          case 'content-zoom-out':
            this.requestContentZoom('out');
            break;
          case 'content-zoom-reset':
            this.requestContentZoom('reset');
            break;
          case 'pet-settings':
            void this.openPetSettings();
            break;
          case 'quit':
            // Log, notify the main window's renderer on the tray channel,
            // then quit.
            console.log('phi-desktop: tray quit');
            if (this.mainWindow && !this.mainWindow.webContents.isDestroyed()) {
              this.mainWindow.webContents.send(TRAY_COMMAND_CHANNEL, cmd);
            }
            app.quit();
            break;
        }
      },
      log: (msg) => console.log(msg),
      iconPath: TRAY_ICON_PATH,
    };
    const tray = setupTray(deps);
    this.trayHandle = tray;
    return tray;
  }

  private async handleInstallPet(): Promise<void> {
    if (
      !isPetInstallable(app.isPackaged, this.petRoot, SMOKE, this.petInstalling)
    )
      return;
    const ctrl = this.controller;
    if (!ctrl) return;
    this.petInstalling = true;
    this.trayHandle?.rebuildMenu();
    try {
      const { root } = await installPet({
        userDataPath: app.getPath('userData'),
        appVersion: app.getVersion(),
        repo: 'hypernewbie/phi',
        fetchBytes: (url, maxBytes) => fetchWithBounds(url, maxBytes),
        log: (msg) => console.log(msg),
      });
      this.petInstalling = false;
      this.petRoot = root;
      this.trayHandle?.rebuildMenu();
      if (ctrl.getPetEnabled()) void this.startPet();
      else ctrl.setPetEnabled(true);
    } catch (err) {
      this.petInstalling = false;
      this.trayHandle?.rebuildMenu();
      console.log(`phi-desktop: pet installation failed: ${String(err)}`);
      dialog.showErrorBox(
        'Pet installation failed',
        String(err instanceof Error ? err.message : err),
      );
    }
  }

  private refreshPetTrayForZoom(event: { kind: string }): void {
    if (event.kind === 'pet-zoom-changed') this.trayHandle?.rebuildMenu();
  }

  private setPetIdleDwellFromController(dwellSeconds: number): void {
    if (
      !Number.isInteger(dwellSeconds) ||
      dwellSeconds < 1 ||
      dwellSeconds > 3600
    )
      return;
    this.petHandle?.setIdleDwellSeconds?.(dwellSeconds);
  }

  private setPetZoomFromTray(nextPercent: number): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    try {
      if (!ctrl.setPetZoomPercent(nextPercent)) return;
      const savedPercent = ctrl.getPetZoomPercent();
      this.petHandle?.setZoomPercent(savedPercent);
    } catch (err) {
      console.log(`phi-desktop: tray pet zoom: ${String(err)}`);
    }
  }

  /** Reads the controller-owned global desktop-content zoom percentage. */
  private getContentZoomPercent(): number {
    return (
      this.controller?.getContentZoomPercent() ?? CONTENT_ZOOM_DEFAULT_PERCENT
    );
  }

  /**
   * Requests a global content-zoom action. The controller owns and persists
   * the percentage; its change event fans the value out to live content
   * views. Local shell, rail, picker, and popup chrome stay at 100%.
   */
  private requestContentZoom(action: ZoomAction): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    const current = ctrl.getContentZoomPercent();
    const next = nextContentZoomPercent(current, action);
    if (next === current) return;
    try {
      ctrl.setContentZoomPercent(next);
    } catch (err) {
      console.log(`phi-desktop: content zoom: ${String(err)}`);
    }
  }

  private setContentZoomPercent(percent: number): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    try {
      ctrl.setContentZoomPercent(percent);
    } catch (err) {
      console.log(`phi-desktop: set content zoom: ${String(err)}`);
    }
  }

  private applyContentZoomToViews(percent: number): void {
    this.profileViews?.setContentZoomPercent(percent);
    for (const popup of this.contentPopups) {
      if (!popup.isDestroyed()) {
        applyContentZoom(popup.webContents, percent);
      }
    }
  }

  /**
   * Starts the pet overlay from the discovered package root (no-op when
   * absent, already running, or mid-creation). The factory is imported
   * once per enable via a file:// URL so the optional package is never a
   * static dependency of the shell (avoids Node ESM double-instantiation).
   */
  /** Narrow, mockable seam around the optional named pet factory import. */
  async loadPetFactory(root: string): Promise<(deps: PetDeps) => PetHandle> {
    const mod = (await import(
      pathToFileURL(path.join(root, 'dist', 'pet-main.js')).href
    )) as {
      createPet: (deps: PetDeps) => PetHandle;
    };
    return mod.createPet;
  }

  private logPetUnavailable(): void {
    if (process.platform === 'linux' && !this.petUnavailableLogged) {
      this.petUnavailableLogged = true;
      console.log('phi-desktop: pet unavailable on linux');
    }
  }

  private ensurePetHandle(): Promise<PetHandle | null> {
    if (this.petHandle) return Promise.resolve(this.petHandle);
    if (this.petEnsurePromise) return this.petEnsurePromise;
    const root = this.petRoot;
    const ctrl = this.controller;
    if (!isPetAvailable(root) || root === null || !ctrl || this.quitting) {
      this.logPetUnavailable();
      return Promise.resolve(null);
    }
    // Re-verify the installed root against the embedded public key on
    // every load. A tampered or missing pet-manifest.json disables the
    // overlay before we ever call the dynamic factory.
    if (app.isPackaged) {
      try {
        verifyInstalledRoot(
          root,
          app.getVersion(),
          undefined,
          (p) => readFileSync(p),
          (p) => statSync(p),
        );
      } catch (err) {
        console.log(`phi-desktop: pet installed root rejected: ${String(err)}`);
        this.petRoot = null;
        this.trayHandle?.rebuildMenu();
        return Promise.resolve(null);
      }
    }
    const generation = ++this.petGeneration;
    this.petEnsurePromise = (async (): Promise<PetHandle | null> => {
      try {
        const createPet = await this.loadPetFactory(root);
        if (
          generation !== this.petGeneration ||
          !isPetAvailable(this.petRoot) ||
          this.quitting
        )
          return null;
        const handle = createPet({
          root,
          log: (msg) => console.log(`phi-desktop: pet: ${msg}`),
          zoom: {
            minPercent: PET_ZOOM_MIN_PERCENT,
            maxPercent: PET_ZOOM_MAX_PERCENT,
            defaultPercent: PET_ZOOM_DEFAULT_PERCENT,
            stepPercent: PET_ZOOM_STEP_PERCENT,
            baseVisualWidth: PET_BASE_VISUAL_WIDTH_DIP,
          },
          getZoomPercent: () => ctrl.getPetZoomPercent(),
          requestZoomPercent: (percent) => {
            try {
              const accepted = ctrl.setPetZoomPercent(percent);
              return { percent: ctrl.getPetZoomPercent(), accepted };
            } catch (err) {
              console.log(`phi-desktop: pet zoom request: ${String(err)}`);
              return { percent: ctrl.getPetZoomPercent(), accepted: false };
            }
          },
          getIdleDwellSeconds: () => ctrl.getPetIdleDwellSeconds(),
          requestIdleDwellSeconds: (dwellSeconds) => {
            try {
              const accepted = ctrl.setPetIdleDwellSeconds(dwellSeconds);
              return { dwellSeconds: ctrl.getPetIdleDwellSeconds(), accepted };
            } catch (err) {
              console.log(`phi-desktop: pet dwell request: ${String(err)}`);
              return {
                dwellSeconds: ctrl.getPetIdleDwellSeconds(),
                accepted: false,
                error: 'Unable to save pet idle interval.',
              };
            }
          },
          getParentWindow: () => this.mainWindow,
        });
        if (
          generation !== this.petGeneration ||
          !isPetAvailable(this.petRoot) ||
          this.quitting
        ) {
          handle.stop();
          return null;
        }
        this.petHandle = handle;
        this.petRunningUnsubscribe = handle.onRunningChanged((running) => {
          if (!running) this.petStartRequested = false;
          this.trayHandle?.rebuildMenu();
        });
        return handle;
      } catch (err) {
        if (generation === this.petGeneration)
          console.log(`phi-desktop: pet load failed: ${String(err)}`);
        return null;
      } finally {
        this.petEnsurePromise = null;
      }
    })();
    return this.petEnsurePromise;
  }

  async startPet(): Promise<void> {
    const handle = await this.ensurePetHandle();
    if (
      !handle ||
      this.quitting ||
      !isPetAvailable(this.petRoot) ||
      !this.controller?.state().petEnabled
    )
      return;
    if (this.petStartRequested || handle.isRunning()) return;
    this.petStartRequested = true;
    handle.start();
  }

  private async openPetSettings(): Promise<void> {
    const handle = await this.ensurePetHandle();
    if (handle && !this.quitting) handle.openSettings?.();
  }

  /** Stops the pet window (toggle-off frees the decode surface but retains its IPC listeners). */
  stopPet(): void {
    this.petStartRequested = false;
    this.petHandle?.stop();
  }

  /** Toggles the persisted pet preference; pet-enabled-changed mirrors the
   *  window state (start/stop) and rebuilds the tray checkbox. */
  togglePet(): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    try {
      ctrl.setPetEnabled(!ctrl.getPetEnabled());
    } catch (err) {
      console.log(`phi-desktop: tray toggle-pet: ${String(err)}`);
    }
  }

  /**
   * One-time sync of the controller's current profile/unread state into
   * the tray; ongoing updates arrive through the controller subscription.
   * Unread is pushed first so the active profile's tooltip suffix is
   * correct when setActiveProfile then renders it.
   */
  syncTrayFromController(): void {
    const tray = this.trayHandle;
    const ctrl = this.controller;
    if (!tray || !ctrl) return;
    const st = ctrl.state();
    for (const p of st.profiles) tray.setUnread(p.id, st.unread.get(p.id) ?? 0);
    const active = st.profiles.find((p) => p.id === st.activeId) ?? null;
    if (active) tray.setActiveProfile(active);
  }

  applyLowMemoryMode(enabled: boolean): void {
    // Massively aggro: keep only active WebContentsView alive, destroy all others immediately.
    // PTY/WS + tabs.json stay alive server-side; next click recreates view via shared session.
    const mgr = this.profileViews as unknown as
      | ProfileViewManager
      | {
          hibernateInactive?: (keepId: string) => void;
          restoreAll?: () => void;
          getActive?: () => string | null;
          viewsCreated?: () => number;
        }
      | undefined;
    if (
      !mgr ||
      typeof (mgr as { hibernateInactive?: unknown }).hibernateInactive !==
        'function'
    ) {
      console.log(
        `phi-desktop: applyLowMemoryMode(${enabled}) — no view manager yet`,
      );
      return;
    }
    if (enabled) {
      let keepId = this.controller?.state().activeId ?? '';
      if (!keepId) keepId = (mgr as ProfileViewManager).getActive?.() ?? '';
      if (!keepId) keepId = this.controller?.mostRecent()?.id ?? '';
      // Fallback: keep first retained view if still empty (e.g. controller activeId blank at boot)
      if (!keepId) {
        try {
          const any = (
            mgr as unknown as { views?: Map<string, unknown> }
          )?.views
            ?.keys?.()
            .next?.().value as string | undefined;
          if (any) keepId = any;
        } catch {}
      }
      const before = (mgr as ProfileViewManager).viewsCreated?.() ?? -1;
      console.log(
        `phi-desktop: low-memory ON — keep ${keepId || '(none)'} before=${before}`,
      );
      (mgr as { hibernateInactive: (id: string) => void }).hibernateInactive(
        keepId,
      );
      const after = (mgr as ProfileViewManager).viewsCreated?.() ?? -1;
      console.log(`phi-desktop: low-memory ON — after=${after}`);
    } else {
      (mgr as { restoreAll: () => void }).restoreAll();
      console.log('phi-desktop: low-memory OFF — hibernation disabled');
    }
    (mgr as ProfileViewManager).setSingleTab?.(enabled);
    this.trayHandle?.rebuildMenu();
  }

  private applyLowPowerToChrome(
    contents: WebContents | undefined,
    enabled: boolean,
  ): void {
    if (
      !contents ||
      contents.isDestroyed() ||
      typeof contents.executeJavaScript !== 'function'
    )
      return;
    void contents
      .executeJavaScript(lowPowerApplyScript(enabled))
      .catch((err) => {
        console.log(`phi-desktop: low-power chrome: ${String(err)}`);
      });
  }

  applyLowPowerMode(enabled: boolean): void {
    this.applyLowPowerToChrome(this.mainWindow?.webContents, enabled);
    this.applyLowPowerToChrome(this.railView?.webContents, enabled);
    // One switch for every server: persist is already done by the
    // controller; here fan the same browser preference out to each
    // retained view's own localStorage (per-origin isolation means a
    // write in one view can never reach another). Views still loading
    // converge on their pending did-finish-load, which reads the same
    // controller global.
    const mgr = this.profileViews as unknown as
      | ProfileViewManager
      | {
          applyLowPowerToViews?: (enabled: boolean) => void;
        }
      | undefined;
    if (
      !mgr ||
      typeof (mgr as { applyLowPowerToViews?: unknown })
        .applyLowPowerToViews !== 'function'
    ) {
      console.log(
        `phi-desktop: applyLowPowerMode(${enabled}) — no view manager yet`,
      );
      return;
    }
    (
      mgr as { applyLowPowerToViews: (enabled: boolean) => void }
    ).applyLowPowerToViews(enabled);
    console.log(
      `phi-desktop: low-power ${enabled ? 'ON' : 'OFF'} — fanned out to every server`,
    );
    this.trayHandle?.rebuildMenu();
    // Turning it off restarts the ambient reading now instead of on the next
    // 10s turn, mirroring the page's applyFastMode → syncCpuPolling.
    if (!enabled) this.pollCpu();
  }

  /**
   * Routes a server URL (from --server, a forwarded second-launch payload,
   * or the primary's own argv): ensures the URL exists as a profile —
   * added only when no profile matches its normalized origin — then
   * activates it. Guards the controller and the view manager (a second
   * launch can arrive before either is built); every failure is logged,
   * not thrown.
   */
  activateServerUrl(raw: string): void {
    const ctrl = this.controller;
    if (!ctrl) {
      console.log(
        `phi-desktop: activateServerUrl ${raw}: controller not ready`,
      );
      return;
    }
    if (!this.profileViews) {
      console.log(
        `phi-desktop: activateServerUrl ${raw}: profile views not ready`,
      );
      return;
    }
    try {
      const normalized = parseEndpoint(raw);
      let profile =
        ctrl.state().profiles.find((p) => p.origin === normalized.origin) ??
        null;
      if (!profile) {
        profile = ctrl.add(raw);
        this.profileViews.addProfile(profile.id, profile.origin);
      }
      ctrl.setActive(profile.id);
    } catch (err) {
      console.log(`phi-desktop: activateServerUrl ${raw}: ${String(err)}`);
    }
  }

  /** Close the shell-level rail popup, if one is open. */
  private closeRailMenu(): void {
    const menu = this.railMenuWindow;
    this.railMenuWindow = null;
    this.railMenuProfileId = null;
    this.railMenuResize = null;
    if (menu && !menu.isDestroyed()) menu.close();
  }

  /** Place the popup just beyond the rail and keep it inside the work area. */
  private positionRailMenu(
    menu: BrowserWindow,
    screenX: number,
    screenY: number,
    parent: BrowserWindow,
  ): void {
    const [width, height] = menu.getSize();
    const display = screen.getDisplayNearestPoint({ x: screenX, y: screenY });
    const isFullScreen = parent.isFullScreen();
    const area = isFullScreen ? display.bounds : display.workArea;
    const parentBounds = parent.getBounds();
    const railEdge = parentBounds.x + RAIL_WIDTH + 8;
    const left = Math.max(
      area.x + 8,
      Math.min(
        Math.max(screenX + 10, railEdge),
        area.x + area.width - width - 8,
      ),
    );
    const top = Math.max(
      area.y + 8,
      Math.min(screenY + 4, area.y + area.height - height - 8),
    );
    menu.setPosition(Math.round(left), Math.round(top));
  }

  /** Open the rich rail menu outside the rail WebContentsView's 72px clip. */
  private openRailMenu(
    profileId: string,
    screenX: number,
    screenY: number,
  ): void {
    const parent = this.liveMainWindow();
    const profile = this.controller
      ?.state()
      .profiles.find((candidate) => candidate.id === profileId);
    if (!parent || !profile) return;
    if (
      this.railMenuProfileId === profileId &&
      this.railMenuWindow &&
      !this.railMenuWindow.isDestroyed()
    ) {
      this.closeRailMenu();
      return;
    }
    this.closeRailMenu();

    const display = screen.getDisplayNearestPoint({ x: screenX, y: screenY });
    const area = parent.isFullScreen() ? display.bounds : display.workArea;
    const menu = new BrowserWindow({
      title: 'Phi server menu',
      parent,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      width: 320,
      height: Math.max(1, area.height - 16),
      useContentSize: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        preload: path.join(here, 'preload.js'),
        session: session.defaultSession,
      },
    });
    if (typeof menu.setVisibleOnAllWorkspaces === 'function') {
      menu.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    if (typeof menu.setAlwaysOnTop === 'function') {
      menu.setAlwaysOnTop(true, 'pop-up-menu');
    }
    this.railMenuWindow = menu;
    this.railMenuProfileId = profileId;
    this.sessionChildren.add(menu);
    // Capture the WebContents now: reading menu.webContents inside the
    // 'closed' handler throws "Object has been destroyed".
    const menuContents = menu.webContents;
    this.trustedSessionSenders.add(menuContents);
    installZoomShortcuts(menuContents, (action) =>
      this.requestContentZoom(action),
    );
    let shownAt = 0;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    const showMenu = (): void => {
      if (
        this.railMenuWindow !== menu ||
        menu.isDestroyed() ||
        parent.isDestroyed()
      )
        return;
      if (showTimer !== null) {
        clearTimeout(showTimer);
        showTimer = null;
      }
      this.positionRailMenu(menu, screenX, screenY, parent);
      if (shownAt !== 0) return;
      shownAt = Date.now();
      menu.show();
      menu.focus();
    };
    this.railMenuResize = (height: number): void => {
      if (
        this.railMenuWindow !== menu ||
        menu.isDestroyed() ||
        parent.isDestroyed()
      )
        return;
      const currentDisplay = screen.getDisplayNearestPoint({
        x: screenX,
        y: screenY,
      });
      const currentArea = parent.isFullScreen()
        ? currentDisplay.bounds
        : currentDisplay.workArea;
      const nextHeight = Math.max(
        1,
        Math.min(Math.ceil(height), currentArea.height - 16),
      );
      const [width, currentHeight] = menu.getContentSize();
      if (
        width !== 320 ||
        nextHeight > currentHeight ||
        currentHeight - nextHeight > 1
      ) {
        menu.setContentSize(320, nextHeight);
      }
      showMenu();
    };
    menu.on('blur', () => {
      if (shownAt === 0 || Date.now() - shownAt < 150) return;
      if (this.railMenuWindow === menu) this.closeRailMenu();
    });
    menu.on('closed', () => {
      if (showTimer !== null) clearTimeout(showTimer);
      showTimer = null;
      this.sessionChildren.delete(menu);
      this.trustedSessionSenders.delete(menuContents);
      if (this.railMenuWindow === menu) {
        this.railMenuWindow = null;
        this.railMenuProfileId = null;
        this.railMenuResize = null;
      }
    });

    void menu
      .loadFile(path.join(here, 'rail-menu.html'), {
        query: { profile: profileId },
      })
      .then(() => {
        if (this.railMenuWindow !== menu || menu.isDestroyed()) return;
        this.pushRailState();
        if (shownAt === 0) showTimer = setTimeout(showMenu, 500);
      })
      .catch((err) => {
        console.log(`phi-desktop: rail menu loadFile failed: ${String(err)}`);
        if (this.railMenuWindow === menu) this.closeRailMenu();
      });
  }

  /**
   * Pushes a fresh phi:rail-state snapshot to the RAIL view's webContents
   * — the renderer that actually renders the list (the main window's own
   * webContents is a covered blank container and must not receive it).
   * The controller's Maps are flattened to plain records (the renderer's
   * RailState shape). The same snapshot refreshes an open shell-level menu.
   */
  pushRailState(): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    const rail = this.railView;
    const st = ctrl.state();
    const state: RailState = {
      profiles: st.profiles.map((p) => {
        const identity = this.observedIdentity.get(p.id);
        return {
          id: p.id,
          name: p.name,
          origin: p.origin,
          hostname: identity?.hostname ?? '',
          accent: identity?.accent ?? '',
          cpu: this.observedCpu.get(p.id) ?? null,
        };
      }),
      activeId: st.activeId,
      health: Object.fromEntries(st.health),
      unread: Object.fromEntries(st.unread),
    };
    if (rail && !rail.webContents.isDestroyed())
      rail.webContents.send('phi:rail-state', state);

    const menu = this.railMenuWindow;
    const menuProfileId = this.railMenuProfileId;
    if (menu && menuProfileId && !menu.isDestroyed()) {
      const profile = state.profiles.find((item) => item.id === menuProfileId);
      if (!profile) {
        this.closeRailMenu();
      } else {
        const menuState: RailMenuState = {
          profile,
          health: state.health[menuProfileId] ?? 'unknown',
          unread: state.unread[menuProfileId] ?? 0,
        };
        menu.webContents.send('phi:rail-menu-state', menuState);
      }
    }
  }

  /** Pushes shortcut visibility to the rail view's webContents. */
  pushRailShortcuts(show: boolean): void {
    const rail = this.railView;
    if (rail && !rail.webContents.isDestroyed()) {
      rail.webContents.send('phi:rail-shortcuts', show);
    }
  }

  private executeRendererRead<T>(
    contents: WebContents,
    script: string,
  ): Promise<T | null> {
    if (
      contents.isDestroyed() ||
      (typeof contents.isLoading === 'function' && contents.isLoading()) ||
      this.pendingRendererReads.has(contents)
    )
      return Promise.resolve(null);
    this.pendingRendererReads.add(contents);
    return contents
      .executeJavaScript(script)
      .then((result) => result as T)
      .finally(() => this.pendingRendererReads.delete(contents));
  }

  /**
   * Caches the observed hostname/accent for the profile at origin; null
   * while the remote page has reported neither or on failure.
   */
  async observeProfileIdentity(
    view: WebContentsView,
    origin: string,
    generation = this.sessionGeneration,
  ): Promise<{ hostname: string; accent: string } | null> {
    const ctrl = this.controller;
    if (
      !ctrl ||
      generation !== this.sessionGeneration ||
      !view ||
      !view.webContents ||
      view.webContents.isDestroyed()
    )
      return null;
    try {
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 1000),
      );
      const profile =
        origin === EMBEDDED_ORIGIN
          ? (ctrl
              .state()
              .profiles.find((p) => p.id === ctrl.state().activeId) ?? null)
          : (ctrl.state().profiles.find((p) => p.origin === origin) ?? null);
      if (!profile) return null;
      // The identity DOM belongs to the page's painted server: in the
      // single-entry switch window (click landed, page still shows the
      // old server) a read here would cache the old server's hostname
      // and accent under this profile. Ask the page whose data it
      // paints first; a page with no identity (legacy surface, boot)
      // reads through, exact for dedicated views.
      const reported = await Promise.race([
        this.executeRendererRead(view.webContents, ACTIVE_PROFILE_SCRIPT),
        timeoutPromise,
      ]);
      if (
        typeof reported === 'string' &&
        reported !== '' &&
        reported !== profile.id
      )
        return null;
      const observed = (await Promise.race([
        this.executeRendererRead(view.webContents, REMOTE_IDENTITY_SCRIPT),
        timeoutPromise,
      ])) as {
        hostname?: unknown;
        accent?: unknown;
      } | null;
      if (!observed || generation !== this.sessionGeneration) return null;
      const identity = {
        hostname:
          typeof observed.hostname === 'string'
            ? normalizeObservedHostname(observed.hostname)
            : '',
        accent: typeof observed.accent === 'string' ? observed.accent : '',
        themeColor:
          typeof (observed as { themeColor?: unknown }).themeColor === 'string'
            ? (observed as { themeColor?: string }).themeColor
            : '',
      };
      if (identity.hostname === '' && identity.accent === '') return null;
      this.observedIdentity.set(profile.id, identity);
      this.liveObservedIdentity.add(profile.id);
      if (profile.id === this.controller?.state().activeId) {
        this.hooks?.trigger('accent');
      }
      this.controller?.updateServerStatus(profile.id, identity);
      return identity;
    } catch (err) {
      console.log(`phi-desktop: observe identity ${origin}: ${String(err)}`);
      return null;
    }
  }

  /**
   * The server display name a legacy store row implies when it has no
   * observed `hostname` field: a non-default `name` is the last observed
   * server name (or a custom label, which is the best name available until
   * the next live observation). The default host[:port] name returns ''.
   */
  private legacyStoredHostname(p: ProfileMeta): string {
    const name = (p.name ?? '').trim();
    if (name === '' || name === p.origin) return '';
    try {
      const parsed = parseEndpoint(p.origin);
      const lower = name.toLowerCase();
      if (
        lower === parsed.host.toLowerCase() ||
        lower === parsed.hostname.toLowerCase()
      )
        return '';
    } catch {
      return '';
    }
    return name;
  }

  /**
   * Seeds in-memory observed identities from stored profiles so the UI
   * displays known server names and colors immediately on startup across
   * restarts. Live observations always win over stored values; the stored
   * observed hostname wins over the profile's editable name (which may be
   * a user custom label).
   */
  seedObservedIdentityFromProfiles(): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    for (const p of ctrl.state().profiles) {
      const existing = this.observedIdentity.get(p.id);
      const preferLive = this.liveObservedIdentity.has(p.id);
      const hostname =
        (preferLive ? existing?.hostname : '') ||
        p.hostname ||
        this.legacyStoredHostname(p) ||
        existing?.hostname ||
        '';
      const accent =
        (preferLive ? existing?.accent : '') ||
        p.accent ||
        existing?.accent ||
        '';
      const themeColor =
        (preferLive ? existing?.themeColor : '') ||
        p.themeColor ||
        existing?.themeColor ||
        '';
      if (hostname === '' && accent === '' && themeColor === '') continue;
      this.observedIdentity.set(p.id, { hostname, accent, themeColor });
    }
  }

  /**
   * Polls each retained profile view's CPU percent AND terminal-activity
   * state. The remote page publishes CPU on `.brand .logo`'s data-cpu-pct
   * (via `web/header-state.js` `applyBrandCpuTier`) and the activity flag
   * on `#terminal-activity-indicator.is-active` (via
   * `applyTerminalActivityIndicator`).
   *
   * Both readings are mirrored to:
   *   - The SELECTED server's Windows taskbar progress indicator (CPU
   *     only, shown above 50%, cleared otherwise).
   *   - The main view page's `.app-header` brand cluster via the
   *     `phi:header-state` IPC push (CPU + activity). The main view's
   *     mainview.js calls the same `web/header-state.js` helpers the
   *     browser Phi page calls, so the desktop TBAR runs the same
   *     code path as the browser Phi header (vendored web single source of
   *     truth).
   *
   * Each saved server keeps its own readings (never aggregated); the
   * rail snapshot is re-pushed only when CPU changes.
   */
  pollCpu(): void {
    const win = this.liveMainWindow();
    const generation = this.sessionGeneration;
    const ctrl = this.controller;
    if (!win || !ctrl) return;
    const st = ctrl.state();
    // Low power mode ends ambient observation, so drop the readings it drove:
    // otherwise the taskbar bar, the rail intensity and the main view's brand
    // tint freeze at the last percentage for as long as the switch stays on.
    if (ctrl.getLowPowerMode()) {
      if (this.observedCpu.size > 0) {
        this.observedCpu.clear();
        if (!win.isDestroyed()) win.setProgressBar(-1);
        this.pushHeaderState(
          null,
          this.observedActivity.get(st.activeId) ?? false,
        );
        this.pushRailState();
      }
      return;
    }
    // A hidden or minimized window has no header to drive. Keep the last
    // reading (and the taskbar bar) rather than clearing a valid one.
    if (win.isMinimized() || !win.isVisible()) return;
    for (const profile of st.profiles) {
      const view = this.viewByOrigin.get(profile.origin);
      if (!view?.webContents || view.webContents.isDestroyed()) {
        // A profile without a live retained view keeps no rail reading.
        if (this.observedCpu.delete(profile.id)) this.pushRailState();
        if (profile.id === st.activeId && !win.isDestroyed()) {
          win.setProgressBar(-1);
          this.pushHeaderState(null, false);
        }
        continue;
      }
      const profileId = profile.id;
      const polled = this.executeRendererRead<{
        cpu?: unknown;
        activity?: unknown;
        workspace?: unknown;
        profile?: unknown;
      }>(view.webContents, REMOTE_PROFILE_POLL_SCRIPT)
        .then((result) => {
          if (
            !result ||
            !this.isCurrentWindowSession(win, generation) ||
            view.webContents.isDestroyed()
          )
            return;
          const rawCpu = result.cpu;
          const rawActivity = result.activity;
          const rawWorkspace = result.workspace;
          // Attribution follows the page, never the click: a reading is
          // this profile's only when the page the read came from reports
          // this profile. An embedded page reports its painted profile
          // (committed after the switch paint); a legacy surface or a
          // boot still loading reports nothing and attributes through
          // the origin-to-view map. Without this gate, a poll tick that
          // lands in the single-entry switch window attributes the old
          // server's readings to the newly selected profile.
          const reportedProfile =
            typeof result.profile === 'string' && result.profile !== ''
              ? result.profile
              : null;
          if (reportedProfile !== null && reportedProfile !== profileId) return;
          const cpu =
            typeof rawCpu === 'number' && Number.isFinite(rawCpu)
              ? Math.min(100, Math.max(0, rawCpu))
              : NaN;
          const next = Number.isFinite(cpu) ? cpu : null;
          const prev = this.observedCpu.get(profileId) ?? null;
          if (next === null) this.observedCpu.delete(profileId);
          else this.observedCpu.set(profileId, next);
          const activity = Boolean(rawActivity);
          const prevActivity = this.observedActivity.get(profileId) ?? false;
          if (activity !== prevActivity) {
            if (activity) this.observedActivity.set(profileId, true);
            else this.observedActivity.delete(profileId);
            this.pushRailState();
          }
          if (next !== prev) this.pushRailState();
          // The taskbar progress and the main view TBAR follow the
          // selected server only.
          if (profileId !== st.activeId || win.isDestroyed()) return;
          if (ctrl.state().activeId !== st.activeId) {
            win.setProgressBar(-1);
            return;
          }
          win.setProgressBar(next !== null ? next / 100 : -1);
          const workspace =
            typeof rawWorkspace === 'string' && rawWorkspace !== ''
              ? rawWorkspace
              : null;
          this.pushHeaderState(next, activity, workspace);
        })
        .catch(() => {});
      // A page reports its hostname/accent on its own title event, which can
      // arrive while the document is still loading; executeRendererRead drops
      // reads then, so that observation is lost and the ACTIVE entry stays
      // painted with the transparent root accent token. Retry on the poll
      // cadence, but only after the poll read above released the page's single
      // read slot: a page that never reports an identity would otherwise
      // starve the CPU/activity reading forever.
      if (!this.liveObservedIdentity.has(profileId)) {
        void polled.then(() =>
          this.catchUpIdentity(view, profile, win, generation),
        );
      }
    }
  }

  /** Re-observes a profile's identity when no earlier read cached one, then
   *  refreshes what the identity feeds: the rail accent, the window title and
   *  the active-server push. No-op once an identity is cached. */
  private catchUpIdentity(
    view: WebContentsView,
    profile: { id: string; origin: string },
    win: BrowserWindow,
    generation: number,
  ): void {
    if (
      this.liveObservedIdentity.has(profile.id) ||
      !this.isCurrentWindowSession(win, generation) ||
      view.webContents.isDestroyed()
    )
      return;
    void this.observeProfileIdentity(view, profile.origin, generation).then(
      (identity) => {
        if (identity === null || !this.isCurrentWindowSession(win, generation))
          return;
        this.pushRailState();
        if (this.controller?.state().activeId !== profile.id) return;
        this.refreshWindowTitle();
        this.pushActiveServer();
      },
    );
  }

  /** Pushes the active server's CPU percent and terminal-activity
   *  flag to the main view page. The main view's mainview.js applies
   *  these via `web/header-state.js` (the same helpers the browser
   *  Phi page calls from `web/terminal.js`). The push is a no-op when
   *  the values haven't changed since the last push (the main view
   *  applies them idempotently).
   *
   *  The main view's TBAR runs without terminal activity events of
   *  its own (no terminals there); without this push the brand
   *  glow stays at idle and the activity indicator stays in its
   *  initial state regardless of what the body is doing. */
  pushHeaderState(
    cpuPercent: number | null,
    terminalActivity: boolean,
    workspace?: string | null,
  ): void {
    const win = this.mainWindow;
    if (
      !win ||
      win.isDestroyed() ||
      !win.webContents ||
      win.webContents.isDestroyed()
    )
      return;
    const state: HeaderState = {
      profileId: this.controller?.state().activeId || null,
      cpuPercent,
      terminalActivity,
      workspace: workspace ?? null,
    };
    if (
      this.lastHeaderState !== null &&
      this.lastHeaderState.profileId === state.profileId &&
      this.lastHeaderState.cpuPercent === state.cpuPercent &&
      this.lastHeaderState.terminalActivity === state.terminalActivity &&
      this.lastHeaderState.workspace === state.workspace
    ) {
      return;
    }
    this.lastHeaderState = state;
    win.webContents.send('phi:header-state', state);
  }

  // ── Access-credential persistence (re-auth across restarts) ─────
  //
  // The browser stores the access verifier in `localStorage` under
  // `phi_access_credential_v1` so a returning user doesn't retype
  // the password every load. The desktop has no localStorage of its
  // own (the main view is `file://`), so we persist the same data on
  // disk, encrypted at rest with `safeStorage` (DPAPI / Keychain /
  // libsecret). On the next launch the host silently re-authenticates
  // the saved origins in the background; the user sees the unlock
  // modal only if the server rotated the credential or if the disk
  // record is corrupted.

  /** Loads the encrypted credential file from disk. Reads a missing
   *  file as "no stored credentials" (the normal first-launch state)
   *  and surfaces a corrupted file as an empty store (a future
   *  successful unlock re-populates it). */
  private loadStoredCredentials(): void {
    if (!existsSync(this.credentialsPath)) return;
    let raw: Buffer;
    try {
      raw = readFileSync(this.credentialsPath);
    } catch {
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) return;
    let plaintext: string;
    try {
      plaintext = safeStorage.decryptString(raw);
    } catch {
      // Wrong key, tampered file, or schema mismatch. Wipe so a
      // future unlock starts clean.
      this.storedCredentials.clear();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext);
    } catch {
      this.storedCredentials.clear();
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const entries = (parsed as { origins?: Record<string, unknown> }).origins;
    if (!entries || typeof entries !== 'object') return;
    const v2Allowed = this.secureV2StorageAvailable();
    /** A v2 entry this build cannot honour is dropped from the store, so the
     *  next launch asks for a password instead of retrying a dead credential. */
    let dropped = false;
    for (const [origin, rawEntry] of Object.entries(entries)) {
      const canonical = toCanonicalAuthOrigin(origin);
      if (!canonical) continue;
      const c = this.parseStoredCredential(rawEntry);
      if (!c) {
        // An older build wrote `{version:'v2', jwt}`; that cannot be renewed
        // and must not be restored. Drop only that entry, keep v1 entries.
        if ((rawEntry as { version?: unknown })?.version === 'v2') {
          dropped = true;
        }
        continue;
      }
      // Never load a bearer through an insecure backend: keep the entry on
      // disk (an encrypted backend may return later) but leave it unusable.
      if (c.version === 'v2' && !v2Allowed) continue;
      this.storedCredentials.set(canonical, c);
    }
    if (dropped) this.saveStoredCredentials();
  }

  /** True when the host can encrypt a v2 token at rest. Linux's
   *  `basic_text` backend is obfuscation, not encryption. */
  private secureV2StorageAvailable(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform !== 'linux') return true;
    const backend = (
      safeStorage as unknown as { getSelectedStorageBackend?: () => string }
    ).getSelectedStorageBackend?.();
    return backend !== 'basic_text';
  }

  /** Validates and clones one entry of the credential blob. Defensive
   *  against partial / tampered files: a malformed entry is dropped
   *  silently rather than crashing the host. */
  private parseStoredCredential(raw: unknown): StoredCredential | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (r.version === 'v2') {
      const bundle = parseStoredV2Bundle(r);
      if (!bundle) return null;
      return {
        version: 'v2',
        jwt: bundle.token,
        expiresAt: bundle.expiresAt,
        expiresIn: bundle.expiresIn,
        refreshHandle: bundle.refreshHandle,
        refreshIdleExpiresAt: bundle.refreshIdleExpiresAt,
        refreshAbsoluteExpiresAt: bundle.refreshAbsoluteExpiresAt,
      };
    }
    if (r.version !== 'v1' || r.algorithm !== 'pbkdf2-sha256') return null;
    if (typeof r.iterations !== 'number' || !Number.isFinite(r.iterations))
      return null;
    if (
      typeof r.saltBase64 !== 'string' ||
      typeof r.verifierBase64 !== 'string'
    )
      return null;
    const salt = Buffer.from(r.saltBase64, 'base64url');
    const verifier = Buffer.from(r.verifierBase64, 'base64url');
    if (salt.length === 0 || verifier.length !== 32) return null;
    return {
      version: 'v1',
      algorithm: 'pbkdf2-sha256',
      iterations: r.iterations,
      salt,
      verifier,
    };
  }

  /**
   * Lets Phi pages use the browser Clipboard API in Electron. Electron's
   * default permission policy rejects clipboard reads from renderer pages,
   * so the browser implementation falls through to `prompt()` (which
   * Electron does not implement). Keep the permission narrow: only the
   * current local shell and retained Phi profile main frames may use it;
   * remote pages still get no preload or IPC bridge.
   */
  private installClipboardPermissions(sharedSession: Session): void {
    if (
      typeof sharedSession.setPermissionCheckHandler !== 'function' ||
      typeof sharedSession.setPermissionRequestHandler !== 'function'
    )
      return;

    const isClipboardPermission = (permission: string): boolean =>
      permission === 'clipboard-read' ||
      permission === 'clipboard-sanitized-write' ||
      permission === 'clipboard-write';

    const isTrustedFrame = (
      contents: WebContents | null,
      requestingUrl: string,
      isMainFrame: boolean,
    ): boolean => {
      if (!contents || !isMainFrame) return false;
      const main = this.liveMainWindow();
      if (main?.webContents === contents) {
        return requestingUrl.startsWith('file://');
      }
      for (const [origin, view] of this.viewByOrigin) {
        if (view.webContents !== contents) continue;
        try {
          if (new URL(requestingUrl).origin === new URL(origin).origin) {
            return true;
          }
        } catch {
          // ignore
        }
      }
      return false;
    };

    sharedSession.setPermissionCheckHandler(
      (contents, permission, requestingOrigin, details) =>
        isClipboardPermission(permission) &&
        isTrustedFrame(contents, requestingOrigin, details.isMainFrame),
    );
    sharedSession.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        callback(
          isClipboardPermission(permission) &&
            isTrustedFrame(
              contents,
              details.requestingUrl,
              details.isMainFrame,
            ),
        );
      },
    );
  }

  /** Replaces the encrypted credential file with a snapshot of
   *  `this.storedCredentials`. The write is atomic and durable: a fresh
   *  temporary file is written and synced, then renamed over the old file and
   *  the parent directory synced. A failure before the rename leaves the old
   *  file untouched; a failure after it is an ambiguous commit, so the caller
   *  is told the file could not be confirmed. Returns false when nothing was
   *  durably written.
   *
   *  Silence is not success: a failed save keeps the credential in native
   *  memory and the next launch simply asks for the password again. */
  private saveStoredCredentials(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    // A v2 token must never be written through Linux's basic_text backend,
    // including a mixed store that also holds legacy v1 entries.
    const hasV2 = Array.from(this.storedCredentials.values()).some(
      (c) => c.version === 'v2',
    );
    if (hasV2 && !this.secureV2StorageAvailable()) return false;
    const origins: Record<string, unknown> = {};
    for (const [origin, c] of this.storedCredentials) {
      const canonical = toCanonicalAuthOrigin(origin) ?? origin;
      origins[canonical] =
        c.version === 'v2'
          ? {
              version: 'v2',
              jwt: c.jwt,
              expiresAt: c.expiresAt,
              expiresIn: c.expiresIn,
              refreshHandle: c.refreshHandle,
              refreshIdleExpiresAt: c.refreshIdleExpiresAt,
              refreshAbsoluteExpiresAt: c.refreshAbsoluteExpiresAt,
            }
          : {
              version: c.version,
              algorithm: c.algorithm,
              iterations: c.iterations,
              saltBase64: c.salt.toString('base64url'),
              verifierBase64: c.verifier.toString('base64url'),
            };
    }
    const plaintext = JSON.stringify({ origins });
    let encrypted: Buffer;
    try {
      encrypted = safeStorage.encryptString(plaintext);
    } catch {
      return false;
    }
    const fs = this.credentialFs;
    const temp = `${this.credentialsPath}.tmp`;
    try {
      fs.writeNew(temp, encrypted);
      fs.syncFile(temp);
      fs.rename(temp, this.credentialsPath);
    } catch {
      // Pre-rename failure: the previous file is still the whole truth.
      try {
        fs.remove(temp);
      } catch {
        /* nothing left to clean up */
      }
      return false;
    }
    try {
      fs.syncDir(path.dirname(this.credentialsPath));
    } catch {
      // Post-rename failure is an ambiguous committed write: the new file is
      // in place but its durability is unconfirmed.
      return false;
    }
    return true;
  }

  /**
   * Recovers a saved access credential candidate from the body view's localStorage.
   * If the user previously logged into this origin in the browser or body view,
   * localStorage holds the PBKDF2 verifier and trust params, which can be
   * reused by the desktop host to authenticate without prompting.
   * Note: This is a read-only candidate lookup; it is only committed to disk
   * after verification succeeds.
   */
  async recoverFromViewLocalStorage(
    view: WebContentsView | null | undefined,
    _origin?: string,
    profileId?: string | null,
  ): Promise<{
    verifier: Buffer;
    salt: Buffer;
    iterations: number;
    version: 'v1';
    algorithm: 'pbkdf2-sha256';
  } | null> {
    if (!view?.webContents || view.webContents.isDestroyed()) return null;
    try {
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 1000),
      );
      const raw = (await Promise.race([
        view.webContents.executeJavaScript(
          `localStorage.getItem(${JSON.stringify(this.accessCredentialKey(profileId))})`,
        ),
        timeoutPromise,
      ])) as string | null;
      if (typeof raw !== 'string' || raw === '') return null;
      const parsed = JSON.parse(raw) as {
        version?: unknown;
        algorithm?: unknown;
        iterations?: unknown;
        salt?: unknown;
        verifier?: unknown;
      };
      if (
        parsed.version !== 'v1' ||
        parsed.algorithm !== 'pbkdf2-sha256' ||
        typeof parsed.iterations !== 'number' ||
        typeof parsed.salt !== 'string' ||
        typeof parsed.verifier !== 'string'
      ) {
        return null;
      }
      const salt = Buffer.from(parsed.salt, 'base64url');
      const verifier = Buffer.from(parsed.verifier, 'base64url');
      if (salt.length === 0 || verifier.length !== 32) return null;
      return {
        version: 'v1' as const,
        algorithm: 'pbkdf2-sha256' as const,
        iterations: parsed.iterations,
        salt,
        verifier,
      };
    } catch {
      return null;
    }
  }

  /**
   * The localStorage key a page keeps a server's access credential under.
   * The desktop's embedded page serves every server from one page (and
   * one localStorage), so the key is namespaced per server there. In a
   * plain browser tab each server has its own origin, and the plain key
   * is the one the page wrote.
   */
  private accessCredentialKey(profileId?: string | null): string {
    const base = 'phi_access_credential_v1';
    return this.profileViews?.isSingleTab() && profileId
      ? `${base}:${profileId}`
      : base;
  }

  /**
   * The server origin the active profile points at. In single-tab mode
   * the body view's own origin is the embedded app, which is not a
   * server: auth work must address the server the page is showing.
   */
  private activeServerOrigin(): string {
    const state = this.controller?.state();
    const profile = state?.profiles.find((p) => p.id === state.activeId);
    if (!profile) return '';
    try {
      return new URL(profile.origin).origin;
    } catch {
      return profile.origin;
    }
  }

  /** Resolves a cached credential from memory or the encrypted credential file. */
  private getOrRecoverCredential(origin: string): {
    verifier: Buffer;
    salt: Buffer;
    iterations: number;
    version: 'v1';
    algorithm: 'pbkdf2-sha256';
  } | null {
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    let cred =
      this.storedCredentials.get(canonical) ??
      this.storedCredentials.get(origin);
    if (!cred) {
      this.loadStoredCredentials();
      cred =
        this.storedCredentials.get(canonical) ??
        this.storedCredentials.get(origin);
    }
    // A v2 bearer is not a verifier: never hand it to the PBKDF2 path.
    if (cred?.version === 'v2') return null;
    return cred ?? null;
  }

  /** Captures the verifier and trust parameters AccessAuth cached after a successful
   *  unlock, and flushes the encrypted credentials file. Called by the unlock
   *  IPC handler right after a `tryUnlock` returns `ok`. */
  private persistVerifierAfterUnlock(
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
  ): void {
    if (generation !== this.sessionGeneration) return;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    // A v2 session persists only its bearer; a stale v1 verifier must not
    // overwrite the selected v2 entry. But when the v2 bearer cannot be
    // durably stored (Linux basic_text), the v1 verifier is the only
    // credential that survives to the next launch — fall through so the
    // proven password always leaves a durable trace.
    if (
      accessAuth.getSelectedProtocol(canonical) === 'v2' &&
      this.secureV2StorageAvailable()
    )
      return;
    const cred =
      accessAuth.getLastCredential(canonical) ??
      accessAuth.getLastCredential(origin);
    if (cred) {
      this.storedCredentials.set(canonical, {
        version: 'v1',
        algorithm: 'pbkdf2-sha256',
        iterations: cred.iterations,
        salt: Buffer.from(cred.salt),
        verifier: Buffer.from(cred.verifier),
      });
      this.saveStoredCredentials();
      return;
    }
    const verifier =
      accessAuth.getLastVerifier(canonical) ??
      accessAuth.getLastVerifier(origin);
    if (!verifier) return;
    void this.fetchAuthStatusForPersistence(canonical).then((status) => {
      if (!status || generation !== this.sessionGeneration) return;
      this.storedCredentials.set(canonical, {
        version: 'v1',
        algorithm: 'pbkdf2-sha256',
        iterations: status.iterations,
        salt: status.salt,
        verifier: Buffer.from(verifier),
      });
      this.saveStoredCredentials();
    });
  }

  /** Best-effort status read for credential persistence. */
  private async fetchAuthStatusForPersistence(
    origin: string,
  ): Promise<{ salt: Buffer; iterations: number } | null> {
    try {
      const res = await fetch(new URL('/api/auth/status', origin), {
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
      });
      if (!res.ok) return null;
      const status = (await res.json()) as {
        enabled?: boolean;
        algorithm?: string;
        iterations?: number;
        salt?: string;
      };
      if (!status.enabled) return null;
      if (status.algorithm !== 'pbkdf2-sha256') return null;
      if (typeof status.iterations !== 'number' || status.iterations < 1)
        return null;
      if (typeof status.salt !== 'string' || status.salt === '') return null;
      return {
        salt: Buffer.from(status.salt, 'base64url'),
        iterations: status.iterations,
      };
    } catch {
      return null;
    }
  }

  /** Drops a persisted credential (e.g. when the user removes a
   *  server profile, or when a re-auth fails because the server
   *  rotated the salt). Writes the file so the entry is gone on
   *  disk, not just in memory. */
  clearStoredCredential(origin: string): void {
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    const del1 = this.storedCredentials.delete(canonical);
    const del2 = this.storedCredentials.delete(origin);
    if (del1 || del2) this.saveStoredCredentials();
  }

  /** Re-authenticates an origin from a persisted verifier. Returns
   *  `true` if the re-auth succeeded (the cookie jar is fresh), `false`
   *  if the user must be prompted (no stored credential, the stored
   *  credential is stale, or the server rejected the proof). */
  private async tryReauthWithStoredCredential(
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
  ): Promise<boolean> {
    if (generation !== this.sessionGeneration) return false;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    if (accessAuth.getSelectedProtocol(canonical) === 'v2') return false;
    const cred = this.getOrRecoverCredential(canonical);
    if (!cred) return false;
    const status = await this.fetchAuthStatusForPersistence(canonical);
    if (generation !== this.sessionGeneration) return false;
    if (!status) {
      // Server is offline, starting up, or transient network hiccup.
      // Do not clear the credential!
      return false;
    }
    if (
      status.iterations !== cred.iterations ||
      !status.salt.equals(cred.salt)
    ) {
      this.clearStoredCredential(canonical);
      return false;
    }
    const verifierCopy = Buffer.from(cred.verifier);
    try {
      const result = await accessAuth.tryUnlockWithVerifier(
        canonical,
        verifierCopy,
      );
      if (generation !== this.sessionGeneration) return false;
      if (result.kind === 'invalid-password') {
        this.clearStoredCredential(canonical);
        return false;
      }
      return result.kind === 'ok';
    } finally {
      verifierCopy.fill(0);
    }
  }

  /** Marks the token a successful native v2 unlock installed as authorized
   *  for body install. The bundle itself was already persisted by the store
   *  listener before this point, so a body failure cannot lose it. */
  private persistTokenAfterUnlock(
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
  ): void {
    if (generation !== this.sessionGeneration) return;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    const token = accessAuth.getToken(canonical);
    if (!token) {
      // A v1 unlock has no bearer: the PBKDF2 verifier IS the credential,
      // and it must be durable before body-install retries — a transient
      // body failure must not lose the password the user just proved.
      this.persistVerifierAfterUnlock(origin, accessAuth, generation);
      return;
    }
    // A successful native unlock authorized this token: body install may
    // use it now.
    this.bodyTokens.set(canonical, token);
    this.persistBundle(canonical, accessAuth.getBundle(canonical));
    if (!this.secureV2StorageAvailable()) {
      // The bearer cannot be written durably here (Linux basic_text);
      // the v1 verifier is the only credential that survives a restart,
      // so it takes the store entry the refused v2 save left behind.
      this.persistVerifierAfterUnlock(origin, accessAuth, generation);
    }
  }

  /** Writes one origin's rotating bundle to the encrypted store, or drops the
   *  entry when the origin no longer holds one. Called for every install,
   *  rotation and terminal rejection, so what is on disk is always the
   *  newest bundle the host holds. A failed save keeps the bundle in memory
   *  and is never reported as persisted. */
  private persistBundle(origin: string, bundle: V2Bundle | null): void {
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    const existing = this.storedCredentials.get(canonical);
    if (!bundle) {
      if (existing?.version !== 'v2') return;
      this.storedCredentials.delete(canonical);
      this.saveStoredCredentials();
      return;
    }
    if (
      existing?.version === 'v2' &&
      existing.jwt === bundle.token &&
      existing.refreshHandle === bundle.refreshHandle
    ) {
      return;
    }
    this.storedCredentials.set(canonical, {
      version: 'v2',
      jwt: bundle.token,
      expiresAt: bundle.expiresAt,
      expiresIn: bundle.expiresIn,
      refreshHandle: bundle.refreshHandle,
      refreshIdleExpiresAt: bundle.refreshIdleExpiresAt,
      refreshAbsoluteExpiresAt: bundle.refreshAbsoluteExpiresAt,
    });
    this.saveStoredCredentials();
  }

  /** Hands the session's credential owner a store listener. Every bundle the
   *  host installs or rotates is persisted here, before any renderer sees
   *  the token. A cleared bundle is terminal: the body asset handle goes with
   *  it so no renderer keeps a dead credential. */
  private watchBundles(auth: AccessAuth): AccessAuth {
    auth.setBundleListener((origin, bundle) => {
      this.persistBundle(origin, bundle);
      if (!bundle) this.clearBodyAssetCookies(origin);
    });
    return auth;
  }

  /** Gives one trusted remote body the scoped asset cookie its asset requests
   *  need, with the server's own attributes. Only the current access token is
   *  used, so a rotation followed by a reinstall refreshes the deadline too.
   *  The caller has already proven the frame is the credential origin. */
  private installBodyAssetCookie(
    contents: WebContents,
    canonical: string,
    accessAuth: AccessAuth,
  ): void {
    const jar = bodyCookieJar(contents);
    if (!jar) return;
    const token = accessAuth.getToken(canonical);
    if (!token) return;
    // The deadline comes from the response that delivered the bundle, never
    // from the server's absolute timestamp compared with this machine's clock.
    const deadline = accessAuth.getAccessDeadline(canonical);
    const cookie = {
      url: `${canonical}${BODY_ASSET_PATH}`,
      name: BODY_ASSET_COOKIE,
      value: token,
      path: BODY_ASSET_PATH,
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: canonical.startsWith('https://'),
      // A bare host token carries no server deadline: the cookie then dies
      // with the view's session, exactly like the memory token it mirrors.
      ...(deadline !== null ? { expirationDate: deadline } : {}),
    };
    void jar.set(cookie).catch(() => {});
  }

  /** Drops the asset handle from every loaded body of `origin`. Bound to the
   *  same origins as token installation, so a credential clear cannot leave a
   *  renderer holding an asset cookie for a dead session. */
  private clearBodyAssetCookies(origin: string): void {
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    for (const [key, view] of this.viewByOrigin) {
      if ((toCanonicalAuthOrigin(key) ?? key) !== canonical) continue;
      const contents = view?.webContents;
      if (!contents || contents.isDestroyed()) continue;
      const jar = bodyCookieJar(contents);
      if (!jar) continue;
      void jar
        .remove(`${canonical}${BODY_ASSET_PATH}`, BODY_ASSET_COOKIE)
        .catch(() => {});
    }
  }

  /** Installs the host bearer into one loaded frame whose main frame is the
   *  exact credential origin. Body memory is discarded by every load, so
   *  startup restoration and retained-profile recovery both use this. The
   *  token must have authorized a native request first; the embedded shell
   *  (phi-app://app) and any other origin are refused. */
  private installBodyToken(
    contents: WebContents,
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
  ): void {
    if (generation !== this.sessionGeneration) return;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    const token = accessAuth.getToken(canonical);
    if (!token || this.bodyTokens.get(canonical) !== token) return;
    if (!contents || contents.isDestroyed()) return;
    let viewOrigin = '';
    try {
      viewOrigin = new URL(contents.getURL()).origin;
    } catch {
      return;
    }
    if (viewOrigin !== canonical) return;
    // The token goes in as a memory install; the asset cookie is the one
    // credential a remote body may hold, and it mirrors the same token.
    this.installBodyAssetCookie(contents, canonical, accessAuth);
    void contents
      .executeJavaScript(bodyAuthTokenScript(token, canonical))
      .catch(() => {});
  }

  /** Installs the host bearer into a popout window once it has loaded.
   *  A popout has no cookie to inherit, so without this a v2 popout would
   *  render signed out. The exact-origin check inside `installBodyToken`
   *  refuses the embedded shell and any other frame. */
  private installPopoutToken(
    contents: WebContents,
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
    isCurrent: () => boolean,
  ): void {
    contents.on('did-finish-load', () => {
      if (!isCurrent() || contents.isDestroyed()) return;
      this.installBodyToken(
        contents,
        origin === EMBEDDED_ORIGIN ? this.activeServerOrigin() : origin,
        accessAuth,
        generation,
      );
    });
  }

  /** Reinstalls the host bearer into every loaded view for `origin` (two
   *  profiles can share one canonical auth origin). */
  private reinstallBodyToken(
    origin: string,
    accessAuth: AccessAuth,
    generation: number,
  ): void {
    if (generation !== this.sessionGeneration) return;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    for (const [key, view] of this.viewByOrigin) {
      if ((toCanonicalAuthOrigin(key) ?? key) !== canonical) continue;
      if (!this.loadedViews.has(view)) continue;
      this.installBodyToken(
        view.webContents,
        canonical,
        accessAuth,
        generation,
      );
    }
  }

  /** Iterates every saved profile at startup and re-authenticates
   *  any that have a persisted credential. Called once during
   *  `start()` after the view manager is ready and before the first
   *  `/api/config` poll. */
  async bootstrapStoredCredentials(
    accessAuth: AccessAuth,
    generation: number,
  ): Promise<void> {
    if (generation !== this.sessionGeneration) return;
    this.loadStoredCredentials();
    if (this.storedCredentials.size === 0) return;
    const origins = Array.from(this.storedCredentials.keys());
    // Restore every bearer into native memory before any network work.
    // Validation is a background confirmation; a slow or offline server
    // must not leave a later profile without its credential when the user
    // activates it. Body installation stays gated on validation.
    for (const [origin, entry] of this.storedCredentials) {
      if (entry.version === 'v2') {
        // A restored bundle has no receipt-relative clock: renew as soon as the
        // host can, instead of trusting an absolute timestamp that a skewed
        // local clock may read as fresh for hours.
        accessAuth.installBundle(origin, storedBundle(entry), {
          restored: true,
        });
      }
    }
    // Re-authenticate the origins CONCURRENTLY, with a small concurrency
    // cap. Sequentially, every server cost a status round trip plus a
    // login round trip before the next one started, so a server late in
    // the list had no session yet when the user flipped to it - and the
    // page asked for the password again.
    const CONCURRENCY = 4;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        if (index >= origins.length) return;
        if (generation !== this.sessionGeneration) return;
        const origin = origins[index];
        // Tell the proxy an unlock is in flight for this origin: the
        // embedded page asks the server whether it is protected as its
        // first call, and answering "not authenticated" while the
        // desktop is authenticating that very server is what made the
        // page ask for a password the user had already given.
        this.embeddedTransport?.beginAuth(origin);
        try {
          const entry = this.storedCredentials.get(origin);
          if (entry?.version === 'v2') {
            await this.bootstrapV2Token(
              origin,
              entry.jwt,
              accessAuth,
              generation,
            );
          } else {
            await this.tryReauthWithStoredCredential(
              origin,
              accessAuth,
              generation,
            );
          }
        } finally {
          this.embeddedTransport?.endAuth(origin);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, origins.length) }, () =>
        worker(),
      ),
    );
  }

  /** Restores one persisted bearer into native memory and lets the server
   *  decide whether it is still valid. Expiry is not rejection: a live refresh
   *  family renews the access token, and only the server's refresh `401` ends
   *  the session. A transient failure keeps the bundle for the next poll. */
  private async bootstrapV2Token(
    origin: string,
    jwt: string,
    accessAuth: AccessAuth,
    generation: number,
  ): Promise<void> {
    if (generation !== this.sessionGeneration) return;
    const canonical = toCanonicalAuthOrigin(origin) ?? origin;
    const installed = accessAuth.getToken(origin);
    // A newer in-memory token already won; a stale disk entry must not
    // overwrite it.
    if (installed && installed !== jwt) return;
    const stored = this.storedCredentials.get(canonical);
    const entry =
      stored?.version === 'v2' && stored.jwt === jwt ? stored : null;
    if (!installed) {
      if (entry) accessAuth.installBundle(canonical, storedBundle(entry));
      else accessAuth.installToken(origin, jwt);
    }
    if (entry && accessAuth.renewalDue(canonical)) {
      const renewed = await accessAuth.renewIfDue(canonical);
      if (generation !== this.sessionGeneration) return;
      if (renewed?.kind === 'unauthorized') {
        // The family is gone server-side: this is the one terminal signal.
        this.forgetStoredV2(canonical, jwt);
        return;
      }
      // unavailable/superseded: keep the bundle and let the poll retry.
      if (renewed?.kind !== 'ok') return;
    }
    const current = accessAuth.getToken(canonical);
    if (!current) return;
    const verdict = await accessAuth.checkToken(canonical, current);
    if (generation !== this.sessionGeneration) return;
    // A native unlock can install a newer token while this check is in
    // flight. Its readiness must survive the late verdict for the old one.
    if (accessAuth.getToken(canonical) !== current) return;
    if (verdict !== 'invalid') {
      if (verdict === 'valid') {
        // The server accepted this token: it may now reach a renderer.
        this.bodyTokens.set(canonical, current);
        this.reinstallBodyToken(canonical, accessAuth, generation);
      }
      return;
    }
    if (this.bodyTokens.get(canonical) === current) {
      this.bodyTokens.delete(canonical);
    }
    // A rejected token is not yet a dead family: one refresh decides, and
    // only its 401 clears the stored credential.
    const bundle = accessAuth.getBundle(canonical);
    if (bundle) {
      const renewed = await accessAuth.refreshAccess(canonical);
      if (generation !== this.sessionGeneration) return;
      if (renewed.kind !== 'unauthorized') return;
    }
    accessAuth.rejectToken(canonical, current);
    this.forgetStoredV2(canonical, current);
  }

  /** Drops one origin's stored v2 entry after a terminal rejection. The v2
   *  selection survives in `accessAuth`, so no v1 fallback follows. */
  private forgetStoredV2(canonical: string, jwt: string): void {
    const current = this.storedCredentials.get(canonical);
    if (current?.version !== 'v2') return;
    // A newer bundle won while this request was in flight: its entry stays.
    if (current.jwt !== jwt) return;
    this.storedCredentials.delete(canonical);
    this.saveStoredCredentials();
  }

  /** Injects Phi's error toast into the view for a failed local file action. */
  toastFileActionFailure(
    view: WebContentsView,
    action: FileAction,
    reason: string,
  ): void {
    if (!view?.webContents || view.webContents.isDestroyed()) return;
    void view.webContents
      .executeJavaScript(toastErrorScript(`"${action.rel}" — ${reason}`))
      .catch(() => {});
  }

  /**
   * Opens a recorded file-tree gesture against the local filesystem: the
   * path is resolved from the recorded cwd and gated on a local exists
   * check — a missing local path only toasts in the page.
   */
  async runFileAction(
    action: FileAction,
    view: WebContentsView,
  ): Promise<void> {
    const localPath = path.resolve(action.cwd, action.rel);
    if (!existsSync(localPath)) {
      this.toastFileActionFailure(view, action, 'not found on this machine');
      return;
    }
    if (action.kind === 'open') {
      try {
        const err = await shell.openPath(localPath);
        if (err) this.toastFileActionFailure(view, action, err);
      } catch (err) {
        this.toastFileActionFailure(view, action, String(err));
      }
    } else {
      shell.showItemInFolder(localPath);
    }
  }

  /**
   * Polls the ACTIVE retained view for a recorded file-tree gesture
   * (window.__phiFileAction, read-and-cleared) and runs it — or toasts the
   * failure in the page.
   */
  pollFileAction(): void {
    const ctrl = this.controller;
    const win = this.liveMainWindow();
    const generation = this.sessionGeneration;
    if (!ctrl || !win) return;
    const st = ctrl.state();
    const profile = st.profiles.find((p) => p.id === st.activeId) ?? null;
    if (!profile) return;
    const view = this.viewByOrigin.get(profile.origin);
    if (!view?.webContents || view.webContents.isDestroyed()) return;
    void this.executeRendererRead<unknown>(
      view.webContents,
      READ_FILE_ACTION_SCRIPT,
    ).then(
      (raw) => {
        if (
          raw === null ||
          !this.isCurrentWindowSession(win, generation) ||
          !view.webContents ||
          view.webContents.isDestroyed()
        )
          return;
        const action = parseFileAction(raw);
        if (action) void this.runFileAction(action, view);
      },
      () => {
        /* the view navigated away mid-read */
      },
    );
  }

  /** Applies the captured divider snapshot to the incoming view — immediately
   *  when it has finished loading, else on its first did-finish-load — and
   *  clears the transient. */
  applyPendingDividers(targetId: string): void {
    const pending = this.pendingDividers;
    if (pending === null) return;
    this.pendingDividers = null;
    if (pending.left === null && pending.right === null) return;
    const view = this.profileViews?.getView(targetId) ?? null;
    if (!view?.webContents || view.webContents.isDestroyed()) return;
    const apply = (): void => {
      if (!view.webContents || view.webContents.isDestroyed()) return;
      void view.webContents
        .executeJavaScript(applyDividersScript(pending.left, pending.right))
        .catch(() => {});
    };
    if (this.loadedViews.has(view)) apply();
    else view.webContents.once('did-finish-load', apply);
  }

  /** Opens a profile's own session selector on its retained view —
   * immediately when loaded, else on its first did-finish-load (the
   * loadedViews gate). */
  openServerSessions(id: string): void {
    const view = this.profileViews?.getView(id) ?? null;
    if (!view?.webContents || view.webContents.isDestroyed()) return;
    const open = (): void => {
      if (!view.webContents || view.webContents.isDestroyed()) return;
      void view.webContents
        .executeJavaScript(OPEN_SESSIONS_SCRIPT)
        .catch(() => {});
    };
    if (this.loadedViews.has(view)) open();
    else view.webContents.once('did-finish-load', open);
  }

  /** Switch-time divider sync: reads the OUTGOING active view's persisted
   *  divider widths before the switch hides it, so the incoming retained
   *  view adopts the same layout once the read resolves (after setActive). */
  syncDividersOnSwitch(incomingId: string): void {
    const generation = this.sessionGeneration;
    this.pendingDividers = null;
    const outgoingId = this.profileViews?.getActive() ?? null;
    const outgoing =
      outgoingId === null
        ? null
        : (this.profileViews?.getView(outgoingId) ?? null);
    if (!outgoing?.webContents || outgoing.webContents.isDestroyed()) return;
    void outgoing.webContents.executeJavaScript(READ_DIVIDERS_SCRIPT).then(
      (raw) => {
        if (generation !== this.sessionGeneration) return;
        this.pendingDividers = parseDividers(raw);
        this.applyPendingDividers(incomingId);
      },
      () => {},
    );
  }

  isFocusedVisibleProfile(profileId: string): boolean {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return false;
    if (win.isMinimized() || !win.isFocused()) return false;
    const ctrl = this.controller;
    return ctrl !== null && ctrl.state().activeId === profileId;
  }

  /** Foregrounds the main window and activates the profile (notification click contract). */
  focusProfile(profile: ProfileMeta): void {
    // A notification can outlive a true close; foreground() serializes a
    // fresh shell behind its teardown instead of focusing a fenced native window.
    this.foreground();
    const ctrl = this.controller;
    if (!ctrl) return;
    try {
      ctrl.setActive(profile.id);
    } catch (err) {
      console.log(
        `phi-desktop: notification click ${profile.id}: ${String(err)}`,
      );
    }
  }

  showTerminalDone(profile: ProfileMeta): void {
    const notification = new Notification({
      title: `Phi · ${profile.name}`,
      body: 'Terminal done',
    });
    notification.on('click', () => this.focusProfile(profile));
    notification.show();
  }

  /** Plays the Sync Board alarm chime on the rail view — the one local loadFile page that can play audio. */
  playAlarmChime(): void {
    const rail = this.railView;
    if (!rail || rail.webContents.isDestroyed()) return;
    const now = Date.now();
    if (now - this.lastAlarmChimeAt < ALARM_CHIME_BURST_MS) return;
    this.lastAlarmChimeAt = now;
    void rail.webContents
      .executeJavaScript(PLAY_ALARM_CHIME_SCRIPT(ALARM_CHIME_URL))
      .catch(() => {});
  }

  /**
   * Fires a Sync Board desktop alert observed in the remote page title:
   * PHI_NOTIF -> native notification, one taskbar flash, rail attention;
   * PHI_ALARM -> the same with a distinct alarm body label plus the
   * bounded alarm chime on the rail view. Gated on the opt-in syncAlerts
   * preference and deduped by key within the profile — a repeat of the
   * same key does not re-fire, a new key does. The marker is untrusted
   * display data only and never triggers a remote action.
   */
  onSyncAlert(profile: ProfileMeta, marker: string, key: string): void {
    if (!(this.controller?.state().syncAlerts ?? true)) return;
    let seen = this.firedSyncKeys.get(profile.id);
    if (!seen) {
      seen = new Set<string>();
      this.firedSyncKeys.set(profile.id, seen);
    }
    if (seen.has(key)) return;
    seen.add(key);
    const alarm = marker === SYNC_ALARM_MARKER;
    const notification = new Notification({
      title: `Phi · ${profile.name}`,
      body: alarm ? `Sync ALARM: ${key}` : `Sync: ${key}`,
    });
    notification.on('click', () => this.focusProfile(profile));
    notification.show();
    if (this.mainWindow && !this.mainWindow.isDestroyed())
      this.mainWindow.flashFrame(true);
    this.controller?.setUnread(profile.id, 1);
    if (alarm) this.playAlarmChime();
  }

  onProfileTitleUpdated(
    view: WebContentsView,
    origin: string,
    title: string,
  ): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    const profile =
      origin === EMBEDDED_ORIGIN
        ? (ctrl.state().profiles.find((p) => p.id === ctrl.state().activeId) ??
          null)
        : (ctrl.state().profiles.find((p) => p.origin === origin) ?? null);
    if (!profile) return;
    this.observedTitle.set(profile.id, title);
    this.refreshWindowTitle();
    // Sync Board alert markers are transient page titles (the
    // terminal-activity updater rewrites them on the next tick). React to
    // the first observation and skip the attention path so a marker never
    // clears an existing unread state.
    if (title.startsWith(SYNC_NOTIF_MARKER)) {
      this.onSyncAlert(
        profile,
        SYNC_NOTIF_MARKER,
        title.slice(SYNC_NOTIF_MARKER.length),
      );
      return;
    }
    if (title.startsWith(SYNC_ALARM_MARKER)) {
      this.onSyncAlert(
        profile,
        SYNC_ALARM_MARKER,
        title.slice(SYNC_ALARM_MARKER.length),
      );
      return;
    }
    const marked = title.startsWith(TITLE_MARKER);
    const prev = this.markerPresent.get(view) ?? false;
    if (marked === prev) return; // not a marker transition
    this.markerPresent.set(view, marked);
    if (marked) {
      ctrl.setUnread(profile.id, 1);
      if (!this.isFocusedVisibleProfile(profile.id))
        this.showTerminalDone(profile);
    } else {
      ctrl.setUnread(profile.id, 0);
    }
  }

  /** Window/taskbar title from the SELECTED profile's observed title + hostname ('Phi' before any observation). */
  refreshWindowTitle(): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return;
    const activeId = this.controller?.state().activeId ?? '';
    const title = this.observedTitle.get(activeId) ?? '';
    const identity = this.observedIdentity.get(activeId);
    if (title === '' || !identity || identity.hostname === '') {
      win.setTitle('Phi');
      this.pushMainViewTitle('');
      return;
    }
    const marked = title.startsWith(TITLE_MARKER);
    const rest = marked ? title.slice(TITLE_MARKER.length) : title;
    const glyph = rest.startsWith('ϕ') ? 'ϕ' : 'Φ';
    win.setTitle(
      `${marked ? TITLE_MARKER : ''}${glyph} Phi — ${identity.hostname.toUpperCase()}`,
    );
    // The main view page renders the marker-stripped remote title.
    this.pushMainViewTitle(rest);
  }

  /** Mirrors the observed remote title to the main view page (channel 'phi:window-title'). */
  pushMainViewTitle(title: string): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('phi:window-title', title);
  }

  /** Pushes the window's maximize/focus state to the main view page (channel 'phi:window-state'). */
  pushWindowState(): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('phi:window-state', {
      isMaximized: win.isMaximized(),
      focused: win.isFocused(),
    });
  }

  /** Pushes the SELECTED server's id/origin/observed accent to the main view page (channel 'phi:active-server'). */
  pushActiveServer(): void {
    const win = this.mainWindow;
    const ctrl = this.controller;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed() || !ctrl)
      return;
    const st = ctrl.state();
    const active = st.profiles.find((p) => p.id === st.activeId) ?? null;
    if (!active) return;
    const identity = this.observedIdentity.get(active.id);
    const info: ActiveServer = {
      id: active.id,
      origin: active.origin,
      accent: identity?.accent || active.accent || '',
      hostname: identity?.hostname || active.hostname || active.name || '',
      themeColor: identity?.themeColor || active.themeColor || '',
    };
    // The window icon follows the active server's accent (same Φ
    // silhouette, accent glyph color); unobserved servers keep the white
    // brand icon.
    if (info.accent !== '') {
      win.setIcon(iconResolver.resolve(info.accent));
    }
    win.webContents.send('phi:active-server', info);
    this.hooks?.trigger('switch', true);
  }

  private applyFullscreenToContents(
    contents: WebContents,
    fullscreen: boolean,
  ): void {
    if (contents.isDestroyed()) return;
    // A named popup can be reused without invoking setWindowOpenHandler.
    // Tell the page before it tries window.open, including on reload.
    void contents
      .executeJavaScript(
        `document.documentElement.dataset.phiDesktopFullscreen = '${fullscreen}'`,
      )
      .catch(() => {});
  }

  /**
   * Broadcasts fullscreen state changes immediately to window-state listeners and user hooks.
   */
  notifyFullscreen(next?: boolean): void {
    const win = this.mainWindow;
    const isFs =
      typeof next === 'boolean'
        ? next
        : Boolean(win && !win.isDestroyed() && win.isFullScreen());
    this.fullscreenOverride = isFs;
    this.lastRecordedFullscreen = isFs;
    for (const view of new Set(this.viewByOrigin.values())) {
      this.applyFullscreenToContents(view.webContents, isFs);
    }
    this.pushWindowState();
    this.hooks?.trigger(isFs ? 'fullscreen' : 'leave-fullscreen', true);
    setTimeout(() => {
      if (this.fullscreenOverride === isFs) {
        this.fullscreenOverride = null;
      }
    }, 1000);
  }

  /** Gathers current desktop shell and active server state for user hook scripts and state file. */
  getHookState(event: string): DesktopHookState {
    const win = this.mainWindow;
    const isAlive = Boolean(win && !win.isDestroyed());
    const focused = isAlive && win ? win.isFocused() : false;
    const fullscreen =
      this.fullscreenOverride !== null
        ? this.fullscreenOverride
        : isAlive && win
          ? win.isFullScreen()
          : false;
    const maximized = isAlive && win ? win.isMaximized() : false;
    const minimized = isAlive && win ? win.isMinimized() : false;

    const ctrl = this.controller;
    const activeId = ctrl?.state().activeId ?? '';
    const profile = ctrl?.state().profiles.find((p) => p.id === activeId);
    const identity = this.observedIdentity.get(activeId);
    const accent = identity?.accent ?? '';
    const serverName =
      identity?.hostname || profile?.hostname || profile?.name || '';
    const origin = profile?.origin ?? '';
    const themeColor = identity?.themeColor ?? '';
    const cpu = this.observedCpu.get(activeId) ?? null;
    const unread = ctrl?.state().unread.get(activeId) ?? 0;
    const now = Date.now();

    return {
      event,
      focused,
      fullscreen,
      maximized,
      minimized,
      active_id: activeId,
      activeId,
      server_name: serverName,
      serverName,
      origin,
      accent,
      theme_color: themeColor,
      themeColor,
      cpu,
      unread,
      timestamp: now,
      iso_time: new Date(now).toISOString(),
      isoTime: new Date(now).toISOString(),
    };
  }

  /**
   * Smoke-mode fake WebContentsView (recording, never touches the GPU):
   * the ProfileViewManager's makeView under PHI_DESKTOP_SMOKE=1 — the
   * same no-real-GUI convention as the tray/hotkey gates: no real
   * WebContentsView or Session is ever constructed by the harness.
   */
  makeSmokeContentView(): WebContentsView {
    return {
      webContents: {
        on: () => {},
        loadURL: () => Promise.resolve(),
        close: () => {},
        focus: () => {},
        isDestroyed: () => false,
        setZoomMode: () => {},
        setZoomFactor: () => {},
      },
      setBounds: () => {},
      setVisible: () => {},
      destroy: () => {},
    } as unknown as WebContentsView;
  }

  /**
   * Smoke self-check: reports what the harness asserts and exits 0/1.
   * Runs only when PHI_DESKTOP_SMOKE=1.
   */
  async runSmokeChecks(win: BrowserWindow): Promise<void> {
    const result: Record<string, unknown> = {
      isBrowserWindow: win instanceof BrowserWindow,
    };
    try {
      const dom = (await win.webContents.executeJavaScript(`(() => {
      const header = document.querySelector('.app-header');
      const bodyArea = document.getElementById('body-area');
      return {
        title: document.title,
        header: !!header,
        headerDrag: header ? getComputedStyle(header).getPropertyValue('-webkit-app-region') : '',
        captionControls: !!document.querySelector('.caption-controls'),
        bodyArea: !!bodyArea,
        bodyAreaClass: bodyArea ? bodyArea.className : '',
      };
    })()`)) as {
        title: string;
        header: boolean;
        headerDrag: string;
        captionControls: boolean;
        bodyArea: boolean;
        bodyAreaClass: string;
      };
      result.title = win.getTitle();
      result.header = dom.header;
      result.headerDrag = dom.headerDrag;
      result.captionControls = dom.captionControls;
      result.bodyArea = dom.bodyArea;
      result.bodyAreaHasDesktopClass =
        dom.bodyAreaClass.includes('desktop-body-area');
      // The smoke run uses the normal argv (no --register-protocol /
      // --unregister-protocol); the CLI flags exit before any window.
      const smokeArgs = parseMainArgs(process.argv.slice(1));
      result.registrationNotExercised =
        !smokeArgs.registerProtocol && !smokeArgs.unregisterProtocol;
      // The smoke path returns before startTray(), so no real Tray is ever
      // instantiated by the harness.
      result.trayNotExercised = this.trayHandle === null;
      // The ready callback returns before the hotkey registration line in
      // smoke mode, so no real globalShortcut registration ever exists.
      result.hotkeyNotExercised = this.hotkeyRegistrations.length === 0;
      // Persistence proof: a controller at a scratch path under the OS temp
      // dir (never the real userData profiles.json); the payload reports
      // whether the JSON file exists on disk afterwards.
      result.controllerPersisted = false;
      try {
        const scratch = path.join(
          app.getPath('temp'),
          `phi-desktop-smoke-${Date.now()}-profiles.json`,
        );
        const smokeController = new Controller({
          persistPath: scratch,
          log: console.log,
        });
        smokeController.add('http://127.0.0.1:7070/');
        result.controllerPersisted = existsSync(scratch);
      } catch (err) {
        result.controllerPersisted = false;
        result.controllerPersistedError = String(err);
      }
      // The view manager runs on recording fakes (no real
      // WebContentsView/Session); viewsCreated/activeViewId prove the
      // wiring; railWidth/bodyLeftOffset/bodyTopOffset/railTopOffset/
      // headerHeight are the geometry literals.
      result.viewsCreated = this.profileViews?.viewsCreated() ?? 0;
      result.activeViewId = this.profileViews?.getActive() ?? null;
      result.railWidth = RAIL_WIDTH;
      result.bodyLeftOffset = RAIL_WIDTH;
      result.bodyTopOffset = HEADER_HEIGHT;
      result.railTopOffset = HEADER_HEIGHT;
      result.headerHeight = HEADER_HEIGHT;
      // Argv routing: classify this launch's positional args exactly like a
      // real launch, and dispatch the harness's deep-link test arg.
      const argvPayloads = classifyArgv(smokeArgs.positional);
      result.argvRouted = argvPayloads.length > 0;
      result.argvDeepLinkParsed = false;
      const deepLinkArg = argvPayloads.find((p) => p.kind === 'deep-link');
      if (deepLinkArg) {
        const parsed = parseDeepLink(deepLinkArg.value);
        result.argvDeepLinkParsed = parsed.ok;
        if (parsed.ok) dispatchDeepLink(win, parsed);
      }
      const ok =
        result.isBrowserWindow === true &&
        result.title === 'Phi' &&
        result.header === true &&
        result.headerDrag === 'drag' &&
        result.captionControls === true &&
        result.bodyArea === true &&
        result.bodyAreaHasDesktopClass === true &&
        result.argvRouted === true &&
        result.argvDeepLinkParsed === true &&
        result.registrationNotExercised === true &&
        result.trayNotExercised === true &&
        result.hotkeyNotExercised === true &&
        result.controllerPersisted === true &&
        result.viewsCreated === 1 &&
        result.activeViewId === '127-0-0-1-7070' &&
        result.railWidth === 72 &&
        result.bodyLeftOffset === 72 &&
        result.bodyTopOffset === 48 &&
        result.railTopOffset === 48 &&
        result.headerHeight === 48;
      console.log(`PHI_SMOKE_RESULT ${JSON.stringify(result)}`);
      app.exit(ok ? 0 : 1);
    } catch (err) {
      result.error = String(err);
      console.log(`PHI_SMOKE_RESULT ${JSON.stringify(result)}`);
      app.exit(1);
    }
  }

  /**
   * Phi-native application menu. Windows/Linux get no menu bar (the tray
   * and rail own those actions); macOS keeps a minimal Phi menu with Edit
   * and Window menus so standard clipboard (Cmd+C/V/X/A/Z) and system window
   * actions stay functional.
   */
  installAppMenu(): void {
    if (typeof app.setAboutPanelOptions === 'function') {
      app.setAboutPanelOptions({
        applicationName: 'phi-client',
        applicationVersion: app.getVersion(),
        copyright: 'Copyright © 2025-2026 Phi Contributors',
        credits:
          'Terminal multiplexer and browser-based control center for AI coding assistants.',
        authors: ['hypernewbie'],
        website: 'https://github.com/hypernewbie/phi',
        iconPath: path.join(here, '..', 'assets', 'icon.png'),
      });
    }
    this.rebuildAppMenu();
  }

  /**
   * Rebuilds the macOS application menu so the Content Zoom parent label
   * always shows the persisted percentage. Menu callbacks use the same
   * controller-owned global action as keyboard shortcuts and tray items.
   */
  private rebuildAppMenu(): void {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
      return;
    }
    const contentZoomPercent = this.getContentZoomPercent();
    const template: MenuItemConstructorOptions[] = [
      {
        label: 'phi-client',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          {
            label: `Content Zoom (${contentZoomPercent}%)`,
            submenu: [
              {
                label: 'Zoom In',
                accelerator: 'CmdOrCtrl+=',
                click: () => this.requestContentZoom('in'),
              },
              {
                label: 'Zoom Out',
                accelerator: 'CmdOrCtrl+-',
                click: () => this.requestContentZoom('out'),
              },
              {
                label: 'Actual Size (100%)',
                accelerator: 'CmdOrCtrl+0',
                enabled: contentZoomPercent !== CONTENT_ZOOM_DEFAULT_PERCENT,
                click: () => this.requestContentZoom('reset'),
              },
              { type: 'separator' },
              ...CONTENT_ZOOM_LEVELS.map((level) => ({
                label: `${level}%`,
                type: 'radio' as const,
                checked: contentZoomPercent === level,
                click: () => this.setContentZoomPercent(level),
              })),
            ],
          },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  createMainWindow(): BrowserWindow {
    if (
      process.platform === 'darwin' &&
      app.dock &&
      typeof app.dock.setIcon === 'function'
    ) {
      app.dock.setIcon(APP_ICON_PATH);
    }
    const win = new BrowserWindow({
      title: 'Phi',
      // The generated Phi icon; the tray keeps its own 16px asset (tray sizes differ).
      icon: APP_ICON_PATH,
      width: 1200,
      height: 800,
      // Frameless: the desktop uses its vendored .app-header (the same
      // DOM as the browser Phi header) as the native drag row, with
      // caption controls as in-flow children at the right edge.
      frame: false,
      // Narrow-width contract: at 800px and below, the full desktop
      // header (brand + workspace + action cluster + 138px caption lane
      // + 12px gaps) overruns the available width and the action cluster
      // clips. Below 720 the desktop can't keep caption, workspace, and
      // actions all legible at once; mobile rules below the 768px
      // breakpoint handle smaller widths.
      minWidth: 720,
      // Phi's base background token, so the first paint is not a white flash.
      backgroundColor: '#08080a',
      // The smoke harness verifies the loaded page; it needs no visible window.
      show: !SMOKE,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        preload: path.join(here, 'preload.js'),
      },
    });
    // Close-to-tray (default on): close hides the window instead of
    // quitting, keeping the retained views alive (hide() preserves
    // WebContentsView children). before-quit sets `quitting` so explicit
    // quits are never intercepted; child windows carry no close handler.
    win.on('close', (event) => {
      this.closeRailMenu();
      if (!this.quitting && (this.controller?.state().closeToTray ?? true)) {
        event.preventDefault();
        win.hide();
      } else if (!this.quitting) {
        // `closed` can be delayed by the native window server. Fence now so
        // launches cannot drain into a shell whose close has begun.
        this.beginWindowSessionTeardown(win);
      }
    });
    // Plain F11 toggles fullscreen on the BrowserWindow (any view — main
    // view, body views, picker). before-input-event fires per webContents,
    // so the toggle is installed on every desktop-owned surface (the
    // retained bodies install it via ProfileViewManager; the picker and
    // popups below install it on their own contents). Modified F11 chords
    // stay untouched; xterm.js does not claim plain F11.
    installFullscreenToggle(win.webContents, win);
    installReloadShortcut(
      win.webContents,
      () => {
        const activeId = this.profileViews?.getActive() ?? null;
        if (activeId !== null) {
          const view = this.profileViews?.getView(activeId) ?? null;
          if (view?.webContents && !view.webContents.isDestroyed())
            return view.webContents;
        }
        return win.webContents;
      },
      (ignoringCache) => this.profileViews?.reloadAll(ignoringCache),
    );
    installZoomShortcuts(win.webContents, (action) =>
      this.requestContentZoom(action),
    );
    // A sync-alert taskbar flash clears when the window regains focus; the
    // main view page also reflects the focus state (native dim-when-unfocused).
    win.on('focus', () => {
      if (!win.isDestroyed()) win.flashFrame(false);
      this.pushWindowState();
      this.hooks?.trigger('focus', true);
      if (this.railMenuWindow && !this.railMenuWindow.isDestroyed()) return;
      const activeId = this.profileViews?.getActive() ?? null;
      if (activeId !== null) {
        const view = this.profileViews?.getView(activeId) ?? null;
        if (view?.webContents && !view.webContents.isDestroyed()) {
          view.webContents.focus();
          if (typeof view.webContents.executeJavaScript === 'function') {
            void view.webContents
              .executeJavaScript(WAKE_PAGE_SCRIPT)
              .catch(() => {});
          }
        }
      }
    });
    win.on('blur', () => {
      this.pushWindowState();
      this.pushRailShortcuts(false);
      this.hooks?.trigger('blur', true);
    });
    // Electron does not guarantee a focus event when a hidden or minimized
    // window comes back (the window may already be its own focused window),
    // so showing or restoring it is an explicit wake cue too.
    win.on('show', () => {
      this.wakeActiveProfileView();
    });
    win.on('maximize', () => {
      this.hooks?.trigger('maximize');
    });
    win.on('unmaximize', () => {
      this.hooks?.trigger('unmaximize');
    });
    win.on('minimize', () => {
      this.hooks?.trigger('minimize');
    });
    win.on('restore', () => {
      this.hooks?.trigger('restore');
      // A hidden or minimized window skips the poll to keep its last
      // reading; on restore the reading is stale, so sample immediately
      // instead of letting the taskbar bar and header tier describe the
      // pre-minimize server for up to one full 10s tick.
      this.pollCpu();
      this.wakeActiveProfileView();
    });
    win.on('enter-full-screen', () => {
      this.notifyFullscreen(true);
    });
    win.on('leave-full-screen', () => {
      this.notifyFullscreen(false);
    });
    win.webContents.on('enter-html-full-screen', () => {
      this.notifyFullscreen(true);
    });
    win.webContents.on('leave-html-full-screen', () => {
      this.notifyFullscreen(false);
    });
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.key === 'Control') {
        this.pushRailShortcuts(input.type === 'keyDown');
      }
    });
    // The session builder installs its did-finish-load handler before this
    // local page starts loading, so launch payloads cannot race the preload.
    win.on('closed', () => {
      if (!this.quitting) this.beginWindowSessionTeardown(win);
    });
    return win;
  }

  /**
   * Boots the desktop host once the app is ready: window, tray, retained
   * views, rail renderer, intervals, hotkey, IPC receivers and the
   * lifecycle handlers. Never reached on the losing side of the
   * single-instance gate (that side quits at boot).
   */
  async start(singleInstance: SingleInstanceHandle): Promise<void> {
    app.on('before-quit', (event) => {
      // before-quit fires before windows close, so setting the flag here
      // lets every real quit (tray Quit, Cmd+Q, window-all-closed) through.
      this.quitting = true;
      this.petGeneration += 1;
      this.hooks?.trigger('quit', true);
      this.hooks?.destroy();
      this.hooks = null;
      // Stop the polls before the view teardown below (no pending probe or
      // executeJavaScript may outlive the retained views).
      if (this.healthInterval !== null) {
        clearInterval(this.healthInterval);
        this.healthInterval = null;
      }
      if (this.cpuInterval !== null) {
        clearInterval(this.cpuInterval);
        this.cpuInterval = null;
      }
      if (this.fileActionInterval !== null) {
        clearInterval(this.fileActionInterval);
        this.fileActionInterval = null;
      }
      // Unregister every active global hotkey, then tear the tray down (icon
      // removed).
      for (const reg of this.hotkeyRegistrations) reg.unregister();
      this.hotkeyRegistrations.length = 0;
      this.trayHandle?.close();
      this.trayHandle = null;
      this.petRunningUnsubscribe?.();
      this.petRunningUnsubscribe = null;
      this.petHandle?.stop();
      // Tear every retained view down before the app quits. The first
      // before-quit defers the quit until destroyAll() (and the rail view
      // teardown) completes, then re-quits; the guard flag keeps the
      // re-entrant before-quit from deferring again.
      if (this.profileViews && !this.viewsTornDown) {
        this.viewsTornDown = true;
        event.preventDefault();
        void this.profileViews.destroyAll().then(() => {
          // The rail view is NEVER hidden during the app's life; it is
          // removed only here, at quit, alongside the profile views
          // (WebContentsView teardown = webContents.close() + removeChildView).
          // Guard for mainWindow/contentView being torn down concurrently.
          if (this.railView) {
            try {
              if (!this.railView.webContents.isDestroyed())
                this.railView.webContents.close();
            } catch (err) {
              console.log(`phi-desktop: rail view close: ${String(err)}`);
            }
            try {
              if (
                this.mainWindow &&
                !this.mainWindow.isDestroyed() &&
                this.mainWindow.contentView
              ) {
                this.mainWindow.contentView.removeChildView(this.railView);
              }
            } catch (err) {
              console.log(`phi-desktop: rail view detach: ${String(err)}`);
            }
            this.railView = null;
          }
          app.quit();
        });
      }
    });
    app.on('window-all-closed', () => {
      // Non-macOS: quit here; before-quit tears the tray down.
      if (process.platform !== 'darwin') app.quit();
    });
    this.installAppMenu();
    const win = this.createMainWindow();
    this.mainWindow = win;
    this.sessionGeneration++;
    if (SMOKE) {
      // Smoke gate (the same no-real-GUI convention as the tray and hotkey
      // gates): the ProfileViewManager is built with a recording-fake
      // window and view factory — no real WebContentsView or Session is
      // ever constructed by the harness. One probe profile is registered
      // and activated so the payload can report viewsCreated/activeViewId.
      const fakeWin = {
        contentView: { addChildView: () => {} },
        getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
      } as unknown as BrowserWindow;
      this.profileViews = new ProfileViewManager({
        win: fakeWin,
        makeView: () => this.makeSmokeContentView(),
        defaultBounds: () => ({
          x: RAIL_WIDTH,
          y: HEADER_HEIGHT,
          width: 1200 - RAIL_WIDTH,
          height: 800 - HEADER_HEIGHT,
        }),
        railWidth: RAIL_WIDTH,
        getContentZoomPercent: () => CONTENT_ZOOM_DEFAULT_PERCENT,
        getLowPowerMode: () => this.controller?.getLowPowerMode() ?? false,
        onZoomAction: () => {},
        log: (msg) => console.log(`phi-desktop: views: ${msg}`),
      });
      this.profileViews.addProfile('127-0-0-1-7070', 'http://127.0.0.1:7070/');
      this.profileViews.setActive('127-0-0-1-7070');
      win.webContents.once('did-finish-load', () => {
        void this.runSmokeChecks(win);
      });
      void win.loadFile(path.join(here, '..', 'web', 'index.html'));
      return;
    }
    // The tray is built before the second-instance listener, so a second
    // launch that foregrounds the window always finds the tray ready.
    // Discover the optional desktop/pet package once at host start (the
    // tray's "Show pet" checkbox is enabled only when the probe succeeds).
    this.petRoot = discoverPetRoot(app, SMOKE);
    this.startTray();
    singleInstance.installListener();
    // The controller is built after the tray and the listener: a persisted,
    // non-secret profile store plus active/unread/health state.
    this.controller = new Controller({
      persistPath: `${app.getPath('userData')}/profiles.json`,
      log: (msg) => console.log(`phi-desktop: controller: ${msg}`),
    });
    this.seedObservedIdentityFromProfiles();
    this.hooks = new DesktopHooksManager((event) => this.getHookState(event));
    this.hooks.trigger('init');
    // Auto-enable low memory mode on <10GB RAM machines (default off, but massively aggro 1-tab).
    try {
      const { totalmem } = await import('node:os');
      const tenGB = 10 * 1024 * 1024 * 1024;
      // Only auto-enable if key was absent (fresh store) and RAM <10GB — preserve explicit user choice.
      const raw = (() => {
        try {
          return require('node:fs').readFileSync(
            `${app.getPath('userData')}/profiles.json`,
            'utf8',
          );
        } catch {
          return '';
        }
      })();
      const hasKey = raw.includes('lowMemoryMode');
      // The RAM heuristic is machine-dependent, so a test run on a small
      // laptop exercised a different code path than the same test on a
      // CI runner. The environment override pins the decision.
      const override = process.env.PHI_DESKTOP_LOW_MEMORY;
      const forcedOn = override === '1';
      const forcedOff = override === '0';
      const tooSmall = totalmem() < tenGB;
      // An explicit override wins over the stored preference and over the
      // heuristic: it is the caller stating the mode, not a guess.
      if (
        !forcedOff &&
        (forcedOn || (!hasKey && tooSmall)) &&
        !this.controller.getLowMemoryMode()
      ) {
        this.controller.setLowMemoryMode(true);
        console.log(
          `phi-desktop: auto-enabled low memory mode (RAM ${(totalmem() / 1024 / 1024 / 1024).toFixed(1)}GB <10GB)`,
        );
      }
    } catch {}
    // The first tray was constructed before the controller for boot ordering;
    // rebuild it now so persisted pet state and zoom are in the first usable snapshot.
    this.trayHandle?.rebuildMenu();
    // The application menu was installed before the controller for boot
    // ordering; rebuild it now so the persisted Content Zoom label is current.
    this.rebuildAppMenu();
    // Apply low-memory policy on boot if enabled
    if (this.controller.getLowMemoryMode()) this.applyLowMemoryMode(true);
    // Access-auth state — declared here (before any subscribe callback
    // can fire) so a synchronously-emitted active-changed event during
    // initial state doesn't trigger a ReferenceError trying to read
    // these bindings while they are still in the temporal dead zone.
    /** Monotonic counter incremented on every active-changed event.
     *  Captured into each pending (typed-unlock AND silent-body) at
     *  creation; checked at every await boundary inside
     *  `authenticateBodyView`. Without the epoch, an A→B→A rail
     *  switch during an in-flight body login would pass every
     *  activeId check (activeId returns A again) but the proof has
     *  already been injected into the B view — an ABA race. */
    let activeEpoch = 0;
    let pendingUnlock: {
      requestId: string;
      profileId: string;
      origin: string;
      abort: AbortController;
      epoch: number;
      generation: number;
      auth: AccessAuth;
    } | null = null;
    let unlockInFlight = false;
    let promptSuppressedFor: string | null = null;
    let accessAuth = this.watchBundles(new AccessAuth());
    /** Reinstalled for each fresh native shell; cancels its prior auth work. */
    const armAuthCancellation = (): void => {
      this.abortCurrentAuth = () => {
        activeEpoch++;
        pendingUnlock?.abort.abort();
        pendingUnlock = null;
      };
    };
    // Tray receiver wiring: active-changed -> setActiveProfile,
    // unread-changed -> setUnread, profiles-changed -> rebuildMenu;
    // syncTrayFromController() then pushes the store's pre-existing state
    // (the menu is rebuilt on the first profiles-changed after startup).
    this.controller.subscribe((event) => {
      const ctrl = this.controller;
      if (!ctrl) return;
      if (event.kind === 'active-changed') {
        const profile =
          ctrl.state().profiles.find((p) => p.id === event.id) ?? null;
        if (profile) this.trayHandle?.setActiveProfile(profile);
        this.syncDividersOnSwitch(event.id);
        // The retained-view switch follows the controller's active id (the
        // manager owns the view lifecycle — create/hide/show).
        this.profileViews?.setActive(event.id);
        // The window title follows the SELECTED profile only.
        this.refreshWindowTitle();
        // The header's hostname/project display follows the SELECTED server.
        this.pushActiveServer();
        // Deactivate the previous server's taskbar progress; the CPU poll
        // re-applies it from the newly selected view on its next tick.
        const current = this.liveMainWindow();
        if (current) current.setProgressBar(-1);
        // Cancels any in-flight access-auth prompt: the active origin
        // changed and the pending requestId is no longer for this
        // server. The renderer also closes any modal it had open.
        if (pendingUnlock !== null) {
          pendingUnlock.abort.abort();
          pendingUnlock = null;
          if (typeof sendBodyObscuring === 'function') sendBodyObscuring(false);
        }
        // A rail switch is the explicit retry gesture after dismissal.
        promptSuppressedFor = null;
        // Bump the epoch so any pending body-login (typed or silent) is
        // invalidated at its next await boundary. The active-changed
        // event above already ran setActive which fires the rail, but
        // the epoch is the cross-await guarantee against A→B→A races
        // (the activeId check alone is insufficient: it returns A
        // again after B, and the proof has already been injected into
        // the B view).
        activeEpoch++;
        if (this.controller?.getLowMemoryMode()) {
          this.applyLowMemoryMode(true);
        }
      } else if (event.kind === 'pet-enabled-changed') {
        this.trayHandle?.rebuildMenu();
        if (this.controller?.state().petEnabled) void this.startPet();
        else this.stopPet();
      } else if (event.kind === 'pet-idle-dwell-changed') {
        this.setPetIdleDwellFromController(event.dwellSeconds);
      } else if (event.kind === 'content-zoom-changed') {
        this.applyContentZoomToViews(event.percent);
        this.trayHandle?.rebuildMenu();
        this.rebuildAppMenu();
      } else if (event.kind === 'pet-zoom-changed') {
        // Renderer-originated zoom requests already receive their exact
        // controller result in pet-main; this subscription only refreshes
        // the tray snapshot and never echoes the event back to the renderer.
        this.refreshPetTrayForZoom(event);
        return;
      } else if (event.kind === 'low-power-changed') {
        this.trayHandle?.rebuildMenu();
        this.applyLowPowerMode(this.controller?.getLowPowerMode() ?? false);
      } else if (event.kind === 'low-memory-changed') {
        this.trayHandle?.rebuildMenu();
        this.applyLowMemoryMode(this.controller?.getLowMemoryMode() ?? false);
      } else if (
        event.kind === 'unread-changed' ||
        event.kind === 'profiles-changed' ||
        event.kind === 'health-changed' ||
        event.kind === 'close-to-tray-changed' ||
        event.kind === 'sync-alerts-changed'
      ) {
        if (event.kind === 'unread-changed') {
          this.trayHandle?.setUnread(event.id, event.n);
        }
        if (event.kind === 'profiles-changed') {
          this.seedObservedIdentityFromProfiles();
        }
        // The tray menu snapshots the profile list and the close-to-tray
        // checkbox at build time; rebuild it on every store mutation and
        // preference toggle (rebuildMenu only swaps the Menu).
        this.trayHandle?.rebuildMenu();
      }
      // Every controller mutation re-pushes the rail snapshot so the rail
      // renderer stays in sync.
      this.pushRailState();
      // A first activation appends a new profile view to the content view;
      // re-assert the rail's bounds and the active view's size.
      this.layoutCurrentSession();
    });
    this.syncTrayFromController();
    // Restore a previously-enabled pet on launch.
    if (this.controller.state().petEnabled) void this.startPet();
    // Retained per-profile views + rail renderer. The manager (src/views.ts)
    // owns the per-profile WebContentsView lifecycle (lazy creation,
    // retain-on-switch, hide-when-inactive, single shared persistent
    // session); the host loop drives it from active-changed events and
    // tears everything down on before-quit. The factories are closures
    // over `win` so defaultBounds() is re-read on every
    // setActive/onWindowResize (the window bounds change during use).
    const buildWindowSession = async (win: BrowserWindow): Promise<void> => {
      // A re-created window session starts with an empty identity map; seed
      // from the store again so stored server names and colors survive a
      // close/reopen (macOS) the same way they survive a cold restart.
      this.seedObservedIdentityFromProfiles();
      const generation = this.sessionGeneration;
      const isCurrent = (): boolean =>
        this.isCurrentWindowSession(win, generation);
      // Auth and coalescing state belong to this native shell. A late old
      // promise retains its old map/auth object and cannot clear or mutate
      // replacement-session state.
      accessAuth = this.watchBundles(new AccessAuth());
      this.configOpInFlight = new Map<string, Promise<unknown>>();
      this.bodyReauthInFlight = new Map<string, Promise<void>>();
      activeEpoch++;
      pendingUnlock = null;
      unlockInFlight = false;
      promptSuppressedFor = null;
      armAuthCancellation();
      const sharedSession = session.defaultSession;
      this.installClipboardPermissions(sharedSession);
      const embeddedSession =
        typeof session.fromPartition === 'function'
          ? session.fromPartition(EMBEDDED_PARTITION)
          : sharedSession;
      if (embeddedSession !== sharedSession) {
        this.installClipboardPermissions(embeddedSession);
        // Evict any HTTP disk cache left by older phi-client installs in the
        // persistent embedded partition so rebuilt/reinstalled bundles always
        // paint fresh assets on first boot (leaves cookies/localStorage intact).
        if (typeof embeddedSession.clearCache === 'function') {
          void embeddedSession.clearCache().catch(() => {});
        }
      }

      const transport = new EmbeddedTransport({
        embeddedDir: path.join(here, '..', 'embedded'),
        resolveProfile: (id) =>
          this.controller?.state().profiles.find((p) => p.id === id) ?? null,
        listProfiles: () => this.controller?.state().profiles ?? [],
        // The page holds no credential at all: every protected row of the
        // embedded request table is authorized here, through the same host
        // owner the main process uses, so one refresh handle has one owner.
        auth: accessAuth,
        // The server capability answer is a stable fact about a server:
        // persisting it keeps the FIRST flip to a server after a restart
        // as fast as every flip after it.
        compatCachePath: path.join(app.getPath('userData'), 'api-compat.json'),
      });
      this.embeddedTransport = transport;

      // The stored-credential replay runs AFTER the transport exists: it
      // marks each unlock as in flight so the embedded page waits for it
      // instead of asking for the password the user already gave.
      void this.bootstrapStoredCredentials(accessAuth, generation);

      // ONE access-auth session, shared by the main process and the
      // embedded page. The page's /api calls are proxied by this
      // transport, so a main-process unlock that never reached the proxy
      // left every page request unauthenticated - the page then asked for
      // the password again on the next flip. The provider pulls a cookie
      // the page's own login captured; the listener pushes the main
      // process's unlock into the proxy's jar.
      accessAuth.setCookieProvider((origin) =>
        transport.getCookieForOrigin(origin),
      );
      accessAuth.setOnCookieCaptured((origin, cookie) => {
        transport.setCookieForOrigin(
          origin,
          cookie.cookieName,
          cookie.cookieValue,
        );
      });

      try {
        (
          embeddedSession.protocol as unknown as {
            unhandle?: (s: string) => void;
          }
        )?.unhandle?.(EMBEDDED_SCHEME);
      } catch {}

      try {
        (
          embeddedSession.protocol as unknown as {
            handle?: (
              s: string,
              h: (req: Request) => Promise<Response>,
            ) => void;
          }
        )?.handle?.(EMBEDDED_SCHEME, (req) => transport.handleRequest(req));
      } catch {}

      transport.attachWebSocketHeaderBridge(
        embeddedSession as unknown as Parameters<
          typeof transport.attachWebSocketHeaderBridge
        >[0],
        () => this.profileViews?.getActiveView()?.webContents?.id ?? null,
      );

      const makeView = (origin: string): WebContentsView => {
        const view = new WebContentsView({
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            session:
              origin === EMBEDDED_ORIGIN ? embeddedSession : sharedSession,
          },
        });
        // Obsidian blank so reloads don't flashbang white for 1 frame
        try {
          (
            view as unknown as { setBackgroundColor?: (c: string) => void }
          ).setBackgroundColor?.('#08080a');
        } catch {}
        try {
          (
            view.webContents as unknown as {
              setBackgroundColor?: (c: string) => void;
            }
          ).setBackgroundColor?.('#08080a');
        } catch {}
        // The CPU poll resolves the selected server's view from this lookup
        // (the retained views are owned by ProfileViewManager).
        this.viewByOrigin.set(origin, view);
        // The normalized comparison origin: computed once per view so both
        // guard paths (window-open and will-navigate) compare the same
        // canonical origin string. The embedded shell keeps its own constant:
        // `new URL('phi-app://app').origin` is the string "null", which every
        // non-special URL shares, so it can never identify the shell.
        const allowedOrigin =
          origin === EMBEDDED_ORIGIN ? EMBEDDED_ORIGIN : new URL(origin).origin;
        const isSameServerOrigin = (
          target: URL,
          allowedOrigin: string,
        ): boolean => {
          if (target.origin === allowedOrigin) return true;
          if (allowedOrigin === EMBEDDED_ORIGIN) {
            const activeOrigin = this.controller
              ?.state()
              .profiles.find(
                (p) => p.id === this.controller?.state().activeId,
              )?.origin;
            if (activeOrigin) {
              try {
                if (target.origin === new URL(activeOrigin).origin) {
                  return true;
                }
              } catch {}
            }
          }
          const allowed = new URL(allowedOrigin);
          const isLoopback = (host: string): boolean =>
            host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
          return (
            target.protocol === allowed.protocol &&
            target.port === allowed.port &&
            isLoopback(target.hostname) &&
            isLoopback(allowed.hostname)
          );
        };
        // ONE navigation policy for this view: remote navigation stays limited
        // to this profile's own Phi origin, including its loopback fallback, and
        // the embedded shell to its own scheme and host.
        const isAllowedNavigation = (target: URL): boolean =>
          isAllowedNavigationTarget(target, allowedOrigin, (candidate) =>
            isSameServerOrigin(candidate, allowedOrigin),
          );
        const handOffExternal = (url: string): void => {
          try {
            const target = new URL(url);
            if (
              target.protocol === 'http:' ||
              target.protocol === 'https:' ||
              target.protocol === 'mailto:'
            ) {
              void shell.openExternal(url);
            }
          } catch {
            /* malformed URL: deny */
          }
        };
        const popupSize = (
          features: string,
        ): { width: number; height: number } => {
          const token = (name: string): number | null => {
            const m = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*(\\d+)`, 'i').exec(
              features,
            );
            return m ? Number(m[1]) : null;
          };
          return {
            width: token('width') ?? 860,
            height: token('height') ?? 1000,
          };
        };
        view.webContents.setWindowOpenHandler(({ url, features }) => {
          if (!isCurrent()) return { action: 'deny' };
          try {
            const target = new URL(url);
            const isInternalPopout =
              isAllowedNavigation(target) &&
              (target.pathname === '/md.html' ||
                target.pathname === '/config.html') &&
              Boolean(
                features &&
                  (features.includes('width=') || features.includes('phi-')),
              );
            if (isInternalPopout) {
              if (this.liveMainWindow()?.isFullScreen()) {
                return { action: 'deny' };
              }
              const size = popupSize(features);
              return {
                action: 'allow',
                createWindow: (options) => {
                  const child = new BrowserWindow({
                    ...options,
                    width: size.width,
                    height: size.height,
                    show: false,
                    webPreferences: {
                      ...options.webPreferences,
                      sandbox: true,
                      contextIsolation: true,
                      nodeIntegration: false,
                      webSecurity: true,
                      session:
                        origin === EMBEDDED_ORIGIN
                          ? embeddedSession
                          : sharedSession,
                    },
                  });
                  child.once('ready-to-show', () => {
                    if (isCurrent() && !child.isDestroyed()) child.show();
                  });
                  // A v2 popout has no cookie to inherit: install the same
                  // host bearer the body view uses. The embedded shell is
                  // refused by the exact-origin check.
                  this.installPopoutToken(
                    child.webContents,
                    origin,
                    accessAuth,
                    generation,
                    isCurrent,
                  );
                  attachNavGuard(
                    child.webContents,
                    isAllowedNavigation,
                    handOffExternal,
                  );
                  child.webContents.setWindowOpenHandler(
                    ({ url: childUrl }) => {
                      try {
                        const childTarget = new URL(childUrl);
                        if (
                          childTarget.protocol === 'http:' ||
                          childTarget.protocol === 'https:' ||
                          childTarget.protocol === 'mailto:'
                        ) {
                          void shell.openExternal(childUrl);
                        }
                      } catch {}
                      return { action: 'deny' };
                    },
                  );
                  installFullscreenToggle(child.webContents, child);
                  installReloadShortcut(child.webContents);
                  applyContentZoom(
                    child.webContents,
                    this.getContentZoomPercent(),
                  );
                  installZoomShortcuts(child.webContents, (action) =>
                    this.requestContentZoom(action),
                  );
                  this.sessionChildren.add(child);
                  this.contentPopups.add(child);
                  child.once('closed', () => {
                    this.sessionChildren.delete(child);
                    this.contentPopups.delete(child);
                    this.pushActiveServer();
                  });
                  return child.webContents;
                },
              };
            }
            if (
              target.protocol === 'http:' ||
              target.protocol === 'https:' ||
              target.protocol === 'mailto:'
            ) {
              void shell.openExternal(url);
            }
          } catch {
            /* deny malformed URLs */
          }
          return { action: 'deny' };
        });
        attachNavGuard(view.webContents, isAllowedNavigation, handOffExternal);
        // Rail-selection shortcuts: before-input-event runs in the browser
        // process, so a chord is caught before the renderer. The always-safe
        // digits (Ctrl+1/2/9) produce no PTY byte and switch synchronously.
        // The conditional chords (Ctrl+3..8, Tab/Shift+Tab) are live
        // terminal bytes, so they are never preventDefaulted; the terminal-
        // focus probe runs after the dispatch and switches only when the
        // page is not focused in a terminal.
        view.webContents.on('before-input-event', (event, input) => {
          if (!isCurrent()) return;
          if (input.key === 'Control') {
            this.pushRailShortcuts(input.type === 'keyDown');
          }
          if (input.type !== 'keyDown') return;
          if (!input.control || input.alt || input.meta) return;
          const ctrl = this.controller;
          if (!ctrl) return;
          const profiles = ctrl.state().profiles;
          const target = resolveRailChord(input, profiles.length);
          if (!target) return;
          const select = (): void => {
            try {
              if (target.kind === 'index') {
                ctrl.setActive(profiles[target.index].id);
                return;
              }
              const activeIdx = profiles.findIndex(
                (p) => p.id === ctrl.state().activeId,
              );
              const step = target.kind === 'next' ? 1 : -1;
              const base = activeIdx < 0 ? (step === 1 ? -1 : 0) : activeIdx;
              ctrl.setActive(
                profiles[(base + step + profiles.length) % profiles.length].id,
              );
            } catch (err) {
              console.log(
                `phi-desktop: rail select ${input.key}: ${String(err)}`,
              );
            }
          };
          if (
            target.kind === 'index' &&
            ALWAYS_SAFE_RAIL_CHORDS.has(input.key)
          ) {
            event.preventDefault();
            select();
            return;
          }
          void view.webContents.executeJavaScript(TERMINAL_FOCUS_SCRIPT).then(
            (raw) => {
              if (!isCurrent()) return;
              if (raw === true) return;
              select();
            },
            () => {},
          );
        });
        view.webContents.on('page-title-updated', (_event, title) => {
          if (!isCurrent()) return;
          this.onProfileTitleUpdated(view, origin, title);
          this.pollCpu();
          // The remote app titles its page only once the hostname/accent are
          // live, so identity observation rides this event; the rail snapshot
          // is repushed only after a real result.
          void this.observeProfileIdentity(view, origin).then((identity) => {
            if (!isCurrent()) return;
            if (identity !== null) {
              this.pushRailState();
              this.refreshWindowTitle();
              // The observed accent drives the header's chrome; re-push the
              // active server so the main view page picks it up.
              this.pushActiveServer();
            }
          });
        });
        // Fresh rail snapshot after a view finishes loading, plus the
        // desktop-local file-action listener install (executeJavaScript only
        // — no preload or IPC on remote origins).
        view.webContents.on('did-finish-load', () => {
          if (!isCurrent()) return;
          this.loadedViews.add(view);
          this.applyFullscreenToContents(view.webContents, win.isFullScreen());
          this.pushRailState();
          void view.webContents
            .executeJavaScript(INSTALL_FILE_ACTION_SCRIPT)
            .catch(() => {});
          const canonicalOrigin = (() => {
            // The embedded view's origin is the app, not a server: the
            // credential belongs to the server the page is showing.
            const serverOrigin =
              origin === EMBEDDED_ORIGIN ? this.activeServerOrigin() : origin;
            return toCanonicalAuthOrigin(serverOrigin) ?? serverOrigin;
          })();
          // A v2 bearer lives only in body memory, so every load needs it
          // again. The helper refuses the embedded shell and any frame that
          // is not the exact credential origin.
          this.installBodyToken(
            view.webContents,
            canonicalOrigin,
            accessAuth,
            generation,
          );
          const activeProfileId = this.controller?.state().activeId ?? null;
          void this.recoverFromViewLocalStorage(
            view,
            canonicalOrigin,
            activeProfileId,
          ).then(async (cred) => {
            if (cred && isCurrent()) {
              const verifierCopy = Buffer.from(cred.verifier);
              try {
                const res = await accessAuth.tryUnlockWithVerifier(
                  canonicalOrigin,
                  verifierCopy,
                );
                if (res.kind === 'ok' && isCurrent()) {
                  this.storedCredentials.set(canonicalOrigin, {
                    version: cred.version,
                    algorithm: cred.algorithm,
                    iterations: cred.iterations,
                    salt: Buffer.from(cred.salt),
                    verifier: Buffer.from(cred.verifier),
                  });
                  this.saveStoredCredentials();
                  if (
                    pendingUnlock &&
                    (pendingUnlock.origin === canonicalOrigin ||
                      toCanonicalAuthOrigin(pendingUnlock.origin) ===
                        canonicalOrigin)
                  ) {
                    const resolvedInfo = {
                      requestId: pendingUnlock.requestId,
                      origin: pendingUnlock.origin,
                      profileId: pendingUnlock.profileId,
                    };
                    pendingUnlock.abort.abort();
                    pendingUnlock = null;
                    sendBodyObscuring(false);
                    sendAuthResolved(resolvedInfo);
                  }
                  this.pushActiveServer();
                }
              } finally {
                verifierCopy.fill(0);
              }
            }
          });
          // A first activation can request header config before this body has
          // populated its workspace selector. Re-push the active server after
          // load so the main header reads this server's actual selected project.
          const state = this.controller?.state();
          const active = state?.profiles.find(
            (profile) => profile.id === state.activeId,
          );
          if (
            origin === EMBEDDED_ORIGIN ||
            active?.origin === origin ||
            (active && toCanonicalAuthOrigin(active.origin) === canonicalOrigin)
          ) {
            this.pushActiveServer();
          }
        });
        return view;
      };
      const defaultBounds = (): {
        x: number;
        y: number;
        width: number;
        height: number;
      } => {
        // WebContentsView bounds are relative to the window's CONTENT area,
        // so the content bounds drive the active view's size — never the
        // outer frame bounds. The retained bodies start below the main view
        // page's vendored header row (HEADER_HEIGHT) and sit right of the
        // rail gutter; the header is never covered.
        const b = win.getContentBounds();
        return {
          x: RAIL_WIDTH,
          y: HEADER_HEIGHT,
          width: b.width - RAIL_WIDTH,
          height: b.height - HEADER_HEIGHT,
        };
      };
      this.profileViews = new ProfileViewManager({
        win,
        makeView,
        defaultBounds,
        railWidth: RAIL_WIDTH,
        getContentZoomPercent: () => this.getContentZoomPercent(),
        getLowPowerMode: () => this.controller?.getLowPowerMode() ?? false,
        // macOS-only Dock safe-area trim on every body view (embedded
        // shell + legacy servers, single- and multi-tab): the composer
        // lifts off the window's bottom edge so an auto-hiding Dock
        // cannot steal the pointer from the bottom row.
        dockSafeArea: process.platform === 'darwin',
        onZoomAction: (action) => this.requestContentZoom(action),
        onFullscreenToggle: (next) => this.notifyFullscreen(next),
        log: (msg) => console.log(`phi-desktop: views: ${msg}`),
        singleTab: this.controller?.getLowMemoryMode() ?? false,
        embeddedOrigin: EMBEDDED_ORIGIN,
        onSingleTabSwitch: (id, origin) => {
          this.liveObservedIdentity.delete(id);
          // The router follows the page, never the click: no commit
          // here. The page claims /__phi/active when it has painted; a
          // boot load commits through the ticket below. The origin→view
          // map is bookkeeping, not routing, so it stays synchronous.
          const v = this.profileViews?.getView(id);
          if (v) {
            for (const [k, existing] of this.viewByOrigin.entries()) {
              if (existing === v && k !== EMBEDDED_ORIGIN && k !== origin) {
                this.viewByOrigin.delete(k);
              }
            }
            this.viewByOrigin.set(origin, v);
          }
          return {
            commit: () => transport.setActiveProfile(id),
            revert: () => transport.setActiveProfile(null),
            compat: transport.checkCompatibility(id),
            onSwitched: () => {
              if (this.controller?.state().activeId !== id) return;
              const view = this.profileViews?.getView(id);
              if (!view) return;
              void this.observeProfileIdentity(view, origin).then(() => {
                if (this.controller?.state().activeId !== id) return;
                this.pushRailState();
                this.refreshWindowTitle();
                this.pushActiveServer();
              });
            },
          };
        },
      });
      // Sync every persisted profile into the view manager so setActive
      // can find the origin to loadURL. Without this, setActive returns
      // silently (the profile was never registered with the manager).
      for (const p of this.controller?.state().profiles ?? []) {
        this.profileViews.addProfile(p.id, p.origin);
      }
      // A real close retains controller metadata, not native views: reload only
      // the persisted active profile in this new manager.
      this.profileViews.setActive(this.controller?.state().activeId || null);
      // The rail begins below the main view page's header row. Its top edge
      // sits at HEADER_HEIGHT so the vendored header is never overlapped by
      // a rail entry.
      const layoutRail = (): void => {
        if (
          isCurrent() &&
          this.railView?.webContents &&
          !this.railView.webContents.isDestroyed()
        ) {
          const b = win.getContentBounds();
          this.railView.setBounds({
            x: 0,
            y: HEADER_HEIGHT,
            width: RAIL_WIDTH,
            height: Math.max(0, b.height - HEADER_HEIGHT),
          });
        }
      };
      // Recomputes the two child regions (active profile body + rail) from
      // the content bounds. The main view page's header row occupies
      // y=0..HEADER_HEIGHT as the window's own webContents; the children
      // live below it.
      const layoutChildren = (): void => {
        if (!isCurrent()) return;
        this.profileViews?.onWindowResize();
        layoutRail();
      };
      this.layoutCurrentSession = layoutChildren;
      // Window resize: recompute the children from the content bounds.
      win.on('resize', () => {
        layoutChildren();
        if (isCurrent() && !win.isDestroyed()) {
          const isFs = win.isFullScreen();
          if (this.lastRecordedFullscreen !== isFs) {
            this.notifyFullscreen(isFs);
          }
        }
      });
      // Maximize/restore change the content bounds; the window-state icon follows.
      win.on('maximize', () => {
        if (!isCurrent()) return;
        layoutChildren();
        this.pushWindowState();
      });
      win.on('unmaximize', () => {
        if (!isCurrent()) return;
        layoutChildren();
        this.pushWindowState();
      });
      // Rail renderer: a never-hidden child view spanning the left rail
      // gutter (RAIL_WIDTH px), loading the local rail page
      // (renderer.html + renderer.js) via loadFile. Destroyed only at quit
      // (the before-quit teardown, alongside profileViews.destroyAll()). The
      // rail page is LOCAL and needs the typed preload bridge, so the preload
      // is attached to THIS view only; the makeView factory above stays
      // unpreloaded — remote profile origins never run the bridge.
      const rail = new WebContentsView({
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          preload: path.join(here, 'preload.js'),
          session: sharedSession,
        },
      });
      try {
        (
          rail as unknown as { setBackgroundColor?: (c: string) => void }
        ).setBackgroundColor?.('#08080a');
      } catch {}
      try {
        (
          rail.webContents as unknown as {
            setBackgroundColor?: (c: string) => void;
          }
        ).setBackgroundColor?.('#08080a');
      } catch {}
      this.railView = rail;
      this.trustedSessionSenders.add(rail.webContents);
      win.contentView.addChildView(rail);
      // Same macOS trim for the rail's own bottom row (the add button):
      // the safe area spans the full window bottom, body views + rail.
      if (process.platform === 'darwin') installDockSafeArea(rail.webContents);
      installZoomShortcuts(rail.webContents, (action) =>
        this.requestContentZoom(action),
      );
      rail.webContents.on('before-input-event', (_event, input) => {
        if (!isCurrent()) return;
        if (input.key === 'Control') {
          this.pushRailShortcuts(input.type === 'keyDown');
        }
      });
      // Re-apply the bounds once the page loads, then push a fresh rail
      // snapshot.
      rail.webContents.on('did-finish-load', () => {
        if (!isCurrent()) return;
        layoutRail();
        this.applyLowPowerToChrome(
          rail.webContents,
          this.controller?.getLowPowerMode() ?? false,
        );
        this.pushRailState();
      });
      layoutRail();
      try {
        await rail.webContents.loadFile(
          path.join(app.getAppPath(), 'dist', 'renderer.html'),
        );
      } catch (err) {
        console.log(`phi-desktop: rail loadFile failed: ${String(err)}`);
      }
      if (!isCurrent()) return;
      if (rail?.webContents && !rail.webContents.isDestroyed())
        this.pushRailState();
      // The main view page IS the window's own webContents (the vendored
      // header + caption controls + empty body area); the rail and the
      // retained profile views are the only child views. Push the current
      // window state and active server once the page is live.
      win.webContents.on('did-finish-load', () => {
        if (!isCurrent()) return;
        this.mainPageReady = true;
        this.applyLowPowerToChrome(
          win.webContents,
          this.controller?.getLowPowerMode() ?? false,
        );
        this.pushWindowState();
        this.pushActiveServer();
        this.drainLaunchPayloads();
      });
      // Install readiness before the local page can synchronously finish loading.
      void win.loadFile(path.join(here, '..', 'web', 'index.html'));
    };
    this.buildWindowSession = buildWindowSession;
    const initialBuild = buildWindowSession(win);
    this.sessionChain = initialBuild.then(
      () => undefined,
      () => undefined,
    );
    await initialBuild;
    /** Only local renderers owned by the current shell may mutate host state. */
    const isCurrentSessionSender = (
      event: IpcMainEvent | IpcMainInvokeEvent,
    ): boolean => {
      const current = this.liveMainWindow();
      return (
        current !== null &&
        (event.sender === current.webContents ||
          this.trustedSessionSenders.has(event.sender))
      );
    };
    const isMainViewSender = (event: IpcMainInvokeEvent): boolean => {
      const current = this.liveMainWindow();
      return current !== null && event.sender === current.webContents;
    };
    const isRailSender = (event: IpcMainEvent): boolean => {
      const current = this.liveMainWindow();
      const rail = this.railView;
      return (
        current !== null &&
        rail !== null &&
        !rail.webContents.isDestroyed() &&
        event.sender === rail.webContents
      );
    };
    // The rail is only 72px wide. Context menus live in a child window so
    // they can grow into the body area without being clipped by the rail
    // WebContentsView.
    ipcMain.on(
      'phi:open-rail-menu',
      (event, id: unknown, screenX: unknown, screenY: unknown) => {
        if (!isRailSender(event) && !isMainViewSender(event)) return;
        if (
          typeof id !== 'string' ||
          id === '' ||
          typeof screenX !== 'number' ||
          !Number.isFinite(screenX) ||
          typeof screenY !== 'number' ||
          !Number.isFinite(screenY)
        )
          return;
        this.openRailMenu(id, screenX, screenY);
      },
    );
    ipcMain.on('phi:close-rail-menu', (event) => {
      if (this.railMenuWindow?.webContents !== event.sender) return;
      this.closeRailMenu();
    });
    ipcMain.on('phi:rail-menu-size', (event, height: unknown) => {
      const menu = this.railMenuWindow;
      if (
        !menu ||
        menu.isDestroyed() ||
        event.sender !== menu.webContents ||
        typeof height !== 'number' ||
        !Number.isFinite(height) ||
        height <= 0
      )
        return;
      this.railMenuResize?.(height);
    });
    // Rail renderer click handler (window.electron.postSelectProfile):
    // activate the clicked profile.
    ipcMain.on('phi:select-profile', (event, id: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const ctrl = this.controller;
      if (!ctrl || typeof id !== 'string' || id === '') return;
      try {
        ctrl.setActive(id);
      } catch (err) {
        console.log(`phi-desktop: phi:select-profile ${id}: ${String(err)}`);
      }
    });
    // Activate the profile, then open its own hostname/session selector on
    // its retained view (the guarded #hostname-display click).
    ipcMain.on('phi:open-server-sessions', (event, id: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const ctrl = this.controller;
      if (!ctrl || typeof id !== 'string' || id === '') return;
      try {
        ctrl.setActive(id);
      } catch (err) {
        console.log(
          `phi-desktop: phi:open-server-sessions ${id}: ${String(err)}`,
        );
        return;
      }
      this.openServerSessions(id);
    });
    // A modal child window hosting the local picker.html form via loadFile
    // with the sandboxed preload.
    ipcMain.on('phi:open-picker', (event) => {
      if (!isCurrentSessionSender(event)) return;
      const parent = this.liveMainWindow();
      if (!parent) return;
      const picker = new BrowserWindow({
        width: 500,
        height: 420,
        parent,
        modal: true,
        show: false,
        resizable: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          preload: path.join(here, 'preload.js'),
        },
      });
      this.sessionChildren.add(picker);
      // Capture the WebContents now: reading picker.webContents inside
      // the 'closed' handler throws "Object has been destroyed".
      const pickerContents = picker.webContents;
      this.trustedSessionSenders.add(pickerContents);
      picker.once('closed', () => {
        this.sessionChildren.delete(picker);
        this.trustedSessionSenders.delete(pickerContents);
      });
      void picker.loadFile(path.join(here, 'picker.html'));
      installFullscreenToggle(picker.webContents, parent);
      installReloadShortcut(picker.webContents);
      installZoomShortcuts(picker.webContents, (action) =>
        this.requestContentZoom(action),
      );
      picker.once('ready-to-show', () => {
        if (!picker.isDestroyed()) picker.show();
      });
    });
    // controller.add validates the URL (an invalid URL or a same-host
    // conflict throws and is logged); the profile is registered with the
    // retained view manager, then activated.
    ipcMain.on('phi:add-server', (event, url: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const ctrl = this.controller;
      if (!ctrl || typeof url !== 'string' || url === '') return;
      try {
        const profile = ctrl.add(url);
        this.profileViews?.addProfile(profile.id, profile.origin);
        ctrl.setActive(profile.id);
        // Probe the newly added profile once (fire-and-forget, no polling)
        // so its rail health dot reflects a real /healthz result instead of
        // 'unknown'.
        void ctrl.updateHealth(realHealthChecker);
        event.sender.send('phi:add-server-result', { ok: true });
      } catch (err) {
        console.log(`phi-desktop: phi:add-server ${url}: ${String(err)}`);
        if (!event.sender.isDestroyed()) {
          event.sender.send('phi:add-server-result', {
            ok: false,
            message: String(err),
          });
        }
      }
    });
    ipcMain.handle('phi:copy-all-servers', (event) => {
      if (!isCurrentSessionSender(event)) return { ok: false, count: 0 };
      const ctrl = this.controller;
      if (!ctrl) return { ok: false, count: 0 };
      const profiles = ctrl.state().profiles;
      const urls = profiles.map((p) => p.origin);
      const text = urls.join('\n') + (urls.length > 0 ? '\n' : '');
      clipboard.writeText(text);
      return { ok: true, count: urls.length, text };
    });
    ipcMain.handle('phi:copy-server-url', (event, profileId: unknown) => {
      if (!isCurrentSessionSender(event)) return { ok: false };
      const ctrl = this.controller;
      if (!ctrl) return { ok: false };
      const id =
        typeof profileId === 'string' && profileId
          ? profileId
          : ctrl.state().activeId;
      const profile = ctrl.state().profiles.find((p) => p.id === id);
      if (!profile) return { ok: false };
      clipboard.writeText(profile.origin);
      return { ok: true, url: profile.origin };
    });
    ipcMain.handle('phi:add-servers', (event, urls: unknown) => {
      if (!isCurrentSessionSender(event))
        return { ok: false, added: 0, errors: ['Unauthorized'] };
      const ctrl = this.controller;
      if (!ctrl || !Array.isArray(urls))
        return { ok: false, added: 0, errors: ['Invalid payload'] };
      const added: string[] = [];
      const errors: string[] = [];
      for (const raw of urls) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        try {
          const profile = ctrl.add(trimmed);
          this.profileViews?.addProfile(profile.id, profile.origin);
          added.push(profile.id);
        } catch (err) {
          errors.push(`${trimmed}: ${String(err)}`);
        }
      }
      if (added.length > 0) {
        ctrl.setActive(added[added.length - 1]);
        void ctrl.updateHealth(realHealthChecker);
      }
      return { ok: added.length > 0, added: added.length, errors };
    });
    // Requires a nonempty profile id and a nonempty name; controller.rename
    // throws on unknown ids — logged, no reply channel.
    ipcMain.on('phi:rename-profile', (event, id: unknown, name: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const ctrl = this.controller;
      if (
        !ctrl ||
        typeof id !== 'string' ||
        id === '' ||
        typeof name !== 'string' ||
        name === ''
      )
        return;
      try {
        ctrl.rename(id, name);
      } catch (err) {
        console.log(`phi-desktop: phi:rename-profile ${id}: ${String(err)}`);
      }
    });
    // Requires a nonempty profile id; controller.remove throws on unknown
    // ids — logged, no reply channel. After the removal the retained views
    // follow the controller's (possibly new) active id explicitly:
    // setActive(activeId) when one remains, setActive(null) when the store
    // is empty (the controller's active-changed fallback to '' would not
    // clear the view manager).
    ipcMain.on('phi:remove-profile', (event, id: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const ctrl = this.controller;
      if (!ctrl || typeof id !== 'string' || id === '') return;
      const origin =
        ctrl.state().profiles.find((p) => p.id === id)?.origin ?? '';
      try {
        ctrl.remove(id);
      } catch (err) {
        console.log(`phi-desktop: phi:remove-profile ${id}: ${String(err)}`);
        return;
      }
      this.profileViews?.removeProfile(id);
      const activeId = ctrl.state().activeId;
      if (activeId !== '') this.profileViews?.setActive(activeId);
      else this.profileViews?.setActive(null);
      this.observedIdentity.delete(id);
      this.liveObservedIdentity.delete(id);
      this.observedCpu.delete(id);
      this.firedSyncKeys.delete(id);
      if (origin !== '') {
        this.viewByOrigin.delete(origin);
        const authOrigin = new URL(origin).origin;
        accessAuth.cancel(authOrigin);
        this.clearStoredCredential(authOrigin);
      }
    });
    ipcMain.on(
      'phi:reorder-profile',
      (event, id: unknown, beforeId: unknown) => {
        if (!isCurrentSessionSender(event)) return;
        const ctrl = this.controller;
        if (!ctrl || typeof id !== 'string' || id === '') return;
        if (
          beforeId !== null &&
          (typeof beforeId !== 'string' || beforeId === '')
        )
          return;
        try {
          ctrl.reorder(id, beforeId);
        } catch (err) {
          console.log(`phi-desktop: phi:reorder-profile ${id}: ${String(err)}`);
        }
      },
    );
    ipcMain.on('phi:reload-profile', (event, id: unknown) => {
      if (!isCurrentSessionSender(event)) return;
      const targetId = typeof id === 'string' && id !== '' ? id : undefined;
      if (targetId) this.liveObservedIdentity.delete(targetId);
      else if (this.controller) {
        this.liveObservedIdentity.delete(this.controller.state().activeId);
      }
      this.profileViews?.reloadActive(targetId);
    });
    ipcMain.on('phi:reload-all-servers', (event) => {
      if (!isCurrentSessionSender(event)) return;
      this.liveObservedIdentity.clear();
      this.profileViews?.reloadAll();
    });
    // Window-control IPC: only the main view page may drive the window;
    // any other sender (a remote profile origin, the rail, the picker) is
    // rejected.
    ipcMain.handle('phi:window-minimize', (event) => {
      const current = this.liveMainWindow();
      if (!current || !isMainViewSender(event)) return;
      current.minimize();
    });
    ipcMain.handle('phi:window-toggle-maximize', (event) => {
      const current = this.liveMainWindow();
      if (!current || !isMainViewSender(event)) return;
      if (current.isMaximized()) current.unmaximize();
      else current.maximize();
    });
    ipcMain.handle('phi:window-close', (event) => {
      const current = this.liveMainWindow();
      if (!current || !isMainViewSender(event)) return;
      current.close();
    });
    // The main view page resolves the ACTIVE server's /api/config through
    // the main process (a file:// page must not fetch a remote origin
    // directly; the path is pinned to /api/config and the sender is
    // validated).
    //
    // Access-auth flow: on a 401 from /api/config, the main process
    // validates the server's /api/auth/status (disabled / trusted /
    // unavailable). If trusted, a single in-flight `phi:auth-required`
    // push fires to the main view page; the modal shows up there, the
    // user types a password, the modal invokes `phi:auth-unlock` with
    // a paired requestId, the main process runs the PBKDF2/HMAC
    // handshake, captures the `phi_access_session` cookie (HttpOnly
    // only), retries /api/config, then closes the modal on success.
    // The renderer is responsible for hiding the active body view via
    // the `phi:body-obscuring` channel — a parent-page DOM modal
    // cannot paint above a child WebContentsView on its own.
    // Re-authenticate every saved origin from the on-disk credential
    // store (if one exists) BEFORE the first config poll. A returning
    // user with valid persisted credentials never sees the unlock
    // modal. Failures (server rotation, corrupted file, etc.) silently
    // fall back to a prompt on the first 401.
    const sendAuthRequired = (info: AuthRequired): void => {
      const current = this.liveMainWindow();
      if (
        info.generation !== this.sessionGeneration ||
        !current ||
        current.isDestroyed() ||
        !current.webContents ||
        current.webContents.isDestroyed()
      )
        return;
      current.webContents.send('phi:auth-required', info);
    };
    const sendBodyObscuring = (
      obscured: boolean,
      generation = this.sessionGeneration,
    ): void => {
      const current = this.liveMainWindow();
      if (
        generation !== this.sessionGeneration ||
        !current ||
        current.isDestroyed() ||
        !current.webContents ||
        current.webContents.isDestroyed()
      )
        return;
      current.webContents.send('phi:body-obscuring', obscured);
      this.profileViews?.setObscured(obscured);
    };
    const sendAuthResolved = (
      info: { requestId: string; origin: string; profileId?: string },
      generation = this.sessionGeneration,
    ): void => {
      const current = this.liveMainWindow();
      if (
        generation !== this.sessionGeneration ||
        !current ||
        current.isDestroyed() ||
        !current.webContents ||
        current.webContents.isDestroyed()
      )
        return;
      current.webContents.send('phi:auth-resolved', info);
    };
    /** Waits for one main-frame load without exposing a timer or callback to
     *  the remote page. Used both before the one-time login and after reload. */
    const waitForBodyLoad = (
      view: WebContentsView,
      reload: boolean,
    ): Promise<boolean> =>
      new Promise((resolve) => {
        const contents = view.webContents;
        if (contents.isDestroyed()) {
          resolve(false);
          return;
        }
        let settled = false;
        const finish = (loaded: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          contents.removeListener('did-finish-load', onLoaded);
          resolve(loaded);
        };
        const onLoaded = (): void => finish(true);
        const timer = setTimeout(() => finish(false), 10_000);
        contents.once('did-finish-load', onLoaded);
        if (reload) contents.reload();
      });

    /** Gives the active remote body its own independently-issued session
     *  after the user has unlocked the desktop header. Only a fresh,
     *  single-use challenge/proof pair enters that renderer; the password,
     *  verifier, and native-fetch cookie stay in the main process. Reloading
     *  then lets the browser's unchanged auth bootstrap observe its cookie,
     *  so it never asks the user for the same password a second time. */
    const authenticateBodyView = async (pending: {
      requestId: string;
      profileId: string;
      origin: string;
      abort: AbortController;
      epoch: number;
      generation: number;
      auth: AccessAuth;
    }): Promise<
      | { ok: true }
      | { ok: false; code: 'stale' | 'unavailable'; message: string }
    > => {
      const ctrl = this.controller;
      if (
        !ctrl ||
        ctrl.state().activeId !== pending.profileId ||
        pending.abort.signal.aborted ||
        pending.generation !== this.sessionGeneration
      ) {
        return { ok: false, code: 'stale', message: 'Prompt expired.' };
      }
      const profile =
        ctrl.state().profiles.find((p) => p.id === pending.profileId) ?? null;
      // In single-tab mode ONE embedded view serves every profile, so the
      // profile's own origin has no view of its own: the view manager
      // knows which view is the body for a profile.
      const view = profile
        ? (this.profileViews?.getView(profile.id) ??
          this.viewByOrigin.get(profile.origin))
        : null;
      if (!view?.webContents || view.webContents.isDestroyed()) {
        return {
          ok: false,
          code: 'unavailable',
          message: 'The server view is unavailable.',
        };
      }
      if (
        !this.loadedViews.has(view) &&
        !(await waitForBodyLoad(view, false))
      ) {
        return {
          ok: false,
          code: 'unavailable',
          message: 'The server view did not finish loading.',
        };
      }
      if (pending.generation !== this.sessionGeneration)
        return { ok: false, code: 'stale', message: 'Prompt expired.' };
      // A selected v2 session has no cookie and no verifier: install the
      // host bearer into the trusted body view instead of a v1 proof. The
      // body keeps it in memory, so this runs again after every load.
      if (pending.auth.getSelectedProtocol(pending.origin) === 'v2') {
        const canonical =
          toCanonicalAuthOrigin(pending.origin) ?? pending.origin;
        const target = resolveV2BodyAuthTarget(
          view.webContents.getURL(),
          canonical,
        );
        // The embedded shell holds no page credential. Complete its pending
        // bootstrap through the token-free bridge instead of installing one.
        if (target === 'embedded') {
          if (
            pending.abort.signal.aborted ||
            (pendingUnlock !== null && pendingUnlock !== pending) ||
            pending.epoch !== activeEpoch ||
            pending.generation !== this.sessionGeneration ||
            ctrl.state().activeId !== pending.profileId ||
            !pending.auth.hasToken(pending.origin)
          ) {
            return { ok: false, code: 'stale', message: 'Prompt expired.' };
          }
          let accepted = false;
          try {
            accepted =
              (await view.webContents.executeJavaScript(
                'window.phiAccessAuth?.completeHostSession?.()',
              )) === true;
          } catch {
            // The existing coalesced retry handles a slow or replaced body.
          }
          if (
            pending.abort.signal.aborted ||
            (pendingUnlock !== null && pendingUnlock !== pending) ||
            pending.epoch !== activeEpoch ||
            pending.generation !== this.sessionGeneration ||
            ctrl.state().activeId !== pending.profileId ||
            !pending.auth.hasToken(pending.origin) ||
            view.webContents.isDestroyed() ||
            resolveV2BodyAuthTarget(view.webContents.getURL(), canonical) !==
              'embedded'
          ) {
            return { ok: false, code: 'stale', message: 'Prompt expired.' };
          }
          if (!accepted) {
            return {
              ok: false,
              code: 'unavailable',
              message: 'The server view did not accept the session.',
            };
          }
          return { ok: true };
        }
        const token = pending.auth.getToken(pending.origin);
        // The load wait above can span a rail switch, a cancellation, or a
        // session teardown. Reapply every foreground guard before the
        // renderer mutation, not only after it.
        if (
          !token ||
          this.bodyTokens.get(canonical) !== token ||
          pending.abort.signal.aborted ||
          (pendingUnlock !== null && pendingUnlock !== pending) ||
          pending.epoch !== activeEpoch ||
          pending.generation !== this.sessionGeneration ||
          ctrl.state().activeId !== pending.profileId
        ) {
          return { ok: false, code: 'stale', message: 'Prompt expired.' };
        }
        // The injected script repeats this check; refusing first keeps the
        // bearer out of a redirected or unrelated frame entirely.
        if (target !== 'exact') {
          return {
            ok: false,
            code: 'unavailable',
            message: 'The server view is not the authenticated origin.',
          };
        }
        // Only the asset cookie accompanies the memory install: the refresh
        // handle stays host-side, so the body can stream assets and can never
        // rotate its own session.
        this.installBodyAssetCookie(view.webContents, canonical, pending.auth);
        let status: unknown;
        try {
          status = await view.webContents.executeJavaScript(
            bodyAuthTokenScript(token, canonical),
          );
        } catch {
          return {
            ok: false,
            code: 'unavailable',
            message: 'Unable to authenticate the server view.',
          };
        }
        if (
          pending.abort.signal.aborted ||
          pending.auth.getToken(canonical) !== token ||
          (pendingUnlock !== null && pendingUnlock !== pending) ||
          pending.epoch !== activeEpoch ||
          pending.generation !== this.sessionGeneration ||
          ctrl.state().activeId !== pending.profileId
        ) {
          return { ok: false, code: 'stale', message: 'Prompt expired.' };
        }
        if (status !== 200) {
          return {
            ok: false,
            code: 'unavailable',
            message: 'The server view did not accept the session.',
          };
        }
        return { ok: true };
      }
      const login = await pending.auth.createLoginProof(
        pending.origin,
        pending.abort.signal,
      );
      if (login.kind === 'stale')
        return { ok: false, code: 'stale', message: login.message };
      if (login.kind === 'unavailable') {
        return { ok: false, code: 'unavailable', message: login.message };
      }
      // `pendingUnlock` is null on the silent re-auth path (no user prompt
      // is active). The active-id check below still aborts on a rail switch
      // (the active-changed handler nulls pendingUnlock and clears state),
      // so the only behaviour change vs the typed-unlock path is that the
      // silent path passes through when no prompt is in flight. The
      // epoch check is the cross-await guarantee against A→B→A ABA
      // races (activeId returns A again after B but the proof has
      // already been injected into the B view).
      if (
        (pendingUnlock !== null && pendingUnlock !== pending) ||
        pending.epoch !== activeEpoch ||
        pending.generation !== this.sessionGeneration ||
        ctrl.state().activeId !== pending.profileId
      ) {
        return { ok: false, code: 'stale', message: 'Prompt expired.' };
      }
      if (login.kind === 'ok') {
        let status: unknown;
        try {
          status = await view.webContents.executeJavaScript(
            bodyAuthLoginScript(login.challenge, login.proof),
          );
        } catch {
          return {
            ok: false,
            code: 'unavailable',
            message: 'Unable to authenticate the server view.',
          };
        }
        if (status !== 200) {
          return {
            ok: false,
            code: 'unavailable',
            message: 'The server view did not accept the session.',
          };
        }
      }
      if (
        (pendingUnlock !== null && pendingUnlock !== pending) ||
        pending.epoch !== activeEpoch ||
        pending.generation !== this.sessionGeneration ||
        ctrl.state().activeId !== pending.profileId
      ) {
        return { ok: false, code: 'stale', message: 'Prompt expired.' };
      }
      let inPageHandled = false;
      if (this.profileViews?.isSingleTab()) {
        inPageHandled = Boolean(
          await view.webContents
            .executeJavaScript(
              switchToScript(pending.profileId, pending.origin),
            )
            .catch(() => false),
        );
      }
      if (!inPageHandled) {
        if (!(await waitForBodyLoad(view, true))) {
          return {
            ok: false,
            code: 'unavailable',
            message: 'The authenticated server view did not reload.',
          };
        }
      }
      if (
        (pendingUnlock !== null && pendingUnlock !== pending) ||
        pending.epoch !== activeEpoch ||
        pending.generation !== this.sessionGeneration ||
        ctrl.state().activeId !== pending.profileId
      ) {
        return { ok: false, code: 'stale', message: 'Prompt expired.' };
      }
      return { ok: true };
    };

    /** Silently re-login + reload the active body view using the verifier
     *  cached by AccessAuth after a successful main-process re-auth. The
     *  body's Chromium shared-session cookie is stale after a backend
     *  restart even though the main-process jar was just refreshed; this
     *  re-runs the same one-time challenge/proof handshake the typed-
     *  unlock path uses, without ever opening a modal. Reuses
     *  authenticateBodyView with a synthetic pending (no requestId,
     *  fresh abort controller) — the relaxed `pendingUnlock !== null &&
     *  pendingUnlock !== pending` check inside authenticateBodyView lets
     *  the silent path through while the active-id check still aborts on
     *  a rail switch. */
    const silentBodyReauth = async (
      auth: AccessAuth,
      origin: string,
      profileId: string,
      generation: number,
    ): Promise<
      | { ok: true }
      | { ok: false; code: 'stale' | 'unavailable'; message: string }
    > => {
      if (generation !== this.sessionGeneration)
        return { ok: false, code: 'stale', message: 'Session expired.' };
      return authenticateBodyView({
        requestId: '',
        profileId,
        origin,
        abort: new AbortController(),
        epoch: activeEpoch,
        generation,
        auth,
      });
    };

    /** Per-origin coalescing for the full config fetch + reauth +
     *  retry sequence. Two concurrent 10s polls for the same origin
     *  would otherwise race: both send the stale cookie, both get
     *  401, both call `fetchConfig`'s `this.cookies.delete(origin)`
     *  — the second poll deletes the FIRST poll's freshly-installed
     *  cookie S1. The outer retry then sees no cookie, gets 401, and
     *  the silent re-auth's outer code clears a valid stored
     *  credential and prompts. Joining the in-flight Promise prevents
     *  the second fetchConfig from issuing until the first finishes.
     *  Cleared when the operation resolves. */
    /** Independent body-reauth retry chain. silentBodyReauth can fail
     *  for transient reasons (the body view tearing down from a
     *  server restart); the next config poll uses the fresh main
     *  cookie so it never re-enters the 401 branch and the body
     *  would otherwise stay stuck on its own auth UI. Up to 3
     *  attempts with 2s/4s/6s backoff. Per-origin dedup; cleared when
     *  the chain resolves. */
    /** Fire-and-forget body-reauth retry with backoff. Coalesces
     *  concurrent requests for the same origin. Stops early when
     *  the active profile switches away from this origin. */
    const scheduleBodyReauthRetry = (
      auth: AccessAuth,
      origin: string,
      profileId: string,
      generation: number,
    ): void => {
      const bodyOps = this.bodyReauthInFlight;
      const existing = bodyOps.get(origin);
      if (existing) return;
      const p = (async (): Promise<void> => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) {
            await new Promise((r) => setTimeout(r, 2000 * (attempt - 1)));
          }
          if (
            generation !== this.sessionGeneration ||
            this.controller?.state().activeId !== profileId
          )
            return;
          const result = await silentBodyReauth(
            auth,
            origin,
            profileId,
            generation,
          );
          if (result.ok) return;
          console.log(
            `phi-desktop: silent body reauth retry ${attempt}/3 ${origin}: ${result.message}`,
          );
        }
      })();
      bodyOps.set(origin, p);
      p.finally(() => bodyOps.delete(origin));
    };

    ipcMain.handle('phi:server-config', async (event, id?: unknown) => {
      if (!isMainViewSender(event)) return null;
      const ctrl = this.controller;
      if (!ctrl) return null;
      const st = ctrl.state();
      const active = st.profiles.find((p) => p.id === st.activeId) ?? null;
      if (!active) return null;
      if (id != null && id !== active.id) return null;
      const origin = new URL(active.origin).origin;
      // Coalesce concurrent calls for the same origin. The handler
      // does a racy fetchConfig (which deletes the cookie on 401)
      // before any per-call gate could run; the outer coalescing
      // prevents two stale fetches from both clobbering a
      // freshly-installed cookie.
      const configOpInFlight = this.configOpInFlight;
      const cached = configOpInFlight.get(origin);
      if (cached !== undefined) return cached;
      const auth = accessAuth;
      const promise = (async (): Promise<unknown> => {
        const capture = {
          profileId: active.id,
          origin,
          generation: this.sessionGeneration,
          epoch: activeEpoch,
          ts: Date.now(),
        };
        const isCurrentCapture = () =>
          capture.generation === this.sessionGeneration &&
          capture.epoch === activeEpoch &&
          ctrl.state().activeId === capture.profileId;
        // Renew a bundled v2 credential before this poll when its access
        // expiry is near. The owner coalesces callers onto one request, so a
        // reload racing a poll never consumes the same handle twice, and a v1
        // session is untouched. The due check is synchronous: an origin with
        // no bundle keeps this poll's existing timing exactly.
        if (auth.renewalDue(origin)) {
          await auth.renewIfDue(origin);
          if (!isCurrentCapture()) return null;
        }
        const result = await auth.fetchConfig(origin);
        if (!isCurrentCapture()) return null;
        // A config response for the outgoing server must never repaint the
        // header after the rail has switched to another profile.
        if (ctrl.state().activeId !== capture.profileId) return null;
        const syncConfigIdentity = (
          cfg: Record<string, unknown> | null | undefined,
        ) => {
          if (!cfg || typeof cfg !== 'object') return;
          const rawHost =
            typeof cfg.hostname === 'string'
              ? normalizeObservedHostname(cfg.hostname)
              : '';
          if (!rawHost) return;
          const rawTheme =
            typeof cfg.theme_color === 'string' ? cfg.theme_color.trim() : '';
          const existing = this.observedIdentity.get(capture.profileId);
          this.observedIdentity.set(capture.profileId, {
            hostname: rawHost,
            accent: existing?.accent || '',
            themeColor: rawTheme || existing?.themeColor || '',
          });
          this.liveObservedIdentity.add(capture.profileId);
          ctrl.updateServerStatus(capture.profileId, {
            hostname: rawHost,
            ...(rawTheme ? { themeColor: rawTheme } : {}),
          });
        };
        if (result.kind === 'ok') {
          syncConfigIdentity(
            result.config as unknown as Record<string, unknown>,
          );
          // A successful config request proves the bearer; a restored
          // token that was still unvalidated may now reach the body once.
          if (auth.getSelectedProtocol(origin) === 'v2') {
            const token = auth.getToken(origin);
            if (token && this.bodyTokens.get(origin) !== token) {
              this.bodyTokens.set(origin, token);
              this.reinstallBodyToken(origin, auth, capture.generation);
            }
          }
          if (
            pendingUnlock &&
            (pendingUnlock.origin === origin ||
              toCanonicalAuthOrigin(pendingUnlock.origin) === origin)
          ) {
            const resolvedInfo = {
              requestId: pendingUnlock.requestId,
              origin: pendingUnlock.origin,
              profileId: pendingUnlock.profileId,
            };
            pendingUnlock.abort.abort();
            pendingUnlock = null;
            sendBodyObscuring(false);
            sendAuthResolved(resolvedInfo);
          }
          return result.config;
        }
        if (result.kind === 'unavailable') return null;
        // result.kind === 'unauthorized': the server requires access.
        // A selected v2 client never falls back to the legacy cookie or
        // verifier recovery paths: only a fresh v2 password may replace a
        // rejected bearer.
        const v2Selected = auth.getSelectedProtocol(origin) === 'v2';
        // Keep a newer token installable if this 401 belonged to an older
        // request; only a currently absent token loses body readiness.
        if (v2Selected && auth.getToken(origin) === null) {
          this.bodyTokens.delete(origin);
        }
        // If the active body view is already loaded and authenticated (e.g. via browser session/localStorage),
        // read the rendered config directly from its DOM/fetch so the desktop TBAR syncs without a redundant prompt.
        const bodyView =
          this.profileViews?.getView(active.id) ??
          this.viewByOrigin.get(active.origin) ??
          this.viewByOrigin.get(origin);
        if (
          !v2Selected &&
          bodyView?.webContents &&
          !bodyView.webContents.isDestroyed()
        ) {
          try {
            const recovered = await this.recoverFromViewLocalStorage(
              bodyView,
              origin,
              active.id,
            );
            if (recovered) {
              const verifierCopy = Buffer.from(recovered.verifier);
              let unlock: Awaited<
                ReturnType<typeof auth.tryUnlockWithVerifier>
              > | null = null;
              try {
                unlock = await auth.tryUnlockWithVerifier(origin, verifierCopy);
              } finally {
                verifierCopy.fill(0);
              }
              if (
                isCurrentCapture() &&
                unlock?.kind === 'ok' &&
                unlock.config
              ) {
                syncConfigIdentity(
                  unlock.config as unknown as Record<string, unknown>,
                );
                this.storedCredentials.set(origin, {
                  version: recovered.version,
                  algorithm: recovered.algorithm,
                  iterations: recovered.iterations,
                  salt: Buffer.from(recovered.salt),
                  verifier: Buffer.from(recovered.verifier),
                });
                this.saveStoredCredentials();
                if (
                  pendingUnlock &&
                  (pendingUnlock.origin === origin ||
                    toCanonicalAuthOrigin(pendingUnlock.origin) === origin)
                ) {
                  const resolvedInfo = {
                    requestId: pendingUnlock.requestId,
                    origin: pendingUnlock.origin,
                    profileId: pendingUnlock.profileId,
                  };
                  pendingUnlock.abort.abort();
                  pendingUnlock = null;
                  sendBodyObscuring(false);
                  sendAuthResolved(resolvedInfo);
                }
                return unlock.config;
              }
            }
          } catch {
            /* localStorage recovery failed; try DOM read */
          }
          try {
            const remoteConfig = (await bodyView.webContents.executeJavaScript(
              READ_REMOTE_CONFIG_SCRIPT,
            )) as {
              hostname?: string;
              workspaces?: string[];
              active_cwd?: string;
              theme_color?: string;
              __phiProfile?: string;
            } | null;
            if (
              isCurrentCapture() &&
              remoteConfig &&
              (!remoteConfig.__phiProfile ||
                remoteConfig.__phiProfile === capture.profileId) &&
              Array.isArray(remoteConfig.workspaces) &&
              remoteConfig.workspaces.length > 0
            ) {
              const { __phiProfile: _ignored, ...cleanConfig } = remoteConfig;
              syncConfigIdentity(
                cleanConfig as unknown as Record<string, unknown>,
              );
              if (
                pendingUnlock &&
                (pendingUnlock.origin === origin ||
                  toCanonicalAuthOrigin(pendingUnlock.origin) === origin)
              ) {
                const resolvedInfo = {
                  requestId: pendingUnlock.requestId,
                  origin: pendingUnlock.origin,
                  profileId: pendingUnlock.profileId,
                };
                pendingUnlock.abort.abort();
                pendingUnlock = null;
                sendBodyObscuring(false);
                sendAuthResolved(resolvedInfo);
              }
              return cleanConfig;
            }
          } catch {
            /* body view not ready; proceed to auth flow */
          }
        }
        // Re-check the visit as well as the profile, including A→B→A.
        if (!isCurrentCapture()) return null;
        // A selected v2 origin asks only whether the server is protected:
        // its legacy v1 KDF metadata is irrelevant and may even be outside
        // the v1 client's accepted bounds. The v1 path keeps the trusted
        // status check it always had.
        const status = v2Selected
          ? await auth
              .discoverStatus(
                origin,
                pendingUnlock === null ? undefined : pendingUnlock.abort.signal,
              )
              .catch(() => null)
          : await auth
              .fetchStatus(
                origin,
                pendingUnlock === null ? undefined : pendingUnlock.abort.signal,
              )
              .catch(() => null);
        if (!isCurrentCapture() || status === null) return null;
        if (status.kind === 'no-auth' || status.kind === 'disabled') {
          // Server reports no auth protection — the unlock is moot.
          const cfg = await auth.fetchConfig(origin).catch(() => null);
          if (!isCurrentCapture()) return null;
          if (cfg?.kind === 'ok') {
            if (
              pendingUnlock &&
              (pendingUnlock.origin === origin ||
                toCanonicalAuthOrigin(pendingUnlock.origin) === origin)
            ) {
              const resolvedInfo = {
                requestId: pendingUnlock.requestId,
                origin: pendingUnlock.origin,
                profileId: pendingUnlock.profileId,
              };
              pendingUnlock.abort.abort();
              pendingUnlock = null;
              sendBodyObscuring(false);
              sendAuthResolved(resolvedInfo);
            }
            return cfg.config;
          }
          return null;
        }
        if (status.kind === 'unavailable') return null;
        // status.kind === 'trusted': server asks for a password. Attempt a
        // silent re-auth from the persisted verifier first — a backend
        // restart wipes in-memory sessions server-side (auth.go keeps the
        // session map in process memory, so any returning client must
        // re-authenticate), and the verifier on disk is exactly the secret
        // that lets us do that without a prompt. Only when no valid
        // credential exists (or the server rotated the salt) do we fall
        // through to the modal below. A selected v2 origin never recovers
        // a v1 credential here.
        const cred = v2Selected ? null : this.getOrRecoverCredential(origin);
        if (
          status.kind === 'trusted' &&
          !v2Selected &&
          cred !== null &&
          !unlockInFlight &&
          promptSuppressedFor !== origin
        ) {
          // Conservative: compare the server's CURRENT salt/iterations
          // against the stored credential so a confirmed rotation
          // clears it, but a transient network blip (status fetch
          // throws, retry needed) keeps it intact for the next
          // attempt. The outer handler already established `status`
          // is `trusted`, so we can compare against it directly
          // instead of re-fetching.
          const trustMatches =
            status.iterations === cred.iterations &&
            status.salt.equals(cred.salt);
          let unlock: Awaited<
            ReturnType<typeof auth.tryUnlockWithVerifier>
          > | null = null;
          if (trustMatches) {
            const verifierCopy = Buffer.from(cred.verifier);
            // The page may be polling this origin right now. Mark the
            // unlock as in flight so the proxy waits for it instead of
            // answering "not authenticated" mid-unlock.
            this.embeddedTransport?.beginAuth(origin);
            try {
              unlock = await auth.tryUnlockWithVerifier(origin, verifierCopy);
            } finally {
              verifierCopy.fill(0);
              this.embeddedTransport?.endAuth(origin);
            }
          }
          if (!isCurrentCapture()) return null;
          if (unlock?.kind === 'ok' && ctrl.state().activeId === active.id) {
            // Main-process cookie is fresh; the body's Chromium cookie
            // is still stale, so silently re-login + reload it via the
            // verifier cached in AccessAuth.lastVerifier (the typed
            // password never enters the renderer — the trust model is
            // unchanged).
            const bodyResult = await silentBodyReauth(
              auth,
              origin,
              active.id,
              capture.generation,
            );
            if (!bodyResult.ok) {
              console.log(
                `phi-desktop: silent body reauth ${origin}: ${bodyResult.message}`,
              );
              // The next config poll uses the fresh main cookie and
              // never re-enters the 401 branch, so the body would
              // otherwise stay stuck on its own auth UI. Schedule an
              // independent retry with backoff (coalesced per origin).
              scheduleBodyReauthRetry(
                auth,
                origin,
                active.id,
                capture.generation,
              );
            }
            const retry = await auth.fetchConfig(origin);
            if (isCurrentCapture()) {
              if (retry.kind === 'ok') {
                if (
                  pendingUnlock &&
                  (pendingUnlock.origin === origin ||
                    toCanonicalAuthOrigin(pendingUnlock.origin) === origin)
                ) {
                  const resolvedInfo = {
                    requestId: pendingUnlock.requestId,
                    origin: pendingUnlock.origin,
                    profileId: pendingUnlock.profileId,
                  };
                  pendingUnlock.abort.abort();
                  pendingUnlock = null;
                  sendBodyObscuring(false);
                  sendAuthResolved(resolvedInfo);
                }
                return retry.config;
              }
              // Do NOT clear stored credential on session-level 401 retry:
              // Session validation failure is not proof that the verifier is invalid.
              return null;
            } else {
              return null;
            }
          } else if (!trustMatches) {
            // Confirmed salt/iteration rotation — the stored verifier
            // is for an old password. Clear so the prompt that
            // follows re-seeds with the current trust settings.
            this.clearStoredCredential(origin);
          } else if (unlock && unlock.kind === 'invalid-password') {
            // The server EVALUATED the HMAC and rejected it: the
            // stored verifier is bad. (rate-limited is NOT a proof
            // rejection — auth.go returns 429 before consuming the
            // challenge, keyed by client IP, so a prior unrelated
            // failed attempt can cause it. Clearing on rate-limit
            // would destroy a valid credential; the next poll or the
            // outer modal will re-evaluate.)
            this.clearStoredCredential(origin);
          }
          // else: trustMatches && (unlock null because the verifier
          // path threw / returned a transient unavailable/stale) —
          // keep the credential and fall through to the modal. The
          // prompt path will retry; if the server is actually
          // unreachable it surfaces 'unavailable' which the renderer
          // never paints as a real prompt.
        }
        if (!isCurrentCapture()) return null;
        if (pendingUnlock !== null) {
          if (
            (pendingUnlock.origin === origin ||
              toCanonicalAuthOrigin(pendingUnlock.origin) === origin) &&
            pendingUnlock.profileId === active.id
          ) {
            sendBodyObscuring(true, pendingUnlock.generation);
            sendAuthRequired({
              requestId: pendingUnlock.requestId,
              profileId: pendingUnlock.profileId,
              origin: pendingUnlock.origin,
              label: active.name !== '' ? active.name : pendingUnlock.origin,
              generation: pendingUnlock.generation,
            });
          }
          return null; // one prompt at a time
        }
        if (promptSuppressedFor === origin) return null; // user dismissed; require explicit retry
        if (unlockInFlight) return null;
        if (!isCurrentCapture()) return null;
        pendingUnlock = {
          requestId: randomRequestId(),
          profileId: capture.profileId,
          origin: capture.origin,
          abort: new AbortController(),
          epoch: activeEpoch,
          generation: capture.generation,
          auth,
        };
        sendBodyObscuring(true, pendingUnlock.generation);
        sendAuthRequired({
          requestId: pendingUnlock.requestId,
          profileId: pendingUnlock.profileId,
          origin: pendingUnlock.origin,
          label: active.name !== '' ? active.name : pendingUnlock.origin,
          generation: pendingUnlock.generation,
        });
        return null; // caller will retry once phi:auth-unlock resolves
      })();
      configOpInFlight.set(origin, promise);
      promise.finally(() => configOpInFlight.delete(origin));
      return promise;
    });

    ipcMain.handle('phi:active-workspace', async (event, id?: unknown) => {
      if (!isMainViewSender(event)) return null;
      const ctrl = this.controller;
      if (!ctrl) return null;
      const st = ctrl.state();
      const active = st.profiles.find((p) => p.id === st.activeId) ?? null;
      if (!active) return null;
      if (id != null && id !== active.id) return null;
      const epoch = activeEpoch;
      const generation = this.sessionGeneration;
      const view =
        this.profileViews?.getView(active.id) ??
        this.viewByOrigin.get(active.origin) ??
        this.viewByOrigin.get(new URL(active.origin).origin);
      if (!view?.webContents || view.webContents.isDestroyed()) return null;
      if (
        typeof view.webContents.isLoading === 'function' &&
        view.webContents.isLoading()
      ) {
        return null;
      }
      try {
        const timeoutPromise = new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), 1000),
        );
        const raw = await Promise.race([
          view.webContents.executeJavaScript(READ_WORKSPACE_SCRIPT),
          timeoutPromise,
        ]);
        if (
          epoch !== activeEpoch ||
          generation !== this.sessionGeneration ||
          ctrl.state().activeId !== active.id
        )
          return null;
        return typeof raw === 'string' && raw !== '' ? raw : null;
      } catch {
        return null;
      }
    });

    ipcMain.handle('phi:auth-unlock', async (event, payload) => {
      if (!isMainViewSender(event))
        return { ok: false, code: 'stale', message: 'forbidden' };
      if (!payload || typeof payload !== 'object') {
        return { ok: false, code: 'unavailable', message: 'missing payload' };
      }
      const { requestId, password } = payload as {
        requestId?: unknown;
        password?: unknown;
      };
      if (
        typeof requestId !== 'string' ||
        (typeof password !== 'string' && password !== null)
      ) {
        return { ok: false, code: 'unavailable', message: 'bad payload' };
      }
      const pending = pendingUnlock;
      if (pending === null || pending.requestId !== requestId) {
        return { ok: false, code: 'stale', message: 'expired' };
      }
      if (password === null) {
        // user dismissed: suppress future prompts for this origin until
        // the active server switches or the app quits.
        promptSuppressedFor = pending.origin;
        pending.abort.abort();
        pendingUnlock = null;
        sendBodyObscuring(false);
        return { ok: false, code: 'stale', message: 'dismissed' };
      }
      if (unlockInFlight) return { ok: false, code: 'stale', message: 'busy' };
      unlockInFlight = true;
      try {
        // The page polls this origin while the unlock runs; tell the
        // proxy to wait for it instead of answering "not authenticated".
        this.embeddedTransport?.beginAuth(pending.origin);
        let result: Awaited<ReturnType<typeof pending.auth.tryUnlock>>;
        try {
          result = await pending.auth.tryUnlock(
            pending.origin,
            password,
            pending.abort.signal,
            // A Linux basic_text store cannot hold a v2 bearer; ask the
            // v2 unlock to also derive the v1 verifier so the proven
            // password still leaves a durable trace.
            { v1Fallback: !this.secureV2StorageAvailable() },
          );
        } finally {
          this.embeddedTransport?.endAuth(pending.origin);
        }
        // Drop the password reference immediately — Node strings aren't
        // guaranteed to zero but we at least release the local binding.
        void password;
        if (pendingUnlock !== pending) {
          return { ok: false, code: 'stale', message: 'replaced' };
        }
        if (result.kind === 'ok') {
          // A v2 bearer must be durable before body-install retries: a
          // transient body failure must not lose the credential the user
          // just proved.
          this.persistTokenAfterUnlock(
            pending.origin,
            pending.auth,
            pending.generation,
          );
          const bodyResult = await authenticateBodyView(pending);
          if (!bodyResult.ok) {
            // Native auth succeeded but the body did not accept the
            // credential (transient navigation, a slow load, or a
            // rejected install). Reuse the existing coalesced retry chain
            // so a body failure does not force a second password entry.
            scheduleBodyReauthRetry(
              pending.auth,
              pending.origin,
              pending.profileId,
              pending.generation,
            );
            return bodyResult;
          }
          const resolvedInfo = {
            requestId: pending.requestId,
            origin: pending.origin,
            profileId: pending.profileId,
          };
          pendingUnlock = null;
          sendBodyObscuring(false);
          sendAuthResolved(resolvedInfo);
          // Persist the verifier for next launch's auto-reauth (the
          // password is never stored — only the PBKDF2 verifier, which
          // the browser itself stores in `localStorage` under the same
          // shape). Without this, every launch prompts for the
          // password even though the user already proved ownership.
          this.persistVerifierAfterUnlock(
            pending.origin,
            pending.auth,
            pending.generation,
          );
          return { ok: true, config: result.config };
        }
        // Wrong-password, rate-limit, and transient failures keep the same
        // prompt and child-view obstruction in place. Clearing either here
        // would reveal the body's browser prompt and force a second entry.
        if (result.kind === 'stale')
          return { ok: false, code: 'stale', message: result.message };
        return { ok: false, code: result.kind, message: result.message };
      } finally {
        unlockInFlight = false;
      }
    });
    // Header interactions relay to the ACTIVE body view's own header (the
    // body's native listeners fire the same /api calls the browser page's
    // header fires). The sender must be the main view page and the action
    // id must be on the fixed whitelist; the workspace value is embedded
    // as a JSON literal by the injected script.
    const HEADER_ACTION_BUTTONS = new Set([
      'header-kanban-btn',
      'header-diff-toggle-btn',
      'header-clipboard-btn',
      'header-btop-btn',
      'header-ntfy-btn',
      'header-notifications-btn',
      'header-config-pill',
      'header-export-btn',
      'header-import-btn',
      // The body page's sessions/tabs drawer toggle: the desktop shell hides
      // the body's header, so the vendored header's hamburger relays here.
      'mobile-sidebar-toggle',
      'add-workspace-btn',
      'remove-workspace-btn',
      'ws-manager-btn',
    ]);
    ipcMain.handle('phi:header-action', (event, payload: unknown) => {
      if (!isMainViewSender(event)) return;
      const ctrl = this.controller;
      if (!ctrl) return;
      const st = ctrl.state();
      const active = st.profiles.find((p) => p.id === st.activeId) ?? null;
      if (!active) return;
      const view =
        this.profileViews?.getView(active.id) ??
        this.viewByOrigin.get(active.origin) ??
        this.viewByOrigin.get(new URL(active.origin).origin);
      if (!view?.webContents || view.webContents.isDestroyed()) return;
      const action = payload as HeaderAction | null;
      if (action === null || typeof action !== 'object') return;
      if (action.profileId !== undefined && action.profileId !== active.id)
        return;
      if (
        action.kind === 'click' &&
        typeof action.id === 'string' &&
        HEADER_ACTION_BUTTONS.has(action.id)
      ) {
        if (
          action.id === 'header-config-pill' ||
          action.id === 'header-notifications-btn' ||
          // The drawer and the workspace manager open inside the body view,
          // and clicking the shell header moved keyboard focus out of it;
          // hand focus back so the terminal or the dialog keeps receiving
          // keys.
          action.id === 'mobile-sidebar-toggle' ||
          action.id === 'ws-manager-btn'
        ) {
          view.webContents.focus();
        }
        void view.webContents
          .executeJavaScript(headerActionClickScript(action.id))
          .catch(() => {});
      } else if (
        action.kind === 'workspace' &&
        typeof action.value === 'string' &&
        action.value.length > 0 &&
        action.value.length <= 4096
      ) {
        void view.webContents
          .executeJavaScript(setWorkspaceScript(action.value))
          .catch(() => {});
      }
    });
    // Queue startup arguments through the same readiness gate as a forwarded launch.
    const bootArgs = parseMainArgs(process.argv.slice(1));
    const initialPayloads = classifyInitialLaunch(
      bootArgs.argvForInitialLaunch,
    );
    this.handleLaunch(initialPayloads);
    // A queued explicit --server is the startup winner. Do not eagerly load
    // MRU first: launch delivery activates only the selected profile lazily.
    const initialServerWins = initialPayloads.some(
      (payload) => payload.kind === 'server',
    );
    if (
      !initialServerWins &&
      this.controller.state().activeId === '' &&
      this.controller.state().profiles.length > 0
    ) {
      const mru = this.controller.mostRecent();
      if (mru) this.controller.setActive(mru.id);
    }
    // One fire-and-forget probe of every saved / added profile with the
    // real HTTP checker — after the startup selection (--server) and the
    // MRU restore so every profile is present when updateHealth snapshots
    // them. health-changed re-pushes rail-state through the subscribe
    // wiring above.
    void this.controller.updateHealth(realHealthChecker);
    // The 30s liveness poll — fire-and-forget updateHealth probes on the
    // same real checker. Guarded so a second interval is never created.
    if (this.healthInterval === null) {
      this.healthInterval = setInterval(() => {
        void this.controller?.updateHealth(realHealthChecker);
      }, 30_000);
    }
    // Mirror every retained view at the remote page's own 10s CPU cadence —
    // the host reads a reading the page took, so it can never be fresher than
    // the page's own sample (never reached in smoke mode — the smoke gate
    // returns before this line).
    if (this.cpuInterval === null) {
      this.cpuInterval = setInterval(() => this.pollCpu(), 10_000);
    }
    // Poll the active view for a recorded file-tree gesture at a short
    // cadence (never reached in smoke mode — the smoke gate returns before
    // this line).
    if (this.fileActionInterval === null) {
      this.fileActionInterval = setInterval(
        () => this.pollFileAction(),
        FILE_ACTION_POLL_MS,
      );
    }
    // Global hotkey: Ctrl/Cmd+Shift+L brings the main window to the
    // foreground. Registered after the tray; unregistered on before-quit.
    // The smoke harness never reaches this line (the PHI_DESKTOP_SMOKE
    // gate), so no real globalShortcut registration ever happens in smoke
    // mode.
    hotkeyRegistrationStarted = true;
    this.hotkeyRegistrations.push(
      registerHotkey(
        resolveAccelerator(),
        () => {
          this.foreground();
        },
        {
          ...(testHotkeyShortcut ? { shortcut: testHotkeyShortcut } : {}),
          log: (msg) => console.log(msg),
        },
      ),
    );
    app.on('activate', () => {
      // Picker/popup windows do not count as a live main session.
      this.foreground();
    });
    powerMonitor?.on('resume', () => {
      this.wakeActiveProfileView();
    });
    // Unlocking after a screen lock is the same return-to-front moment as
    // resuming from sleep, and often the first time the network is back.
    powerMonitor?.on('unlock-screen', () => {
      this.wakeActiveProfileView();
    });
  }
}
