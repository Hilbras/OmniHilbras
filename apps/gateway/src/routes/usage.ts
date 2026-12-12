import type { OpenAPIHono } from '@hono/zod-openapi';
import { usageQuerySchema } from '@omnihilbras/contract';
import { listUsage, usageTotal } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import type { AppEnv } from '../context.ts';
import { readQuery } from '../http.ts';
import { periodSince, type V4UsageQuery, v4Usage } from '../v4.ts';

/**
 * One store, two envelopes.
 *
 * The v5 list is `{ object, data, totals }`; the v4 page reads `{ recording, totals, records,
 * breakdown, cost, retained }`. Both describe the same rows, so this route answers both instead of
 * keeping a second aggregator. `view=rows` is the v4 table-only read and skips the aggregates.
 */
export function registerUsageRoutes(app: OpenAPIHono<AppEnv>, db: Database): void {
  app.get('/v1/usage', (c) => {
    const raw = c.req.query();
    const query: V4UsageQuery = {
      ...(raw.period ? { period: raw.period } : {}),
      ...(raw.provider ? { provider: raw.provider } : {}),
      ...(raw.connection ? { connection: raw.connection } : {}),
      ...(raw.model ? { model: raw.model } : {}),
      ...(raw.apiKeyId ? { apiKeyId: raw.apiKeyId } : {}),
      ...(raw.outcome ? { outcome: raw.outcome } : {}),
      ...(raw.limit ? { limit: Number(raw.limit) } : {}),
      ...(raw.offset ? { offset: Number(raw.offset) } : {}),
      ...(raw.view ? { view: raw.view } : {}),
    };
    const v4 = v4Usage(db, query);

    if (raw.view === 'rows') {
      return c.json({
        recording: true,
        ...(raw.period ? { period: raw.period } : {}),
        records: v4.records,
        object: 'list' as const,
        data: [],
        nextCursor: null,
      });
    }

    const parsed = readQuery(c, usageQuerySchema);
    if (!parsed.ok) return parsed.response;
    // The v5 envelope has no `period` field. Without translating it to `from`, the v4 aggregates
    // followed the selector while these totals silently covered every record.
    const since = parsed.value.from ? undefined : periodSince(raw.period);
    const scoped = { ...parsed.value, ...(since ? { from: since } : {}) };
    const data = listUsage(db, scoped);
    const v5Totals = usageTotal(db, scoped);

    return c.json({
      ...v4,
      object: 'list' as const,
      data,
      nextCursor: null,
      totals: {
        ...(v4.totals as Record<string, unknown>),
        requests: v5Totals.requests,
        tokens: v5Totals.tokens,
        costMicroUsd: v5Totals.costMicroUsd,
      },
    });
  });
}
