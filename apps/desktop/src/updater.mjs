/**
 * The desktop updater: feed selection, check/download/install state machine, and the snap Store check.
 *
 * Everything Electron- or app-specific is injected (`ctx`) so this module stays a plain state machine
 * that `main.mjs` wires to the window, tray and IPC. One state machine is shared by the tray, Settings
 * and the prompt; every failure leaves an error state instead of a spinner.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import electronUpdater from 'electron-updater';
import { compareVersions, snapStableVersion } from './snap-update.mjs';
import { storeUpdateReason } from './store-mode.mjs';
import { updateFeed } from './update-feed.mjs';

export const RELEASE_URL = 'https://github.com/Hilbras/OmniHilbras/releases/latest';

const { autoUpdater } = electronUpdater;

export function createUpdater(ctx) {
  const { app, shell, dialog, ipcMain, store, getMainWindow, getSettings, stopGateway } = ctx;

  let updater;
  let updateState = { status: 'idle' };
  let pendingDebFile;
  let pendingDebPath = '';
  let pendingDebSha = '';
  let pendingZipFile;
  let feedSource = 'github';
  let feedBaseUrl = `${RELEASE_URL}/download/`;
  let updateTimers;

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
    const mainWindow = getMainWindow();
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
      const mainWindow = getMainWindow();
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
      ctx.setQuitting(true);
      await stopGateway().catch(() => undefined);
      const failure = await shell.openPath(pendingDebPath);
      if (failure) {
        ctx.setQuitting(false);
        throw new Error(`The system installer could not be opened: ${failure}`);
      }
      ctx.setAllowQuit(true);
      app.quit();
      return;
    }
    if (!updater || typeof updater.quitAndInstall !== 'function')
      throw new Error('This build has no installer to run.');
    publishUpdate({ status: 'installing' });
    ctx.setQuitting(true);
    await stopGateway().catch(() => undefined);
    ctx.setAllowQuit(true);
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
    if (!app.isPackaged || !getSettings().checkUpdatesOnLaunch) {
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
      ctx.requireMainWindow(event);
      return installUpdate();
    });
    ipcMain.handle('desktop:update-open-store', () => openUpdateStore());
    ipcMain.handle('desktop:update-open-release', () => shell.openExternal(RELEASE_URL));
  }

  return {
    setupUpdater,
    configureUpdateChecks,
    clearUpdateTimers,
    checkForUpdates,
    getUpdateState: () => updateState,
  };
}
