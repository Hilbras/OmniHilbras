/**
 * The desktop IPC surface: every `desktop:*` channel the preload exposes.
 *
 * `main.mjs` supplies the live state through `ctx` (window, settings, gateway control, updater) so
 * this module owns only channel names, argument validation and reply shapes.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { safeFilename, uniquePath, writeExportFile } from './file-save.mjs';
import { writeDesktopSettings } from './settings.mjs';

export function createIpc(ctx, { app, shell, dialog, ipcMain, session, clipboard, store, SCHEME, HOST }) {
  const {
    getMainWindow,
    requireMainWindow,
    fromMainWindow,
    getSettings,
    setSettings,
    serverSnapshot,
    startGateway,
    stopGateway,
    restartGateway,
    updater,
    dashboardToken,
    gatewayPort,
    sharedDataDir,
    gatewayLogRing,
    settingsFile,
  } = ctx;

  function registerIpc() {
    /**
     * Renderer blob downloads (the Request log Export) have no path without a handler: Electron's
     * default opens a save dialog that can stay hidden behind the app on Wayland. Save them into the
     * Downloads directory with a free name, which is what a browser does. Registered once here, not
     * per window, so a recreated window does not stack listeners.
     */
    session.defaultSession.on('will-download', (_event, item) => {
      const downloads = app.getPath('downloads');
      try {
        mkdirSync(downloads, { recursive: true });
      } catch {
        // The directory usually exists; setSavePath will fail loudly if it cannot be created.
      }
      item.setSavePath(uniquePath(downloads, item.getFilename() || 'omnihilbras-export.json'));
    });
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
        fromMainWindow(event) &&
        (frame === undefined || frame === null || frame.url.startsWith(`${SCHEME}://${HOST}/`));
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
      await startGateway();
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
      return getSettings();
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
      setSettings(writeDesktopSettings(settingsFile, getSettings(), patch));
      if ('checkUpdatesOnLaunch' in patch) updater.configureUpdateChecks();
      return getSettings();
    });
    ipcMain.on('desktop:window-minimize', (event) => {
      if (!fromMainWindow(event)) return;
      getMainWindow()?.minimize();
    });
    ipcMain.on('desktop:window-toggle-maximize', (event) => {
      const mainWindow = getMainWindow();
      if (!fromMainWindow(event) || !mainWindow) return;
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    });
    ipcMain.on('desktop:window-close', (event) => {
      if (!fromMainWindow(event)) return;
      getMainWindow()?.close();
    });
    ipcMain.handle('desktop:window-is-maximized', (event) => {
      requireMainWindow(event);
      return getMainWindow()?.isMaximized() ?? false;
    });
    ipcMain.handle('desktop:app-info', (event) => {
      requireMainWindow(event);
      return {
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        packaged: app.isPackaged,
        electron: process.versions.electron ?? '',
        chrome: process.versions.chrome ?? '',
        node: process.versions.node ?? '',
      };
    });
    ipcMain.handle('desktop:backup-save', async (event, content, filename) => {
      requireMainWindow(event);
      if (typeof content !== 'string') throw new Error('backup save expects the file contents as a string.');
      const name = safeFilename(filename, 'omnihilbras-backup.json');
      const exportDir = process.env.OMNIHILBRAS_EXPORT_DIR?.trim();
      if (exportDir) {
        const target = uniquePath(exportDir, name);
        writeExportFile(target, content);
        return { saved: true, path: target };
      }
      const downloads = app.getPath('downloads');
      const choice = await dialog.showSaveDialog(getMainWindow(), {
        title: 'Save encrypted backup',
        defaultPath: join(downloads, name),
        filters: [{ name: 'OmniHilbras backup', extensions: ['json'] }],
      });
      if (choice.canceled || !choice.filePath) return { saved: false };
      writeExportFile(choice.filePath, content);
      return { saved: true, path: choice.filePath };
    });
    ipcMain.handle('desktop:diagnostics-export', async (event) => {
      requireMainWindow(event);
      const now = new Date();
      const stamp = now.toISOString().slice(0, 10);
      const report = {
        exportedAt: now.toISOString(),
        app: {
          version: app.getVersion(),
          packaged: app.isPackaged,
          platform: process.platform,
          arch: process.arch,
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
          store: store.kind,
        },
        server: serverSnapshot(),
        settings: getSettings(),
        updates: updater.getUpdateState(),
        dataDir: sharedDataDir,
        gatewayLogTail: [...gatewayLogRing],
      };
      const name = safeFilename(`omnihilbras-diagnostics-${stamp}.json`);
      const content = `${JSON.stringify(report, null, 2)}\n`;
      const exportDir = process.env.OMNIHILBRAS_EXPORT_DIR?.trim();
      if (exportDir) {
        const target = uniquePath(exportDir, name);
        writeExportFile(target, content);
        return { path: target };
      }
      const choice = await dialog.showSaveDialog(getMainWindow(), {
        title: 'Save diagnostics',
        defaultPath: join(app.getPath('downloads'), name),
        filters: [{ name: 'Diagnostics', extensions: ['json'] }],
      });
      if (choice.canceled || !choice.filePath) return { path: '' };
      writeExportFile(choice.filePath, content);
      return { path: choice.filePath };
    });
  }

  return { registerIpc };
}
