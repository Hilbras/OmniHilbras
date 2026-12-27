import type { Connection } from '@omnihilbras/contract';
import { withListPrices } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { GatewayConfig } from './config.ts';
import { enrichModelMeta } from './model-prices.ts';
import type { TokenSaverConfig } from './token-saver.ts';

/**
 * The v4 dashboard's wire shapes, projected from the v5 store.
 *
 * The pages are the v4 pages, unchanged. Their client reads `GatewayConnection`, `GatewayUsage`,
 * `GatewayApiKey` and `GatewaySettings` as v4 published them, so the gateway answers those shapes
 * from the same SQLite rows its own routes use. Nothing here invents a measurement: a field that
 * v5 does not record is omitted or reported as unmeasured, and the page already renders absence.
 */

export const DEFAULT_RESILIENCE = {
  timeoutMs: 60_000,
  maxRetries: 1,
  requestsPerMinute: 0,
  maxConcurrentRequests: 0,
  hedgeAfterMs: 0,
} as const;

/** A provider that stores no credential: `local` (Ollama, vLLM) or `none`. */
export function isKeylessManifest(manifest: { authType?: string } | undefined): boolean {
  return manifest?.authType === 'local' || manifest?.authType === 'none';
}

/**
 * Serializers return an endpoint without `user:pass@`.
 *
 * A custom provider may be saved as `https://user:pass@host`; that userinfo is a credential and
 * must not be readable by a viewer-role key (or printed in a log). Routing keeps the stored value.
 */
export function redactUrlUserinfo(value: string): string {
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return value;
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return value;
  }
}

type Loose = Record<string, unknown>;

export function readJsonSetting<T>(db: Database, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as
    | { value: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonSetting(db: Database, key: string, value: unknown): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    key,
    JSON.stringify(value),
    new Date().toISOString(),
  );
}

/** One saved account, in the shape the v4 account rows and detail page read. */
export function v4Connection(
  db: Database,
  connection: Connection,
  options: { keyless?: boolean; includeModelMeta?: boolean } = {},
): Loose {
  const data = connection as unknown as Loose & {
    id: string;
    providerId: string;
    label: string;
    priority: number;
    enabled: boolean;
    createdAt: string;
    updatedAt: string;
  };
  const probe = data.probe as { models?: string[]; verifiedAt?: string; latencyMs?: number } | undefined;
  /**
   * A public catalog read without an accepted credential. It supplies model ids and the "refreshed"
   * line, never a verified badge — `probe.verifiedAt` remains the one marker health reads.
   */
  const catalog = data.catalog as { models?: string[]; fetchedAt?: string } | undefined;
  const modelIds = probe?.models?.length ? probe.models : (catalog?.models ?? []);
  const sealed = data.credential;
  const hasCredential = typeof sealed === 'string';
  /**
   * v4 wrote a `{ type: 'none' }` credential for a keyless provider, so `hasCredential` was true and
   * the account appeared on its page. v5 stores nothing for that case; reporting the v5 truth would
   * make the ported page say "0 accounts" for a live Ollama connection. `keyless` restores the
   * meaning the pages were written against, without pretending a secret exists.
   */
  const account = hasCredential || options.keyless === true;
  const expiresAt = typeof data.credentialExpiresAt === 'string' ? data.credentialExpiresAt : undefined;
  const expiresInMs = expiresAt ? Date.parse(expiresAt) - Date.now() : undefined;
  const credentialState = !hasCredential
    ? 'none'
    : expiresInMs !== undefined && expiresInMs <= 0
      ? 'expired'
      : expiresInMs !== undefined && expiresInMs < 5 * 60_000
        ? 'expiring'
        : probe?.verifiedAt
          ? 'valid'
          : 'unknown';
  const usage = db
    .prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM usage WHERE connection_id = ?')
    .get(connection.id) as unknown as { n: number; last: string | null };
  /**
   * The probe's model list duplicates `modelIds` (it is the source those ids came from). A list
   * response does not need it twice, and the array is ~80 KB across the account list; keep the
   * timestamps and latency, which is what a summary line reads.
   */
  const probeSummary = probe
    ? {
        ...(typeof probe.verifiedAt === 'string' ? { verifiedAt: probe.verifiedAt } : {}),
        ...(typeof probe.latencyMs === 'number' ? { latencyMs: probe.latencyMs } : {}),
      }
    : undefined;

  return {
    id: connection.id,
    providerId: connection.providerId,
    name: connection.label,
    endpoint: typeof data.endpoint === 'string' ? redactUrlUserinfo(data.endpoint) : '',
    priority: connection.priority,
    proxyPool: typeof data.proxyPool === 'string' ? data.proxyPool : '',
    // Only what the record actually states. This used to default to 'paid', which put a "· paid
    // tier" label on every connection — including free ones like NVIDIA's developer NIM — and
    // nothing ever set a tier for them. Omit it when absent; the card renders only a real value.
    ...(typeof data.quotaTier === 'string' && data.quotaTier ? { quotaTier: data.quotaTier } : {}),
    enabled: connection.enabled,
    hasCredential: account,
    ...(typeof data.account === 'string' && data.account ? { email: data.account } : {}),
    credentialType: typeof data.credentialType === 'string' ? data.credentialType : hasCredential ? 'api-key' : 'none',
    credentialState,
    ...(expiresAt ? { credentialExpiresAt: expiresAt } : {}),
    ...(typeof data.credentialAuthMethod === 'string' ? { credentialAuthMethod: data.credentialAuthMethod } : {}),
    ...(typeof data.credentialRegion === 'string' ? { credentialRegion: data.credentialRegion } : {}),
    ...(typeof data.credentialProfileArn === 'string' ? { credentialProfileArn: data.credentialProfileArn } : {}),
    modelPolicy: 'all',
    modelIds,
    customModelIds: [],
    ...(probe ? { probe: options.includeModelMeta === false ? probeSummary : probe } : {}),
    ...((probe?.verifiedAt ?? catalog?.fetchedAt)
      ? { catalogRefreshedAt: probe?.verifiedAt ?? catalog?.fetchedAt }
      : {}),
    /*
     * Fill prices our list table knows but the catalog never stated. Labelled (`pricingSource:
     * 'list-price'`), so the card prints "list" beside the figure; a stored provider quote is never
     * replaced.
     *
     * This is the largest part of a connection record (large catalogs run to ~200 KB each), and the
     * account lists the dashboard renders need only ids and counts. List responses omit it unless
     * the caller asks (`?meta=1`); the provider detail page asks.
     */
    ...(options.includeModelMeta === false
      ? {}
      : {
          modelMeta: withListPrices(
            modelIds,
            enrichModelMeta(
              connection.providerId,
              typeof data.modelMeta === 'object' && data.modelMeta !== null
                ? (data.modelMeta as Record<string, Record<string, unknown>>)
                : undefined,
            ),
          ),
        }),
    resilience: {
      ...DEFAULT_RESILIENCE,
      ...(typeof data.resilience === 'object' && data.resilience !== null ? (data.resilience as Loose) : {}),
    },
    ...(typeof data.responsibility === 'object' && data.responsibility !== null
      ? { responsibility: data.responsibility }
      : {}),
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
    requestCount: Number(usage.n),
    ...(usage.last ? { lastUsed: usage.last } : {}),
  };
}

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  role: string;
  enabled: number;
  limits: string | null;
  created_at: string;
  updated_at: string | null;
  revoked_at: string | null;
  budget_micro_usd: number | null;
}

/** One API key, in the shape the v4 key table reads, with its measured use. */
export function v4ApiKeys(db: Database): Loose[] {
  const rows = db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC').all() as unknown as KeyRow[];
  return rows.map((row) => {
    const usage = db
      .prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM usage WHERE api_key_id = ?')
      .get(row.id) as unknown as { n: number; last: string | null };
    let limits: Loose = {};
    if (row.limits) {
      try {
        limits = JSON.parse(row.limits) as Loose;
      } catch {
        limits = {};
      }
    }
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      prefix: row.prefix,
      enabled: row.enabled !== 0 && row.revoked_at === null,
      createdAt: row.created_at,
      updatedAt: row.updated_at ?? row.created_at,
      ...(usage.last ? { lastUsedAt: usage.last } : {}),
      requests: Number(usage.n),
      ...(typeof limits.rpm === 'number' ? { rpm: limits.rpm } : {}),
      ...(typeof limits.expiresAt === 'string' ? { expiresAt: limits.expiresAt } : {}),
      ...(typeof limits.tpm === 'number' ? { tpm: limits.tpm } : {}),
      ...(typeof limits.budget === 'object' && limits.budget !== null ? { budget: limits.budget } : {}),
      ...(Array.isArray(limits.allowedProviders) ? { allowedProviders: limits.allowedProviders } : {}),
      ...(Array.isArray(limits.allowedModels) ? { allowedModels: limits.allowedModels } : {}),
      ...(Array.isArray(limits.allowedRoutes) ? { allowedRoutes: limits.allowedRoutes } : {}),
    };
  });
}

export function requireApiKeyEnabled(db: Database): boolean {
  return readJsonSetting<boolean>(db, 'requireApiKey', false) === true;
}

/** The configuration page's resolved view. Values v5 does not manage are reported at their v5 truth. */
export function v4Settings(config: GatewayConfig, tokenSaver?: TokenSaverConfig): Loose {
  const base = `http://${config.listen.host}:${config.listen.port}`;
  return {
    host: config.listen.host,
    port: config.listen.port,
    localOnly: true,
    timeoutMs: DEFAULT_RESILIENCE.timeoutMs,
    healthIntervalMs: 60_000,
    failureThreshold: 3,
    recoveryCooldownMs: 30_000,
    corsOrigins: [...config.allowedOrigins],
    dataDir: process.env.OMNIHILBRAS_DATA_DIR ?? '',
    compression: {
      enabled: tokenSaver?.enabled ?? false,
      targetRatio: tokenSaver?.targetRatio ?? 0.5,
      protectRecent: tokenSaver?.protectRecent ?? 6,
      compressUsers: tokenSaver?.compressUsers ?? false,
      compressCode: tokenSaver?.code ?? false,
      reversible: tokenSaver?.reversible ?? true,
      ccrLimit: tokenSaver?.ccrLimit ?? 1000,
    },
    ...(tokenSaver?.caveman?.enabled ? { caveman: { level: tokenSaver.caveman.level } } : {}),
    ...(tokenSaver?.ponytail?.enabled ? { ponytail: { level: tokenSaver.ponytail.level } } : {}),
    ...(tokenSaver?.headroom?.enabled ? { headroom: { enabled: true, timeoutMs: tokenSaver.headroom.timeoutMs } } : {}),
    ...(tokenSaver?.historyTrim ? { historyTrim: tokenSaver.historyTrim } : {}),
    endpoints: {
      openai: `${base}/v1`,
      anthropic: `${base}/v1`,
      gemini: `${base}/v1`,
      openrouter: `${base}/v1`,
      compatible: {
        id: 'custom',
        name: 'OpenAI-compatible',
        baseUrl: `${base}/v1`,
        authRequired: false,
      },
    },
    mutableAtRuntime: ['requireApiKey'],
    mutableByRestart: ['gatewayPort', 'dashboardPort'],
  };
}

export type V4UsageQuery = {
  period?: string;
  provider?: string;
  connection?: string;
  model?: string;
  apiKeyId?: string;
  outcome?: string;
  limit?: number;
  offset?: number;
  view?: string;
};

interface UsageRow {
  request_id: string;
  at: string;
  provider_id: string | null;
  model: string | null;
  connection_id: string | null;
  api_key_id: string | null;
  endpoint: string;
  status: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
  cost_micro_usd: number | null;
  cost_source: string | null;
  upstream_model: string | null;
  latency_ms: number | null;
  meta: string | null;
}

export function periodSince(period?: string): string | undefined {
  const value = period ?? '7d';
  if (value === 'all' || value === 'total') return undefined;
  if (value === 'today') {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  }
  const match = /^(\d+)\s*(m|h|d|w)$/.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const ms = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 604_800_000;
  return new Date(Date.now() - amount * ms).toISOString();
}

function outcomeOf(status: number): 'success' | 'failure' | 'cancelled' {
  if (status === 499) return 'cancelled';
  // 0 is the gateway's "no HTTP answer" status (network/connect failure). It must not read as a
  // success just because it is below 400 — the page rendered those rows as "success network".
  if (status === 0) return 'failure';
  return status >= 400 ? 'failure' : 'success';
}

function record(row: UsageRow): Loose {
  let meta: Loose = {};
  if (row.meta) {
    try {
      meta = JSON.parse(row.meta) as Loose;
    } catch {
      meta = {};
    }
  }
  const outcome = outcomeOf(row.status);
  return {
    id: row.request_id,
    at: row.at,
    model: row.model ?? '',
    ...(row.provider_id ? { providerId: row.provider_id } : {}),
    ...(row.connection_id ? { connectionId: row.connection_id } : {}),
    outcome,
    ...(typeof meta.errorCode === 'string' ? { errorCode: meta.errorCode } : {}),
    ...(typeof meta.errorMessage === 'string' ? { errorMessage: meta.errorMessage } : {}),
    ...(typeof meta.providerDetail === 'string' ? { providerDetail: meta.providerDetail } : {}),
    ...(typeof meta.status === 'number' ? { httpStatus: meta.status } : {}),
    ...(typeof meta.retryAfterMs === 'number' ? { retryAfterMs: meta.retryAfterMs } : {}),
    ...(meta.incomplete === true ? { incomplete: true } : {}),
    attempts: typeof meta.attempts === 'number' ? meta.attempts : 1,
    latencyMs: row.latency_ms ?? 0,
    inputTokens: row.prompt_tokens,
    outputTokens: row.completion_tokens,
    ...(row.cached_tokens ? { cacheReadTokens: row.cached_tokens } : {}),
    ...(row.cache_write_tokens ? { cacheWriteTokens: row.cache_write_tokens } : {}),
    ...(row.reasoning_tokens ? { reasoningTokens: row.reasoning_tokens } : {}),
    ...(row.upstream_model ? { upstreamModel: row.upstream_model } : {}),
    ...(row.cost_source ? { costSource: row.cost_source } : {}),
    ...(meta.tokensEstimated === true ? { tokensEstimated: true } : {}),
    ...(row.api_key_id ? { apiKeyId: row.api_key_id } : {}),
    requestId: row.request_id,
    ...(Array.isArray(meta.path) ? { path: meta.path } : {}),
    ...(meta.compression ? { compression: meta.compression } : {}),
    ...(meta.toolContract ? { toolContract: meta.toolContract } : {}),
  };
}

function percentile(values: number[], fraction: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index];
}

function group(rows: UsageRow[]): Loose {
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let tokensMeasured = 0;
  let costMicro = 0;
  let pricedRequests = 0;
  let unpricedRequests = 0;
  for (const row of rows) {
    const outcome = outcomeOf(row.status);
    if (outcome === 'success') succeeded += 1;
    else if (outcome === 'cancelled') cancelled += 1;
    else failed += 1;
    inputTokens += row.prompt_tokens;
    outputTokens += row.completion_tokens;
    cacheReadTokens += row.cached_tokens;
    cacheWriteTokens += row.cache_write_tokens;
    reasoningTokens += row.reasoning_tokens;
    const measured = row.prompt_tokens + row.completion_tokens + row.reasoning_tokens > 0;
    if (measured) tokensMeasured += 1;
    // A request with no token usage (a refusal, a disconnect) has nothing to price. Counting it as
    // "unpriced" claimed a missing price for a request that could never have one.
    if (row.cost_micro_usd === null) {
      if (measured) unpricedRequests += 1;
    } else {
      pricedRequests += 1;
      costMicro += row.cost_micro_usd;
    }
  }
  return {
    requests: rows.length,
    succeeded,
    failed,
    cancelled,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    tokensMeasured,
    costUsd: costMicro / 1_000_000,
    pricedRequests,
    unpricedRequests,
  };
}

/** `GET /v1/usage`, as the v4 page reads it: totals, records, breakdown, cost and retention. */
export function v4Usage(db: Database, query: V4UsageQuery): Loose {
  const since = periodSince(query.period);
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (since) {
    clauses.push('at >= ?');
    params.push(since);
  }
  if (query.provider) {
    clauses.push('provider_id = ?');
    params.push(query.provider);
  }
  if (query.connection) {
    clauses.push('connection_id = ?');
    params.push(query.connection);
  }
  if (query.model) {
    clauses.push('model = ?');
    params.push(query.model);
  }
  if (query.apiKeyId) {
    clauses.push('api_key_id = ?');
    params.push(query.apiKeyId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const all = db
    .prepare(`SELECT * FROM usage ${where} ORDER BY at DESC LIMIT 20000`)
    .all(...params) as unknown as UsageRow[];
  const filtered =
    query.outcome === 'success' || query.outcome === 'failure' || query.outcome === 'cancelled'
      ? all.filter((row) => outcomeOf(row.status) === query.outcome)
      : all;

  const limit = Math.min(Math.max(query.limit ?? 100, 1), 1000);
  const offset = Math.max(query.offset ?? 0, 0);
  const page = filtered.slice(offset, offset + limit);
  const totals = group(filtered);

  const byProviderMap = new Map<string, UsageRow[]>();
  const byModelMap = new Map<string, UsageRow[]>();
  const byKeyMap = new Map<string, UsageRow[]>();
  const timelineMap = new Map<string, UsageRow[]>();
  for (const row of filtered) {
    const providerId = row.provider_id ?? 'unattributed';
    byProviderMap.set(providerId, [...(byProviderMap.get(providerId) ?? []), row]);
    const model = row.model ?? 'unattributed';
    byModelMap.set(model, [...(byModelMap.get(model) ?? []), row]);
    if (row.api_key_id) byKeyMap.set(row.api_key_id, [...(byKeyMap.get(row.api_key_id) ?? []), row]);
    const date = new Date(row.at);
    const bucket =
      query.period === 'today' || query.period === '24h' || query.period === '1h' || query.period === '6h'
        ? new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours())
        : new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const label = bucket.toISOString();
    timelineMap.set(label, [...(timelineMap.get(label) ?? []), row]);
  }

  const latencies = filtered.map((row) => row.latency_ms).filter((value): value is number => typeof value === 'number');
  const errors = new Map<string, number>();
  let uncodedFailures = 0;
  let incomplete = 0;
  let failoverRequests = 0;
  let maxAttempts = 1;
  for (const row of filtered) {
    const value = record(row);
    if (value.incomplete === true) incomplete += 1;
    const attempts = Number(value.attempts);
    if (attempts > 1) failoverRequests += 1;
    if (attempts > maxAttempts) maxAttempts = attempts;
    if (value.outcome === 'failure') {
      if (typeof value.errorCode === 'string') errors.set(value.errorCode, (errors.get(value.errorCode) ?? 0) + 1);
      else uncodedFailures += 1;
    }
  }

  const retention = db.prepare('SELECT COUNT(*) AS n, MIN(at) AS oldest FROM usage').get() as unknown as {
    n: number;
    oldest: string | null;
  };

  const caveat =
    Number(totals.unpricedRequests) > 0
      ? `${Number(totals.unpricedRequests)} requests have no published price; their cost is not counted.`
      : null;

  const sources = { catalog: 0, modelsDev: 0, listPrice: 0, free: 0 };
  for (const row of filtered) {
    if (row.cost_micro_usd === null) continue;
    if (row.cost_source === 'catalog') sources.catalog += 1;
    else if (row.cost_source === 'models.dev') sources.modelsDev += 1;
    else if (row.cost_source === 'free') sources.free += 1;
    else sources.listPrice += 1;
  }

  return {
    recording: true,
    period: query.period ?? '7d',
    ...(since ? { since } : {}),
    totals: {
      ...totals,
      tokensUnmeasured: Number(totals.tokensMeasured) === 0 && filtered.length > 0,
      tokensEstimated: filtered.some((row) => {
        try {
          return row.meta ? (JSON.parse(row.meta) as Loose).tokensEstimated === true : false;
        } catch {
          return false;
        }
      }),
      cacheMeasured: filtered.filter((row) => row.cached_tokens > 0 || row.cache_write_tokens > 0).length,
      reasoningMeasured: filtered.filter((row) => row.reasoning_tokens > 0).length,
    },
    records: page.map(record),
    breakdown: {
      period: query.period ?? '7d',
      ...(since ? { since } : {}),
      byProvider: [...byProviderMap.entries()].map(([id, rows]) => ({
        id,
        ...group(rows),
      })),
      byModel: [...byModelMap.entries()].map(([model, rows]) => ({
        model,
        lastUsed: rows[0]?.at ?? new Date(0).toISOString(),
        ...group(rows),
      })),
      timeline: [...timelineMap.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([bucketStart, rows]) => ({
          label: new Date(bucketStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
          bucketStart,
          ...group(rows),
        })),
      reliability: {
        latency: {
          measured: latencies.length,
          ...(percentile(latencies, 0.5) === undefined ? {} : { p50: percentile(latencies, 0.5) }),
          ...(percentile(latencies, 0.9) === undefined ? {} : { p90: percentile(latencies, 0.9) }),
          ...(percentile(latencies, 0.99) === undefined ? {} : { p99: percentile(latencies, 0.99) }),
          ...(latencies.length === 0 ? {} : { max: Math.max(...latencies) }),
        },
        failoverRequests,
        maxAttempts,
        incomplete,
        errors: [...errors.entries()]
          .sort(([, left], [, right]) => right - left)
          .map(([code, count]) => ({ code, count })),
        uncodedFailures,
      },
    },
    cost: {
      costUsd: Number(totals.costUsd),
      pricedRequests: Number(totals.pricedRequests),
      unpricedRequests: Number(totals.unpricedRequests),
      unpricedEntirely: Number(totals.pricedRequests) === 0,
      sources,
      caveat,
    },
    retained: {
      backend: 'sqlite',
      maxRecords: 50_000,
      records: Number(retention.n),
      ...(retention.oldest ? { oldestAt: retention.oldest } : {}),
      atCapacity: false,
    },
    byKey: [...byKeyMap.entries()].map(([apiKeyId, rows]) => {
      const totalsForKey = group(rows);
      return {
        apiKeyId,
        requests: totalsForKey.requests,
        inputTokens: totalsForKey.inputTokens,
        outputTokens: totalsForKey.outputTokens,
        tokensMeasured: totalsForKey.tokensMeasured,
        costUsd: totalsForKey.costUsd,
        pricedRequests: totalsForKey.pricedRequests,
        unpricedRequests: totalsForKey.unpricedRequests,
      };
    }),
  };
}
