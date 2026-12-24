import type { UsageQuery, UsageRecord } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';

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
  saved_tokens: number;
  saved_bytes: number;
  compression: string | null;
  meta: string | null;
}

function toRecord(row: UsageRow): UsageRecord {
  return {
    requestId: row.request_id,
    at: row.at,
    ...(row.provider_id === null ? {} : { providerId: row.provider_id }),
    ...(row.model === null ? {} : { model: row.model }),
    ...(row.connection_id === null ? {} : { connectionId: row.connection_id }),
    ...(row.api_key_id === null ? {} : { apiKeyId: row.api_key_id }),
    endpoint: row.endpoint,
    status: row.status,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.prompt_tokens + row.completion_tokens,
    ...(row.reasoning_tokens === 0 ? {} : { reasoningTokens: row.reasoning_tokens }),
    ...(row.cached_tokens === 0 ? {} : { cachedTokens: row.cached_tokens }),
    ...(row.cache_write_tokens === 0 ? {} : { cacheWriteTokens: row.cache_write_tokens }),
    ...(row.cost_micro_usd === null ? {} : { costMicroUsd: row.cost_micro_usd }),
    ...(row.upstream_model === null ? {} : { upstreamModel: row.upstream_model }),
    ...(row.cost_source === null ? {} : { costSource: row.cost_source as UsageRecord['costSource'] }),
    ...(row.latency_ms === null ? {} : { latencyMs: row.latency_ms }),
    ...(row.saved_tokens === 0 ? {} : { savedTokens: row.saved_tokens }),
    ...(row.saved_bytes === 0 ? {} : { savedBytes: row.saved_bytes }),
    ...(row.compression === null ? {} : { compression: JSON.parse(row.compression) as Record<string, unknown> }),
    ...(row.meta === null ? {} : { meta: JSON.parse(row.meta) as Record<string, unknown> }),
  };
}

/**
 * One row per request; replaying the same request id keeps the first row.
 *
 * A priced row also settles its cost into `spend_entries` in the same statement round, so
 * `evaluateBudget` (which sums that ledger) and `/v1/spend` (which sums `usage`) cannot disagree
 * (2026-12-24 audit finding 005). The `(kind, ref)` pair makes the settlement idempotent: replaying
 * a request id never double-charges.
 */
export function recordUsage(db: Database, record: UsageRecord): void {
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO usage
        (request_id, at, provider_id, model, connection_id, api_key_id, endpoint, status,
         prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, cache_write_tokens, cost_micro_usd,
         upstream_model, cost_source, latency_ms, saved_tokens, saved_bytes, compression, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.requestId,
      record.at,
      record.providerId ?? null,
      record.model ?? null,
      record.connectionId ?? null,
      record.apiKeyId ?? null,
      record.endpoint,
      record.status,
      record.promptTokens,
      record.completionTokens,
      record.reasoningTokens ?? 0,
      record.cachedTokens ?? 0,
      record.cacheWriteTokens ?? 0,
      record.costMicroUsd ?? null,
      record.upstreamModel ?? null,
      record.costSource ?? null,
      record.latencyMs ?? null,
      record.savedTokens ?? 0,
      record.savedBytes ?? 0,
      record.compression ? JSON.stringify(record.compression) : null,
      record.meta ? JSON.stringify(record.meta) : null,
    );
  if (Number(inserted.changes) > 0 && typeof record.costMicroUsd === 'number' && record.costMicroUsd > 0) {
    db.prepare(
      `INSERT INTO spend_entries (at, day, api_key_id, amount_micro_usd, kind, ref)
       SELECT ?, ?, ?, ?, 'usage', ?
        WHERE NOT EXISTS (
          SELECT 1 FROM spend_entries WHERE kind = 'usage' AND ref = ?
        )`,
    ).run(
      record.at,
      record.at.slice(0, 10),
      record.apiKeyId ?? null,
      record.costMicroUsd,
      record.requestId,
      record.requestId,
    );
  }
}

export function listUsage(db: Database, query: UsageQuery): UsageRecord[] {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (query.from) {
    clauses.push('at >= ?');
    params.push(query.from);
  }
  if (query.to) {
    clauses.push('at <= ?');
    params.push(query.to);
  }
  if (query.providerId) {
    clauses.push('provider_id = ?');
    params.push(query.providerId);
  }
  if (query.apiKeyId) {
    clauses.push('api_key_id = ?');
    params.push(query.apiKeyId);
  }
  if (query.model) {
    clauses.push('model = ?');
    params.push(query.model);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM usage ${where} ORDER BY at DESC LIMIT ?`)
    .all(...params, query.limit) as unknown as UsageRow[];
  return rows.map(toRecord);
}

export function usageTotal(
  db: Database,
  query: Pick<UsageQuery, 'from' | 'to' | 'apiKeyId' | 'providerId' | 'model'>,
): {
  requests: number;
  tokens: number;
  costMicroUsd: number;
} {
  const clauses: string[] = [];
  const params: string[] = [];
  if (query.from) {
    clauses.push('at >= ?');
    params.push(query.from);
  }
  if (query.to) {
    clauses.push('at <= ?');
    params.push(query.to);
  }
  if (query.apiKeyId) {
    clauses.push('api_key_id = ?');
    params.push(query.apiKeyId);
  }
  if (query.providerId) {
    clauses.push('provider_id = ?');
    params.push(query.providerId);
  }
  if (query.model) {
    clauses.push('model = ?');
    params.push(query.model);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens,
              COALESCE(SUM(cost_micro_usd), 0) AS cost
       FROM usage ${where}`,
    )
    .get(...params) as unknown as { requests: number; tokens: number; cost: number };
  return { requests: row.requests, tokens: row.tokens, costMicroUsd: row.cost };
}
