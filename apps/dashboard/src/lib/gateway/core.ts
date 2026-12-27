import type { ModelMetaMap } from '@omnihilbras/kernel-api/public';
import type { OmniBridge } from '../electronBridge';
import { desktopBridge } from '../electronBridge';

/** Provider routing strategy. */
export type GatewayProviderStrategy = 'priority' | 'round-robin' | 'fastest';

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
  /** What the key may do: owner controls the workspace, operator runs inference, viewer reads. */
  role?: 'owner' | 'operator' | 'viewer';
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
export const maxSseBufferChars = 4 * 1024 * 1024;

export const gatewayBaseUrl = normalizeGatewayBaseUrl(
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
export function gatewayDeviceToken(): string | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const value = (globalThis as { __OMNIHILBRAS_GATEWAY_TOKEN__?: unknown }).__OMNIHILBRAS_GATEWAY_TOKEN__;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function gatewayAuthHeaders(): Record<string, string> {
  const token = gatewayDeviceToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/** Flatten a `HeadersInit` (plain object, tuple array or Headers) to a record for the desktop bridge. */
export function headersToRecord(headers: HeadersInit): Record<string, string> {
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

export function normalizeGatewayBaseUrl(value: string) {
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

export function isLoopbackIpv4(hostname: string) {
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

export function noteGatewayReachability(reachable: boolean): void {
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

export function isRecord(value: unknown): value is Record<string, unknown> {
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
export function gatewayRequestError(error: GatewayErrorBody | undefined, status: number, fallback: string) {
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
