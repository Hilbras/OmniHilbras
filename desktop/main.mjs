import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, protocol, session, shell, Tray } from 'electron';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import {
  APP_ORIGIN,
  bindStreamAbortToOwnership,
  createGatewayClient,
  createStreamControllerRegistry,
  isAppOrigin,
  isTrustedIpcSender,
  sendToTrustedIpc,
} from './gateway-ipc.mjs';
import { redact } from './redact.mjs';
import { createGatewaySupervisor } from './supervisor.mjs';

/**
 * The desktop shell.
 *
 * Production has exactly one server: the gateway. The dashboard is served from `app://omnihilbras`
 * out of `dist/`, so there is no Vite process to manage and no local web server whose origin has to
 * be trusted. `app:dev` builds the same files before starting; the browser dashboard remains
 * available through `pnpm dev` for development.
 */

const APP_SCHEME = 'app';
// `APP_ORIGIN` is imported from the IPC module so sender validation and this server cannot drift.
const DEV_URL = `${APP_ORIGIN}/dashboard/`;

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const projectRoot = app.getAppPath();
// `--user-data-dir` controls Chromium, not `app.getPath('userData')`. A smoke run must not write
// gateway usage, config or logs into the installed app's directory, so it sets this explicitly.
if (process.env.OMNIHILBRAS_USER_DATA) app.setPath('userData', process.env.OMNIHILBRAS_USER_DATA);
const distRoot = join(projectRoot, 'dist');
const configPath = join(app.getPath('userData'), 'config.json');

function readUserConfig() {
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

function saveUserConfig(patch) {
  const next = { ...readUserConfig(), ...patch };
  try {
    writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // A read-only home still lets the app run for this session; the port is announced on screen.
  }
}

const userConfig = readUserConfig();
const savedPort = Number(userConfig.gatewayPort);
const savedWebPort = Number(userConfig.webPort);
/*
 * The desktop pair, separate from both the development pair (20137/20138) and the original desktop pair
 * (20127/20128). Both ports are overridable at runtime — `OMNIHILBRAS_PORT` for the gateway and
 * `OMNIHILBRAS_WEB_PORT` for the web origin the gateway trusts — so a packaged build can be moved without
 * rebuilding it. An upgraded install keeps its saved ports except the known old defaults, which migrate to
 * this pair; leaving one in place would make an upgraded app claim a port another local surface expects.
 */
const DESKTOP_GATEWAY_PORT = 20198;
const DESKTOP_WEB_PORT = 20197;
const legacyPorts = new Set([8787, 20137, 20138, 20128]);
const legacyWebPorts = new Set([20127]);
const migratedPort = legacyPorts.has(savedPort) ? DESKTOP_GATEWAY_PORT : savedPort;
const migratedWebPort = legacyWebPorts.has(savedWebPort) ? DESKTOP_WEB_PORT : savedWebPort;
const resolvedWebPort = Number(process.env.OMNIHILBRAS_WEB_PORT) || migratedWebPort || DESKTOP_WEB_PORT;
/** Every origin worth trusting: the active pair, the packaged defaults, and any explicitly overridden port. */
const corsOrigins = () => [...new Set([resolvedWebPort, DESKTOP_WEB_PORT, preferredPort, DESKTOP_GATEWAY_PORT]
  .filter((port) => Number.isInteger(port) && port > 0))]
  .flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
// A test run must never take the main port from a dev gateway, so it asks for an ephemeral one
// (`0`), which the supervisor resolves before it spawns.
const testRun = process.env.OMNIHILBRAS_RANDOM_PORT === '1' || process.env.OMNIHILBRAS_SMOKE === '1';
const preferredPort = testRun ? 0 : Number(process.env.OMNIHILBRAS_PORT) || migratedPort || DESKTOP_GATEWAY_PORT;
// The CLI and the web dashboard use this directory. The desktop app used its own `userData/data`,
// which made an exported backup imported in the other surface look like it did nothing: they were
// two vaults. Share the store, and migrate a pre-existing desktop-only store once when the shared
// one is empty.
const sharedDataDir = join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config'), 'omnihilbras');
const legacyDataDir = join(app.getPath('userData'), 'data');
if (!existsSync(join(sharedDataDir, 'connections.json')) && existsSync(join(legacyDataDir, 'connections.json'))) {
  try {
    mkdirSync(sharedDataDir, { recursive: true, mode: 0o700 });
    cpSync(legacyDataDir, sharedDataDir, { recursive: true, errorOnExist: false, force: false });
  } catch {
    // A failed migration must not stop the app; the legacy directory is left untouched.
  }
}

function appSettings() {
  const config = readUserConfig();
  return {
    closeToTray: config.closeToTray !== false,
    autoStartGateway: config.autoStartGateway !== false,
    checkUpdatesOnLaunch: config.checkUpdatesOnLaunch !== false,
    gatewayPort: (legacyPorts.has(Number(config.gatewayPort)) ? DESKTOP_GATEWAY_PORT : Number(config.gatewayPort)) || preferredPort,
    webPort: (legacyWebPorts.has(Number(config.webPort)) ? DESKTOP_WEB_PORT : Number(config.webPort)) || resolvedWebPort,
  };
}
const logFile = join(app.getPath('userData'), 'logs', 'gateway.log');
const gateway = createGatewaySupervisor({
  projectRoot,
  cwd: app.isPackaged ? process.resourcesPath : projectRoot,
  entry: join(projectRoot, 'Kernel/API/dist/src/main.js'),
  host: '127.0.0.1',
  port: preferredPort,
  readinessTimeoutMs: 40_000,
  logFile,
  // The desktop pair is a default, not a requirement: another local gateway, or anything else on that
  // port, must not stop the app opening — the supervisor falls back and announces the port it took.
  fallbackToFreePort: true,
  // A crash is a restart, not a dead app. Five consecutive crashes then stop trying.
  autoRestart: true,
  maxRestarts: 5,
  env: {
    OMNIHILBRAS_DATA_DIR: sharedDataDir,
    // The gateway trusts an origin it is asked from. The desktop dashboard is served from `app://`, which sends
    // no browser origin, but the app also opens links at the web port and the CLI dashboard lives there.
    OMNIHILBRAS_CORS_ORIGINS: ['http://localhost:5173', 'http://127.0.0.1:5173', ...corsOrigins()].join(','),
  },
});
const gatewayClient = createGatewayClient({
  host: '127.0.0.1',
  port: () => gateway.port,
  // Every credential-bearing call asks the supervisor first: a token is read and a request sent only
  // while this app owns a live gateway child.
  isOwned: () => gateway.ownsRunningChild(),
});
saveUserConfig({ gatewayPort: gateway.port, webPort: resolvedWebPort });

let window;
let tray;
let quitting = false;
/**
 * The window a web-provider sign-in runs in, while it runs.
 *
 * Held so a second click focuses the first instead of opening a second session: two windows signing
 * into the same account is how a login lands on the wrong partition.
 */
let providerSignInWindow;
/** A downloaded update is replacing the app; `before-quit` must not defer that quit. */
let installingUpdate = false;
let logSubscription;
let logAbort;
const streamControllers = createStreamControllerRegistry();
// A chat stream is a credential-bearing request in flight. When the supervisor stops owning its child
// — stopping, restarting or failed — every tracked stream is aborted rather than read from a corpse.
bindStreamAbortToOwnership(gateway, streamControllers);

function showWindow() {
  if (!window) {
    createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const state = gateway.snapshot();
  const running = state.state === 'running';
  const openAtLogin = app.isPackaged ? app.getLoginItemSettings().openAtLogin : false;
  tray.setToolTip(`OmniHilbras — ${state.state} on 127.0.0.1:${state.port}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open OmniHilbras', click: showWindow },
    { type: 'separator' },
    { label: `Gateway: ${state.state} · 127.0.0.1:${state.port}`, enabled: false },
    { label: 'Start gateway', enabled: running || state.state === 'starting' ? false : true, click: () => void gateway.start().catch(() => undefined) },
    { label: 'Stop gateway', enabled: running || state.state === 'restarting', click: () => void gateway.stop() },
    { type: 'separator' },
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: openAtLogin,
      enabled: app.isPackaged,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
        rebuildTrayMenu();
      },
    },
    {
      label: 'Check for updates…',
      enabled: app.isPackaged,
      click: () => void checkForUpdates(),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]));
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(join(projectRoot, 'brand/logo-32.png')));
  tray.on('click', showWindow);
  rebuildTrayMenu();
}

/**
 * Updates are a claim, not a background habit.
 *
 * Only a packaged build checks; a development run has no `app-update.yml` and would throw. A skipped
 * check is logged with its reason, never reported as "up to date" — the same rule as a provider
 * health check.
 */
let updater;
let updateState = { status: 'idle' };

/**
 * Whether an update can be *proved* to come from this project.
 *
 * The audit found the updater comparing a download against a `sha512` taken from the same release's
 * `latest-*.yml` — which detects a truncated download and nothing else — with every build unsigned, so
 * anyone able to publish a release could have had code executed on every install. Signing keys do not
 * exist yet, so the honest state is "cannot be proved", and what changes here is that the app says so and
 * requires a deliberate action instead of installing silently.
 *
 * When a release-signing key is added, this reads the pinned public key, verifies the manifest and the
 * artifact against it, and returns true — the rest of the flow already treats a proved update as the
 * ordinary case.
 */
function updateTrust() {
  const pinnedKey = process.env.OMNIHILBRAS_UPDATE_PUBLIC_KEY?.trim();
  if (!pinnedKey) return { signed: false, reason: 'No release-signing key is configured, so this build cannot verify an update.' };
  return { signed: false, reason: 'A signing key is configured but verification is not implemented for it yet.' };
}
/** The `.deb` selected from the update feed, and the file after it has been verified. */
let pendingDebFile;
let pendingDebPath = '';

/** The `.deb` and macOS zip selected from an update feed, if it lists one. */
let pendingZipFile;
/**
 * Only a build whose installer can replace itself may auto-install.
 *
 * A Linux .deb is handed to the system package manager, and macOS CI publishes a dmg only —
 * `MacUpdater` needs a zip in the feed and throws `ERR_UPDATER_ZIP_FILE_NOT_FOUND` without one.
 * Offering "Install and restart" for those builds was a button that could only fail.
 */
function canSelfUpdate() {
  if (process.platform === 'linux') return Boolean(process.env.APPIMAGE);
  if (process.platform === 'darwin') return Boolean(pendingZipFile);
  return true; // Windows NSIS
}
function setUpdateState(next) {
  const trust = updateTrust();
  // Trust is a fact about this build, not a verdict about the latest check: merging it last used to
  // overwrite the real `reason` of an error or skip with the signing paragraph. Keep both fields.
  updateState = { ...trust, ...updateState, ...next, trustReason: trust.reason };
  send('update:state', updateState);
}

async function loadUpdater() {
  if (updater) return updater;
  if (!app.isPackaged) return undefined;
  const module = await import('electron-updater');
  // CJS interop differs between Electron, bundlers and Node: the updater can be a named export or
  // hang off `default`. Destructuring the named binding produced `undefined` and then the first
  // assignment (`autoUpdater.autoDownload = false`) threw.
  const autoUpdater = module.autoUpdater ?? module.default?.autoUpdater;
  if (!autoUpdater) throw new Error('electron-updater did not expose autoUpdater.');
  autoUpdater.autoDownload = false;
  // The update is installed only from the explicit "Install and restart" action, not as a side effect
  // of the user quitting for another reason.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    // A .deb cannot be replaced by electron-updater itself, but the app can download it and hand it to
    // the system package manager. That is the only honest path for a system package: the install still
    // needs the administrator permission the system requires.
    const files = Array.isArray(info.files) ? info.files : [];
    pendingDebFile = process.platform === 'linux' && !process.env.APPIMAGE
      ? files.find((file) => typeof file?.url === 'string' && file.url.endsWith('.deb'))
      : undefined;
    pendingZipFile = process.platform === 'darwin'
      ? files.find((file) => typeof file?.url === 'string' && file.url.endsWith('.zip'))
      : undefined;
    pendingDebPath = '';
    const debUpdate = Boolean(pendingDebFile);
    const canInstall = canSelfUpdate() || debUpdate;
    setUpdateState({
      status: 'available',
      version: info.version,
      canInstall,
      installMethod: debUpdate ? 'deb' : 'auto',
    });
    if (Notification.isSupported()) {
      new Notification({
        title: 'OmniHilbras update available',
        body: canInstall
          ? `${info.version} is available. Open About to download it.`
          : `${info.version} is available. Open the release page to install it.`,
      }).show();
    }
    gateway.pushLog('stdout', `Update available: ${info.version}.\n`);
  });
  autoUpdater.on('update-not-available', () => {
    pendingDebFile = undefined;
    pendingZipFile = undefined;
    pendingDebPath = '';
    setUpdateState({ status: 'current' });
  });
  autoUpdater.on('download-progress', (progress) => setUpdateState({ status: 'downloading', percent: Math.round(progress.percent) }));
  autoUpdater.on('update-downloaded', (info) => setUpdateState({ status: 'downloaded', version: info.version, canInstall: canSelfUpdate() }));
  autoUpdater.on('error', (error) => {
    const reason = error instanceof Error ? error.message : String(error);
    gateway.pushLog('stderr', `Update error: ${reason}\n`);
    setUpdateState({ status: 'error', reason });
  });
  updater = autoUpdater;
  return updater;
}

async function checkForUpdates(manual = false) {
  if (!app.isPackaged) {
    setUpdateState({ status: 'skipped', reason: 'development build' });
    gateway.pushLog('stderr', 'Update check skipped: development build.\n');
    return updateState;
  }
  try {
    const active = await loadUpdater();
    setUpdateState({ status: 'checking' });
    const result = await active.checkForUpdates();
    // electron-updater resolves `null` when this package type cannot check at all (a plain unpacked
    // Linux directory without APPIMAGE, for instance). No event fires in that case: without this branch
    // the state stays `checking` forever, and the UI hides that state, so the click shows nothing.
    if (!result) {
      const reason = 'This build cannot check for updates: no self-updating package type was detected. Install the packaged build for your platform.';
      gateway.pushLog('stderr', `Update check unavailable: ${reason}\n`);
      setUpdateState({ status: 'error', reason });
      if (manual) throw new Error(reason);
    }
    return updateState;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    gateway.pushLog('stderr', `Update check unavailable: ${reason}\n`);
    setUpdateState({ status: 'error', reason });
    if (manual) throw new Error(reason);
    return updateState;
  }
}

async function downloadDebUpdate() {
  if (!pendingDebFile) throw new Error('The update feed did not list a .deb for this release.');
  const version = updateState.version;
  if (!version) throw new Error('The update feed did not name a version.');
  if (typeof pendingDebFile.sha512 !== 'string' || pendingDebFile.sha512.length === 0) {
    throw new Error('The update feed did not provide a checksum for the .deb.');
  }
  // `/releases/latest/download/<asset>` follows the same release the feed described. Deriving the tag
  // from our own version string was one more way for the URL and the feed to disagree.
  const url = new URL(pendingDebFile.url, 'https://github.com/Hilbras/OmniHilbras/releases/latest/download/').toString();
  setUpdateState({ status: 'downloading', percent: 0 });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The .deb download failed with HTTP ${response.status}.`);
  const buffer = Buffer.from(await response.arrayBuffer());
  setUpdateState({ status: 'downloading', percent: 85 });
  const digest = createHash('sha512').update(buffer).digest('base64');
  if (digest !== pendingDebFile.sha512) throw new Error('The downloaded .deb did not match its checksum.');
  const target = join(app.getPath('temp'), `OmniHilbras-${version}-amd64.deb`);
  writeFileSync(target, buffer);
  pendingDebPath = target;
  setUpdateState({ status: 'downloaded', canInstall: true, installMethod: 'deb' });
  return updateState;
}

async function downloadUpdate() {
  try {
    const active = await loadUpdater();
    if (!active) throw new Error('Updates are only available in an installed build.');
    if (updateState.installMethod === 'deb') return await downloadDebUpdate();
    setUpdateState({ status: 'downloading', percent: 0 });
    await active.downloadUpdate();
    return updateState;
  } catch (error) {
    // A failed download used to leave the state at "downloading 85%" forever and reject a promise the
    // sidebar discarded. The state must say what happened, whatever surface asked for it.
    const reason = error instanceof Error ? error.message : String(error);
    gateway.pushLog('stderr', `Update download failed: ${reason}\n`);
    setUpdateState({ status: 'error', reason });
    throw error;
  }
}

async function installUpdate(options = {}) {
  if (!updater || updateState.status !== 'downloaded') throw new Error('No downloaded update is ready to install.');
  /**
   * An update that cannot be proved to come from this project needs a person to say so.
   *
   * The renderer asks for confirmation and passes `allowUnsigned`; nothing else does, so a stray call
   * cannot install one quietly.
   */
  const trust = updateTrust();
  if (!trust.signed && options?.allowUnsigned !== true) {
    throw new Error(`${trust.reason} Confirm that you want to install an unverified update to continue.`);
  }
  if (updateState.installMethod === 'deb') {
    if (!pendingDebPath) throw new Error('The downloaded .deb is no longer available.');
    setUpdateState({ status: 'installing' });
    installingUpdate = true;
    quitting = true;
    try {
      await stopLogForwarding();
      await gateway.stop();
    } catch {
      // The package manager is still the right next step; a supervisor that already stopped is fine.
    }
    const failure = await shell.openPath(pendingDebPath);
    if (failure) {
      installingUpdate = false;
      quitting = false;
      throw new Error(`The system package installer could not be opened: ${failure}`);
    }
    // The package manager owns the next step. It will ask for the administrator password because a
    // .deb writes into system paths; the app cannot bypass that and should not pretend to.
    app.quit();
    return;
  }
  setUpdateState({ status: 'installing' });
  // Stop the gateway before the installer takes over the app directory. The ordinary quit path does
  // this from `before-quit`, but quitting for an update must not be deferred by that handler or the
  // installer can race a process that still holds the files it replaces.
  installingUpdate = true;
  quitting = true;
  try {
    await stopLogForwarding();
    await gateway.stop();
  } catch {
    // The installer is still the right next step; a supervisor that already stopped is fine.
  }
  updater.quitAndInstall(false, true);
}

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function broadcastState() {
  send('server:state', gateway.snapshot());
}

async function exportDiagnostics() {
  const directory = join(app.getPath('userData'), 'diagnostics');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let logText = '';
  try {
    logText = readFileSync(logFile, 'utf8');
  } catch {
    // A first run has no log file yet.
  }
  const snapshot = gateway.snapshot();
  const file = join(directory, `diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const payload = {
    generatedAt: new Date().toISOString(),
    app: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
    },
    paths: {
      userData: app.getPath('userData'),
      data: join(app.getPath('userData'), 'data'),
      logs: dirname(logFile),
    },
    config: readUserConfig(),
    server: { ...snapshot, logs: snapshot.logs.slice(-50) },
    logTail: redact(logText).slice(-200_000),
  };
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  shell.showItemInFolder(file);
  return { path: file };
}

gateway.on('state', broadcastState);
gateway.on('state', (state) => {
  if (state.state === 'running') saveUserConfig({ gatewayPort: state.port });
  rebuildTrayMenu();
});
gateway.on('log', (entry) => send('server:log', entry));

async function startLogForwarding() {
  await stopLogForwarding();
  // A log subscription presents the dashboard token. If this app does not own a live gateway child,
  // there is no log to forward and nothing to authenticate to.
  if (!gateway.ownsRunningChild()) {
    send('gateway:log-state', { connected: false, reason: 'The local gateway is not running.' });
    return;
  }
  logAbort = new AbortController();
  try {
    logSubscription = await gatewayClient.subscribeLogs((event) => send('gateway:log', event), { signal: logAbort.signal });
    send('gateway:log-state', { connected: true });
  } catch (error) {
    send('gateway:log-state', { connected: false, reason: error instanceof Error ? error.message : 'The log stream is unavailable.' });
  }
}

async function stopLogForwarding() {
  logAbort?.abort();
  logAbort = undefined;
  const close = logSubscription;
  logSubscription = undefined;
  await close?.();
}

gateway.on('state', (state) => {
  if (state.state === 'running') void startLogForwarding();
  else if (state.state !== 'starting') void stopLogForwarding();
});

/**
 * Ownership loss closes credential surfaces rather than leaving them armed.
 *
 * A provider sign-in window holds a live session page; when this app stops owning the gateway there is
 * nowhere left to hand that session, so the window is closed rather than left polling. The log stream
 * is stopped here as well as in the state listener above, because `starting` is a state that listener
 * deliberately ignores and it is not owned either.
 */
gateway.on('state', () => {
  if (gateway.ownsRunningChild()) return;
  if (providerSignInWindow && !providerSignInWindow.isDestroyed()) providerSignInWindow.close();
  void stopLogForwarding();
});

function mimeFor(path) {
  if (path.endsWith('.html')) return 'text/html; charset=utf-8';
  if (path.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (path.endsWith('.css')) return 'text/css; charset=utf-8';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

function isInside(root, candidate) {
  const normalized = normalize(candidate);
  return normalized === root || normalized.startsWith(`${root}${sep}`);
}

const CSP = [
  "default-src 'self' app:",
  "script-src 'self' app:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' app:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

async function serveApp(request) {
  const url = new URL(request.url);
  // The protocol handler can be asked for any host; serve the app only on its own origin. A non-special
  // scheme has no `origin` string (`new URL('app://x').origin` is `'null'`), so compare protocol and host.
  if (!isAppOrigin(request.url)) return new Response('Not found', { status: 404 });
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (pathname === '/' || pathname.startsWith('/dashboard')) {
    // Every dashboard route is the same SPA entry; BrowserRouter owns the path.
    pathname = '/dashboard.html';
  }
  const file = join(distRoot, pathname);
  if (!isInside(distRoot, file)) return new Response('Not found', { status: 404 });
  try {
    const body = await readFile(file);
    return new Response(body, {
      headers: {
        'content-type': mimeFor(file),
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

/**
 * IPC is a capability boundary.
 *
 * The preload is the only intended caller, and it lives in this window's `webContents`. A handler that
 * accepted any sender would be a general bridge for any frame Electron ever hosts, so every channel
 * below either throws (invoke) or returns without effect (send) when the sender is not ours.
 */
function trustedIpcSender(event) {
  return isTrustedIpcSender(event, window?.webContents);
}

function requireTrustedIpc(event) {
  if (!trustedIpcSender(event)) throw new Error('That request did not come from the OmniHilbras window.');
}

function wireIpc() {
  ipcMain.handle('server:state', (event) => {
    requireTrustedIpc(event);
    return gateway.snapshot();
  });
  ipcMain.handle('server:start', async (event) => {
    requireTrustedIpc(event);
    try {
      return await gateway.start();
    } finally {
      broadcastState();
    }
  });
  ipcMain.handle('server:stop', async (event) => {
    requireTrustedIpc(event);
    try {
      return await gateway.stop();
    } finally {
      broadcastState();
    }
  });
  ipcMain.handle('server:restart', async (event) => {
    requireTrustedIpc(event);
    try {
      return await gateway.restart();
    } finally {
      broadcastState();
    }
  });

  ipcMain.on('window:minimize', (event) => {
    if (!trustedIpcSender(event)) return;
    window?.minimize();
  });
  ipcMain.on('window:toggle-maximize', (event) => {
    if (!trustedIpcSender(event)) return;
    if (!window) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on('window:close', (event) => {
    if (!trustedIpcSender(event)) return;
    window?.close();
  });
  ipcMain.handle('window:is-maximized', (event) => {
    requireTrustedIpc(event);
    return window?.isMaximized() ?? false;
  });
  ipcMain.handle('diagnostics:export', (event) => {
    requireTrustedIpc(event);
    return exportDiagnostics();
  });
  ipcMain.handle('app:info', (event) => {
    requireTrustedIpc(event);
    return {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    };
  });
  ipcMain.handle('backup:save', async (event, payload) => {
    requireTrustedIpc(event);
    if (!payload || typeof payload.content !== 'string' || typeof payload.filename !== 'string') throw new Error('The backup could not be written.');
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: 'Save encrypted backup',
      defaultPath: join(app.getPath('downloads'), payload.filename),
      filters: [{ name: 'OmniHilbras backup', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { saved: false };
    writeFileSync(filePath, payload.content, { mode: 0o600 });
    // `mode` is ignored when the destination already exists, so an overwritten world-readable file
    // kept its permissions. The gateway's own `atomicWrite` chmods after the rename for the same reason.
    chmodSync(filePath, 0o600);
    return { saved: true, path: filePath };
  });
  ipcMain.handle('update:state', (event) => {
    requireTrustedIpc(event);
    return updateState;
  });
  ipcMain.handle('update:check', (event) => {
    requireTrustedIpc(event);
    return checkForUpdates(true);
  });
  ipcMain.handle('update:download', (event) => {
    requireTrustedIpc(event);
    return downloadUpdate();
  });
  ipcMain.handle('update:install', (event, options) => {
    requireTrustedIpc(event);
    return installUpdate(options ?? {});
  });
  ipcMain.handle('update:open-release', (event) => {
    requireTrustedIpc(event);
    void shell.openExternal('https://github.com/Hilbras/OmniHilbras/releases/latest');
  });
  /**
   * Opens a provider sign-in page in the user's browser.
   *
   * `window.open('about:blank')` is denied by the window-open handler on purpose: a second Electron
   * window would carry a preload and this app's privileges. The renderer therefore cannot navigate a
   * tab it opened, and the old flow waited for the user to click an "Open" link. This bridge lets the
   * sign-in start from the click that chose the provider, with no second click.
   */
  ipcMain.handle('shell:open-external', async (event, url) => {
    requireTrustedIpc(event);
    if (typeof url !== 'string') throw new Error('A URL string is required.');
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('That sign-in URL is not valid.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http and https links can be opened.');
    }
    await shell.openExternal(parsed.toString());
  });
  ipcMain.handle('settings:get', (event) => {
    requireTrustedIpc(event);
    return appSettings();
  });
  ipcMain.handle('settings:set', async (event, patch) => {
    requireTrustedIpc(event);
    if (!patch || typeof patch !== 'object') throw new Error('Settings must be an object.');
    const next = {};
    for (const key of ['closeToTray', 'autoStartGateway', 'checkUpdatesOnLaunch']) {
      if (key in patch) {
        if (typeof patch[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
        next[key] = patch[key];
      }
    }
    if ('gatewayPort' in patch) {
      const port = Number(patch.gatewayPort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The gateway port must be between 1024 and 65535.');
      next.gatewayPort = port;
    }
    if ('webPort' in patch) {
      const port = Number(patch.webPort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The web port must be between 1024 and 65535.');
      next.webPort = port;
    }
    const portChanged = next.gatewayPort !== undefined && next.gatewayPort !== gateway.port;
    const webPortChanged = next.webPort !== undefined && next.webPort !== appSettings().webPort;
    saveUserConfig(next);
    if (next.gatewayPort !== undefined) gateway.setPort(next.gatewayPort);
    if (webPortChanged) {
      // The trusted-origin list is captured when the supervisor spawns; refresh it before a restart so the
      // new web origin is accepted rather than silently refused.
      gateway.options.env.OMNIHILBRAS_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', ...corsOrigins()].join(',');
    }
    if ((portChanged || webPortChanged) && gateway.state === 'running') await gateway.restart();
    rebuildTrayMenu();
    return appSettings();
  });

  // The renderer needs the gateway's real port before its modules evaluate: a dashboard that falls back
  // to the development default prints 20138 even though this app owns a different one. A sync reply lets
  // the preload set the global before any page script runs.
  ipcMain.on('gateway:port', (event) => {
    // Every other channel checks its sender; this one returned the port to anyone with a renderer.
    if (!isTrustedIpcSender(event, window?.webContents)) { event.returnValue = undefined; return; }
    event.returnValue = gateway.port;
  });
  // `app://` pages have no reliable navigator.clipboard in Electron. The main process owns the OS clipboard.
  ipcMain.handle('clipboard:write', (event, text) => {
    requireTrustedIpc(event);
    if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('Nothing to copy.');
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('gateway:request', async (event, request) => {
    requireTrustedIpc(event);
    try {
      return await gatewayClient.request(request ?? {});
    } catch (error) {
      return { ok: false, status: 0, text: error instanceof Error ? error.message : 'The gateway request failed.' };
    }
  });

  /**
   * Sign a web provider in, in a window the provider accepts.
   *
   * ## Why a window and not a form
   *
   * Measured on DeepSeek's own sign-in: `POST /api/v0/users/login` carries a 224-byte opaque blob, and
   * requesting the emailed code needs an hCaptcha token minted on DeepSeek's origin against their
   * sitekey. Neither can be produced from our process — the captcha exists to stop exactly that — so the
   * credential entry has to happen in a real page, and what OmniHilbras does is take the session that
   * page ends up holding.
   *
   * ## What leaves this function
   *
   * The token is posted to the gateway from **here**, and the renderer is told only whether it worked.
   * A dashboard renderer that received it could be made to leak it; the same reasoning that keeps the
   * dashboard token in this process.
   *
   * The partition is persistent and named, so a second sign-in is a click rather than a password: the
   * session and the provider's own trusted-device cookie live there between runs.
   */
  ipcMain.handle('provider:sign-in', async (event, request) => {
    requireTrustedIpc(event);
    const provider = String(request?.provider ?? '');
    if (provider !== 'deepseek-web-v2') return { ok: false, reason: 'unsupported', message: 'That provider has no window sign-in.' };
    if (providerSignInWindow && !providerSignInWindow.isDestroyed()) {
      providerSignInWindow.focus();
      return { ok: false, reason: 'already-open', message: 'A sign-in window is already open.' };
    }

    return await new Promise((resolve) => {
      const child = new BrowserWindow({
        width: 520,
        height: 760,
        parent: window,
        title: 'Sign in to DeepSeek',
        autoHideMenuBar: true,
        webPreferences: {
          // No preload and no Node in a page we do not control.
          partition: 'persist:deepseek-sign-in',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          devTools: !app.isPackaged,
        },
      });
      providerSignInWindow = child;
      let settled = false;
      let timer;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        providerSignInWindow = undefined;
        if (!child.isDestroyed()) child.close();
        resolve(result);
      };

      // A sign-in page does not get to open windows of its own in this app.
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      /**
       * Everything the signed-in page knows about itself that a request carries.
       *
       * `userToken` is the session. The other three are the web client's own device fingerprints, and
       * they are the difference between a request that looks like the app's and one that looks like a
       * script's: the same UUID travels as `x-device-id` on every call, the Shumei value rides in the
       * completion body, and `did` names the device on settings calls. They cannot be computed outside
       * that page, so they are read from it here.
       *
       * Names are read from the page's storage; no other value is looked at.
       */
      const readSession = () =>
        child.webContents
          .executeJavaScript(
            "(() => { try { return { token: localStorage.getItem('userToken'), deviceId: localStorage.getItem('deepseek-device-id:chat'), shumeiDeviceId: localStorage.getItem('smidV2'), did: localStorage.getItem('__ds_remote_feature_did') }; } catch { return null; } })()",
            true,
          )
          .catch(() => null);

      timer = setInterval(async () => {
        if (settled || child.isDestroyed()) return;
        const session = await readSession();
        const raw = session?.token;
        if (typeof raw !== 'string' || raw.length === 0 || raw === 'null') return;
        let token = raw;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && typeof parsed.value === 'string') token = parsed.value;
        } catch {
          // Not JSON: the value is the token itself.
        }
        if (!token.trim()) return;
        // The page session is a credential, so ownership is checked here as well as inside the client:
        // if this app no longer owns a live gateway there is nowhere to submit it.
        if (!gateway.ownsRunningChild()) {
          finish({ ok: false, reason: 'gateway', message: 'The local gateway stopped before the sign-in completed.' });
          return;
        }
        const fingerprint = (value) => (typeof value === 'string' && value.trim() && value !== 'null' ? value.trim() : undefined);
        const sent = await gatewayClient.request({
          method: 'POST',
          path: '/v1/web-cookie/deepseek-web-v2/connect',
          body: JSON.stringify({
            userToken: token,
            ...(fingerprint(session?.deviceId) ? { deviceId: fingerprint(session.deviceId) } : {}),
            ...(fingerprint(session?.shumeiDeviceId) ? { shumeiDeviceId: fingerprint(session.shumeiDeviceId) } : {}),
            ...(fingerprint(session?.did) ? { did: fingerprint(session.did) } : {}),
          }),
        }).catch(() => ({ ok: false, status: 0, text: 'The gateway did not answer.' }));
        finish(sent.ok
          ? { ok: true }
          : { ok: false, reason: 'gateway', message: sent.text.slice(0, 300) || `The gateway refused the session (${sent.status}).` });
      }, 1000);

      child.on('closed', () => {
        if (!settled) finish({ ok: false, reason: 'cancelled', message: 'The sign-in window was closed before a session appeared.' });
      });
      child.loadURL('https://chat.deepseek.com/sign_in').catch(() => finish({ ok: false, reason: 'load', message: 'The sign-in page could not be loaded.' }));
    });
  });

  ipcMain.on('gateway:stream:start', async (event, id, request) => {
    // A foreign frame gets no channel names, no reason and no stream.
    if (!trustedIpcSender(event)) return;
    const chunkChannel = `gateway:stream:chunk:${id}`;
    const endChannel = `gateway:stream:end:${id}`;
    const errorChannel = `gateway:stream:error:${id}`;
    // A stream carries the dashboard token upstream. Without an owned child there is no request to make,
    // so the caller is told that and nothing is read from disk or sent to a port.
    if (!gateway.ownsRunningChild()) {
      sendToTrustedIpc(event, window?.webContents, errorChannel, 'The local gateway is not running.');
      return;
    }
    const controller = new AbortController();
    streamControllers.set(id, controller);
    const reply = (channel, payload) => sendToTrustedIpc(event, window?.webContents, channel, payload);
    try {
      const upstream = await gatewayClient.streamChat({ ...request, signal: controller.signal });
      if (!upstream.ok || !upstream.stream) {
        reply(errorChannel, upstream.text || `The gateway answered ${upstream.status}.`);
        return;
      }
      const reader = upstream.stream.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        // Ownership can be lost between chunks. Check before reading and before forwarding, so a
        // gateway that died mid-stream does not leave a reader attached to a gone process.
        if (!gateway.ownsRunningChild()) {
          controller.abort();
          return;
        }
        const { value, done } = await reader.read();
        if (done) break;
        reply(chunkChannel, decoder.decode(value, { stream: true }));
      }
      reply(endChannel);
    } catch (error) {
      if (!controller.signal.aborted) {
        reply(errorChannel, error instanceof Error ? error.message : 'The stream failed.');
      }
    } finally {
      streamControllers.delete(id);
    }
  });
  ipcMain.on('gateway:stream:cancel', (event, id) => {
    if (!trustedIpcSender(event)) return;
    streamControllers.get(id)?.abort();
    streamControllers.delete(id);
  });
}

const isMac = process.platform === 'darwin';

function createWindow() {
  window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0c0b09',
    title: 'OmniHilbras',
    icon: join(projectRoot, 'brand/logo-512.png'),
    show: false,
    // The dashboard header is the title bar. macOS keeps its traffic lights (hiddenInset); Linux and
    // Windows get a frameless window with the controls rendered in the header, because a native title
    // bar above the app's own navigation was two bars saying the same thing.
    ...(isMac ? { titleBarStyle: 'hiddenInset' } : { frame: false }),
    webPreferences: {
      preload: join(projectRoot, 'desktop/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
      ...(process.env.OMNIHILBRAS_SMOKE === '1' ? { additionalArguments: ['--omnihilbras-smoke'] } : {}),
    },
  });
  window.once('ready-to-show', () => window.show());
  // Close-to-tray: the gateway keeps serving and the tray icon is the way back. Quit is the tray's
  // Quit item, which sets `quitting` first so this handler does not swallow it.
  window.on('close', (event) => {
    if (quitting) return;
    if (!appSettings().closeToTray) {
      quitting = true;
      app.quit();
      return;
    }
    event.preventDefault();
    window.hide();
  });
  const sendMaximized = () => send('window:maximized', window?.isMaximized() ?? false);
  window.on('maximize', sendMaximized);
  window.on('unmaximize', sendMaximized);
  window.webContents.setWindowOpenHandler(({ url }) => {
    // Provider links belong in the user's browser, never in a second Electron window with a preload.
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    // Compare the **origin**, not a string prefix: `app://omnihilbras.evil.com` starts with `app://omnihilbras`.
    if (isAppOrigin(url)) return;
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
  });
  window.loadURL(DEV_URL).catch((error) => {
    window.loadURL(`data:text/html,<pre>OmniHilbras failed to load: ${String(error.message)}</pre>`);
  });

  if (process.env.OMNIHILBRAS_SMOKE === '1') {
    window.webContents.once('did-finish-load', async () => {
      try {
        // One poll of the status hook and one supervisor state read; a capture at `did-finish-load`
        // sees the shell before either resolves.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        for (let attempt = 0; attempt < 40 && gateway.state === 'starting'; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const title = await window.webContents.executeJavaScript('document.title');
        const probe = await window.webContents.executeJavaScript("window.omnihilbras.gateway.request('/v1/connections').then(r => ({ status: r.status, ok: r.ok }))");
        const text = await window.webContents.executeJavaScript('document.body.innerText.slice(0, 500)');
        const cycle = await window.webContents.executeJavaScript(`(async () => {
          const stopped = await window.omnihilbras.server.stop();
          const started = await window.omnihilbras.server.start();
          return { stopped: stopped.state, started: started.state };
        })()`);
        const feed = await window.webContents.executeJavaScript(`(async () => {
          await window.omnihilbras.gateway.request('/v1/chat/completions', {
            method: 'POST',
            body: JSON.stringify({ model: 'definitely-not-a-model', messages: [{ role: 'user', content: 'hi' }] }),
          });
          await new Promise((resolve) => setTimeout(resolve, 800));
          return document.querySelector('[aria-label="Live requests"]')?.innerText ?? '';
        })()`);
        const controls = await window.webContents.executeJavaScript(`(async () => {          const minimize = Boolean(document.querySelector('[aria-label="Minimize window"]'));
          const maximize = Boolean(document.querySelector('[aria-label="Maximize window"], [aria-label="Restore window"]'));
          const draggable = Boolean(document.querySelector('header.window-drag'));
          const before = await window.omnihilbras.windowControls.isMaximized();
          window.omnihilbras.windowControls.toggleMaximize();
          await new Promise((resolve) => setTimeout(resolve, 400));
          const after = await window.omnihilbras.windowControls.isMaximized();
          if (after) {
            window.omnihilbras.windowControls.toggleMaximize();
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
          return { minimize, maximize, draggable, before, after };
        })()`);
        const shells = await window.webContents.executeJavaScript(`({
          shells: document.querySelectorAll('.dashboard-shell').length,
          serversHeadings: [...document.querySelectorAll('h1,h2')].filter((node) => node.textContent === 'Servers').length,
          gatewayUrl: globalThis.__OMNIHILBRAS_GATEWAY_URL__ ?? null,
          clipboardBridge: typeof window.omnihilbras?.clipboard?.writeText === 'function',
        })`);
        // A check that returns no result used to leave the state at `checking` forever with no event and
        // no visible UI. Drive it here so a packaged smoke run proves the state reaches a terminal value.
        await checkForUpdates();
        console.log(`SMOKE ${JSON.stringify({ url: window.webContents.getURL(), title, probe, cycle, controls, shells, feed, text, updateStatus: updateState.status, updateReason: updateState.reason, server: gateway.snapshot() })}`);
      } catch (error) {
        console.log(`SMOKE-ERROR ${error instanceof Error ? error.message : String(error)}`);
      }
      await gateway.stop();
      app.quit();
    });
  }
}

const locked = app.requestSingleInstanceLock();
if (!locked) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.whenReady().then(async () => {
    protocol.handle(APP_SCHEME, serveApp);
    // The dashboard needs no browser permission: no camera, microphone, notifications, clipboard read,
    // geolocation or MIDI. Refusing all of them is smaller than an allowlist and cannot drift.
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    wireIpc();
    createWindow();
    createTray();
    if (appSettings().autoStartGateway) {
      try {
        await gateway.start();
      } catch {
        // The window shows the failed state and offers Restart; a startup failure is not a reason to
        // quit the app and lose the log that explains it.
      }
    }
    broadcastState();
    if (appSettings().checkUpdatesOnLaunch) {
      setTimeout(() => { void checkForUpdates(); }, 5_000);
      // The docs promise a timer: a long-running tray app cannot rely on launch alone. Six hours matches
      // the gateway's own release cache, so the two surfaces do not disagree by hours about "latest".
      setInterval(() => { void checkForUpdates(); }, 6 * 60 * 60 * 1000).unref();
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showWindow();
    });
  });

  // The app lives in the tray. Closing the last window hides it; only the tray's Quit exits.
  // This handler exists to stop Electron's default "quit when the last window closes".
  app.on('window-all-closed', () => undefined);
  let quittingSeen = false;
  app.on('before-quit', (event) => {
    // `before-quit` is synchronous, so an un-awaited stop is a race: Electron can exit before the
    // gateway sees SIGTERM, leaving the port held. The first quit is deferred until the child is gone.
    if (quittingSeen) return;
    if (installingUpdate) {
      quittingSeen = true;
      return;
    }
    event.preventDefault();
    quittingSeen = true;
    quitting = true;
    void (async () => {
      await stopLogForwarding();
      await gateway.stop();
      app.quit();
    })();
  });
}
