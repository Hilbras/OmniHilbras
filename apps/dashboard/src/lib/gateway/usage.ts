import { desktopBridge } from '../electronBridge';
import { gatewayAuthHeaders, gatewayBaseUrl, gatewayDeviceToken, maxSseBufferChars, requestJson } from './core.ts';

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
