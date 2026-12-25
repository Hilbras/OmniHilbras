const { contextBridge, ipcRenderer } = require('electron');

/**
 * The token and gateway URL arrive over synchronous IPC, not command-line arguments.
 *
 * Renderer argv is world-readable through /proc/<pid>/cmdline, so passing the owner token there
 * let any local user act as the dashboard owner. The main process answers only this window's own
 * frame.
 */
let gatewayConfig = { token: '', gatewayUrl: '' };
try {
  gatewayConfig = ipcRenderer.sendSync('desktop:gateway-config') || gatewayConfig;
} catch {
  // The main process is not ready; the bridge still loads and the dashboard reports the gateway
  // as unreachable instead of failing to start.
}

contextBridge.exposeInMainWorld('omniDesktop', {
  dashboardToken: gatewayConfig.token,
  gatewayUrl: gatewayConfig.gatewayUrl,
  platform: process.platform,
  copy: (text) => ipcRenderer.invoke('desktop:copy', text),
  restartGateway: () => ipcRenderer.invoke('desktop:restart-gateway'),
  serverStatus: () => ipcRenderer.invoke('desktop:server-status'),
  startGateway: () => ipcRenderer.invoke('desktop:start-gateway'),
  stopGateway: () => ipcRenderer.invoke('desktop:stop-gateway'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  windowControls: {
    minimize: () => ipcRenderer.send('desktop:window-minimize'),
    toggleMaximize: () => ipcRenderer.send('desktop:window-toggle-maximize'),
    close: () => ipcRenderer.send('desktop:window-close'),
    isMaximized: () => ipcRenderer.invoke('desktop:window-is-maximized'),
    onMaximized: (callback) => {
      const listener = (_event, maximized) => callback(maximized);
      ipcRenderer.on('desktop:window-maximized', listener);
      return () => ipcRenderer.removeListener('desktop:window-maximized', listener);
    },
  },
  settings: {
    get: () => ipcRenderer.invoke('desktop:settings-get'),
    set: (patch) => ipcRenderer.invoke('desktop:settings-set', patch),
  },
  appInfo: () => ipcRenderer.invoke('desktop:app-info'),
  backup: {
    save: (content, filename) => ipcRenderer.invoke('desktop:backup-save', content, filename),
  },
  diagnostics: {
    export: () => ipcRenderer.invoke('desktop:diagnostics-export'),
  },
  checkUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  updates: {
    getState: () => ipcRenderer.invoke('desktop:update-state'),
    check: () => ipcRenderer.invoke('desktop:update-check'),
    download: () => ipcRenderer.invoke('desktop:update-download'),
    install: (options) => ipcRenderer.invoke('desktop:update-install', options),
    openStore: () => ipcRenderer.invoke('desktop:update-open-store'),
    openRelease: () => ipcRenderer.invoke('desktop:update-open-release'),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('desktop:update-state', listener);
      return () => ipcRenderer.removeListener('desktop:update-state', listener);
    },
  },
});
