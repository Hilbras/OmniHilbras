import { ProviderError, isProviderError } from '../core/index.js';
import type { RouteContext } from './route-context.js';
import type { UsageOutcome } from '../core/usage-store.js';
import { priceUsage, pricingCaveat, requestCostUsd } from '../core/usage-pricing.js';
import { buildUsageBreakdown, resolveUsagePeriod, usagePeriods, type UsagePeriod } from '../core/usage-breakdown.js';
import { sendJson } from '../core/http.js';

/**
 * `GET /v1/usage` — what has been spent, measured rather than estimated.
 *
 * ## What a record holds, and what it deliberately does not
 *
 * The store's record has no field capable of holding a message, and this route serializes that type directly
 * rather than projecting it. There is no redaction step here because there is nothing to redact: **no prompt,
 * no response, no headers, no credential.** A usage page that shows what things cost does not need the text,
 * and a request log that keeps prompts is a prompt-injection target this gateway does not need to be.
 *
 * ## Three numbers a reader must not confuse
 *
 * `requests` counts records. `inputTokens`/`outputTokens` sum only over records where the provider actually
 * reported usage, and `tokensUnmeasured` says whether *any* did. An unmetered provider and a free provider
 * both sum to zero, so the flag is what keeps the page from presenting an absence as a measurement.
 *
 * ## The gateway may hold no store at all
 *
 * `GatewayServiceOptions.usageStore` is optional and has no default, so "this gateway records nothing" is a
 * state a caller chose. That is reported honestly — `recording: false` with empty totals — rather than
 * returning a 404 or, worse, zeros that read as "you have spent nothing".
 */
export const usagePath = '/v1/usage';

/**
 * The priced summary, held briefly per gateway.
 *
 * A page poll every 10 s re-prices and re-buckets every matched record even when nothing arrived
 * between polls; at 50k that is a measurable walk for an unchanged answer. The key includes the store's
 * record revision and the model-catalog tag (a price change matters), so new traffic or a connection
 * edit invalidates immediately; the TTL only stops an idle page from repeating work. Paged/filtered
 * views are not cached — the rows differ and the summary is still one pass.
 */
const summaryCache = new WeakMap<object, { key: string; at: number; body: unknown }>();
const summaryCacheTtlMs = 15_000;

/** Outcomes, as an allowlist rather than a cast: an unknown value is a caller bug, not a passthrough. */
const outcomes: readonly UsageOutcome[] = ['success', 'failure', 'cancelled'];

/** Rows returned when the caller does not ask for a count. The totals still cover every retained record. */
const recentRequestsDefault = 10;

export async function handleUsageRoute(context: RouteContext): Promise<boolean> {
  const { request, response, url, service, origin } = context;
  // A positive comparison on purpose: `!==` would be the same route and an *invisible* one. The route guard
  // in `tests/gateway-routes.test.js` resolves `url.pathname === <constant>` but not `!==`, and a route it
  // cannot see is a route nobody can be reminded to document. Every other route module here matches `===`.
  if (url.pathname === usagePath) {
    // fall through to the handling below
  } else {
    return false;
  }
  if (request.method !== 'GET') {
    sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Usage is read-only.' } }, origin);
    return true;
  }

  const store = service.usage;
  if (!store) {
    sendJson(response, 200, {
      recording: false,
      reason: 'This gateway was started without a usage store, so no request has been recorded.',
      totals: { requests: 0, succeeded: 0, failed: 0, cancelled: 0, inputTokens: 0, outputTokens: 0, tokensUnmeasured: true, tokensEstimated: false },
      records: [],
    }, origin);
    return true;
  }

  // Every query value is validated here rather than trusted, because each becomes a filter predicate. An
  // unvalidated `outcome` would silently match nothing, which reads as "you have no failures" rather than
  // as "that was not a value".
  const outcomeParam = url.searchParams.get('outcome');
  if (outcomeParam !== null && !outcomes.includes(outcomeParam as UsageOutcome)) {
    sendJson(response, 400, {
      error: { code: 'INVALID_REQUEST', message: `outcome must be one of ${outcomes.join(', ')}.` },
    }, origin);
    return true;
  }

  const actorParam = url.searchParams.get('actor');
  if (actorParam !== null && !['key', 'dashboard', 'anonymous'].includes(actorParam)) {
    sendJson(response, 400, { error: { code: 'INVALID_REQUEST', message: 'actor must be key, dashboard or anonymous.' } }, origin);
    return true;
  }
  const periodParam = url.searchParams.get('period');
  if (periodParam !== null && !usagePeriods.includes(periodParam as UsagePeriod)) {
    sendJson(response, 400, {
      error: { code: 'INVALID_REQUEST', message: `period must be one of ${usagePeriods.join(', ')}.` },
    }, origin);
    return true;
  }
  // Resolved once, here, and used for BOTH the store query and the breakdown, so the cards and the charts
  // describe the same window. Two approximations of "the last 7 days" is how they drift apart.
  const period = (periodParam as UsagePeriod | null) ?? '7d';
  const window = resolveUsagePeriod(period, new Date());

  const limitParam = url.searchParams.get('limit');
  if (limitParam !== null && (!/^\d+$/.test(limitParam) || Number(limitParam) > 10_000)) {
    sendJson(response, 400, {
      error: { code: 'INVALID_REQUEST', message: 'limit must be an integer from 0 to 10000.' },
    }, origin);
    return true;
  }

  const offsetParam = url.searchParams.get('offset');
  if (offsetParam !== null && !/^\d+$/.test(offsetParam)) {
    sendJson(response, 400, {
      error: { code: 'INVALID_REQUEST', message: 'offset must be a non-negative integer.' },
    }, origin);
    return true;
  }

  /**
   * `view=rows` answers the table page only: no totals, no pricing, no breakdown.
   *
   * The page's rows request used to repeat the whole window aggregation just to read ten rows, which is two full
   * passes per refresh. The aggregation is unchanged for every other caller; this is a read of the same store,
   * not a second source of numbers.
   */
  const viewParam = url.searchParams.get('view');
  if (viewParam !== null && viewParam !== 'rows') {
    sendJson(response, 400, {
      error: { code: 'INVALID_REQUEST', message: 'view must be rows when present.' },
    }, origin);
    return true;
  }

  for (const name of ['since', 'until'] as const) {
    const value = url.searchParams.get(name);
    if (value !== null && value !== '' && Number.isNaN(Date.parse(value))) {
      sendJson(response, 400, {
        error: { code: 'INVALID_REQUEST', message: `${name} must be a date, for example 2026-01-01T00:00:00Z.` },
      }, origin);
      return true;
    }
  }

  try {
    // The window from `period` applies to the store query, so the totals, the charts and the listed rows all
    // describe the same slice. An explicit `since` still wins, because a caller that asked for exact bounds
    // meant them.
    const explicitSince = url.searchParams.get('since');
    const offset = offsetParam !== null ? Number(offsetParam) : 0;
    const pageSize = limitParam !== null ? Number(limitParam) : recentRequestsDefault;
    const query = {
      ...(url.searchParams.get('provider') ? { providerId: url.searchParams.get('provider')! } : {}),
      ...(url.searchParams.get('model') ? { model: url.searchParams.get('model')! } : {}),
      ...(url.searchParams.get('apiKeyId') ? { apiKeyId: url.searchParams.get('apiKeyId')! } : {}),
      ...(url.searchParams.get('workspaceId') ? { workspaceId: url.searchParams.get('workspaceId')! } : {}),
      ...(url.searchParams.get('actor') ? { actor: url.searchParams.get('actor') as 'key' | 'dashboard' | 'anonymous' } : {}),
      ...(url.searchParams.get('connection') ? { connectionId: url.searchParams.get('connection')! } : {}),
      ...(explicitSince ? { since: explicitSince } : window.since ? { since: window.since.toISOString() } : {}),
      ...(url.searchParams.get('until') ? { until: url.searchParams.get('until')! } : {}),
      ...(outcomeParam ? { outcome: outcomeParam as UsageOutcome } : {}),
    };
    if (viewParam === 'rows') {
      // `offset` is applied after the store read. The store's list is already capped at 10,000; asking for
      // `offset + pageSize` keeps a deep page as cheap as a shallow one without adding an offset to the
      // shared store interface.
      const rows = await store.list({ ...query, limit: Math.min(10_000, offset + pageSize) });
      sendJson(response, 200, { recording: true, period, records: rows.slice(offset) }, origin);
      return true;
    }
    const revision = store.revision?.();
    const cacheKey = revision === undefined ? undefined : JSON.stringify({
      // The raw query, not the resolved `query`: `period` is resolved against `new Date()` on every
      // request, so a key built from it changes every millisecond and never hits.
      search: url.search,
      period,
      offset,
      pageSize,
      revision,
      catalog: service.modelCatalogTag(),
    });
    const cached = cacheKey === undefined ? undefined : summaryCache.get(service);
    if (cacheKey !== undefined && cached && cached.key === cacheKey && Date.now() - cached.at <= summaryCacheTtlMs) {
      sendJson(response, 200, cached.body, origin);
      return true;
    }
    const summary = await store.summary(query);
    // Totals and cost cover every retained record that matches; only the listed rows are capped. A cap
    // applied to the store query would shrink the totals with it, so the page would report fewer requests
    // than the gateway recorded.
    const listed = summary.records.slice(offset, offset + pageSize);
    const untilParam = url.searchParams.get('until');
    const breakdownSince = explicitSince ? new Date(explicitSince) : window.since;
    const breakdownUntil = untilParam ? new Date(untilParam) : undefined;
    // Priced at read time from the connection's catalog, never stored and never defaulted. See
    // `usage-pricing.ts`: a model whose provider publishes no price contributes tokens to the totals and
    // nothing to the cost, and the response says how much of the page that covers.
    const prices = await service.modelPrices(summary.records);
    const priced = priceUsage(summary.records.map((record, index) => ({ ...record, pricing: prices[index] })));
    // Built from the **same** priced array the totals come from, so a chart bar cannot disagree with the card
    // above it. The records here are every matched record, not the capped page slice.
    const pricedRecords = summary.records.map((record, index) => ({ ...record, pricing: prices[index] }));
    const breakdown = buildUsageBreakdown(pricedRecords, { period, ...(breakdownSince ? { since: breakdownSince } : {}), ...(breakdownUntil ? { until: breakdownUntil } : {}) });
    // Cost per key from the same prices as the totals, so the key table cannot disagree with the card.
    const byKey = (summary.byKey ?? []).map((group) => {
      let costUsd = 0;
      let priced = 0;
      let unpriced = 0;
      for (const record of pricedRecords) {
        if ((record.apiKeyId ?? 'unattributed') !== group.apiKeyId) continue;
        const cost = requestCostUsd(record);
        if (cost === undefined) unpriced += 1;
        else { costUsd += cost; priced += 1; }
      }
      return { ...group, costUsd: Math.round(costUsd * 1e6) / 1e6, pricedRequests: priced, unpricedRequests: unpriced };
    });
    // What this store actually retains. Without it the page cannot tell "7 days" from "the last 15 hours",
    // and the window selector looks broken because every window above the cap returns the same rows.
    const retained = await store.stats?.();
    const body = {
      recording: true,
      period,
      ...(retained ? { retained } : {}),
      totals: summary.totals,
      byKey,
      records: listed,
      breakdown,
      cost: {
        ...priced,
        // `null` rather than a string nobody should show: a caveat printed every time is a caveat read
        // never, so the route returns nothing when every record was priced.
        caveat: pricingCaveat(priced),
      },
    };
    if (cacheKey !== undefined) summaryCache.set(service, { key: cacheKey, at: Date.now(), body });
    sendJson(response, 200, body, origin);
    return true;
  } catch (error) {
    // A store that cannot be read is a report that is missing, not a request that failed. Only a
    // ProviderError's code belongs in the documented vocabulary; a filesystem error's `EACCES` is
    // not a client-facing code and discloses the vault's layout.
    const code = isProviderError(error) ? error.code : 'INTERNAL_ERROR';
    sendJson(response, 500, {
      error: {
        code,
        message: 'Usage records could not be read.',
      },
    }, origin);
    return true;
  }
}
