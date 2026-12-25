/**
 * The native bridge, when the dashboard is running inside the desktop app.
 *
 * A browser has no `window.omnihilbras`; every caller feature-detects and keeps its existing
 * implementation for `pnpm dev`. The bridge is deliberately narrow: no filesystem, no shell, no token.
 */

export type DesktopServerState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';

export type DesktopServerLog = {
  at: string;
  stream: 'stdout' | 'stderr';
  line: string;
};

export type DesktopServerSnapshot = {
  state: DesktopServerState;
  host: string;
  port: number;
  pid?: number;
  startedAt?: string;
  lastError?: string;
  restarts?: number;
  logs: DesktopServerLog[];
};

export type UpdateState = {
  status:
    | 'idle'
    | 'checking'
    | 'available'
    | 'current'
    | 'downloading'
    | 'downloaded'
    | 'installing'
    | 'error'
    | 'skipped';
  /**
   * Whether this build can prove an update came from this project.
   *
   * `false` until release signing exists, and the banner asks for confirmation in that case rather than
   * installing something the feed merely claimed. The reason travels with it so the prompt can say why.
   */
  signed?: boolean;
  trustReason?: string;
  /** `custom` is `OMNIHILBRAS_UPDATE_FEED_URL`; `github` is the default release feed. */
  feed?: 'github' | 'custom';
  version?: string;
  percent?: number;
  reason?: string;
  canInstall?: boolean;
  /** `deb` means the downloaded file is handed to the system package manager, not auto-installed. */
  installMethod?: 'auto' | 'deb' | 'snap';
  /** Which store owns this build's updates; `none` is a directly installed package. */
  store?: 'none' | 'snap' | 'microsoft';
};

export type DesktopLogEvent = {
  at?: string;
  model?: string;
  providerId?: string;
  connectionId?: string;
  outcome?: 'success' | 'failure' | 'cancelled';
  errorCode?: string;
  attempts?: number;
  latencyMs?: number;
  requestId?: string;
  streamError?: string;
};

type GatewayResponse = { ok: boolean; status: number; text: string };

type StreamHandlers = {
  onChunk: (text: string) => void;
  onEnd: () => void;
  onError: (error: Error) => void;
};

export type DesktopAppSettings = {
  closeToTray: boolean;
  autoStartGateway: boolean;
  checkUpdatesOnLaunch: boolean;
};

export type OmniBridge = {
  desktop: true;
  /** The smoke run generates an intentional failure; it must not raise a user-visible toast. */
  smokeMode?: boolean;
  /** `process.platform`, so the header can keep macOS traffic lights and draw its own controls elsewhere. */
  platform: string;
  windowControls: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    onMaximized: (callback: (maximized: boolean) => void) => () => void;
  };
  diagnostics: {
    export: () => Promise<{ path: string }>;
  };
  backup: {
    save: (content: string, filename: string) => Promise<{ saved: boolean; path?: string }>;
  };
  appInfo: () => Promise<{
    version: string;
    platform: string;
    arch: string;
    packaged: boolean;
    electron: string;
    chrome: string;
    node: string;
  }>;
  /** The OS clipboard is owned by the main process; `app://` pages cannot rely on navigator.clipboard. */
  clipboard: { writeText: (text: string) => Promise<boolean> };
  /** Open a provider sign-in (or another documented link) in the default browser. */
  openExternal: (url: string) => Promise<void>;
  settings: {
    get: () => Promise<DesktopAppSettings>;
    set: (patch: Partial<DesktopAppSettings>) => Promise<DesktopAppSettings>;
  };
  updates: {
    getState: () => Promise<UpdateState>;
    check: () => Promise<UpdateState>;
    download: () => Promise<UpdateState>;
    install: (options?: { allowUnsigned?: boolean }) => Promise<void>;
    /** Snap builds: open App Center at the snap's page. */
    openStore: () => Promise<'opened'>;
    openRelease: () => Promise<void>;
    onState: (callback: (state: UpdateState) => void) => () => void;
  };
  server: {
    getState: () => Promise<DesktopServerSnapshot>;
    start: () => Promise<DesktopServerSnapshot>;
    stop: () => Promise<DesktopServerSnapshot>;
    restart: () => Promise<DesktopServerSnapshot>;
    onState: (callback: (state: DesktopServerSnapshot) => void) => () => void;
    onLog: (callback: (entry: DesktopServerLog) => void) => () => void;
  };
  gateway: {
    request: (
      path: string,
      init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal },
    ) => Promise<GatewayResponse>;
    streamChat: (
      path: string,
      init: { body: string; headers?: Record<string, string> },
      handlers: StreamHandlers,
    ) => () => void;
    onLog: (callback: (event: DesktopLogEvent) => void) => () => void;
    onLogState: (callback: (state: { connected: boolean; reason?: string }) => void) => () => void;
  };
};

declare global {
  interface Window {
    omnihilbras?: OmniBridge;
    /** The v5 desktop shell's bridge. Narrower than v4's; adapted below. */
    omniDesktop?: OmniDesktopBridge;
  }
}

type OmniDesktopServer = {
  state: DesktopServerState;
  port: number;
  restartCount?: number;
  startedAt?: string;
  lastError?: string;
};

type OmniDesktopBridge = {
  dashboardToken: string;
  gatewayUrl: string;
  platform: string;
  windowControls: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    onMaximized: (callback: (maximized: boolean) => void) => () => void;
  };
  settings: {
    get: () => Promise<DesktopAppSettings>;
    set: (patch: Partial<DesktopAppSettings>) => Promise<DesktopAppSettings>;
  };
  copy: (text: string) => Promise<boolean>;
  appInfo?: () => Promise<{
    version: string;
    platform: string;
    arch: string;
    packaged: boolean;
    electron?: string;
    chrome?: string;
    node?: string;
  }>;
  backup?: {
    save: (content: string, filename: string) => Promise<{ saved: boolean; path?: string }>;
  };
  diagnostics?: {
    export: () => Promise<{ path: string }>;
  };
  restartGateway: () => Promise<boolean>;
  serverStatus: () => Promise<OmniDesktopServer>;
  startGateway: () => Promise<OmniDesktopServer>;
  stopGateway: () => Promise<OmniDesktopServer>;
  openExternal: (url: string) => Promise<boolean>;
  checkUpdates: () => Promise<{ version: string | null; reason?: string }>;
  updates: {
    getState: () => Promise<UpdateState>;
    check: () => Promise<UpdateState>;
    download: () => Promise<UpdateState>;
    install: (options?: { allowUnsigned?: boolean }) => Promise<void>;
    /** Snap builds: open App Center at the snap's page. */
    openStore: () => Promise<'opened'>;
    openRelease: () => Promise<void>;
    onState: (callback: (state: UpdateState) => void) => () => void;
  };
};

/**
 * The v5 shell exposes `window.omniDesktop`; v4's pages read `window.omnihilbras`.
 *
 * Two things happen before any page runs: the gateway address and the per-launch token are published
 * as the globals the gateway client already reads, and the narrower bridge is adapted to the shape
 * the pages call. The adapter does not pretend an unavailable feature (updater download, native
 * window controls) works — it reports the idle truth, which is what those components expect when the
 * shell has not offered the capability.
 */
const omniDesktop = typeof window !== 'undefined' ? window.omniDesktop : undefined;
if (omniDesktop) {
  const scope = globalThis as {
    __OMNIHILBRAS_GATEWAY_URL__?: string;
    __OMNIHILBRAS_GATEWAY_TOKEN__?: string;
  };
  if (omniDesktop.gatewayUrl) scope.__OMNIHILBRAS_GATEWAY_URL__ = omniDesktop.gatewayUrl;
  if (omniDesktop.dashboardToken) scope.__OMNIHILBRAS_GATEWAY_TOKEN__ = omniDesktop.dashboardToken;
}

/**
 * Request headers the desktop bridge passes on to the gateway.
 *
 * Only the gateway's own namespaced headers are forwarded (provider/connection selection, phase,
 * token-saver opt-out); auth and content-type stay owned by the bridge. The dashboard token is
 * re-applied from the preload, so a caller header can never override it.
 */
function forwardableHeaders(headers: Record<string, string> | undefined, _token?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [key, value] of Object.entries(headers)) {
    const lowered = key.toLowerCase();
    if (lowered === 'x-omnihilbras-dashboard-token') continue;
    if (lowered.startsWith('x-omnihilbras-')) out[key] = value;
  }
  return out;
}

function v4Server(snapshot: OmniDesktopServer): DesktopServerSnapshot {
  return {
    state: snapshot.state,
    host: '127.0.0.1',
    port: snapshot.port,
    ...(snapshot.startedAt ? { startedAt: snapshot.startedAt } : {}),
    ...(snapshot.lastError ? { lastError: snapshot.lastError } : {}),
    restarts: snapshot.restartCount ?? 0,
    logs: [],
  };
}

function adaptDesktop(desktop: OmniDesktopBridge): OmniBridge {
  return {
    desktop: true,
    platform: desktop.platform,
    windowControls: {
      minimize: () => desktop.windowControls.minimize(),
      toggleMaximize: () => desktop.windowControls.toggleMaximize(),
      close: () => desktop.windowControls.close(),
      isMaximized: () => desktop.windowControls.isMaximized(),
      onMaximized: (callback) => desktop.windowControls.onMaximized(callback),
    },
    diagnostics: {
      export: async () => (desktop.diagnostics ? desktop.diagnostics.export() : { path: '' }),
    },
    backup: {
      save: async (content, filename) => (desktop.backup ? desktop.backup.save(content, filename) : { saved: false }),
    },
    appInfo: async () => {
      if (desktop.appInfo) {
        const info = await desktop.appInfo();
        return {
          version: info.version,
          platform: info.platform,
          arch: info.arch,
          packaged: info.packaged,
          electron: info.electron ?? '',
          chrome: info.chrome ?? '',
          node: info.node ?? '',
        };
      }
      return {
        version: '',
        platform: desktop.platform,
        arch: '',
        packaged: true,
        electron: '',
        chrome: '',
        node: '',
      };
    },
    clipboard: { writeText: (text) => desktop.copy(text) },
    openExternal: async (url) => {
      await desktop.openExternal(url);
    },
    settings: {
      get: () => desktop.settings.get(),
      set: (patch) => desktop.settings.set(patch),
    },
    updates: {
      getState: () => desktop.updates.getState(),
      check: () => desktop.updates.check(),
      download: () => desktop.updates.download(),
      install: (options) => desktop.updates.install(options),
      openStore: () => desktop.updates.openStore(),
      openRelease: () => desktop.updates.openRelease(),
      onState: (callback) => desktop.updates.onState(callback),
    },
    server: {
      getState: async () => v4Server(await desktop.serverStatus()),
      start: async () => v4Server(await desktop.startGateway()),
      stop: async () => v4Server(await desktop.stopGateway()),
      restart: async () => {
        await desktop.restartGateway();
        return v4Server(await desktop.serverStatus());
      },
      onState: () => () => undefined,
      onLog: () => () => undefined,
    },
    gateway: {
      request: async (path, init) => {
        try {
          const response = await fetch(`${desktop.gatewayUrl}${path}`, {
            method: init?.method ?? 'GET',
            cache: 'no-store',
            // The model Test aborts its request after 30 s. Dropping the caller's signal made that
            // timeout a no-op in the desktop app, leaving the row stuck on "testing" and every
            // other Test button disabled. Propagate it so a slow provider is actually cancelled.
            ...(init?.signal ? { signal: init.signal } : {}),
            headers: {
              accept: 'application/json',
              ...(init?.method && init.method !== 'GET' ? { 'content-type': 'application/json' } : {}),
              // Caller headers carry the provider/connection selection and request shape
              // (`x-omnihilbras-provider`, `x-omnihilbras-connection`). Dropping them made the
              // desktop app route by the bare model id to whichever provider claimed it first —
              // e.g. NVIDIA's Test button spent Kilo Code's account and surfaced its "Add credits".
              ...forwardableHeaders(init?.headers, desktop.dashboardToken),
              'x-omnihilbras-dashboard-token': desktop.dashboardToken,
            },
            ...(init?.body === undefined ? {} : { body: init.body }),
          });
          return { ok: response.ok, status: response.status, text: await response.text() };
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') throw error;
          return {
            ok: false,
            status: 0,
            text: error instanceof Error ? error.message : 'Could not reach the local gateway.',
          };
        }
      },
      streamChat: (path, init, handlers) => {
        const controller = new AbortController();
        void (async () => {
          const response = await fetch(`${desktop.gatewayUrl}${path}`, {
            method: 'POST',
            cache: 'no-store',
            signal: controller.signal,
            headers: {
              accept: 'text/event-stream',
              'content-type': 'application/json',
              ...forwardableHeaders(init.headers, desktop.dashboardToken),
              'x-omnihilbras-dashboard-token': desktop.dashboardToken,
            },
            body: init.body,
          });
          if (!response.ok || !response.body) throw new Error(`Gateway answered ${response.status}.`);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            handlers.onChunk(decoder.decode(value, { stream: true }));
          }
          handlers.onEnd();
        })().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          handlers.onError(error instanceof Error ? error : new Error(String(error)));
        });
        return () => controller.abort();
      },
      onLog: () => () => undefined,
      onLogState: () => () => undefined,
    },
  };
}

/**
 * The adapted v5 bridge is cached. `adaptDesktop` used to run on every call, so every hook that wrote
 * `const bridge = desktopBridge()` and listed it as an effect dependency re-ran forever: new object
 * identity → effect → IPC → state update → render → new object. On the desktop app that showed up as
 * ~70 % renderer CPU and growing memory on an idle, hidden window. The preload object never changes,
 * so the adapter should not either.
 */
let cachedDesktopBridge: { source: NonNullable<Window['omniDesktop']>; bridge: OmniBridge } | undefined;

export function desktopBridge(): OmniBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  if (window.omnihilbras?.desktop) return window.omnihilbras;
  const source = window.omniDesktop;
  if (!source) return undefined;
  if (!cachedDesktopBridge || cachedDesktopBridge.source !== source) {
    cachedDesktopBridge = { source, bridge: adaptDesktop(source) };
  }
  return cachedDesktopBridge.bridge;
}
