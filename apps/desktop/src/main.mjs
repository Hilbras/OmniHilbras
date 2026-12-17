import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  shell,
  Tray,
  utilityProcess,
} from 'electron';
import electronUpdater from 'electron-updater';
import { assetPath, dashboardDir, gatewayEntry } from './paths.mjs';
import { reclaimDesktopPort, removePidFile, writePidFile } from './port-reclaim.mjs';
import { DESKTOP_GATEWAY_PORT, readDesktopSettings, writeDesktopSettings } from './settings.mjs';
import { compareVersions, snapStableVersion } from './snap-update.mjs';
import { detectStore, storeUpdateReason } from './store-mode.mjs';
import { updateFeed } from './update-feed.mjs';

const { autoUpdater } = electronUpdater;

/** First line of the main process; the startup trace reports both window and gateway against it. */
const processStartedAt = Date.now();

const SCHEME = 'app';
const HOST = 'omnihilbras';
const here = dirname(fileURLToPath(import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};
/**
 * The renderer talks to the local gateway directly, so `connect-src` names that one origin.
 * `gatewayPort` is defined below; this is a function because the port is resolved at startup.
 */
function contentSecurityPolicy() {
  return (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; " +
    `connect-src 'self' http://127.0.0.1:${gatewayPort} ws://127.0.0.1:${gatewayPort}; ` +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none';"
  );
}

let mainWindow;
let tray;
let gatewayProcess;
/** Lifecycle facts the dashboard reads; the page must not guess them. */
let serverState = 'stopped';
let serverStartedAt;
let serverLastError;
let intentionalStop = false;
let quitting = false;
let restartAttempts = 0;
let allowQuit = false;
let quitInProgress = false;
let updateTimers;

const isMac = process.platform === 'darwin';
/**
 * A store build owns both the data location and the update channel:
 *
 * - Snap: `$SNAP_USER_COMMON` survives revisions; `$SNAP_USER_DATA` is revision-scoped, so the
 *   default `$HOME/.config` would lose settings and accounts on every refresh.
 * - Microsoft Store (MSIX): writes under the packaged `%APPDATA%` location, not the CLI's unrelated
 *   `~/.config` path.
 *
 * Direct `.deb`, AppImage, NSIS and macOS builds keep the shared CLI vault exactly as before.
 */
const store = detectStore(process.env, process.windowsStore === true);
if (store.kind === 'snap' && store.commonDir) {
  const storeUserData = join(store.commonDir, 'desktop');
  try {
    mkdirSync(storeUserData, { recursive: true, mode: 0o700 });
  } catch {
    // The settings reader creates the directory again; a read-only common dir will report itself.
  }
  app.setPath('userData', storeUserData);
}
const settingsFile = join(app.getPath('userData'), 'config.json');
/**
 * The CLI and the desktop gateway share one vault on direct installs. The desktop's Electron
 * `userData` directory is not it: that made an exported backup imported in the other surface look
 * like it did nothing. `$XDG_CONFIG_HOME/omnihilbras` (or `~/.config/omnihilbras`) is the same
 * directory the standalone gateway chooses when `OMNIHILBRAS_DATA_DIR` is unset.
 */
const storeDataDir =
  store.kind === 'snap' && store.commonDir
    ? join(store.commonDir, 'omnihilbras')
    : store.kind === 'microsoft'
      ? join(app.getPath('userData'), 'gateway-data')
      : undefined;
const sharedDataDir =
  storeDataDir ?? join(process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config'), 'omnihilbras');
const legacyDataDir = app.getPath('userData');
if (!existsSync(join(sharedDataDir, 'state.db'))) {
  const legacyState = join(legacyDataDir, 'state.db');
  if (existsSync(legacyState)) {
    try {
      mkdirSync(sharedDataDir, { recursive: true, mode: 0o700 });
      for (const name of ['state.db', 'state.db-wal', 'state.db-shm', 'kek', 'models-dev.json']) {
        const source = join(legacyDataDir, name);
        if (existsSync(source)) copyFileSync(source, join(sharedDataDir, name));
      }
    } catch {
      // A failed migration must not stop the app; the legacy directory stays untouched.
    }
  }
}
let desktopSettings = readDesktopSettings(settingsFile);
// One fixed desktop gateway port. The environment override exists for the smoke test and portable
// installs, never the development gateway's 20138: that separation keeps a packaged app from taking
// a dev server's port.
const gatewayPort = Number(process.env.OMNIHILBRAS_PORT) || DESKTOP_GATEWAY_PORT;
const dashboardToken = randomBytes(32).toString('base64url');

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app
    .whenReady()
    .then(boot)
    .catch((error) => {
      console.error(error);
      app.quit();
    });
}

async function serveApp(request) {
  const url = new URL(request.url);
  if (url.hostname !== HOST) return new Response('Not found', { status: 404 });
  let pathname = decodeURIComponent(url.pathname);
  // The dashboard is one React Router mounted at `/dashboard`, exactly as it is on the web.
  if (pathname === '/' || pathname === '' || pathname === '/dashboard' || pathname.startsWith('/dashboard/')) {
    pathname = '/dashboard.html';
  }
  const root = resolve(dashboardDir({ packaged: app.isPackaged, resourcesPath: process.resourcesPath }));
  const target = resolve(root, `.${pathname}`);
  if (target !== root && !target.startsWith(root + sep)) return new Response('Forbidden', { status: 403 });
  try {
    const data = await readFile(target);
    return new Response(data, {
      headers: {
        'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
        'content-security-policy': contentSecurityPolicy(),
      },
    });
  } catch {
    const index = await readFile(join(root, 'dashboard.html'));
    return new Response(index, {
      headers: {
        'content-type': MIME['.html'],
        'content-security-policy': contentSecurityPolicy(),
      },
    });
  }
}

function tokenFile() {
  return join(sharedDataDir, `dashboard-token-${gatewayPort}`);
}

function gatewayPidFile() {
  return join(sharedDataDir, `desktop-gateway-${gatewayPort}.pid`);
}

async function waitForGateway(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${gatewayPort}/health`);
      if (response.ok && existsSync(tokenFile())) return;
    } catch {
      // not ready yet
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  }
  throw new Error(`gateway did not start on port ${gatewayPort}`);
}

function gatewayEnv() {
  return {
    ...process.env,
    // Direct installs omit this so the gateway picks the same `$XDG_CONFIG_HOME/omnihilbras` as the
    // CLI. Store builds pass their own persistent directory because the store guarantees it.
    ...(storeDataDir ? { OMNIHILBRAS_DATA_DIR: sharedDataDir } : {}),
    OMNIHILBRAS_PORT: String(gatewayPort),
    OMNIHILBRAS_DASHBOARD_TOKEN: dashboardToken,
  };
}

function serverSnapshot() {
  return {
    state: serverState,
    port: gatewayPort,
    restartCount: restartAttempts,
    ...(serverStartedAt ? { startedAt: serverStartedAt } : {}),
    ...(serverLastError ? { lastError: serverLastError } : {}),
  };
}

async function startGateway() {
  if (gatewayProcess) return;
  const reclaim = await reclaimDesktopPort({ port: gatewayPort, pidFile: gatewayPidFile() });
  if (reclaim.status === 'foreign') {
    serverState = 'failed';
    serverLastError = `Port ${gatewayPort} is used by another application. The desktop app did not stop it.`;
    throw new Error(serverLastError);
  }
  if (reclaim.status === 'unknown-owner') {
    serverState = 'failed';
    serverLastError = `An OmniHilbras gateway holds port ${gatewayPort}, but its process could not be identified.`;
    throw new Error(serverLastError);
  }
  const entry = gatewayEntry({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
  if (!existsSync(entry)) throw new Error(`Gateway bundle missing at ${entry}; run pnpm build:cli first.`);
  serverState = 'starting';
  serverLastError = undefined;
  const child = utilityProcess.fork(entry, [], {
    env: gatewayEnv(),
    stdio: 'pipe',
    serviceName: 'omnihilbras-gateway',
  });
  gatewayProcess = child;
  child.once('spawn', () => {
    if (child.pid) writePidFile(gatewayPidFile(), child.pid);
  });
  child.stdout?.on('data', (chunk) => process.stdout.write(String(chunk)));
  child.stderr?.on('data', (chunk) => process.stderr.write(String(chunk)));
  child.on('exit', () => {
    gatewayProcess = undefined;
    serverStartedAt = undefined;
    removePidFile(gatewayPidFile());
    if (quitting) return;
    if (intentionalStop) {
      intentionalStop = false;
      serverState = 'stopped';
      return;
    }
    serverState = 'failed';
    serverLastError = 'the gateway process exited';
    restartAttempts += 1;
    setTimeout(
      () => startGateway().catch((error) => console.error('gateway restart failed', error)),
      Math.min(1000 * restartAttempts, 5000),
    );
  });
  try {
    await waitForGateway();
    serverState = 'running';
    serverStartedAt = new Date().toISOString();
    serverLastError = undefined;
    if (process.env.OMNIHILBRAS_STARTUP_TRACE === '1') {
      console.log(`DESKTOP_GATEWAY_READY ${Date.now() - processStartedAt}ms`);
    }
  } catch (error) {
    serverState = 'failed';
    serverLastError = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

async function stopGateway() {
  if (!gatewayProcess) {
    serverState = 'stopped';
    return;
  }
  const child = gatewayProcess;
  intentionalStop = true;
  serverState = 'stopping';
  gatewayProcess = undefined;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    child.once('exit', finish);
    child.kill();
    // A child that does not answer the signal must not keep the app from quitting forever.
    setTimeout(finish, 3_000).unref();
  });
  removePidFile(gatewayPidFile());
  if (serverState === 'stopping') serverState = 'stopped';
}

async function restartGateway() {
  await stopGateway();
  restartAttempts = 0;
  await startGateway();
  return serverSnapshot();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    // v4's window: the dashboard header is the title bar. macOS keeps its traffic lights; Linux and
    // Windows are frameless and draw the controls in that header, so there is never a native bar
    // above the app's own navigation.
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0c0b09',
    title: 'OmniHilbras',
    show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset' } : { frame: false }),
    icon: assetPath('icon.png', { packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`${SCHEME}://${HOST}/dashboard`);
  mainWindow.once('ready-to-show', () => {
    if (process.env.OMNIHILBRAS_STARTUP_TRACE === '1') {
      console.log(`DESKTOP_WINDOW_READY ${Date.now() - processStartedAt}ms`);
    }
    mainWindow?.show();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Provider links belong in the user's browser, not in a second Electron window.
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let appUrl = false;
    try {
      const parsed = new URL(url);
      appUrl = parsed.protocol === `${SCHEME}:` && parsed.hostname === HOST;
    } catch {
      appUrl = false;
    }
    if (appUrl) return;
    event.preventDefault();
    if (url.startsWith('https://')) void shell.openExternal(url);
  });
  // Close-to-tray: the gateway keeps serving and the tray icon is the way back. The tray's Quit item
  // sets `quitting` first so this handler does not swallow the real quit.
  mainWindow.on('close', (event) => {
    if (quitting) return;
    if (!desktopSettings.closeToTray) {
      quitting = true;
      app.quit();
      return;
    }
    event.preventDefault();
    mainWindow?.hide();
  });
  const sendMaximized = () => mainWindow?.webContents.send('desktop:window-maximized', mainWindow.isMaximized());
  mainWindow.on('maximize', sendMaximized);
  mainWindow.on('unmaximize', sendMaximized);
  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });

  if (process.env.OMNIHILBRAS_SMOKE === '1') {
    mainWindow.webContents.on('console-message', (_event, level, message) => {
      console.log(`RENDERER[${level}] ${message}`);
    });
    mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.error(`LOAD_FAIL ${code} ${description} ${url}`);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500));
      const text = await mainWindow.webContents
        .executeJavaScript(
          'JSON.stringify({ text: document.body.innerText.slice(0, 200), rootChildren: document.getElementById("root")?.children.length ?? -1 })',
        )
        .catch(() => '');
      console.log(`DESKTOP_SMOKE_OK ${text}`);
      setTimeout(() => {
        quitting = true;
        app.quit();
      }, 500);
    });
    setTimeout(() => {
      console.error('DESKTOP_SMOKE_TIMEOUT');
      quitting = true;
      app.quit();
    }, 20000).unref();
  }
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function boot() {
  const smoke = process.env.OMNIHILBRAS_SMOKE === '1';
  // The smoke test is deterministic: it waits for the gateway so the captured page is the real one.
  // A normal launch does not: the window and dashboard are local files, so waiting for a health check
  // first only delays the first paint by the gateway's whole cold start.
  if (smoke && desktopSettings.autoStartGateway) {
    try {
      await startGateway();
    } catch {
      // The smoke run records the failure text; a startup failure is not a reason to skip cleanup.
    }
  }
  protocol.handle(SCHEME, serveApp);
  // Handlers first: the preload asks for the gateway config while the window loads.
  registerIpc();
  createWindow();
  createTray();
  setupUpdater();
  app.on('activate', () => showWindow());
  if (!smoke && desktopSettings.autoStartGateway) {
    startGateway().catch(() => {
      // The window shows the failed state and offers Restart; a startup failure is not a reason to
      // quit and lose the log that explains it.
    });
  }
}

function createTray() {
  const image = nativeImage.createFromPath(
    assetPath('tray.png', { packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
  );
  if (image.isEmpty()) return;
  tray = new Tray(image);
  tray.setToolTip('OmniHilbras');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Open OmniHilbras',
        click: () => showWindow(),
      },
      { label: 'Restart gateway', click: () => void restartGateway() },
      { label: 'Check for updates...', click: () => void checkForUpdates(true) },
      { type: 'separator' },
      {
        label: 'Launch at login',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => {
    if (!mainWindow) {
      createWindow();
      return;
    }
    mainWindow.show();
    mainWindow.focus();
  });
}

/**
 * The desktop updater.
 *
 * Better than v4's flow in four concrete ways: one state machine shared by the tray, Settings and the
 * prompt; every failure leaves an error state instead of a spinner; Linux .deb updates are streamed,
 * checksum-verified and handed to the package manager; and an unsigned build can never install an
 * update without an explicit `allowUnsigned` from the person at the keyboard. Release signatures are
 * not implemented yet, so `signed` stays false and says why instead of pretending a feed checksum is
 * proof of authorship.
 */
const RELEASE_URL = 'https://github.com/Hilbras/OmniHilbras/releases/latest';
let updater;
let updateState = { status: 'idle' };
let pendingDebFile;
let pendingDebPath = '';
let pendingDebSha = '';
let pendingZipFile;
let feedSource = 'github';
let feedBaseUrl = `${RELEASE_URL}/download/`;

function updateTrust() {
  const pinnedKey = process.env.OMNIHILBRAS_UPDATE_PUBLIC_KEY?.trim();
  if (!pinnedKey) {
    return {
      signed: false,
      reason: 'No release-signing key is configured, so this build cannot prove an update came from this project.',
    };
  }
  return { signed: false, reason: 'A release-signing key is configured, but this build does not verify it yet.' };
}

function canSelfUpdate() {
  if (store.kind !== 'none') return false;
  if (process.platform === 'linux') return Boolean(process.env.APPIMAGE);
  if (process.platform === 'darwin') return Boolean(pendingZipFile);
  return true;
}

function publishUpdate(next) {
  const trust = updateTrust();
  // Carry only the facts a later phase of the same update still needs. A raw spread of the previous
  // state kept an old `reason`, `percent` or version after the update was gone, so Settings showed
  // "current · 1.4.0" or a stale error while the next check was running.
  const carried =
    next.status === 'downloading' || next.status === 'downloaded' || next.status === 'installing'
      ? {
          version: updateState.version,
          installMethod: updateState.installMethod,
          canInstall: updateState.canInstall,
        }
      : {};
  updateState = { ...trust, feed: feedSource, store: store.kind, ...carried, ...next, trustReason: trust.reason };
  mainWindow?.webContents.send('desktop:update-state', updateState);
  return updateState;
}

async function loadUpdater() {
  if (updater) return updater;
  if (!app.isPackaged) return undefined;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  const customFeed = updateFeed(process.env.OMNIHILBRAS_UPDATE_FEED_URL);
  if (customFeed) {
    // Generic `latest*.yml` layout, the same files a GitHub release carries. The channel env is
    // not applied here: a local/self-hosted feed publishes one channel file, and selecting another
    // name would make the check look for a file the feed does not have.
    autoUpdater.setFeedURL({ provider: 'generic', url: customFeed });
    feedSource = 'custom';
    // The `.deb` path downloads the feed's file itself instead of asking electron-updater, so it
    // must resolve relative URLs against the same base. Using the GitHub URL here made a custom
    // feed download metadata from localhost and then the package from GitHub.
    feedBaseUrl = `${customFeed}/`;
  } else {
    const channel = process.env.OMNIHILBRAS_UPDATE_CHANNEL?.trim();
    if (channel === 'beta' || channel === 'latest' || channel === 'stable') autoUpdater.channel = channel;
  }
  autoUpdater.on('checking-for-update', () => publishUpdate({ status: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    const files = Array.isArray(info.files) ? info.files : [];
    pendingDebFile =
      process.platform === 'linux' && !process.env.APPIMAGE
        ? files.find((file) => typeof file?.url === 'string' && file.url.endsWith('.deb'))
        : undefined;
    pendingZipFile =
      process.platform === 'darwin'
        ? files.find((file) => typeof file?.url === 'string' && file.url.endsWith('.zip'))
        : undefined;
    pendingDebPath = '';
    const debUpdate = Boolean(pendingDebFile);
    publishUpdate({
      status: 'available',
      version: info.version,
      canInstall: canSelfUpdate() || debUpdate,
      installMethod: debUpdate ? 'deb' : 'auto',
      ...(debUpdate
        ? { reason: 'Linux .deb: this app downloads and verifies the package, then opens the system installer.' }
        : {}),
    });
  });
  autoUpdater.on('update-not-available', () => {
    pendingDebFile = undefined;
    pendingZipFile = undefined;
    pendingDebPath = '';
    publishUpdate({ status: 'current' });
  });
  autoUpdater.on('download-progress', (progress) =>
    publishUpdate({ status: 'downloading', percent: Math.round(progress.percent) }),
  );
  autoUpdater.on('update-downloaded', (info) =>
    publishUpdate({ status: 'downloaded', version: info.version, canInstall: canSelfUpdate() }),
  );
  autoUpdater.on('error', (error) => {
    publishUpdate({ status: 'error', reason: error instanceof Error ? error.message : String(error) });
  });
  updater = autoUpdater;
  return updater;
}

/**
 * A snap cannot replace itself, but it can tell whether the Store has a newer stable revision.
 *
 * The click is handed to App Center: `snap://<name>` is the URL scheme App Center registers, with a
 * `snap-store --snap <name>` fallback for a machine where the handler is missing.
 */
async function checkSnapForUpdates(manual = false) {
  publishUpdate({ status: 'checking' });
  try {
    const response = await fetch(`https://api.snapcraft.io/v2/snaps/info/${encodeURIComponent(store.name)}`, {
      headers: { accept: 'application/json', 'Snap-Device-Series': '16' },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`The Snap Store answered HTTP ${response.status}.`);
    const latest = snapStableVersion(await response.json());
    if (!latest) throw new Error('The Snap Store did not list a stable revision for this architecture.');
    if (compareVersions(latest, app.getVersion()) > 0) {
      return publishUpdate({
        status: 'available',
        version: latest,
        canInstall: false,
        installMethod: 'snap',
        reason: 'This snap updates through App Center.',
      });
    }
    return publishUpdate({ status: 'current' });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    publishUpdate({ status: 'error', reason });
    if (manual) throw error;
    return updateState;
  }
}

async function openUpdateStore() {
  if (store.kind !== 'snap') {
    throw new Error(storeUpdateReason(store) || 'This build is not managed by a store.');
  }
  const url = `snap://${encodeURIComponent(store.name)}`;
  try {
    await shell.openExternal(url);
    return 'opened';
  } catch {
    // A missing URL handler in App Center/desktop-file cache: launch the same page directly.
    await new Promise((resolve, reject) => {
      const child = spawn('snap-store', ['--snap', store.name], { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    return 'opened';
  }
}

async function checkForUpdates(manual = false) {
  if (store.kind === 'snap') return checkSnapForUpdates(manual);
  if (store.kind !== 'none') {
    return publishUpdate({
      status: 'skipped',
      version: app.getVersion(),
      canInstall: false,
      reason: storeUpdateReason(store),
    });
  }
  if (!app.isPackaged) {
    publishUpdate({ status: 'skipped', reason: 'Development build: updates are checked in the packaged app.' });
    return updateState;
  }
  try {
    const active = await loadUpdater();
    publishUpdate({ status: 'checking' });
    const result = await active.checkForUpdates();
    if (!result) {
      const reason =
        'This package type cannot self-update. Install the packaged AppImage, .deb, NSIS or macOS zip build.';
      publishUpdate({ status: 'error', reason });
      if (manual) throw new Error(reason);
    }
    return updateState;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    publishUpdate({ status: 'error', reason });
    if (manual) throw error;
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
  const url = new URL(pendingDebFile.url, feedBaseUrl).toString();
  /**
   * A feed may name an artifact on any host, and the checksum comes from the same feed. Keep the
   * package on the feed's own origin: otherwise a feed compromise (or a loopback test feed) turns
   * into a download from an unrelated origin that the checksum cannot distinguish.
   */
  const feedOrigin = new URL(feedBaseUrl);
  const artifact = new URL(url);
  if (artifact.origin !== feedOrigin.origin) {
    throw new Error('The update feed listed its package on a different host than the feed itself.');
  }
  publishUpdate({ status: 'downloading', percent: 0 });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The .deb download failed with HTTP ${response.status}.`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let received = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      chunks.push(Buffer.from(chunk));
      received += chunk.length;
      if (total > 0)
        publishUpdate({ status: 'downloading', percent: Math.min(85, Math.round((received / total) * 85)) });
    }
  }
  const buffer = Buffer.concat(chunks);
  const digest = createHash('sha512').update(buffer).digest('base64');
  if (digest !== pendingDebFile.sha512) throw new Error('The downloaded .deb did not match the feed checksum.');
  /**
   * A private temporary directory, a fresh name that cannot traverse, and an exclusive create.
   *
   * The old path was `temp/OmniHilbras-<feed version>-amd64.deb`: the version is feed-controlled
   * (path separators included), and `writeFileSync` followed a pre-planted symlink.
   */
  const versionSegment = version.replace(/[^0-9A-Za-z.+_-]/g, '_');
  const directory = mkdtempSync(join(app.getPath('temp'), 'omnihilbras-update-'));
  const target = join(directory, `OmniHilbras-${versionSegment}-amd64.deb`);
  writeFileSync(target, buffer, { mode: 0o600, flag: 'wx' });
  pendingDebPath = target;
  pendingDebSha = pendingDebFile.sha512;
  return publishUpdate({ status: 'downloaded', canInstall: true, installMethod: 'deb' });
}

async function downloadUpdate() {
  if (store.kind !== 'none') throw new Error(storeUpdateReason(store));
  try {
    if (updateState.status === 'available' && updateState.installMethod === 'deb') return await downloadDebUpdate();
    const active = await loadUpdater();
    if (!active) throw new Error('Updates are only available in an installed build.');
    publishUpdate({ status: 'downloading', percent: 0 });
    await active.downloadUpdate();
    return updateState;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    publishUpdate({ status: 'error', reason });
    throw error;
  }
}

async function installUpdate() {
  if (store.kind !== 'none') throw new Error(storeUpdateReason(store));
  if (updateState.status !== 'downloaded') throw new Error('No downloaded update is ready to install.');
  const trust = updateTrust();
  /**
   * Consent is a native dialog owned by the main process.
   *
   * This used to be a renderer-supplied `allowUnsigned` flag plus a React dialog, so any script
   * running in the window could install a feed-supplied artifact without the person seeing a
   * question. The renderer can start the install; only the keyboard can confirm it.
   */
  if (!trust.signed) {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('There is no window to confirm the update.');
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'Install'],
      defaultId: 0,
      cancelId: 0,
      title: 'Install unverified update?',
      message: `Install OmniHilbras ${updateState.version ?? 'update'}?`,
      detail: `${trust.reason}\n\nOnly continue if you trust where this update came from.`,
    });
    if (choice.response !== 1) throw new Error('The update was not installed.');
  }
  if (updateState.installMethod === 'deb') {
    if (!pendingDebPath) throw new Error('The downloaded .deb is no longer available.');
    // Re-hash immediately before handing the path to the system installer: the file lives in a
    // private temp dir, but nothing between download and install may rewrite it unnoticed.
    const bytes = await readFile(pendingDebPath);
    if (createHash('sha512').update(bytes).digest('base64') !== pendingDebSha) {
      throw new Error('The downloaded package changed on disk before it could be installed.');
    }
    publishUpdate({ status: 'installing' });
    quitting = true;
    await stopGateway().catch(() => undefined);
    const failure = await shell.openPath(pendingDebPath);
    if (failure) {
      quitting = false;
      throw new Error(`The system installer could not be opened: ${failure}`);
    }
    allowQuit = true;
    app.quit();
    return;
  }
  if (!updater || typeof updater.quitAndInstall !== 'function') throw new Error('This build has no installer to run.');
  publishUpdate({ status: 'installing' });
  quitting = true;
  await stopGateway().catch(() => undefined);
  allowQuit = true;
  updater.quitAndInstall(false, true);
}

function clearUpdateTimers() {
  if (!updateTimers) return;
  clearTimeout(updateTimers.first);
  clearInterval(updateTimers.periodic);
  updateTimers = undefined;
}

/**
 * Background checks follow the saved preference. The manual tray/Settings action always works; this
 * only controls the 5 s launch check and the six-hour timer. Toggling the switch applies without a
 * restart, which is what the Settings copy promises.
 */
function configureUpdateChecks() {
  clearUpdateTimers();
  // A Snap is still checked: the Store knows its stable revision, and the notice is how a person finds
  // out that App Center has something to install. Only a store the app cannot query (Microsoft Store)
  // stays skipped.
  if (store.kind === 'microsoft') {
    publishUpdate({
      status: 'skipped',
      version: app.getVersion(),
      canInstall: false,
      reason: storeUpdateReason(store),
    });
    return;
  }
  if (!app.isPackaged || !desktopSettings.checkUpdatesOnLaunch) {
    if (store.kind === 'snap') {
      publishUpdate({
        status: 'skipped',
        version: app.getVersion(),
        canInstall: false,
        reason: 'Automatic update checks are off.',
      });
    }
    return;
  }
  const first = setTimeout(() => void checkForUpdates(false), 5_000);
  const periodic = setInterval(() => void checkForUpdates(false), 6 * 60 * 60 * 1000);
  first.unref();
  periodic.unref();
  updateTimers = { first, periodic };
}

function setupUpdater() {
  configureUpdateChecks();
  ipcMain.handle('desktop:check-updates', async () => {
    const state = await checkForUpdates(true);
    return { version: state.version ?? null, state };
  });
  ipcMain.handle('desktop:update-state', () => updateState);
  ipcMain.handle('desktop:update-check', () => checkForUpdates(true));
  ipcMain.handle('desktop:update-download', () => downloadUpdate());
  ipcMain.handle('desktop:update-install', (event) => {
    requireMainWindow(event);
    return installUpdate();
  });
  ipcMain.handle('desktop:update-open-store', () => openUpdateStore());
  ipcMain.handle('desktop:update-open-release', () => shell.openExternal(RELEASE_URL));
}

function fromMainWindow(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

function requireMainWindow(event) {
  if (!fromMainWindow(event)) throw new Error('This channel is only available to the OmniHilbras window.');
}

function registerIpc() {
  /**
   * The per-launch dashboard token and gateway URL reach the preload over synchronous IPC.
   *
   * They used to be appended to the renderer's command line (`--omnihilbras-token=…`), which is
   * world-readable through /proc/<pid>/cmdline on Linux — any local user could take over the
   * gateway. The handler answers only the app's own main frame.
   */
  ipcMain.on('desktop:gateway-config', (event) => {
    const frame = event.senderFrame;
    const trusted =
      fromMainWindow(event) && (frame === undefined || frame === null || frame.url.startsWith(`${SCHEME}://${HOST}/`));
    event.returnValue = trusted
      ? { token: dashboardToken, gatewayUrl: `http://127.0.0.1:${gatewayPort}` }
      : { token: '', gatewayUrl: '' };
  });
  ipcMain.handle('desktop:copy', (event, value) => {
    requireMainWindow(event);
    if (typeof value !== 'string') throw new Error('copy expects a string');
    clipboard.writeText(value);
    return true;
  });
  ipcMain.handle('desktop:server-status', (event) => {
    requireMainWindow(event);
    return serverSnapshot();
  });
  ipcMain.handle('desktop:start-gateway', async (event) => {
    requireMainWindow(event);
    if (!gatewayProcess) await startGateway();
    return serverSnapshot();
  });
  ipcMain.handle('desktop:stop-gateway', async (event) => {
    requireMainWindow(event);
    await stopGateway();
    return serverSnapshot();
  });
  ipcMain.handle('desktop:restart-gateway', async (event) => {
    requireMainWindow(event);
    await restartGateway();
    return true;
  });
  ipcMain.handle('desktop:open-external', async (event, url) => {
    requireMainWindow(event);
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new Error('only https links are allowed');
    await shell.openExternal(url);
    return true;
  });
  ipcMain.handle('desktop:settings-get', (event) => {
    requireMainWindow(event);
    return desktopSettings;
  });
  ipcMain.handle('desktop:settings-set', async (event, patch) => {
    requireMainWindow(event);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Settings must be an object.');
    const allowed = new Set(['closeToTray', 'autoStartGateway', 'checkUpdatesOnLaunch']);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) throw new Error(`Unknown desktop setting: ${key}`);
    }
    for (const key of ['closeToTray', 'autoStartGateway', 'checkUpdatesOnLaunch']) {
      if (key in patch && typeof patch[key] !== 'boolean') throw new Error(`${key} must be true or false.`);
    }
    desktopSettings = writeDesktopSettings(settingsFile, desktopSettings, patch);
    if ('checkUpdatesOnLaunch' in patch) configureUpdateChecks();
    return desktopSettings;
  });
  ipcMain.on('desktop:window-minimize', (event) => {
    if (!fromMainWindow(event)) return;
    mainWindow?.minimize();
  });
  ipcMain.on('desktop:window-toggle-maximize', (event) => {
    if (!fromMainWindow(event) || !mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('desktop:window-close', (event) => {
    if (!fromMainWindow(event)) return;
    mainWindow?.close();
  });
  ipcMain.handle('desktop:window-is-maximized', (event) => {
    requireMainWindow(event);
    return mainWindow?.isMaximized() ?? false;
  });
}

// The app lives in the tray. Closing the last window hides it; only Quit exits. Without this
// handler Electron quits on the last close, so close-to-tray could never work.
app.on('window-all-closed', () => undefined);

app.on('before-quit', (event) => {
  if (allowQuit) return;
  event.preventDefault();
  if (quitInProgress) return;
  quitInProgress = true;
  quitting = true;
  clearUpdateTimers();
  void stopGateway().finally(() => {
    allowQuit = true;
    app.quit();
  });
});
