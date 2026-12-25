import type { ChatMessage } from '@omnihilbras/contract';
import { fail } from '../../http.ts';
import {
  analyzeTokenSaver,
  headroomHealth,
  resolveTokenSaverConfig,
  retrievalStats,
  retrieveCompressed,
} from '../../token-saver.ts';
import { periodSince } from '../../v4.ts';
import { type CompatDeps, type Loose, readBody } from './types.ts';

/** Token saver telemetry, live analysis, retrieval lookup and Headroom health. */
export function registerTokenSaverRoutes({ app, db }: CompatDeps): void {
  // ── Token saver ───────────────────────────────────────────────────────────
  /**
   * Savings recorded by the request path. The headline figures are SQL sums; the per-saver rows come
   * from the compact `compression` JSON written beside every usage row. No stored row means no
   * telemetry — it is not a measured zero.
   */
  function saverPeriodStart(period: string): string | undefined {
    if (period === 'today') {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return start.toISOString();
    }
    if (period === 'yesterday') {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return new Date(start.getTime() - 86_400_000).toISOString();
    }
    return periodSince(period);
  }

  app.get('/v1/token-saver/stats', (c) => {
    const period = c.req.query('period') ?? '7d';
    const since = saverPeriodStart(period);
    const rows = (since
      ? db
          .prepare(
            'SELECT provider_id, saved_tokens, saved_bytes, cached_tokens, cache_write_tokens, compression FROM usage WHERE at >= ?',
          )
          .all(since)
      : db
          .prepare(
            'SELECT provider_id, saved_tokens, saved_bytes, cached_tokens, cache_write_tokens, compression FROM usage',
          )
          .all()) as unknown as Array<{
      provider_id: string | null;
      saved_tokens: number;
      saved_bytes: number;
      cached_tokens: number;
      cache_write_tokens: number;
      compression: string | null;
    }>;
    const savers = new Map<
      string,
      {
        id: string;
        kind: string;
        requests: number;
        requestsWithSavings: number;
        ran: number;
        skipped: number;
        tokensSaved: number;
        bytesBefore: number;
        bytesAfter: number;
        bytesSaved: number;
        details: Record<string, number>;
      }
    >();
    const providers = new Map<
      string,
      { providerId: string; requests: number; tokensSaved: number; bytesSaved: number }
    >();
    let requestsWithTelemetry = 0;
    let requestsWithSavings = 0;
    let totalTokensSaved = 0;
    let totalBytesSaved = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    for (const row of rows) {
      cacheRead += Number(row.cached_tokens) || 0;
      cacheWrite += Number(row.cache_write_tokens) || 0;
      if (!row.compression) continue;
      requestsWithTelemetry += 1;
      const savedTokens = Number(row.saved_tokens) || 0;
      const savedBytes = Number(row.saved_bytes) || 0;
      if (savedTokens > 0 || savedBytes > 0) requestsWithSavings += 1;
      totalTokensSaved += savedTokens;
      totalBytesSaved += savedBytes;
      const providerId = row.provider_id ?? 'unattributed';
      const provider = providers.get(providerId) ?? { providerId, requests: 0, tokensSaved: 0, bytesSaved: 0 };
      provider.requests += 1;
      provider.tokensSaved += savedTokens;
      provider.bytesSaved += savedBytes;
      providers.set(providerId, provider);
      let telemetry: { savers?: Record<string, Loose> } = {};
      try {
        telemetry = JSON.parse(row.compression) as { savers?: Record<string, Loose> };
      } catch {
        continue;
      }
      for (const [id, raw] of Object.entries(telemetry.savers ?? {})) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as {
          kind?: unknown;
          state?: unknown;
          tokensSaved?: unknown;
          bytesBefore?: unknown;
          bytesAfter?: unknown;
          detail?: unknown;
        };
        const saver = savers.get(id) ?? {
          id,
          kind: typeof entry.kind === 'string' ? entry.kind : 'text',
          requests: 0,
          requestsWithSavings: 0,
          ran: 0,
          skipped: 0,
          tokensSaved: 0,
          bytesBefore: 0,
          bytesAfter: 0,
          bytesSaved: 0,
          details: {},
        };
        saver.requests += 1;
        if (entry.state === 'skipped') {
          saver.skipped += 1;
          if (typeof entry.detail === 'string' && entry.detail) {
            saver.details[entry.detail] = (saver.details[entry.detail] ?? 0) + 1;
          }
        } else {
          saver.ran += 1;
        }
        const tokens = Number(entry.tokensSaved) || 0;
        if (tokens > 0) saver.requestsWithSavings += 1;
        saver.tokensSaved += tokens;
        saver.bytesBefore += Math.max(0, Number(entry.bytesBefore) || 0);
        saver.bytesAfter += Math.max(0, Number(entry.bytesAfter) || 0);
        saver.bytesSaved += Math.max(0, (Number(entry.bytesBefore) || 0) - (Number(entry.bytesAfter) || 0));
        savers.set(id, saver);
      }
    }
    return c.json({
      period,
      ...(since ? { since } : {}),
      requests: rows.length,
      requestsWithTelemetry,
      requestsWithSavings,
      totalTokensSaved,
      totalBytesSaved,
      cache: { read: cacheRead, write: cacheWrite },
      savers: [...savers.values()].sort((a, b) => b.tokensSaved - a.tokensSaved),
      byProvider: [...providers.values()].sort((a, b) => b.tokensSaved - a.tokensSaved),
    });
  });

  app.post('/v1/token-saver/analyze', async (c) => {
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const messages = Array.isArray(parsed.value.messages)
      ? parsed.value.messages.filter((message): message is Loose => message !== null && typeof message === 'object')
      : typeof parsed.value.text === 'string' && parsed.value.text.trim()
        ? [{ role: 'user', content: parsed.value.text }]
        : undefined;
    if (!messages || messages.length === 0) {
      return fail(c, 'INVALID_REQUEST', 'Send `messages` or a non-empty `text`.');
    }
    if (messages.length > 500) return fail(c, 'INVALID_REQUEST', 'The analysis accepts at most 500 messages.');
    return c.json(analyzeTokenSaver(messages as ChatMessage[], resolveTokenSaverConfig(db)));
  });

  app.get('/v1/token-saver/retrieval/stats', (c) => c.json(retrievalStats()));

  app.get('/v1/token-saver/headroom/health', async (c) => c.json(await headroomHealth(resolveTokenSaverConfig(db))));

  app.get('/v1/token-saver/:id', (c) => {
    const id = c.req.param('id');
    if (!/^[a-f0-9]{12}$/.test(id)) return fail(c, 'INVALID_REQUEST', 'The retrieval id is not valid.');
    const content = retrieveCompressed(id);
    if (content === undefined) {
      return fail(c, 'NOT_FOUND', 'That token-saver entry has expired or was never stored.');
    }
    return c.json({ id, content });
  });
}
