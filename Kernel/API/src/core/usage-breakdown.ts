import { requestCostUsd, type PriceableUsage } from './usage-pricing.js';
import type { UsageOutcome } from './usage-store.js';

/**
 * The aggregates behind the usage page's charts, computed from the records the store already holds.
 *
 * ## Why this is a separate, pure module
 *
 * The page needs four shapes the totals object cannot give: a group per provider, a group per model, a
 * time series, and a reliability reading (latency percentiles, failovers, unfinished streams, error codes).
 * All four are arithmetic over the same records the totals are summed from, and all four must obey the same
 * honesty rules — otherwise a chart and the card above it can disagree about the same window, which is the
 * most confusing thing a usage page can do.
 *
 * Pure and separate so the rules are testable without a gateway: no store, no clock except one passed in, no
 * I/O. `resolveUsagePeriod` is exported because the route needs the same window it filters the store with,
 * and two approximations of "the last 7 days" is exactly how a card and a chart drift apart.
 *
 * ## The rule carried over from the totals
 *
 * A record whose provider reported no tokens contributes **nothing** to a token sum and increments
 * `tokensMeasured` by zero — so a group with `tokensMeasured: 0` is an absence, and the page renders `—`
 * rather than `0`. The same for cost: a record with no published price is counted in `unpricedRequests` and
 * adds no dollars, so a group with `pricedRequests: 0` must be labelled "Not priced", never `$0`.
 */

export const usagePeriods = ['today', '24h', '7d', '30d', '60d', 'all'] as const;

export type UsagePeriod = (typeof usagePeriods)[number];

export type UsageBreakdownRecord = PriceableUsage & {
  at: string;
  model: string;
  /** Absent when no provider was reached, which is a real state and gets its own group. */
  providerId?: string;
  outcome: UsageOutcome;
  /**
   * Wall-clock duration, as the gateway measured it. Optional so a synthetic or migrated record without a
   * reading contributes no percentile rather than a `0 ms` that reads as "instant".
   */
  latencyMs?: number;
  /** Connections tried. More than one is a failover; the largest value is a retry storm. */
  attempts?: number;
  /** The provider's error code on a failure. */
  errorCode?: string;
  /** A success whose stream ended without a terminal finish. */
  incomplete?: boolean;
};

/** One row of `byProvider` / `byModel`, or one bucket of the timeline. */
export type UsageGroup = {
  requests: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  /** Records in this group that reported tokens. Zero means the sums are an absence, not a measured zero. */
  tokensMeasured: number;
  costUsd: number;
  /** Records that could be priced. Zero with a non-zero `requests` means "no published price". */
  pricedRequests: number;
  unpricedRequests: number;
};

export type UsageProviderGroup = UsageGroup & { id: string };
export type UsageModelGroup = UsageGroup & { model: string; lastUsed: string };
export type UsageTimelinePoint = UsageGroup & { label: string; bucketStart: string };

/**
 * Nearest-rank latency percentiles over the readings that were actually taken.
 *
 * `measured: 0` is an absence, and the percentiles are then **omitted** rather than set to zero — the same
 * rule as `tokensMeasured` and `pricedRequests`. A window whose records carried no latency must not read as
 * "every request finished in 0 ms", which is what a chart of zeros would claim.
 */
export type UsageLatencyReading = {
  measured: number;
  p50?: number;
  p90?: number;
  p99?: number;
  max?: number;
};

export type UsageErrorCount = { code: string; count: number };

/**
 * Reliability over **every** record the window matched, not the listed page.
 *
 * The Requests table pages ten rows, so percentiles computed from what it holds would describe ten samples
 * while looking like the window's. This aggregate is built from the same priced record array as the totals
 * and the charts, so it cannot disagree with them.
 *
 * `failoverRequests` counts requests that needed more than one connection: a route failed and another
 * answered. `incomplete` counts successes whose stream ended without a terminal finish — the state
 * `usage-store.ts` records so a halted agent turn is not mistaken for a completed one.
 */
export type UsageReliability = {
  latency: UsageLatencyReading;
  failoverRequests: number;
  /** The largest attempt count seen, so one failover is distinguishable from a retry storm. */
  maxAttempts: number;
  incomplete: number;
  /** Error codes on failed requests, most frequent first. */
  errors: UsageErrorCount[];
  /** Failed requests that carried no code at all. */
  uncodedFailures: number;
};

export type UsageBreakdown = {
  period: UsagePeriod;
  /** The window actually applied, or absent for `all`. The page states its charts cover this. */
  since?: string;
  byProvider: UsageProviderGroup[];
  byModel: UsageModelGroup[];
  timeline: UsageTimelinePoint[];
  reliability: UsageReliability;
};

/**
 * A period resolved to a start instant and a bucket size.
 *
 * `today` is local midnight because the gateway runs on the operator's own machine and "today" means their
 * day. `all` has no start — it is bounded by what the store retains.
 */
export function resolveUsagePeriod(period: UsagePeriod, now: Date): { since?: Date; bucket: 'hour' | 'day' } {
  switch (period) {
    case 'today': {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      return { since: midnight, bucket: 'hour' };
    }
    case '24h':
      return { since: new Date(now.getTime() - 24 * 3_600_000), bucket: 'hour' };
    case '7d':
      return { since: new Date(now.getTime() - 7 * 86_400_000), bucket: 'day' };
    case '30d':
      return { since: new Date(now.getTime() - 30 * 86_400_000), bucket: 'day' };
    case '60d':
      return { since: new Date(now.getTime() - 60 * 86_400_000), bucket: 'day' };
    case 'all':
      return { bucket: 'day' };
  }
}

/**
 * The start of the bucket a timestamp falls in.
 *
 * Deliberately separate from the label. `toLocaleDateString` measured **171 µs per call** on this machine;
 * formatting a label for every record made `buildUsageBreakdown` take 2.9 s over 10k records and blocked the
 * gateway's event loop. The start is cheap, the label is computed once per distinct bucket.
 */
function bucketStartOf(at: Date, bucket: 'hour' | 'day'): Date {
  const start = new Date(at);
  if (bucket === 'hour') start.setMinutes(0, 0, 0);
  else start.setHours(0, 0, 0, 0);
  return start;
}

/** The chart axis label for one bucket start. Expensive; call once per bucket, never per record. */
function bucketLabel(start: Date, bucket: 'hour' | 'day'): string {
  if (bucket === 'hour') return `${String(start.getHours()).padStart(2, '0')}:00`;
  return start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Steps a bucket start forward by one bucket. */
function nextBucket(start: Date, bucket: 'hour' | 'day'): Date {
  return new Date(start.getTime() + (bucket === 'hour' ? 3_600_000 : 86_400_000));
}

/**
 * The most buckets a timeline will draw, so an `all` window with sparse history cannot produce an axis of
 * thousands of empty points. Past this the oldest buckets are dropped; the window is a tail either way.
 */
const maxTimelineBuckets = 366;

function emptyGroup(): UsageGroup {
  return {
    requests: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    tokensMeasured: 0,
    costUsd: 0,
    pricedRequests: 0,
    unpricedRequests: 0,
  };
}

/** Folds one record into a group. The token and cost rules live here and nowhere else. */
function addToGroup(group: UsageGroup, record: UsageBreakdownRecord): void {
  group.requests += 1;
  if (record.outcome === 'success') group.succeeded += 1;
  else if (record.outcome === 'failure') group.failed += 1;
  else group.cancelled += 1;

  if (record.inputTokens !== undefined || record.outputTokens !== undefined) {
    group.tokensMeasured += 1;
    group.inputTokens += record.inputTokens ?? 0;
    group.outputTokens += record.outputTokens ?? 0;
    group.cacheReadTokens += record.cacheReadTokens ?? 0;
    group.cacheWriteTokens += record.cacheWriteTokens ?? 0;
    group.reasoningTokens += record.reasoningTokens ?? 0;
  }

  const cost = requestCostUsd(record);
  if (cost === undefined) group.unpricedRequests += 1;
  else {
    group.costUsd = Math.round((group.costUsd + cost) * 1e6) / 1e6;
    group.pricedRequests += 1;
  }
}

/**
 * Nearest-rank percentile: the smallest value at or above `fraction` of the sorted readings.
 *
 * Nearest rank rather than linear interpolation because these are wall-clock measurements of individual
 * requests, and an interpolated P90 would name a latency no request had.
 */
function percentile(sorted: readonly number[], fraction: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/**
 * Folds every record into the reliability reading. Pure, and called once per breakdown so the percentiles
 * describe the same window as the totals.
 */
export function summarizeReliability(records: readonly UsageBreakdownRecord[]): UsageReliability {
  const latencies: number[] = [];
  const errorCounts = new Map<string, number>();
  let failoverRequests = 0;
  let maxAttempts = 0;
  let incomplete = 0;
  let uncodedFailures = 0;

  for (const record of records) {
    // A finite, non-negative latency is a reading. Anything else is an absence, and contributes no sample.
    if (typeof record.latencyMs === 'number' && Number.isFinite(record.latencyMs) && record.latencyMs >= 0) {
      latencies.push(record.latencyMs);
    }
    const attempts = typeof record.attempts === 'number' && Number.isFinite(record.attempts) ? record.attempts : 0;
    if (attempts > maxAttempts) maxAttempts = attempts;
    if (attempts > 1) failoverRequests += 1;
    if (record.incomplete === true) incomplete += 1;
    // Only failures carry a provider error code, and a cancellation is not a provider fault — so it is
    // counted in `cancelled` and never in this table.
    if (record.outcome === 'failure') {
      if (record.errorCode) errorCounts.set(record.errorCode, (errorCounts.get(record.errorCode) ?? 0) + 1);
      else uncodedFailures += 1;
    }
  }

  latencies.sort((a, b) => a - b);
  return {
    latency: latencies.length === 0
      ? { measured: 0 }
      : {
          measured: latencies.length,
          p50: percentile(latencies, 0.5)!,
          p90: percentile(latencies, 0.9)!,
          p99: percentile(latencies, 0.99)!,
          max: latencies[latencies.length - 1],
        },
    failoverRequests,
    maxAttempts,
    incomplete,
    errors: [...errorCounts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    uncodedFailures,
  };
}

/**
 * Builds the aggregates over the records given. The caller has already applied the window filter (via
 * the store query using the same `resolveUsagePeriod`), so no record here is re-filtered — but the timeline
 * is padded with empty buckets across the window so a gap reads as a gap rather than as missing time.
 */
export function buildUsageBreakdown(
  records: readonly UsageBreakdownRecord[],
  options: { period: UsagePeriod; now?: Date; since?: Date; until?: Date },
): UsageBreakdown {
  const now = options.now ?? new Date();
  const resolved = resolveUsagePeriod(options.period, now);
  const bucket = resolved.bucket;
  // An explicit bound wins over the period, on the timeline as well as on the totals. The route used
  // to pass only `period`, so a record outside it counted in byProvider/byModel and its bucket never
  // appeared in the timeline: one record, totals 1, chart sum 0.
  const since = options.since ?? resolved.since;

  const providerGroups = new Map<string, UsageProviderGroup>();
  const modelGroups = new Map<string, UsageModelGroup>();
  for (const record of records) {
    const id = record.providerId ?? 'unattributed';
    let provider = providerGroups.get(id);
    if (!provider) {
      provider = { id, ...emptyGroup() };
      providerGroups.set(id, provider);
    }
    addToGroup(provider, record);

    let model = modelGroups.get(record.model);
    if (!model) {
      model = { model: record.model, lastUsed: record.at, ...emptyGroup() };
      modelGroups.set(record.model, model);
    }
    addToGroup(model, record);
    if (record.at > model.lastUsed) model.lastUsed = record.at;
  }

  // The timeline spans the window. Its start is the window's, or the oldest record for `all`; its end is the
  // newest record's bucket or now, whichever is later, so the current bucket is always present.
  const bucketMap = new Map<string, UsageTimelinePoint>();
  const ensure = (start: Date): UsageTimelinePoint => {
    // The key is cheap; the label is formatted only when a bucket is first seen. This loop runs once per
    // record, and an Intl format per record was the measured 2.9 s at 10k.
    const bucketStart = bucketStartOf(start, bucket);
    const key = bucketStart.toISOString();
    let point = bucketMap.get(key);
    if (!point) {
      point = { label: bucketLabel(bucketStart, bucket), bucketStart: key, ...emptyGroup() };
      bucketMap.set(key, point);
    }
    return point;
  };
  for (const record of records) {
    const at = Date.parse(record.at);
    if (Number.isNaN(at)) continue;
    addToGroup(ensure(new Date(at)), record);
  }

  const newest = records.reduce((latest, record) => {
    const at = Date.parse(record.at);
    return Number.isNaN(at) ? latest : Math.max(latest, at);
  }, Number.NEGATIVE_INFINITY);
  const end = options.until ?? new Date(Math.max(now.getTime(), Number.isFinite(newest) ? newest : now.getTime()));
  const oldest = records.reduce((earliest, record) => {
    const at = Date.parse(record.at);
    return Number.isNaN(at) ? earliest : Math.min(earliest, at);
  }, Number.POSITIVE_INFINITY);
  const start = since ?? (Number.isFinite(oldest) ? new Date(oldest) : now);

  // Every bucket in the span exists, so a quiet hour draws as zero rather than collapsing the axis.
  const timeline: UsageTimelinePoint[] = [];
  // An explicit `until` is an exclusive bound: a bucket that starts exactly at it is outside the
  // requested window. The default end is `now`, which is usually inside the current bucket, so that
  // bucket must stay.
  const endExclusive = options.until !== undefined;
  for (let cursor = bucketStartOf(start, bucket); endExclusive ? cursor.getTime() < end.getTime() : cursor.getTime() <= end.getTime(); cursor = nextBucket(cursor, bucket)) {
    timeline.push(ensure(cursor));
    if (timeline.length > maxTimelineBuckets) break;
  }
  // A window with no records still gets its current bucket, so the axis is not empty on a fresh gateway.
  if (timeline.length === 0) timeline.push(ensure(end));

  return {
    period: options.period,
    ...(since ? { since: since.toISOString() } : {}),
    byProvider: [...providerGroups.values()].sort((a, b) => b.requests - a.requests || a.id.localeCompare(b.id)),
    byModel: [...modelGroups.values()].sort((a, b) => b.requests - a.requests || a.model.localeCompare(b.model)),
    // Oldest first: a chart reads left to right in time.
    timeline: timeline.slice(-maxTimelineBuckets).sort((a, b) => a.bucketStart.localeCompare(b.bucketStart)),
    // Computed from every matched record, so the percentile is the window's and not the page's.
    reliability: summarizeReliability(records),
  };
}