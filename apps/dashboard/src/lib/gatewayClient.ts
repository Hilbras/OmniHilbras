import type { ModelMetaMap } from '@omnihilbras/kernel-api/public';
import { desktopBridge, type OmniBridge } from './electronBridge';

export type GatewayProviderHealth = {
  providerId: string;
  status: 'healthy' | 'degraded' | 'unavailable';
  /**
   * What the check established, from the SDK's own vocabulary.
   *
   * `credential` means the credential was accepted and the catalog or session is readable. It does
   * **not** mean a model can answer — measured, two OpenCode connections reported `healthy` with
   * `verified: 'credential'` while every model on them was refused by the provider. `inference` means a
   * request actually completed, which is the only value that justifies calling a route usable.
   */
  verified: 'credential' | 'inference';
  latencyMs?: number;
  message?: string;
  checkedAt: string;
  /** HTTP status the provider answered, when it answered at all. */
  httpStatus?: number;
  /** Normalized provider failure kind, when the check was refused. */
  providerCode?: string;
  hint?: string;
  retryAfterMs?: number;
  /** One reading per enabled account when the gateway checked them all. */
  accounts?: Array<{
    connectionId: string;
    label?: string;
    healthy: boolean;
    latencyMs?: number;
    message?: string;
    checkedAt?: string;
  }>;
};

export type GatewayHealth = {
  service: string;
  status: 'ok' | 'degraded';
  checkedAt: string;
  providers: GatewayProviderHealth[];
};

/** One live host sample from `GET /v1/system`; the machine running the gateway, not a provider. */
export type GatewaySystemStats = {
  sampledAt: string;
  cpu: {
    percent: number;
    cores: number;
    loadAverage: [number, number, number];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    percent: number;
  };
  uptimeSeconds: number;
};

export type GatewayResilience = {
  /** Per-request budget in ms. 0 uses the shared default. */
  timeoutMs: number;
  /** Extra attempts after the first failure. */
  maxRetries: number;
  /** Requests allowed per minute. 0 disables the limit. */
  requestsPerMinute: number;
  /** Requests allowed in flight at once. 0 or absent disables the limit. */
  maxConcurrentRequests?: number;
  /**
   * Delay before a second connection is raced against the first. 0 disables
   * hedging. Only sent when another connection can serve the same model.
   */
  hedgeAfterMs: number;
};

export type GatewayConnection = {
  id: string;
  providerId: string;
  name: string;
  endpoint: string;
  priority: number;
  proxyPool: string;
  /** Allowance tier for routing preference; absent on older records. */
  quotaTier?: 'paid' | 'cheap' | 'free';
  enabled: boolean;
  hasCredential: boolean;
  /** The account identity the credential carries (an OAuth email), when it has one. */
  email?: string;
  /** The kind of credential this connection holds — for the account row's badge. Never the value. */
  credentialType?: 'oauth' | 'api-key' | 'none';
  /**
   * When the stored OAuth credential ends, and what that means right now.
   *
   * The gateway kept this in the vault all along — `expiresAt` is the same field its renewal pass filters on —
   * but never reported it, so a session that was about to lapse looked exactly like one that had just been
   * accepted, until a request failed. `expiring` means the pass will renew it inside its window; `expired`
   * means renewal did not happen or was refused, which is the one state a person has to act on.
   */
  credentialExpiresAt?: string;
  credentialState?: 'valid' | 'expiring' | 'expired' | 'unknown' | 'none';
  modelPolicy: 'free' | 'all';
  modelIds: string[];
  customModelIds: string[];
  /** When the provider's catalog was last read successfully; absent when it never was. */
  catalogRefreshedAt?: string;
  /** Catalog metadata for `modelIds`, when the provider published any. */
  modelMeta?: ModelMetaMap;
  resilience: GatewayResilience;
  /** Who is accountable for this connection, and what it is for. Absent means not recorded. */
  responsibility?: { owner?: string; purpose?: string };
  createdAt: string;
  updatedAt: string;
  /** How many turns this connection has successfully served. */
  requestCount?: number;
  /** ISO timestamp of the last successfully served turn. */
  lastUsed?: string;
};

export type GatewayRoutingState = {
  failureThreshold: number;
  /** The strategy set for each provider; a provider with none set is `priority`. */
  strategies?: Partial<Record<string, GatewayProviderStrategy>>;
  /** Explicit capability fallback pools, exactly as the gateway loaded them. Absent means none configured. */
  capacityAdapter?: Partial<
    Record<
      'vision' | 'pdf' | 'audioInput' | 'videoInput',
      {
        enabled?: boolean;
        roundRobin?: boolean;
        models: string[];
      }
    >
  >;
  connections: Array<{
    connectionId: string;
    providerId: string;
    enabled: boolean;
    hasCredential: boolean;
    /** Measured round trip for this account, once it has served a request. Absent means never measured. */
    latency?: { latencyMs: number; samples: number; measuredAt: string };
    resilience: GatewayResilience;
    /**
     * How long routing was last told this connection must wait, in ms.
     *
     * Absent when no request has asked about its limit; `0` when it was asked and is free. The
     * difference matters because the gateway records a zero deliberately (`rate-limit-policy.ts`):
     * *never checked* and *not waiting* are different answers.
     */
    rateLimitWaitMs?: number;
    failures?: number;
    successes?: number;
    ejected?: boolean;
    lastCheckedAt?: string;
    lastLatencyMs?: number;
    lastError?: string;
  }>;
};

export type GatewayConnectionValidation = {
  providerId: string;
  valid: true;
  checkedAt: string;
  latencyMs?: number;
};

export type GatewayModelTestResult = {
  model: string;
  provider: string;
  content: string;
  finishReason?: string;
  latencyMs: number;
  /**
   * Set when the model answered but the reply was reasoning-only: it spent the
   * whole budget thinking and emitted no text. That is a working connection, and
   * saying so is more honest than reporting an empty response.
   */
  note?: string;
};

export type OpenRouterConnectionInput = {
  name: string;
  apiKey: string;
  priority: number;
  proxyPool: string;
  enabled?: boolean;
  modelPolicy: 'free' | 'all';
};

export type GatewayApiKey = {
  id: string;
  name: string;
  prefix: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  /**
   * Requests this key has authenticated.
   *
   * The gateway counts every call and persists the total on the same throttle as `lastUsedAt`, so this is a real
   * measurement rather than a placeholder — the difference between it and the `requests: '0'` that provider cards
   * used to show is that something writes this one.
   */
  requests: number;
  /** Requests per minute this key may make. Absent means no limit. */
  rpm?: number;
  /** ISO 8601; after this the key is refused. */
  expiresAt?: string;
  /** Tokens per minute this key may spend. Absent means no limit. */
  tpm?: number;
  /** A spend guardrail for this key. Absent means the workspace default applies. */
  budget?: { usd?: number; tokens?: number; period: 'day' | 'week' | 'month' | 'total' };
  /** Provider ids this key may reach. Absent means every provider. */
  allowedProviders?: string[];
  /** Model globs this key may request. Absent means every model. */
  allowedModels?: string[];
  /** Route paths this key may call. Absent means every route. */
  allowedRoutes?: string[];
};

export type GatewaySpend = {
  ledger: boolean;
  reason?: string;
  scope: 'key' | 'workspace';
  id: string;
  period: 'day' | 'week' | 'month' | 'total';
  spend?: {
    usd: number;
    usdMicros: number;
    tokens: number;
    requests: number;
    unpricedRequests: number;
    heldUsd: number;
  };
  budget?: GatewayApiKey['budget'];
  status?: { allowed: boolean; remainingUsd?: number; remainingTokens?: number; resetAt?: string };
};

export type GatewayApiKeyList = {
  keys: GatewayApiKey[];
  requireApiKey: boolean;
};

// In development the dashboard calls its own origin, and Vite forwards `/v1` to the gateway with the
// per-launch dashboard token attached. The bundled CLI server does the same (`cli/server-src/static.mjs`),
// and its shell injects the gateway URL as the page's own origin so those calls reach the proxy. Other
// production builds — desktop, Android — carry no such proxy, so `__OMNIHILBRAS_GATEWAY_URL__` is their
// gateway's real address and they authenticate via the bridge or a device token instead.
/** A frame (or a line without its blank line) is capped, so a peer cannot grow the renderer without bound. */
const maxSseBufferChars = 4 * 1024 * 1024;

const gatewayBaseUrl = normalizeGatewayBaseUrl(
  ((typeof globalThis !== 'undefined'
    ? (globalThis as { __OMNIHILBRAS_GATEWAY_URL__?: unknown }).__OMNIHILBRAS_GATEWAY_URL__
    : undefined) as string) ??
    import.meta.env.VITE_GATEWAY_URL ??
    // v5 serves this dashboard through a same-origin proxy (Vite dev/preview or the legacy UI
    // server), so the page's own origin is the gateway hop. A desktop shell injects the real
    // gateway URL above; there is no proxy there.
    (typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
      ? window.location.origin
      : undefined) ??
    'http://127.0.0.1:20138',
);

/**
 * The gateway's base URL, for callers that need to reach it outside `requestJson`.
 *
 * The status poller is one of them, and it cannot use a relative path: the gateway is on a
 * different port from the dashboard, so `/v1/connections` would reach Vite instead.
 */
export const gatewayBase = gatewayBaseUrl;

/** The same value as a call, for callers the truthfulness guard treats as data sources. */
export function gatewayOrigin() {
  return gatewayBaseUrl;
}

/**
 * A device key injected by the Android shell at runtime.
 *
 * The shell must put it in Keystore-backed storage and set this value before the dashboard mounts; this
 * module never writes it to localStorage or a cookie. A browser build has no value and keeps using the
 * gateway's local-mode behavior.
 */
function gatewayDeviceToken(): string | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const value = (globalThis as { __OMNIHILBRAS_GATEWAY_TOKEN__?: unknown }).__OMNIHILBRAS_GATEWAY_TOKEN__;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function gatewayAuthHeaders(): Record<string, string> {
  const token = gatewayDeviceToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/** Flatten a `HeadersInit` (plain object, tuple array or Headers) to a record for the desktop bridge. */
function headersToRecord(headers: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = value;
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function normalizeGatewayBaseUrl(value: string) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const loopback = hostname === 'localhost' || hostname === '::1' || isLoopbackIpv4(hostname);
    // A remote gateway is only acceptable over HTTPS. Plain HTTP to a non-loopback host would put the
    // device key and every request on the wire in clear text.
    const secureRemote = url.protocol === 'https:';
    if (
      (!loopback && !secureRemote) ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      return '';
    return url.origin;
  } catch {
    return '';
  }
}

function isLoopbackIpv4(hostname: string) {
  const parts = hostname.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
  );
}

export async function getGatewayHealth(signal?: AbortSignal) {
  return requestJson<GatewayHealth>('/health', { signal });
}

/** Live CPU and memory of the gateway host. */
export async function getGatewaySystemStats(signal?: AbortSignal) {
  return requestJson<GatewaySystemStats>('/v1/system', { signal });
}

/**
 * Which workspace this page is connected to.
 *
 * The browser dashboard and the desktop app run separate gateways over separate data directories.
 * Both render the same UI, so the backup page names the directory it is about to replace.
 */
export async function getGatewaySystemInfo(signal?: AbortSignal) {
  return requestJson<{ version: string; dataDir: string | null }>('/v1/system/info', { signal });
}

/**
 * Whether the gateway is currently answering.
 *
 * Set by every request, so the dashboard can tell "the gateway is down" from "this failed",
 * and — more usefully — can tell when a gateway that *was* down has come back. A page that
 * rendered the down message once used to keep it forever, because nothing re-checked: the
 * only way out was a manual reload, which is exactly the wrong instinct when the fix is
 * something else entirely.
 */
let gatewayReachable: boolean | undefined;
const gatewayReachabilityListeners = new Set<(reachable: boolean) => void>();

function noteGatewayReachability(reachable: boolean): void {
  if (gatewayReachable === reachable) return;
  gatewayReachable = reachable;
  for (const listener of gatewayReachabilityListeners) {
    try {
      listener(reachable);
    } catch {
      // A listener that throws must not break the request that woke it.
    }
  }
}

export function isGatewayReachable(): boolean | undefined {
  return gatewayReachable;
}

/** Subscribes to reachability changes. Returns an unsubscribe function. */
export function onGatewayReachabilityChange(listener: (reachable: boolean) => void): () => void {
  gatewayReachabilityListeners.add(listener);
  return () => {
    gatewayReachabilityListeners.delete(listener);
  };
}

export type GatewayVirtualModelTarget = {
  connectionId: string;
  upstreamModelId: string;
  priority: number;
  enabled: boolean;
};

export type GatewayVirtualModelRole = {
  /** Stable id the brain answers with: `main`, `planner`, `coder`, … */
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  targets: GatewayVirtualModelTarget[];
};

export type GatewayVirtualModel = {
  id: string;
  name: string;
  enabled: boolean;
  strategy: 'priority' | 'round-robin' | 'fastest' | 'smart' | 'fusion' | 'router' | 'phase';
  targets: GatewayVirtualModelTarget[];
  routerModel?: string;
  confidenceThreshold?: number;
  sessionSticky?: boolean;
  judgeModel?: string;
  quorum?: number;
  graceMs?: number;
  hardTimeoutMs?: number;
  /** `strategy: 'router'` only. The strong model that chooses a role per turn. */
  brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
  roles?: GatewayVirtualModelRole[];
  defaultRole?: string;
  digestMaxChars?: number;
  /** `strategy: 'phase'` — deterministic plan/execute targets (opusplan-style). */
  phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
  defaultPhase?: 'plan' | 'execute';
  createdAt: string;
  updatedAt: string;
};

export async function listGatewayVirtualModels(signal?: AbortSignal) {
  const response = await requestJson<{ data: GatewayVirtualModel[] }>('/v1/virtual-models', { signal });
  return response.data;
}

export async function saveGatewayVirtualModel(
  input: {
    id: string;
    name?: string;
    enabled?: boolean;
    strategy?: GatewayVirtualModel['strategy'];
    routerModel?: string;
    confidenceThreshold?: number;
    sessionSticky?: boolean;
    judgeModel?: string;
    quorum?: number;
    graceMs?: number;
    hardTimeoutMs?: number;
    brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
    roles?: GatewayVirtualModelRole[];
    defaultRole?: string;
    digestMaxChars?: number;
    phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
    defaultPhase?: 'plan' | 'execute';
    targets: Array<{ connectionId: string; upstreamModelId: string; priority?: number; enabled?: boolean }>;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ model: GatewayVirtualModel }>('/v1/virtual-models', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function updateGatewayVirtualModel(
  id: string,
  input: {
    name?: string;
    enabled?: boolean;
    strategy?: GatewayVirtualModel['strategy'];
    routerModel?: string;
    confidenceThreshold?: number;
    sessionSticky?: boolean;
    judgeModel?: string;
    quorum?: number;
    graceMs?: number;
    hardTimeoutMs?: number;
    brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
    roles?: GatewayVirtualModelRole[];
    defaultRole?: string;
    digestMaxChars?: number;
    phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
    defaultPhase?: 'plan' | 'execute';
    targets: Array<{ connectionId: string; upstreamModelId: string; priority?: number; enabled?: boolean }>;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ model: GatewayVirtualModel }>(`/v1/virtual-models/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ id, ...input }),
    signal,
  });
}

export async function removeGatewayVirtualModel(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: boolean; id: string }>(`/v1/virtual-models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

/**
 * The account list.
 *
 * Per-model metadata is ~800 KB across a full account list and is only read by the provider detail
 * page, so the gateway omits it unless `meta` is set. List pages get the small response.
 */
export async function listGatewayConnections(signal?: AbortSignal, options: { meta?: boolean } = {}) {
  const query = options.meta ? '?meta=1' : '';
  const body = await requestJson<{ object: 'list'; data: GatewayConnection[] }>(`/v1/connections${query}`, {
    signal,
  });
  return body.data;
}

/**
 * Health for one provider.
 *
 * Not a filter over `/health`: that endpoint probes every active adapter, so asking it about
 * a single card meant waiting for the whole registry. A dashboard card shows one provider, so
 * it asks about one provider.
 */
/**
 * Probes **one saved connection** with its own stored credential.
 *
 * `/v1/health/:providerId` answers about a provider, and a provider with several accounts has no
 * single answer — the resolver picks the first — so "Test provider" on the second row used to test
 * the first account. A row calls this and tests itself.
 */
export async function probeGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{
    providerId: string;
    valid: boolean;
    checkedAt: string;
    latencyMs?: number;
    /** The provider's own sentence when the credential was refused. */
    message?: string;
    error?: string;
    providerCode?: string;
    hint?: string;
    retryAfterMs?: number;
  }>(`/v1/connections/${encodeURIComponent(connectionId)}/probe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    ...(signal ? { signal } : {}),
  });
}

export type GatewayProbeResult = {
  connectionId: string;
  providerId: string;
  valid: boolean;
  checkedAt: string;
  latencyMs: number;
  models?: number;
  error?: string;
  message?: string;
  providerCode?: string;
  hint?: string;
  retryAfterMs?: number;
};

/**
 * Probes every saved connection in parallel on the gateway (eight at a time).
 *
 * Test all used to read `/health`, which carries no probes, so it reported "0 of 0" without
 * testing anything. One request now returns one result per account, and a slow provider no longer
 * sits in front of the others.
 */
export async function probeAllGatewayConnections(signal?: AbortSignal) {
  return requestJson<{ results: GatewayProbeResult[] }>('/v1/connections/probe-all', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    ...(signal ? { signal } : {}),
  });
}

export async function getGatewayProviderHealth(providerId: string, signal?: AbortSignal, force = false) {
  const query = force ? '?force=1' : '';
  const body = await requestJson<{ provider: GatewayProviderHealth }>(
    `/v1/health/${encodeURIComponent(providerId)}${query}`,
    { signal },
  );
  return body.provider;
}

/**
 * The OpenCode runtime: whether the server is here, and whether it answers.
 *
 * `opencode-console`'s free models are served only through that server, so "not installed" is the
 * reason a free model refuses on a device that has never seen OpenCode — which is why this is a fact
 * the provider page reads rather than something a user is expected to know.
 */
export type GatewayOpencodeRuntime = {
  installed: boolean;
  path?: string;
  serviceRunning: boolean;
  serviceUrl?: string;
  version?: string;
  installPath: string;
  install?: { version?: string; reportedVersion?: string; installedAt?: string };
  installedVersion?: string;
  /** Something answers on the service's port that the gateway did not start, so starting one cannot work. */
  portOccupied?: boolean;
  /** The gateway's own words for why nothing will start. Absent when there is nothing to explain. */
  message?: string;
};

export async function getOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode', { signal });
}

export async function installOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode/install', { method: 'POST', signal });
}

export async function startOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode/start', { method: 'POST', signal });
}

/**
 * Asks the gateway to stop, for the update notice's manual path: copy the install command, stop the server,
 * run the command in a terminal, start again.
 *
 * It resolves only after the gateway has answered `{"stopping": true}` — the answer is sent *before* the stop
 * begins, so a `503 SHUTDOWN_UNAVAILABLE` (a gateway with no shutdown hook) is distinguishable from a stop
 * that is actually happening. The connection then drops, which is why callers must treat a failure *after*
 * this resolves as the server going away rather than as the request failing.
 */
export async function shutdownGateway(signal?: AbortSignal) {
  return requestJson<{ stopping: boolean }>('/v1/system/shutdown', { method: 'POST', signal });
}

/**
 * Asks the gateway to check a candidate key for **any** provider.
 *
 * This used to be `checkOpenRouterConnection`, and it posted to a hardcoded
 * `/v1/connections/openrouter/check` while the save beside it was already generic
 * (`putGatewayConnection(providerId, …)`). Two spellings of one decision, and the consequence was not
 * cosmetic: the dashboard could only test an OpenRouter key, because it had no way to name a different
 * provider — even though the gateway has served `POST /v1/connections/:providerId/check` for every
 * provider since the duplicate route was deleted.
 *
 * `endpoint` is passed when the card has one, because a self-hosted or proxied provider is checked
 * against the address it will actually be saved with. The gateway puts it through the same address
 * check a saved connection gets.
 */
export function checkConnectionCredential(
  providerId: string,
  input: { apiKey: string; endpoint?: string },
  signal?: AbortSignal,
) {
  return requestJson<GatewayConnectionValidation>(`/v1/connections/${encodeURIComponent(providerId)}/check`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: input.apiKey, ...(input.endpoint ? { endpoint: input.endpoint } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

/**
 * A connection to save: **a key, or no credential at all — never an empty string.**
 *
 * This was `{ apiKey: string; ... }`, and that one required field is why two shipped defects existed. A
 * caller with no key to send had to invent one, so `ProvidersPage` sent `apiKey: ''` — which the gateway
 * refuses — under a comment asserting that the gateway "stores nothing secret for it", and
 * `ProviderDetailPage` threw before asking at all. Ollama, the only `auth: 'No key'` card, could not be
 * connected from either page.
 *
 * As a union there is no third option to reach for: a caller that cannot produce a key must say
 * `credential: 'none'` out loud, and `pnpm typecheck` is what makes it do so.
 */
export type GatewayConnectionInput = {
  /**
   * The connection to write. Naming an existing row updates it; naming a new one inserts it. Omitting
   * it lets the gateway mint an id, which is what the first save for a provider does. The pages pass
   * an explicit id whenever the save is an edit or the provider already has an account.
   */
  id?: string;
  name?: string;
  endpoint: string;
  priority?: number;
  proxyPool?: string;
  quotaTier?: 'paid' | 'cheap' | 'free';
  modelPolicy?: 'free' | 'all';
} & ({ apiKey: string; credential?: never } | { credential: 'none'; apiKey?: never });

/**
 * Saves any OpenAI-compatible provider by id. The gateway builds an adapter for
 * the endpoint on demand, so a provider needs no code change to be connectable.
 */
export function putGatewayConnection(providerId: string, input: GatewayConnectionInput, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection; duplicate?: 'identical' | 'updated' }>(
    `/v1/connections/${encodeURIComponent(providerId)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/**
 * The same save, reporting whether the credential was already saved.
 *
 * `identical` wrote nothing — the key is already an account, and the caller should say which one
 * instead of implying it added a twin. `updated` renewed that account's credential in place.
 */
export async function saveGatewayConnectionDetailed(
  providerId: string,
  input: GatewayConnectionInput,
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection; duplicate?: 'identical' | 'updated' }>(
    `/v1/connections/${encodeURIComponent(providerId)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
}

export function saveOpenRouterConnection(input: OpenRouterConnectionInput, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>('/v1/connections/openrouter', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Big enough that a reasoning model finishes thinking and still answers.
 *
 * A small probe starves the answer: reasoning models spend their budget on
 * chain-of-thought first, so a tiny limit yields `finish_reason: length` with no
 * content at all and the model looks broken. Cost is bounded by what a model
 * actually generates, not by this cap, and a model that answers in five tokens
 * still costs five tokens.
 */
export const MODEL_TEST_MAX_TOKENS = 1024;

/** A tool call is a real answer even with no text, so it must not read as empty. */
function hasToolCalls(message: Record<string, unknown>) {
  return Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
}

/**
 * Reasoning output, under any of the field names providers use for it. Its
 * presence proves the model generated tokens, which is all a connectivity probe
 * needs to know.
 */
function readReasoning(message: Record<string, unknown>): string {
  for (const field of ['reasoning', 'reasoning_content', 'thinking', 'thinking_content']) {
    const value = message[field];
    if (typeof value === 'string' && value.trim()) return value;
    if (Array.isArray(value) && value.length > 0) return JSON.stringify(value);
  }
  return '';
}

export type GatewayChatMessage = { role: 'user' | 'assistant'; content: string };

export type GatewayChatTurn = {
  content: string;
  provider: string;
  model: string;
  latencyMs: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /**
   * Whether the answer actually arrived in pieces.
   *
   * False for providers that cannot stream — DeepSeek Web, and any other adapter declaring
   * `streaming: false`. The gateway answers such a request `501 NOT_SUPPORTED`, and the panel
   * retries it as one request rather than showing the user a refusal: the provider works, it
   * just cannot do it in a stream, and "this model cannot be tested here" would be wrong.
   */
  streamed: boolean;
};

/**
 * One streamed turn through `/v1/chat/completions`.
 *
 * Streaming, not a single JSON body, because a chat that shows nothing for eight seconds and
 * then prints the whole answer is not a chat — and on the providers page, where the whole
 * point is comparing models, the wait *is* the observation. The caller gets deltas as they
 * arrive and can stop mid-answer.
 *
 * Errors are raised as `Error` carrying the gateway's own message. That is deliberate: the
 * alternative is a panel that says "something went wrong" while the model above it was
 * refused for a specific, actionable reason.
 */
export async function streamGatewayChat(
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number; stream?: boolean },
  onDelta: (delta: string, accumulated: string) => void,
  signal?: AbortSignal,
): Promise<GatewayChatTurn> {
  if (!gatewayBaseUrl) throw new Error('Gateway URL must target a loopback address.');
  const bridge = desktopBridge();
  if (bridge) return streamGatewayChatViaBridge(bridge, request, onDelta, signal);
  if (request.stream === false) {
    return sendWithoutStreaming(request, onDelta, signal, Date.now());
  }
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(`${gatewayBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...gatewayAuthHeaders(),
        'x-omnihilbras-provider': request.providerId,
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens ?? 2048,
        stream: true,
      }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) noteGatewayReachability(false);
    throw error;
  }
  noteGatewayReachability(true);

  if (!response.ok) {
    // The gateway routes errors as JSON, and the message inside is the provider's reason.
    const text = await response.text().catch(() => '');
    let code = '';
    let message = `The gateway refused this request with ${response.status}.`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string; code?: string } };
      if (parsed.error?.message) message = parsed.error.message;
      code = parsed.error?.code ?? '';
    } catch {
      if (text.trim()) message = text.trim().slice(0, 400);
    }
    // A provider that cannot stream is not a provider that cannot answer. Send the same turn
    // as one request so the panel still works against it, and report `streamed: false` so the
    // user is told the answer arrived at once rather than being left waiting on deltas.
    if (code === 'NOT_SUPPORTED') {
      return sendWithoutStreaming(request, onDelta, signal, startedAt);
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error('The gateway returned no response body to stream from.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const state: SseState = { content: '', provider: request.providerId, model: request.model };

  // SSE frames are separated by a blank line, and a frame can be split across reads, so the
  // tail is carried over rather than parsed per chunk.
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > maxSseBufferChars) throw new Error('The stream sent a frame the dashboard will not buffer.');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      consumeSseFrame(frame, state, onDelta);
      boundary = buffer.indexOf('\n\n');
    }
  }
  return {
    content: state.content,
    provider: state.provider,
    model: state.model,
    latencyMs: Date.now() - startedAt,
    streamed: true,
    ...(state.usage ? { usage: state.usage } : {}),
  };
}

function safeErrorPayload(payload: string) {
  try {
    const parsed = JSON.parse(payload) as { error?: { message?: string } };
    return parsed.error?.message ?? 'The stream failed partway through.';
  } catch {
    return 'The stream failed partway through.';
  }
}

type SseState = {
  content: string;
  provider: string;
  model: string;
  usage?: GatewayChatTurn['usage'];
};

/** One SSE frame from the chat stream, applied to the running state. Shared by both transports. */
function consumeSseFrame(frame: string, state: SseState, onDelta: (delta: string, accumulated: string) => void) {
  const dataLine = frame.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  const payload = dataLine.slice(5).trim();
  if (payload === '[DONE]') return;
  // A stream that fails mid-answer reports it as an event, not a status code — by then the 200 is
  // long gone, so this is the only place the reason can come from.
  if (frame.includes('event: error')) throw new Error(safeErrorPayload(payload));

  let parsed: {
    choices?: Array<{ delta?: { content?: string } }>;
    provider?: string;
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return;
  }
  if (parsed.provider) state.provider = parsed.provider;
  if (parsed.model) state.model = parsed.model;
  if (parsed.usage) {
    state.usage = {
      promptTokens: parsed.usage.prompt_tokens ?? 0,
      completionTokens: parsed.usage.completion_tokens ?? 0,
      totalTokens: parsed.usage.total_tokens ?? 0,
    };
  }
  const delta = parsed.choices?.[0]?.delta?.content;
  if (delta) {
    state.content += delta;
    onDelta(delta, state.content);
  }
}

/**
 * The same streaming turn through the desktop bridge.
 *
 * The renderer cannot open a cross-origin SSE connection under `app://`, and the token must not be in
 * the page. Main sends decoded text chunks over IPC; this keeps the one SSE parser above.
 */
async function streamGatewayChatViaBridge(
  bridge: OmniBridge,
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number },
  onDelta: (delta: string, accumulated: string) => void,
  signal?: AbortSignal,
): Promise<GatewayChatTurn> {
  const startedAt = Date.now();
  const state: SseState = { content: '', provider: request.providerId, model: request.model };
  let buffer = '';
  let wake: (() => void) | undefined;
  let ended = false;
  let failure: Error | undefined;

  const cancel = bridge.gateway.streamChat(
    '/v1/chat/completions',
    {
      headers: { 'x-omnihilbras-provider': request.providerId },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens ?? 2048,
        stream: true,
      }),
    },
    {
      onChunk: (text) => {
        buffer += text;
        try {
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            consumeSseFrame(frame, state, onDelta);
            boundary = buffer.indexOf('\n\n');
          }
        } catch (error) {
          failure = error instanceof Error ? error : new Error('The stream failed.');
          ended = true;
          cancel();
        }
        wake?.();
        wake = undefined;
      },
      onEnd: () => {
        ended = true;
        wake?.();
        wake = undefined;
      },
      onError: (error) => {
        failure = error;
        ended = true;
        wake?.();
        wake = undefined;
      },
    },
  );

  const abort = () => {
    failure = new DOMException('Stopped.', 'AbortError');
    ended = true;
    cancel();
    wake?.();
    wake = undefined;
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (!ended || buffer.includes('\n\n')) {
      if (!ended)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      const boundary = buffer.indexOf('\n\n');
      if (boundary === -1) continue;
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      consumeSseFrame(frame, state, onDelta);
    }
    if (failure) throw failure;
  } finally {
    signal?.removeEventListener('abort', abort);
    cancel();
  }
  return {
    content: state.content,
    provider: state.provider,
    model: state.model,
    latencyMs: Date.now() - startedAt,
    streamed: true,
    ...(state.usage ? { usage: state.usage } : {}),
  };
}

/**
 * The same turn, asked for in one piece.
 *
 * Used only when the gateway refuses to stream a provider that works. The content is still
 * handed to `onDelta` so the transcript renders identically — the caller does not need two
 * code paths for "the answer is on screen".
 */
async function sendWithoutStreaming(
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number },
  onDelta: (delta: string, accumulated: string) => void,
  signal: AbortSignal | undefined,
  startedAt: number,
): Promise<GatewayChatTurn> {
  const response = await fetch(`${gatewayBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...gatewayAuthHeaders(),
      'x-omnihilbras-provider': request.providerId,
    },
    body: JSON.stringify({
      model: request.model,
      messages: request.messages,
      max_tokens: request.maxTokens ?? 2048,
      stream: false,
    }),
    ...(signal ? { signal } : {}),
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `The gateway refused this request with ${response.status}.`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      if (text.trim()) message = text.trim().slice(0, 400);
    }
    throw new Error(message);
  }
  const body = JSON.parse(text) as {
    provider?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = body.choices?.[0]?.message?.content ?? '';
  if (content) onDelta(content, content);
  return {
    content,
    provider: body.provider ?? request.providerId,
    model: body.model ?? request.model,
    latencyMs: Date.now() - startedAt,
    streamed: false,
    ...(body.usage
      ? {
          usage: {
            promptTokens: body.usage.prompt_tokens ?? 0,
            completionTokens: body.usage.completion_tokens ?? 0,
            totalTokens: body.usage.total_tokens ?? 0,
          },
        }
      : {}),
  };
}

/**
 * Sends one tiny turn to prove a model answers.
 *
 * `connectionId` names the **account** to spend, and it is not optional decoration: without it the
 * request carries only the provider, so it is routed to whichever account the resolver reaches first.
 * A provider with two accounts then tested the first one every time — the button on account B's row
 * spent account A, and when A was out of quota the failure was reported against B. The gateway has
 * honoured `x-omnihilbras-connection` all along; this caller simply never sent it.
 */
export async function testGatewayModel(
  providerId: string,
  model: string,
  options?: AbortSignal | { signal?: AbortSignal; maxTokens?: number; connectionId?: string },
) {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const connectionId = options instanceof AbortSignal ? undefined : options?.connectionId;
  const maxTokens =
    options instanceof AbortSignal ? MODEL_TEST_MAX_TOKENS : (options?.maxTokens ?? MODEL_TEST_MAX_TOKENS);
  const startedAt = Date.now();
  const body = await requestJson<unknown>('/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-omnihilbras-provider': providerId,
      ...(connectionId ? { 'x-omnihilbras-connection': connectionId } : {}),
    },
    body: JSON.stringify({
      model,
      // Deliberately trivial. The probe measures whether the model answers, not
      // what it can write, and a longer prompt only adds tokens to reason about.
      messages: [{ role: 'user', content: 'hi' }],
      // Large enough for a reasoning model to finish thinking and still answer.
      // At 16 tokens several models spent the whole budget on hidden reasoning
      // and returned nothing at all, which read as a pass.
      max_tokens: maxTokens,
      stream: false,
    }),
    ...(signal ? { signal } : {}),
  });
  if (!isRecord(body) || body.object !== 'chat.completion' || !Array.isArray(body.choices)) {
    throw new Error('The gateway returned an invalid model test response.');
  }
  const choice = body.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message))
    throw new Error('The gateway returned an invalid model test response.');
  const content = choice.message.content;
  const text = typeof content === 'string' ? content.trim() : '';
  const reasoning = readReasoning(choice.message);
  const truncated = choice.finish_reason === 'length';

  // A reasoning model that spends the whole budget thinking and emits no text has
  // still proved the connection works. Reporting that as a failure is what made
  // working models look broken here while they behaved in other clients.
  if (!text && reasoning) {
    return {
      model: typeof body.model === 'string' ? body.model : model,
      provider: typeof body.provider === 'string' ? body.provider : providerId,
      content: '',
      finishReason: 'length',
      note: 'Reasoning-only reply — the model answered, using its whole budget to think.',
      latencyMs: Math.max(0, Date.now() - startedAt),
    } satisfies GatewayModelTestResult;
  }

  // A response with no visible text and no reasoning is not a working model,
  // however well formed the envelope is.
  if (!text && !hasToolCalls(choice.message)) {
    if (truncated && maxTokens < MODEL_TEST_MAX_TOKENS * 2) {
      return testGatewayModel(providerId, model, { ...(signal ? { signal } : {}), maxTokens: maxTokens * 2 });
    }
    throw new Error(
      truncated ? 'The model produced no output within the test budget.' : 'The model returned an empty response.',
    );
  }
  return {
    model: typeof body.model === 'string' ? body.model : model,
    provider: typeof body.provider === 'string' ? body.provider : providerId,
    content: typeof content === 'string' ? content : '',
    ...(typeof choice.finish_reason === 'string' ? { finishReason: choice.finish_reason } : {}),
    latencyMs: Math.max(0, Date.now() - startedAt),
  } satisfies GatewayModelTestResult;
}

export type GatewayVirtualModelProbe = {
  /** The provider that answered. */
  provider: string;
  /** The account that answered, when the gateway named one. Absent is never invented. */
  connection?: string;
  /** The upstream model that answered — not the `oh/` id that was asked for. */
  model: string;
  /** For an oh/auto turn: the specialist role the brain chose. */
  role?: string;
  /** For a plan/execute virtual model: the phase that answered. */
  phase?: 'plan' | 'execute';
  /** For an oh/auto turn: the virtual model id that routed it. */
  virtualModel?: string;
  /** Whether the member actually produced a turn: text, reasoning, or a tool call. */
  ok: boolean;
  latencyMs: number;
  content: string;
  /** Said when the member answered without visible text (a reasoning-only reply, or an empty body). */
  note?: string;
};

/**
 * Runs **the combo's own routing**: one tiny turn to `oh/<id>`, with no provider and no account pinned.
 *
 * That is the difference between this and `testGatewayModel`, which names an account to spend. Here the
 * combo decides, and the reply's `provider`/`connection`/`model` are the gateway's own report of which member
 * answered — the only honest way to show routing working, since a page that picked a member itself would be
 * testing the page. A real turn is spent (a few tokens) and billed to whichever member answers.
 */
export async function testGatewayVirtualModel(
  model: string,
  options?: { signal?: AbortSignal; maxTokens?: number },
): Promise<GatewayVirtualModelProbe> {
  const startedAt = Date.now();
  const maxTokens = options?.maxTokens ?? MODEL_TEST_MAX_TOKENS;
  const body = await requestJson<unknown>('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: maxTokens,
      stream: false,
    }),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!isRecord(body) || body.object !== 'chat.completion' || !Array.isArray(body.choices)) {
    throw new Error('The gateway returned an invalid model test response.');
  }
  const choice = body.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message))
    throw new Error('The gateway returned an invalid model test response.');
  const content = typeof choice.message.content === 'string' ? choice.message.content.trim() : '';
  const reasoning = readReasoning(choice.message);
  const ok = Boolean(content) || Boolean(reasoning) || hasToolCalls(choice.message);
  return {
    provider: typeof body.provider === 'string' ? body.provider : '',
    ...(typeof body.connection === 'string' ? { connection: body.connection } : {}),
    model: typeof body.model === 'string' ? body.model : model,
    ...(typeof body.role === 'string' ? { role: body.role } : {}),
    ...(body.phase === 'plan' || body.phase === 'execute' ? { phase: body.phase } : {}),
    ...(typeof body.virtual_model === 'string' ? { virtualModel: body.virtual_model } : {}),
    ok,
    latencyMs: Math.max(0, Date.now() - startedAt),
    content,
    ...(!ok
      ? {
          note:
            choice.finish_reason === 'length'
              ? 'The member spent the whole test budget without producing anything.'
              : 'The member answered with an empty body.',
        }
      : !content
        ? { note: 'Reasoning-only reply — the member answered, using its whole budget to think.' }
        : {}),
  };
}

export function addGatewayConnectionModels(connectionId: string, modelIds: string[], signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/models`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelIds }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Forgets model ids this gateway added to a connection.
 *
 * The inverse of the call above, and the pair the add-model control needs: an id typed by hand was permanent,
 * because the route that writes one refuses an empty list. An empty array means "every model I added" — the
 * provider's own catalog is never touched, which is why this cannot clear a connection's whole list.
 *
 * The body and its media type are explicit rather than going through the client's write path, which covers
 * POST, PUT and PATCH: a DELETE with a body is legal, and the gateway parses one, but it is not the shape that
 * path was written for.
 */
export function removeGatewayConnectionModels(connectionId: string, modelIds: string[], signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/models`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelIds }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Ask the provider what models this connection can serve right now, and save the answer.
 *
 * A card's model list is what the provider said when the connection was saved, so it goes stale
 * whenever a provider adds or retires a model. This is the only way to find out — there is no
 * local list to re-read.
 */
export function refreshGatewayConnectionModels(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/models/refresh`,
    {
      // The JSON media type is required even though this call has nothing to say: the gateway
      // refuses a JSON-routed POST without it, so omitting the header answered 415 and the button
      // looked broken rather than mis-declared.
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/** How a provider's connections share traffic. `priority` is the default; `round-robin` takes turns across them. */
/** How a provider's connections share traffic: `fastest` orders same-priority accounts by measured round trip. */
export type GatewayProviderStrategy = 'priority' | 'round-robin' | 'fastest';

export function updateGatewayProviderStrategy(
  providerId: string,
  strategy: GatewayProviderStrategy,
  signal?: AbortSignal,
) {
  return requestJson<{ providerId: string; strategy: GatewayProviderStrategy }>(
    `/v1/providers/${encodeURIComponent(providerId)}/strategy`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ strategy }),
      ...(signal ? { signal } : {}),
    },
  );
}

/**
 * Records who owns a connection and what it is for.
 *
 * A `PUT` on the connection itself rather than a side endpoint: responsibility is part of the record,
 * and a second table for it would have to be kept in step with the first.
 */
/**
 * Pauses or resumes one account.
 *
 * Its own call rather than a full connection PUT: that route re-validates the credential and re-reads
 * the catalog, and a switch must not spend a provider request to flip.
 */
export function setGatewayConnectionEnabled(connectionId: string, enabled: boolean, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/enabled`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

export function saveGatewayConnectionResponsibility(
  connectionId: string,
  responsibility: { owner?: string; purpose?: string },
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/responsibility`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(responsibility),
      ...(signal ? { signal } : {}),
    },
  );
}

export function updateGatewayConnectionResilience(
  connectionId: string,
  resilience: Partial<GatewayResilience>,
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/resilience`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(resilience),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/**
 * One recorded request, as `GET /v1/usage` returns it.
 *
 * **`providerId` and `connectionId` are optional**, because a request can end before any route is tried: a
 * client that disconnects during startup, or a request nothing could serve. The page shows those as
 * unattributed rather than inventing a provider name — a request log that puts a provider on a request that
 * provider never saw is the one thing a usage page must not do.
 */
export type GatewayUsageRecord = {
  id: string;
  at: string;
  model: string;
  providerId?: string;
  connectionId?: string;
  outcome: 'success' | 'failure' | 'cancelled';
  errorCode?: string;
  /** The provider's own sentence, when the gateway recorded one. */
  errorMessage?: string;
  providerDetail?: string;
  httpStatus?: number;
  /** How long the provider asked the client to wait before retrying (5.3.5+). */
  retryAfterMs?: number;
  /** The stream ended without a terminal finish — a success that may still be a halted agent turn. */
  incomplete?: boolean;
  attempts: number;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  tokensEstimated?: boolean;
  /** Who spent it, when the record was written after 4.1. */
  actor?: 'key' | 'dashboard' | 'anonymous';
  apiKeyId?: string;
  apiKeyPrefix?: string;
  workspaceId?: string;
  /** The id the response header carried, when the record has one. */
  requestId?: string;
  /** Per-attempt ledger, when the record carries it. */
  path?: Array<{ providerId: string; connectionId?: string; outcome: string; errorCode?: string; latencyMs?: number }>;
  /** Compression telemetry, when a saver ran. */
  compression?: unknown;
  /** Counts only: what happened to this request's tool definitions. No names or schemas. */
  toolContract?: { declared: number; forwarded: number; stripped: number; dropped: number };
};

export type GatewayUsageTotals = {
  requests: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /**
   * True when **no** record carried token counts.
   *
   * The reason this field exists: an unmetered provider and a free provider both sum to zero, and a page that
   * cannot tell them apart reports "$0 spent" for a connection that was never asked.
   */
  tokensUnmeasured: boolean;
  /** True when any counted record was an estimate rather than a provider's own count. */
  tokensEstimated: boolean;
  /** Records that reported a cache figure. Zero means the cache sums are an absence, not a measured zero. */
  cacheMeasured?: number;
  /** Records that reported a reasoning-token figure. */
  reasoningMeasured?: number;
};

export type GatewayUsageCost = {
  costUsd: number;
  pricedRequests: number;
  unpricedRequests: number;
  /** Priced requests whose total is a floor because a measured token dimension had no rate. */
  partiallyPricedRequests?: number;
  unpricedEntirely: boolean;
  /** Which rate priced each request: provider catalog, models.dev, the list table or the free rule. */
  sources?: {
    catalog?: number;
    modelsDev?: number;
    listPrice?: number;
    free?: number;
  };
  /** `null` when every record was priced; a caveat printed every time is one nobody reads. */
  caveat: string | null;
};

export type GatewayUsageGroup = {
  requests: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** Records in this group that reported tokens. Zero means the sums are an absence, not a measured zero. */
  tokensMeasured: number;
  costUsd: number;
  /** Records that could be priced. Zero with `requests` above zero means "no published price". */
  pricedRequests: number;
  unpricedRequests: number;
};

export type GatewayUsageProviderGroup = GatewayUsageGroup & { id: string };
export type GatewayUsageModelGroup = GatewayUsageGroup & { model: string; lastUsed: string };
export type GatewayUsageTimelinePoint = GatewayUsageGroup & { label: string; bucketStart: string };

/**
 * Nearest-rank latency percentiles over the readings that were taken.
 *
 * `measured: 0` is an absence, not "0 ms": a window whose records carried no latency reports no percentile
 * at all, and the page shows a dash rather than a zero.
 */
export type GatewayUsageLatency = {
  measured: number;
  p50?: number;
  p90?: number;
  p99?: number;
  max?: number;
};

/**
 * Reliability over every record the window matched — not over the page of rows the table lists.
 *
 * Absent from a gateway older than 4.10.0; the page states that rather than substituting zeros.
 */
export type GatewayUsageReliability = {
  latency: GatewayUsageLatency;
  /** Requests that needed more than one connection: a route failed and another answered. */
  failoverRequests: number;
  maxAttempts: number;
  /** Successes whose stream ended without a terminal finish. */
  incomplete: number;
  /** Error codes on failed requests, most frequent first. Cancellations are never listed here. */
  errors: Array<{ code: string; count: number }>;
  uncodedFailures: number;
};

/** The aggregates behind the charts, over the same window as the totals. */
export type GatewayUsageBreakdown = {
  period: string;
  since?: string;
  byProvider: GatewayUsageProviderGroup[];
  byModel: GatewayUsageModelGroup[];
  timeline: GatewayUsageTimelinePoint[];
  reliability?: GatewayUsageReliability;
};

export type GatewayUsage = {
  /**
   * False when the gateway was started without a usage store, so nothing has been recorded.
   *
   * Reported honestly rather than as `404` or as zeros that read as "nothing was spent".
   */
  recording: boolean;
  reason?: string;
  /** The window the figures cover, echoed by the gateway so the page states it rather than assuming. */
  period?: string;
  totals: GatewayUsageTotals;
  records: GatewayUsageRecord[];
  /** Absent on a gateway too old to send it; the page then shows the cards without the charts. */
  breakdown?: GatewayUsageBreakdown;
  cost?: GatewayUsageCost;
  /**
   * What the store actually keeps. Absent on a gateway older than 4.13.0.
   *
   * `atCapacity` true means a record has already been dropped, so a window older than `oldestAt` is not
   * "zero usage" — it is history this installation chose not to retain.
   */
  retained?: {
    backend: 'json' | 'sqlite' | 'memory';
    maxRecords: number;
    records: number;
    oldestAt?: string;
    atCapacity: boolean;
  };
  /** Spend per key, priced from the same records as the totals. */
  byKey?: Array<{
    apiKeyId: string;
    apiKeyPrefix?: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    tokensMeasured?: number;
    costUsd?: number;
    pricedRequests?: number;
    unpricedRequests?: number;
  }>;
};

/** One finished request, as `GET /v1/logs/stream` sends it. No message content, prompt or credential. */
export type GatewayLogEvent = {
  id: string;
  at: string;
  model: string;
  providerId?: string;
  connectionId?: string;
  outcome: 'success' | 'failure' | 'cancelled';
  errorCode?: string;
  /** The provider's own sentence, when the gateway recorded one. */
  errorMessage?: string;
  providerDetail?: string;
  httpStatus?: number;
  /** How long the provider asked the client to wait before retrying (5.3.5+). */
  retryAfterMs?: number;
  /** The stream ended without a terminal finish — a success that may still be a halted agent turn. */
  incomplete?: boolean;
  attempts: number;
  latencyMs: number;
  requestId?: string;
};

/**
 * Opens the live request stream. Each finished request is passed to `onEvent`; `onState` reports whether the stream is
 * connected. Returns a function that closes it.
 */
export function openGatewayLogStream(
  onEvent: (event: GatewayLogEvent) => void,
  onState: (connected: boolean) => void,
): () => void {
  const bridge = desktopBridge();
  if (bridge) {
    // Main owns the SSE connection and the token; the renderer only receives parsed records.
    const offEvent = bridge.gateway.onLog((event) => {
      if (event.streamError) {
        onState(false);
        return;
      }
      onEvent(event as GatewayLogEvent);
    });
    const offState = bridge.gateway.onLogState((state) => onState(state.connected));
    return () => {
      offEvent();
      offState();
    };
  }
  // EventSource cannot carry an Authorization header. A paired Android device and a remote browser use
  // the token-bearing fetch stream below; development keeps the Vite proxy because it attaches the
  // per-launch dashboard token.
  const token = gatewayDeviceToken();
  if (token && gatewayBaseUrl) {
    const controller = new AbortController();
    let closed = false;
    const consume = async () => {
      const response = await fetch(`${gatewayBaseUrl}/v1/logs/stream`, {
        headers: { accept: 'text/event-stream', ...gatewayAuthHeaders() },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok || !response.body) {
        onState(false);
        return;
      }
      onState(true);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > maxSseBufferChars)
          throw new Error('The stream sent a frame the dashboard will not buffer.');
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
              onEvent(JSON.parse(line.slice(5).trim()) as GatewayLogEvent);
            } catch {
              // A keep-alive or partial line is not a record.
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
      if (!closed) onState(false);
    };
    void consume().catch(() => {
      if (!closed) onState(false);
    });
    return () => {
      closed = true;
      controller.abort();
    };
  }
  // In development the relative URL is required: EventSource cannot carry the per-launch dashboard
  // token, and the Vite proxy attaches it. In a build there is no proxy, so a relative URL reaches
  // the static host instead of the gateway — the feed used to be dead in production for that reason.
  const url = import.meta.env.DEV ? '/v1/logs/stream' : gatewayBaseUrl ? `${gatewayBaseUrl}/v1/logs/stream` : '';
  if (!url) {
    onState(false);
    return () => undefined;
  }
  const source = new EventSource(url);
  source.onopen = () => onState(true);
  source.onerror = () => onState(false);
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data) as GatewayLogEvent);
    } catch {
      // A line that is not a record is skipped, not shown.
    }
  };
  return () => source.close();
}

/**
 * Opens the live state-change channel. Each notification means "connection or health changed, refresh" —
 * the channel deliberately carries no data, so the caller refetches its own. Returns a function to close it.
 *
 * The desktop app keeps its existing polling (its bridge owns the log SSE and does not proxy this one yet);
 * the browser uses EventSource in dev (the Vite proxy attaches the dashboard token) and a token-bearing fetch
 * stream for a paired Android device or a remote browser, mirroring the log stream exactly.
 */
export type GatewayStateEvent = { type: 'state'; at: string };

export function openGatewayStateStream(onChange: (event: GatewayStateEvent) => void): () => void {
  if (desktopBridge()) return () => undefined;

  const token = gatewayDeviceToken();
  if (token && gatewayBaseUrl) {
    const controller = new AbortController();
    let closed = false;
    const consume = async () => {
      const response = await fetch(`${gatewayBaseUrl}/v1/events`, {
        headers: { accept: 'text/event-stream', ...gatewayAuthHeaders() },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > maxSseBufferChars)
          throw new Error('The stream sent a frame the dashboard will not buffer.');
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
              const event = JSON.parse(line.slice(5).trim()) as GatewayStateEvent;
              if (event.type === 'state') onChange(event);
            } catch {
              // A keep-alive or partial line is not a notification.
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    };
    void consume().catch(() => undefined);
    return () => {
      closed = true;
      controller.abort();
    };
  }

  const url = import.meta.env.DEV ? '/v1/events' : gatewayBaseUrl ? `${gatewayBaseUrl}/v1/events` : '';
  if (!url) return () => undefined;
  const source = new EventSource(url);
  source.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data) as GatewayStateEvent;
      if (event.type === 'state') onChange(event);
    } catch {
      // A line that is not a notification is skipped.
    }
  };
  return () => source.close();
}

export type GatewayTokenSaverStats = {
  period: string;
  since?: string;
  requests: number;
  requestsWithTelemetry: number;
  requestsWithSavings: number;
  totalTokensSaved: number;
  totalBytesSaved: number;
  cache: { read: number; write: number };
  savers: Array<{
    id: string;
    kind: string;
    requests: number;
    requestsWithSavings: number;
    ran?: number;
    skipped?: number;
    tokensSaved: number;
    bytesBefore?: number;
    bytesAfter?: number;
    bytesSaved: number;
    details?: Record<string, number>;
  }>;
  byProvider: Array<{ providerId: string; requests: number; tokensSaved: number; bytesSaved: number }>;
};

export function getGatewayTokenSaverStats(period = '7d', signal?: AbortSignal) {
  return requestJson<GatewayTokenSaverStats>(`/v1/token-saver/stats?period=${encodeURIComponent(period)}`, { signal });
}

export type TokenSaverAnalysis = {
  beforeBytes: number;
  afterBytes: number;
  tokensSaved: number;
  savers: Array<{
    id: string;
    kind: string;
    state: 'ran' | 'skipped';
    tokensSaved: number;
    bytesBefore: number;
    bytesAfter: number;
    detail?: string;
  }>;
};

export function analyzeGatewayTokenSaver(
  input: { text: string } | { messages: Array<{ role: string; content: string }> },
  signal?: AbortSignal,
) {
  return requestJson<TokenSaverAnalysis>('/v1/token-saver/analyze', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

/**
 * The newest published release, as the **gateway** read it.
 *
 * The browser used to ask GitHub itself, so a proxy or a rate limit produced a red `403` in the console on every load.
 * `{ unavailable: true }` is a real answer: it says the check could not be made, and the caller says so.
 */
export function getGatewayLatestRelease(signal?: AbortSignal) {
  return requestJson<{ version?: string; url?: string; unavailable?: boolean; reason?: string }>('/v1/system/update', {
    signal,
  });
}

/**
 * `GET /v1/usage`. Every filter the page can set is declared here and sent: the key and model filters used to
 * be assembled by the page and dropped by this function, so selecting a key re-read the same unfiltered figures
 * while the page said "one key". A filter a caller can set has to reach the route that applies it.
 */
export function getGatewayUsage(
  query?: {
    period?: string;
    provider?: string;
    connection?: string;
    model?: string;
    apiKeyId?: string;
    outcome?: 'success' | 'failure' | 'cancelled';
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (query?.period) params.set('period', query.period);
  // The gateway filters by the recorded `providerId`; a provider page passes the id its records are written
  // under, which is the connection owner for a card that shares another provider's credential.
  if (query?.provider) params.set('provider', query.provider);
  if (query?.connection) params.set('connection', query.connection);
  if (query?.model) params.set('model', query.model);
  if (query?.apiKeyId) params.set('apiKeyId', query.apiKeyId);
  if (query?.outcome) params.set('outcome', query.outcome);
  if (query?.limit !== undefined) params.set('limit', String(query.limit));
  if (query?.offset !== undefined) params.set('offset', String(query.offset));
  const suffix = params.toString();
  return requestJson<GatewayUsage>(`/v1/usage${suffix ? `?${suffix}` : ''}`, { signal });
}

/** The table page only: no totals, pricing or breakdown. Same filters, same store, one cheap read. */
export type GatewayUsageRows = {
  recording: boolean;
  reason?: string;
  period?: string;
  records: GatewayUsageRecord[];
};

export function getGatewayUsageRows(
  query?: {
    period?: string;
    provider?: string;
    connection?: string;
    model?: string;
    apiKeyId?: string;
    outcome?: 'success' | 'failure' | 'cancelled';
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  if (query?.period) params.set('period', query.period);
  if (query?.provider) params.set('provider', query.provider);
  if (query?.connection) params.set('connection', query.connection);
  if (query?.model) params.set('model', query.model);
  if (query?.apiKeyId) params.set('apiKeyId', query.apiKeyId);
  if (query?.outcome) params.set('outcome', query.outcome);
  if (query?.limit !== undefined) params.set('limit', String(query.limit));
  if (query?.offset !== undefined) params.set('offset', String(query.offset));
  params.set('view', 'rows');
  return requestJson<GatewayUsageRows>(`/v1/usage?${params.toString()}`, { signal });
}

/**
 * The configuration this gateway process loaded, after defaults, parsing and validation.
 *
 * **`settings` can be `null`.** A service constructed without a loaded configuration reports a reason
 * instead, and the page shows that rather than inventing values — the two sources of numbers in this project
 * are `config.ts` and the environment, and a third would be a third thing to keep in step.
 */
export type GatewaySettings = {
  host: string;
  port: number;
  /** Always true: the gateway refuses to bind anything but loopback. Shown because a reader wants to know. */
  localOnly: boolean;
  timeoutMs: number;
  healthIntervalMs: number;
  failureThreshold: number;
  recoveryCooldownMs: number;
  corsOrigins: string[];
  dataDir: string;
  /** Opt-in standalone context saver, as loaded at startup. */
  compression?: {
    enabled: boolean;
    targetRatio: number;
    protectRecent: number;
    compressUsers: boolean;
    compressCode: boolean;
    reversible: boolean;
    ccrLimit: number;
  };
  maxOutputTokensCap?: number;
  thinkingBudgetCap?: number;
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  cacheAnchor?: boolean;
  caveman?: { level: string };
  ponytail?: { level: string };
  headroom?: { enabled: boolean; timeoutMs?: number };
  pxpipe?: { enabled: boolean; timeoutMs?: number; minChars?: number };
  endpoints: {
    openai: string;
    anthropic: string;
    gemini: string;
    openrouter: string;
    compatible: {
      id: string;
      name: string;
      baseUrl: string;
      modelsPath?: string;
      chatPath?: string;
      authRequired: boolean;
    };
  };
  /** The only setting changeable without a restart. */
  mutableAtRuntime: string[];
  mutableByRestart: string[];
};

export type GatewaySettingsResponse = { settings: GatewaySettings | null; reason?: string };

export type GatewayTokenSaverConfig = {
  enabled: boolean;
  rtk: boolean;
  generic: boolean;
  code: boolean;
  reversible: boolean;
  ccrLimit: number;
  protectRecent: number;
  targetRatio: number;
  compressUsers: boolean;
  compressSystem: boolean;
  minChars: number;
  maxStringChars: number;
  maxArrayItems: number;
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  caveman?: { enabled: boolean; level: string };
  ponytail?: { enabled: boolean; level: string };
  customPrompt?: { enabled: boolean; text: string };
  headroom?: { enabled: boolean; url: string; timeoutMs: number; compressUserMessages: boolean; allowRemote: boolean };
  session?: { cacheSafe: boolean; ttlMinutes: number };
};

export function getGatewayTokenSaverConfig(signal?: AbortSignal) {
  return requestJson<{ tokenSaver: GatewayTokenSaverConfig }>('/v1/settings', { signal });
}

export function saveGatewayTokenSaverConfig(config: GatewayTokenSaverConfig, signal?: AbortSignal) {
  return requestJson<{ ok: true; saved: string[] }>('/v1/settings', {
    method: 'PUT',
    body: JSON.stringify({ tokenSaver: config }),
    signal,
  });
}

export function checkGatewayHeadroom(signal?: AbortSignal) {
  return requestJson<{ ok: boolean; url?: string; status?: number; reason?: string }>(
    '/v1/token-saver/headroom/health',
    { signal },
  );
}

export function retrieveGatewayTokenSaver(id: string, signal?: AbortSignal) {
  return requestJson<{ id: string; content: string }>(`/v1/token-saver/${encodeURIComponent(id)}`, { signal });
}

export function getGatewaySettings(signal?: AbortSignal) {
  return requestJson<GatewaySettingsResponse>('/v1/settings', { signal });
}

export function getGatewayRoutingState(signal?: AbortSignal) {
  return requestJson<GatewayRoutingState>('/v1/routing', { signal });
}

export function removeGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}

export type GatewayOauthAuthorization = {
  authUrl: string;
  redirectUri: string;
};

export type GatewayOauthSignIn = GatewayOauthAuthorization & {
  sessionId: string;
  /** Echoed back on the callback so the gateway can recognise its own sign-in. */
  state: string;
};

export type GatewayOauthSignInStatus = {
  status: 'pending' | 'connected' | 'failed' | 'expired';
  connection?: GatewayConnection;
  error?: string;
  expiresAt?: string;
  verificationUrl?: string;
};

/**
 * Starts a sign-in and returns the URL to send the browser to.
 *
 * `addAccount` is not decoration: the gateway mints a fresh connection id only when it is set, so
 * omitting it made "Add account" overwrite the account already on the card. The device-flow and Codex
 * starts have always sent it; this one is the redirect flow shared by Cline and ClinePass.
 */
export function startGatewayOauthSignIn(
  providerId: string,
  signal?: AbortSignal,
  connectionId?: string,
  addAccount = false,
) {
  return requestJson<GatewayOauthSignIn>(`/v1/oauth/${encodeURIComponent(providerId)}/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(connectionId ? { connectionId } : {}), ...(addAccount ? { addAccount: true } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

/**
 * Whether a redirect-flow sign-in started earlier has finished, and how it went.
 *
 * `providerId` is the card that started it, not the route's owner. Cline and ClinePass used to share
 * one session store and one path; they are separate providers now, each with its own session route,
 * so polling Cline for a ClinePass session would answer `404 Unknown sign-in session` and the dialog
 * would wait out its timeout beside a sign-in that had already succeeded.
 */
export function getClineSignInStatus(sessionId: string, providerId = 'cline', signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus>(
    `/v1/oauth/${encodeURIComponent(providerId)}/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/**
 * ZCode's own OAuth server, the standalone sign-in the desktop app also uses for a CLI.
 *
 * The start answers a URL to open; the poll token stays on the gateway. `flowId` is the session, and
 * `ready` carries the saved connection.
 */
/**
 * Remove one saved account.
 *
 * The gateway route existed from the start and the dashboard had no way to reach it, so an account
 * added by mistake — or a second one added to the wrong provider — could only be removed by editing
 * the vault by hand. Deleting a connection is not the same as disabling it: the switch keeps an
 * account out of play, this forgets it, and the dialog says so before it does.
 */
export async function deleteGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ deleted: boolean }>(`/v1/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}

export function startZcodeSignIn(
  provider: 'zai' | 'bigmodel' = 'zai',
  signal?: AbortSignal,
  addAccount = false,
  connectionId?: string,
) {
  return requestJson<{ authorizeUrl: string; flowId: string; expiresAt: number; pollIntervalSec: number }>(
    '/v1/oauth/zcode/start',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `connectionId` repairs that row the way every other sign-in does; without it a Reconnect saved a second
      // ZCode account beside the first.
      body: JSON.stringify({ provider, addAccount, ...(connectionId ? { connectionId } : {}) }),
      ...(signal ? { signal } : {}),
    },
  );
}

export function getZcodeSignInStatus(flowId: string, signal?: AbortSignal) {
  return requestJson<{
    status: 'pending' | 'ready' | 'failed' | 'expired';
    connection?: GatewayConnection;
    message?: string;
  }>(`/v1/oauth/zcode/session/${encodeURIComponent(flowId)}`, { signal });
}

/**
 * Claude Code — an authorization-code flow with PKCE, so the browser opens on Claude's page.
 *
 * `verificationUrl` is the URL to open, the same field the device flows use. There is deliberately no
 * `authUrl`/`state` pair here: the session id travels in the redirect path, so the callback can be tied
 * to its PKCE verifier without the provider echoing anything back.
 */
export function startClaudeCodeSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; verificationUrl: string; expiresAt: string }>('/v1/oauth/claude-code/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getClaudeCodeSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus & { verificationUrl?: string }>(
    `/v1/oauth/claude-code/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export function startCodexSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; verificationUrl: string; expiresAt: string }>('/v1/oauth/codex/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getCodexSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus & { verificationUrl?: string }>(
    `/v1/oauth/codex/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/**
 * A device-flow sign-in. The provider hands back a code the user types into its own
 * page, so there is no authUrl to navigate to and nothing is echoed back on a callback.
 */
export type GatewayDeviceSignIn = {
  sessionId: string;
  userCode: string;
  verificationUrl: string;
  expiresAt: string;
};

export type GatewayDeviceSignInStatus = GatewayOauthSignInStatus & {
  userCode?: string;
  verificationUrl?: string;
};

/**
 * Starts a device-code sign-in for whichever provider is asking.
 *
 * Both OpenCode Console and Kiro are device flows with the same shape, so the dialog
 * keeps them in one set. These took no provider and sent every request to
 * `opencode-console`, which made the set a claim the code did not honour: a second
 * device provider added to it would silently sign into the first one's endpoint. The
 * Kiro branch in the dialog runs first today, so nothing was routed wrongly yet — this
 * is the state that made it impossible for that to stay true.
 */
export function startGatewayDeviceSignIn(
  providerId: string,
  addAccount?: boolean,
  signal?: AbortSignal,
  connectionId?: string,
) {
  return requestJson<GatewayDeviceSignIn>(`/v1/oauth/${encodeURIComponent(providerId)}/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Absent means repair the provider's one connection; `true` signs a second account in beside it.
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getDeviceSignInStatus(providerId: string, sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayDeviceSignInStatus>(
    `/v1/oauth/${encodeURIComponent(providerId)}/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/** Kiro signs in through AWS's device flow, so there is a code and no auth URL. */
export function startKiroSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; userCode: string; verificationUrl: string; expiresAt: string }>(
    '/v1/oauth/kiro/start',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The gateway has taken this flag since multi-account Kiro shipped; the dialog never sent it.
      // `connectionId` is the row being repaired: the sign-in then replaces that account's credential instead of
      // saving a second one beside it, which is what a Reconnect used to do.
      body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
      ...(signal ? { signal } : {}),
    },
  );
}

export function getKiroSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<{
    status: 'pending' | 'connected' | 'failed' | 'expired';
    connection?: GatewayConnection;
    error?: string;
    userCode?: string;
    verificationUrl?: string;
  }>(`/v1/oauth/kiro/session/${encodeURIComponent(sessionId)}`, { signal });
}

/** Exchanges what the user pasted for tokens, then saves the connection. */
export function connectGatewayOauthProvider(
  providerId: string,
  input: { code: string; redirectUri?: string; name?: string },
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/oauth/${encodeURIComponent(providerId)}/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

export function listGatewayApiKeys(signal?: AbortSignal) {
  return requestJson<GatewayApiKeyList & { object: 'list' }>('/v1/keys', { signal }).then((body) => ({
    keys: body.keys,
    requireApiKey: body.requireApiKey,
  }));
}

/** The returned `key` is the only time the gateway will ever hand out the secret. */
export function createGatewayApiKey(name: string, signal?: AbortSignal) {
  return requestJson<{ apiKey?: GatewayApiKey; key?: GatewayApiKey; secret?: string }>('/v1/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
    ...(signal ? { signal } : {}),
  }).then((body) => ({
    // v5 answers `{ key: ApiKey, secret }`; v4 answered `{ apiKey: ApiKey, key: secret }`. The v5
    // gateway now sends both projections, and this accepts either so an older gateway still works.
    apiKey: (body.apiKey ?? body.key) as GatewayApiKey,
    key: (body.secret ?? (typeof body.key === 'string' ? body.key : '')) as string,
  }));
}

/**
 * Renames a key without rotating it.
 *
 * A separate call from `setGatewayApiKeyEnabled` because the gateway refuses a body carrying both — the two are
 * different intents, and a rename must never be able to pause a client by accident.
 */
export function renameGatewayApiKey(id: string, name: string, signal?: AbortSignal) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
    signal,
  }).then((body) => body.apiKey);
}

/**
 * Sets or clears a key's limits.
 *
 * One call per intent, because the gateway refuses a body that carries two: `rpm` and `expiresAt` are different
 * questions and a request that answered both would make "which one did I just change" a matter of field order.
 */
export function setGatewayApiKeyLimits(
  id: string,
  limits: {
    rpm?: number | null;
    expiresAt?: string | null;
    tpm?: number | null;
    budget?: GatewayApiKey['budget'] | null;
    allowedProviders?: string[] | null;
    allowedModels?: string[] | null;
    allowedRoutes?: string[] | null;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(limits),
    signal,
  }).then((body) => body.apiKey);
}

/** What one key has spent in a period, and how much of its budget remains. */
export function getGatewaySpend(
  id: string,
  period: 'day' | 'week' | 'month' | 'total' = 'month',
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ scope: 'key', id, period });
  return requestJson<GatewaySpend>(`/v1/spend?${query.toString()}`, { signal });
}

export function setGatewayApiKeyEnabled(id: string, enabled: boolean, signal?: AbortSignal) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.apiKey);
}

export function removeGatewayApiKey(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}

export function setGatewayRequireApiKey(requireApiKey: boolean, signal?: AbortSignal) {
  return requestJson<{ requireApiKey: boolean }>('/v1/settings/require-api-key', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requireApiKey }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.requireApiKey);
}

/** The encrypted envelope; the passphrase never leaves this call and is not stored. */
export function exportGatewayBackup(passphrase: string, signal?: AbortSignal) {
  return requestJson<{ backup: unknown }>('/v1/backup/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.backup);
}

export type GatewayBackupSource = { dataDir?: string | null; version?: string } | null;

export type GatewayBackupPreview = {
  valid: true;
  version: number;
  createdAt?: string;
  /** Where the file was exported from, added by v5 rc.5; older files have no source. */
  source?: GatewayBackupSource;
  sections: Record<string, number>;
  notCarried: string[];
};

export function verifyGatewayBackup(passphrase: string, backup: unknown, signal?: AbortSignal) {
  return requestJson<GatewayBackupPreview>('/v1/backup/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, backup }),
    ...(signal ? { signal } : {}),
  });
}

export type GatewayMergeStat = { added: number; skipped: number; updated: number };

export type GatewayBackupImportResult = {
  mode: 'merge';
  connections: number;
  strategies: number;
  aliases: number;
  apiKeys: number;
  removed: number;
  /** Where the file was exported from, added by v5 rc.5; older files have no source. */
  source?: GatewayBackupSource;
  /** Rows this import added, per section. An existing row is never replaced or removed. */
  sections: Record<string, number>;
  /** How many rows the file carried per section, including rows this workspace already had. */
  carried: Record<string, number>;
  /** Added / skipped / refreshed per section, for a precise result line. */
  merged: {
    connections: GatewayMergeStat;
    apiKeys: GatewayMergeStat;
    settings: GatewayMergeStat;
    operatorRecords: { added: number; skipped: number; collections: Record<string, GatewayMergeStat> };
    prompts: GatewayMergeStat;
    mcpServers: GatewayMergeStat;
    tables: Record<string, GatewayMergeStat>;
  };
  applied: number;
  skipped: number;
  updated: number;
  /** Sections the file did not carry. Those stores keep what they hold; the page says which. */
  notCarried: string[];
};

export function importGatewayBackup(passphrase: string, backup: unknown, signal?: AbortSignal) {
  return requestJson<GatewayBackupImportResult>('/v1/backup/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, backup }),
    ...(signal ? { signal } : {}),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A refused gateway request, keeping the machine-readable code beside the sentence.
 *
 * The message alone cannot answer "is this provider out of quota, or does it not publish a balance?"
 * — those are different answers with the same shape of failure, and a panel that cannot tell them
 * apart shows zeroes for a provider that never reported any. Existing callers read `.message` and are
 * unaffected by the added field.
 */
type GatewayErrorBody = {
  code?: string;
  message?: string;
  providerMessage?: string;
  providerCode?: string;
  hint?: string;
  retryAfterMs?: number;
};

/**
 * One composition for every failed request: the gateway's summary, then the provider's own words,
 * then the actionable hint — skipping a part that repeats what is already there.
 */
function gatewayRequestError(error: GatewayErrorBody | undefined, status: number, fallback: string) {
  const summary = error?.message?.trim();
  const providerMessage = error?.providerMessage?.trim();
  const hint = error?.hint?.trim();
  const parts: string[] = [];
  const add = (part: string | undefined) => {
    if (!part) return;
    const lowered = part.toLowerCase();
    if (parts.some((existing) => existing.toLowerCase().includes(lowered) || lowered.includes(existing.toLowerCase())))
      return;
    parts.push(part);
  };
  add(summary);
  add(providerMessage);
  add(hint);
  return new GatewayRequestError(parts.join(' ') || fallback, {
    ...(error?.code ? { code: error.code } : {}),
    ...(error?.providerCode ? { providerCode: error.providerCode } : {}),
    ...(error?.hint ? { hint: error.hint } : {}),
    ...(error?.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    status,
  });
}

export class GatewayRequestError extends Error {
  readonly code?: string;
  readonly status?: number;
  /** Normalized provider failure kind, when the gateway classified one. */
  readonly providerCode?: string;
  /** A short actionable sentence from the error system. */
  readonly hint?: string;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    options: { code?: string; status?: number; providerCode?: string; hint?: string; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = 'GatewayRequestError';
    if (options.code) this.code = options.code;
    if (options.status !== undefined) this.status = options.status;
    if (options.providerCode) this.providerCode = options.providerCode;
    if (options.hint) this.hint = options.hint;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

/** One metered resource on a provider's account, as the provider itself reports it. */
export type GatewayProviderResourceQuota = {
  used: number;
  /** Absent when no limit is published (measured use only). */
  limit?: number;
  remaining?: number;
  resetsAt?: string;
  unit?: string;
  note?: string;
};

export type GatewayProviderQuota = {
  plan?: string;
  /** `provider` = the provider's own meter; `gateway` = this gateway's measured use. */
  source?: 'provider' | 'gateway';
  resources: Record<string, GatewayProviderResourceQuota>;
};

/**
 * What the account behind a connection has left.
 *
 * Rejects with a `GatewayRequestError` carrying code `NOT_SUPPORTED` when the provider publishes no
 * quota at all — which is most of them, and is not the same as an account with nothing remaining.
 */
/**
 * Whether a refusal means "this provider does not publish that" rather than "the request failed".
 *
 * A named helper rather than an `instanceof` at the call site, because the two must not be confused:
 * a page that treats a failure as "nothing to report" would show a healthy-looking panel for a gateway
 * that is simply down.
 */
export function isNotSupported(error: unknown): boolean {
  return error instanceof GatewayRequestError && error.code === 'NOT_SUPPORTED';
}

export function getProviderQuota(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ object: 'quota' } & GatewayProviderQuota>(
    `/v1/connections/${encodeURIComponent(connectionId)}/quota`,
    { signal },
  );
}

export async function requestJson<T>(path: string, init: RequestInit = {}) {
  /**
   * Every write announces JSON, body or no body.
   *
   * The gateway refuses a `POST`/`PUT`/`PATCH` without `content-type: application/json` with `415
   * UNSUPPORTED_MEDIA_TYPE`, before any route sees it — measured against the running gateway:
   *
   * ```
   * POST /v1/runtime/opencode/start                      -> 415
   * POST /v1/runtime/opencode/start + JSON + body '{}'   -> 200
   * ```
   *
   * Several callers here are writes with nothing to send (`install` and `start` on the runtime, the
   * shutdown below), and each of them was sending no content-type — so the browser's Start and Install
   * buttons on a provider page were answering `415`, and the desktop's IPC bridge had the same gap. One
   * caller had already worked around it by hand with `{ 'content-type': 'application/json', body: '{}' }`,
   * which is the shape this now applies to all of them rather than leaving the next one to rediscover.
   */
  const method = String(init.method ?? 'GET').toUpperCase();
  const write = method === 'POST' || method === 'PUT' || method === 'PATCH';
  const requestBody = write ? (init.body ?? '{}') : init.body;
  const bridge = desktopBridge();
  if (bridge) {
    if (requestBody !== undefined && typeof requestBody !== 'string')
      throw new Error('Desktop gateway requests require a string body.');
    const result = await bridge.gateway.request(path, {
      ...(init.method ? { method: String(init.method) } : {}),
      ...(requestBody === undefined ? {} : { body: requestBody }),
      // Forward the gateway's namespaced selection headers (`x-omnihilbras-provider`,
      // `x-omnihilbras-connection`, phase, …). The desktop bridge used to drop every caller
      // header, so a test from the app routed by the bare model id to whichever provider claimed
      // it first instead of the provider the page named.
      ...(init.headers === undefined ? {} : { headers: headersToRecord(init.headers) }),
      // Propagate the abort signal so callers like the 30 s model Test timeout can cancel a slow
      // request in the desktop app instead of leaving the UI waiting forever.
      ...(init.signal ? { signal: init.signal } : {}),
    });
    noteGatewayReachability(result.status !== 0);
    let body:
      | {
          error?: {
            code?: string;
            message?: string;
            providerMessage?: string;
            providerCode?: string;
            hint?: string;
            retryAfterMs?: number;
          };
        }
      | undefined;
    try {
      body = JSON.parse(result.text) as typeof body;
    } catch {
      body = undefined;
    }
    if (!result.ok) {
      if (result.status === 0) throw new Error(result.text || 'Could not reach the local gateway.');
      throw gatewayRequestError(body?.error, result.status, `Gateway request failed with status ${result.status}.`);
    }
    // Deletes answer 204 with no body; that is success, not a malformed JSON response.
    if (result.status === 204) return undefined as T;
    if (body === undefined)
      throw new GatewayRequestError(`The gateway returned a ${result.status} response that is not JSON.`, {
        status: result.status,
      });
    return body as T;
  }
  if (!gatewayBaseUrl) throw new Error('Gateway URL must target a loopback address or HTTPS.');
  let response: Response;
  try {
    response = await fetch(`${gatewayBaseUrl}${path}`, {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      ...init,
      ...(write ? { body: requestBody } : {}),
      headers: {
        accept: 'application/json',
        ...(write ? { 'content-type': 'application/json' } : {}),
        ...gatewayAuthHeaders(),
        ...init.headers,
      },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    if (error instanceof TypeError) {
      noteGatewayReachability(false);
      throw new Error(`Could not reach the local gateway at ${gatewayBaseUrl}. Start it with pnpm dev:gateway.`);
    }
    throw error;
  }
  // A response at all means something answered. A 500 is a working gateway having a bad day,
  // and treating it as "down" would flash the offline banner at the user at the wrong moment.
  noteGatewayReachability(true);

  // Deletes answer 204 with no body; that is success, not a malformed JSON response.
  if (response.status === 204) return undefined as T;

  const body = (await response.json().catch(() => undefined)) as
    | {
        error?: {
          code?: string;
          message?: string;
          providerMessage?: string;
          providerCode?: string;
          hint?: string;
          retryAfterMs?: number;
        };
      }
    | undefined;
  /**
   * The gateway's neutral message is written for API clients, so it says little. The
   * provider's own words ride alongside in `providerMessage` and are only sent to a
   * trusted local dashboard origin, which is exactly who is asking here — so they are
   * what the operator should read, not "the request failed".
   */
  if (!response.ok) {
    throw gatewayRequestError(body?.error, response.status, `Gateway request failed with status ${response.status}.`);
  }
  // A 200 that is not JSON is an HTML error page or a proxy response, not a gateway answer. Returning
  // `undefined` as `T` moved the failure to the caller as `Cannot read properties of undefined`.
  if (body === undefined)
    throw new GatewayRequestError(`The gateway returned a ${response.status} response that is not JSON.`, {
      status: response.status,
    });
  return body as T;
}

/** A row returned by one of the gateway's operator-store list routes. Only gateway-owned fields shown. */
export type GatewayOperatorRecord = Record<string, unknown> & { id?: string; name?: string; enabled?: boolean };

async function listOperatorRecords(path: string, signal?: AbortSignal): Promise<GatewayOperatorRecord[]> {
  const response = await requestJson<{ data?: unknown }>(path, { signal });
  return Array.isArray(response.data) ? (response.data as GatewayOperatorRecord[]) : [];
}

export function listGatewayMitm(signal?: AbortSignal) {
  return listOperatorRecords('/v1/mitm', signal);
}
export function listGatewayProxyPools(signal?: AbortSignal) {
  return listOperatorRecords('/v1/proxy-pools', signal);
}
export function listGatewayTunnels(signal?: AbortSignal) {
  return listOperatorRecords('/v1/tunnels', signal);
}
export function listGatewaySkills(signal?: AbortSignal) {
  return listOperatorRecords('/v1/skills', signal);
}

/**
 * An outbound MCP server as `GET /v1/mcp/servers` reports it.
 *
 * A header value never crosses the wire; `headerNames` says which are stored so an edit form can say
 * "stored" without receiving the secret back. The connection fields are the last observation, not a claim
 * about right now — `connected` is only true when the gateway actually completed the handshake.
 */
export type GatewayMcpServer = {
  id: string;
  name?: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args: string[];
  cwd?: string;
  url?: string;
  /** The operator's filter. The server's own tool names are `tools`, below. */
  toolPolicy: { allow?: string[]; deny?: string[] };
  timeoutMs: number;
  headerNames: string[];
  envNames: string[];
  connected?: boolean;
  toolCount?: number;
  /** The tool names the server actually reported, as the last observation. */
  tools?: string[];
  lastError?: string;
  lastCheckedAt?: string;
  latencyMs?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type GatewayMcpServerInput = {
  name?: string;
  transport: 'stdio' | 'http';
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  /** Absent keeps stored headers; `{}` clears them. The values are never read back. */
  headers?: Record<string, string>;
  tools?: { allow?: string[]; deny?: string[] };
  timeoutMs?: number;
};

export type GatewayMcpTest = {
  id: string;
  ok: boolean;
  latencyMs: number;
  tools: { name: string; description?: string }[];
  error?: string;
};

export function listGatewayMcpServers(signal?: AbortSignal) {
  return requestJson<{ enabled: boolean; data: GatewayMcpServer[] }>('/v1/mcp/servers', { signal });
}

export function saveGatewayMcpServer(id: string, input: GatewayMcpServerInput, signal?: AbortSignal) {
  return requestJson<GatewayMcpServer>(`/v1/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, id }),
    signal,
  });
}

export function removeGatewayMcpServer(id: string, signal?: AbortSignal) {
  return requestJson<{ id: string; deleted: boolean }>(`/v1/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

export function testGatewayMcpServer(id: string, signal?: AbortSignal) {
  return requestJson<GatewayMcpTest>(`/v1/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST', signal });
}

/** One registered format pair, as published by `GET /v1/translators`. No translate function crosses the wire. */
export type GatewayTranslationPair = { source: string; target: string };

/**
 * The gateway's read-only format inventory. A consumer can ask what is translated, but this route has
 * no translate/send/save surface: nothing here can transform a message or write a configuration file.
 */
export function getGatewayTranslators(
  signal?: AbortSignal,
): Promise<{ object: 'list'; data: GatewayTranslationPair[] }> {
  return requestJson<{ object: 'list'; data: GatewayTranslationPair[] }>('/v1/translators', { signal });
}

export type GatewayPromptVersion = { version: number; content: string; variables: string[]; createdAt: string };
export type GatewayPrompt = {
  id: string;
  name: string;
  description: string;
  versions: GatewayPromptVersion[];
  activeVersion: number;
  createdAt: string;
  updatedAt: string;
};

export function listGatewayPrompts(signal?: AbortSignal) {
  return requestJson<{ available: boolean; prompts?: GatewayPrompt[]; reason?: string }>('/v1/prompts', { signal });
}

export function saveGatewayPrompt(
  input: { id: string; name?: string; description?: string; content: string },
  signal?: AbortSignal,
) {
  return requestJson<{ prompt: GatewayPrompt }>('/v1/prompts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  }).then((body) => body.prompt);
}

export function activateGatewayPrompt(id: string, version: number, signal?: AbortSignal) {
  return requestJson<{ prompt: GatewayPrompt }>(`/v1/prompts/${encodeURIComponent(id)}/activate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version }),
    signal,
  }).then((body) => body.prompt);
}

export function renderGatewayPrompt(id: string, values: Record<string, string>, signal?: AbortSignal) {
  return requestJson<{ id: string; version: number; content: string }>(`/v1/prompts/${encodeURIComponent(id)}/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ values }),
    signal,
  });
}

export function removeGatewayPrompt(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/prompts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}
