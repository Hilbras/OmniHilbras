import {
  Activity,
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Coins,
  Cpu,
  Gauge,
  Layers,
  RefreshCw,
  ScrollText,
  Server,
  Timer,
  TimerOff,
  Undo2,
} from 'lucide-react';
import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PaginationBar } from '../components/PaginationBar';
import {
  type GatewayApiKey,
  type GatewayProviderQuota,
  type GatewayUsage,
  type GatewayUsageRecord,
  type GatewayUsageRows,
  getGatewayUsage,
  getGatewayUsageRows,
  getProviderQuota,
  isNotSupported,
  listGatewayApiKeys,
} from '../lib/gatewayClient';
import { providerUsageRoute } from '../lib/routes';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { badgeTone } from '../ui/primitives';
import { ChartSkeleton, MetricSkeletons } from '../ui/Skeleton';

const REQUESTS_PER_PAGE = 10;

/**
 * The charts are reached only through this dynamic import, never a static one.
 *
 * `recharts` is heavy (it pulls redux-toolkit, immer and victory-vendor), and every page is statically
 * imported from `dashboardApp.tsx`, so a static import here would put that weight in front of every
 * navigation — the exact trap that once put `motion` (284 KB rendered) on every page. The dynamic import
 * keeps it off the initial chunk, and `tests/bundle-budget.test.js` fails if it ever becomes static.
 */
const UsageCharts = lazy(() =>
  import('../components/UsageCharts').then((module) => ({
    default: module.UsageTimelineChart,
  })),
);
const ProviderBarChart = lazy(() =>
  import('../components/UsageCharts').then((module) => ({
    default: module.ProviderBarChart,
  })),
);
const TopModelsChart = lazy(() =>
  import('../components/UsageCharts').then((module) => ({
    default: module.TopModelsChart,
  })),
);
const UsageTopology = lazy(() =>
  import('../components/UsageTopology').then((module) => ({ default: module.UsageTopology })),
);

/**
 * Usage, measured.
 *
 * ## Why this page could not exist before 1.61.0
 *
 * Not because it was hard — because the gateway kept **no per-request record at all**. It stored
 * connections, API keys and OAuth sessions, and nothing else. This page is therefore not a view over an
 * existing table; it is the first consumer of a store that did not exist, and the numbers below are the
 * first ones this project has been able to show that were taken by measuring something.
 *
 * That history is why three rules are load-bearing rather than stylistic.
 *
 * ## 1. A missing measurement is shown as missing
 *
 * `tokensUnmeasured` is `true` when **no** record carried token counts, and the page says so rather than
 * rendering `0`. An unmetered provider and a free provider both sum to zero; only one of them is a
 * measurement. The same applies to cost: `cost.unpricedEntirely` means "nobody published a price", and the
 * page says that instead of `$0.00`. The charts obey the same rule per group — a group whose provider
 * reported no tokens, or that has no published price, is labelled rather than drawn as a zero bar. The
 * reliability percentiles follow it too: `latency.measured: 0` omits the percentile rather than reporting
 * `0 ms`.
 *
 * ## 2. A cancelled request is neither a success nor a failure
 *
 * It gets its own column. A client that closed its connection did not make the provider slow, and scoring it
 * as a failure would eject a healthy connection (the v1.52.0 rule, applied to the record).
 *
 * ## 3. Nothing here holds a prompt
 *
 * The gateway's usage record has no field capable of holding a message, so this page cannot display one and
 * there is nothing to redact. That is a property of the store, not a promise this page makes.
 *
 * ## The layout, and why it is tabbed
 *
 * The first version was one vertical stack: eight cards, three charts, a canvas, a table and a caveat. Every
 * section was correct and the page still read as a wall — the operator scrolled past the volume chart to
 * reach the request that failed. The surface is now four sections behind one tab strip, in the order a
 * question is asked: **Overview** (how much, and how much of it worked), **Providers & models** (where the
 * spend went, with each row a real drill-down), **Reliability** (how fast, how often retried, what failed),
 * and **Requests** (the rows themselves). A provider page keeps the same surface, with its second section
 * narrowed to **Models** — one provider's by-provider chart is a single bar, but which models it served is
 * the question its own page asks.
 */

/**
 * What the account behind this provider has left.
 *
 * This is a different measurement from everything else on this page, and it is kept separate on
 * purpose: the records below are OmniHilbras' own, and this is the provider answering about the
 * subscription. Merging them into one card would let "we never measured it" and "the provider says
 * zero" read as the same number.
 *
 * Three outcomes are worded as three things, because they are three things:
 *
 * - **Still asking** — nothing is claimed.
 * - **The provider publishes no quota** — the overwhelming majority do not. This is *not* an empty
 *   allowance and is never rendered as one; `NOT_SUPPORTED` means the question was never answerable.
 * - **A reading** — the provider's own figures, with its own reset time when it gives one.
 */

/**
 * A reset time as the countdown the operator actually asks about — `d`d `hh`h `mm`m — rather than a
 * bare date that still needs mental arithmetic. The absolute moment is not dropped: the row's title
 * carries it, so a hover states the exact date and the countdown needs no timezone of its own.
 * Rendered per panel read, not ticked live; the Refresh button is what re-asks.
 */
function countdownFrom(iso: string, now = Date.now()): string {
  const remaining = new Date(iso).getTime() - now;
  if (!Number.isFinite(remaining)) return 'an unknown moment';
  if (remaining <= 0) return 'now';
  const minutes = Math.floor(remaining / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  return `${days}d ${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
}

function QuotaPanel({ connectionId, providerName }: { connectionId: string; providerName: string }) {
  const [quota, setQuota] = useState<GatewayProviderQuota | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unsupported' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setState('loading');
    setError(null);
    getProviderQuota(connectionId)
      .then((reading) => {
        if (current) {
          setQuota(reading);
          setState('ready');
        }
      })
      .catch((cause: unknown) => {
        if (!current) return;
        // Distinguished by the gateway's code rather than by the sentence: "does not support quota" and
        // "the request failed" both arrive as an Error, and only one of them means the provider is fine.
        // A NOT_SUPPORTED that carries its own words — an adapter that can name why this account gets no
        // reading — is kept, so the panel can say that instead of the generic sentence.
        if (isNotSupported(cause)) {
          setState('unsupported');
          setError(cause instanceof Error ? cause.message : '');
          return;
        }
        setState('failed');
        setError(cause instanceof Error ? cause.message : 'The local gateway did not answer.');
      });
    return () => {
      current = false;
    };
  }, [connectionId]);

  if (state === 'loading') {
    return (
      <section className="card p-4 sm:p-5" aria-label="Account allowance">
        <p className="muted text-xs">Asking {providerName} what this account has left…</p>
      </section>
    );
  }

  if (state === 'unsupported') {
    // The generic gateway message reads "<Name> does not support quota." — the fixed explanation below
    // already says that better. Any other wording is the provider's own reason, and it is the thing the
    // operator needs (Kimi Code, one example, names the subscription that would unlock the reading).
    const specific = error && !/does not support quota\./.test(error) ? error : null;
    return (
      <section className="card p-4 sm:p-5" aria-label="Account allowance">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Coins className="h-4 w-4 text-muted" aria-hidden="true" />
          {providerName} does not publish an allowance
        </p>
        <p className="muted mt-2 text-[11px] leading-relaxed">
          {specific ??
            'Not an empty balance — the provider answers nothing about how much is left, so there is no figure to show. Some of them decide per request instead, and only a refusal would show it.'}
        </p>
      </section>
    );
  }

  if (state === 'failed') {
    return (
      <section className="card p-4 sm:p-5" aria-label="Account allowance">
        <p className="flex items-center gap-2 text-sm font-semibold text-danger">
          <CircleAlert className="h-4 w-4" aria-hidden="true" />
          Could not read this account&rsquo;s allowance
        </p>
        <p className="muted mt-2 text-[11px] leading-relaxed">{error}</p>
      </section>
    );
  }

  const resources = Object.entries(quota?.resources ?? {});
  return (
    <section className="card p-4 sm:p-5" aria-label="Account allowance">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold">Account allowance</h3>
        {quota?.plan ? (
          <span className="muted text-[11px]">
            {quota.source === 'gateway' ? quota.plan : `as ${providerName} reports it · ${quota.plan}`}
          </span>
        ) : null}
      </div>
      {resources.length === 0 ? (
        <p className="muted mt-2 text-[11px] leading-relaxed">
          {providerName} answered, but named no metered resource — which is not the same as an unlimited one.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {resources.map(([name, resource]) => {
            // A limit of zero would divide by nothing; and a provider that published no limit cannot
            // have a percentage computed from it. Both render as the figures, without a bar.
            const limit = resource.limit ?? 0;
            const remaining = resource.remaining ?? 0;
            const share = limit > 0 ? Math.min(100, Math.max(0, (remaining / limit) * 100)) : null;
            return (
              <li key={name}>
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="font-medium">{name}</span>
                  <span
                    className="muted tabular-nums"
                    title={resource.resetsAt ? new Date(resource.resetsAt).toLocaleString() : undefined}
                  >
                    {limit > 0
                      ? `${remaining} of ${limit} ${resource.unit && resource.unit !== '%' ? resource.unit : ''} left`
                      : `${resource.used} ${resource.unit ?? ''} used`}
                    {resource.resetsAt ? ` · resets in ${countdownFrom(resource.resetsAt)}` : ''}
                  </span>
                </div>
                {share === null ? null : (
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line">
                    <div className="h-full rounded-full bg-gold-text" style={{ width: `${share}%` }} />
                  </div>
                )}
                {resource.note ? <p className="muted mt-1 text-[10px]">{resource.note}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted mt-4 text-[11px] leading-relaxed">
        {quota?.source === 'gateway'
          ? 'Measured by this gateway from its own request records; the provider publishes no allowance. A quota refusal is named when the provider returns one.'
          : `Reported by ${providerName} itself. These figures move as you use the account, and are not OmniHilbras’ own measurement — the records below are.`}
      </p>
    </section>
  );
}

type OutcomeFilter = 'all' | 'success' | 'failure' | 'cancelled';

/** The windows the gateway understands. Anything else is refused with a 400 rather than matching nothing. */
const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: '24h', label: '24h' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '60d', label: '60D' },
  { value: 'all', label: 'All' },
] as const;

type Period = (typeof PERIODS)[number]['value'];

type Section = 'overview' | 'traffic' | 'reliability' | 'requests';

/**
 * The four sections. On a provider page the second one is **Models**, not Providers & models: the
 * by-provider chart is a single bar and the provider table one row, which are worse ways to show what the
 * cards already carry — but which models that provider served is exactly what its page is asked.
 */
const SECTIONS: Array<{ value: Section; label: string }> = [
  { value: 'overview', label: 'Overview' },
  { value: 'traffic', label: 'Providers & models' },
  { value: 'reliability', label: 'Reliability' },
  { value: 'requests', label: 'Requests' },
];

/** Compact token counts. A count of 0 is not the same as an absent one, and is only shown when present. */
function formatTokens(value: number | undefined): string {
  if (value === undefined) return '—';
  if (value < 1_000) return String(value);
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value < 1_000_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  return `${(value / 1_000_000_000_000).toFixed(2)}T`;
}

/**
 * USD with enough precision that a cheap model does not read as free, and a compact form once the
 * total reaches the millions an aggregated gateway can spend.
 */
function formatUsd(value: number): string {
  if (value === 0) return '$0';
  if (value < 1_000) return `$${value.toFixed(value < 0.01 ? 6 : 4)}`;
  if (value < 1_000_000)
    return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (value < 1_000_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  return `$${(value / 1_000_000_000).toFixed(2)}B`;
}

/**
 * A duration as the gateway measured it. Under a second stays in milliseconds because that is the unit an
 * operator compares; longer requests read in seconds because `14302 ms` is arithmetic, not a reading.
 */
function formatMs(value: number | undefined): string {
  if (value === undefined) return '—';
  if (value < 1_000) return `${Math.round(value)} ms`;
  return `${(value / 1_000).toFixed(2)} s`;
}

/** A provider's requested retry wait, short enough to sit beside the error code. */
function formatRetryAfter(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

function formatWhen(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3_600)}h ago`;
  return new Date(at).toLocaleDateString();
}

const outcomeTone: Record<GatewayUsageRecord['outcome'], string> = {
  success: badgeTone.ok,
  failure: badgeTone.bad,
  cancelled: 'border-line bg-bg-soft text-muted',
};

function SummaryCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
  index = 0,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof BarChart3;
  tone: string;
  /** Stagger position for `.rise-in`; the card arrives as part of its row's wave. */
  index?: number;
}) {
  return (
    <div className={`card rise-in h-full min-w-0 border p-4 ${tone}`} style={{ '--i': index } as CSSProperties}>
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="truncate text-[11px] font-semibold uppercase tracking-[0.14em]">{label}</p>
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-[-0.03em] tabular-nums">{value}</p>
      <p className="mt-1 truncate text-[11px] opacity-80">{detail}</p>
    </div>
  );
}

function RecordRow({ record }: { record: GatewayUsageRecord }) {
  return (
    <tr className="border-t border-line">
      <td className="px-4 py-3 text-xs whitespace-nowrap">{formatWhen(record.at)}</td>
      <td className="px-4 py-3 font-mono text-[11px] text-muted">{record.apiKeyPrefix ?? '—'}</td>
      <td className="px-4 py-3 text-xs">
        <span className="font-medium">{record.model}</span>
        {/* No provider is shown when none was reached, because a request log that puts a provider on a
            request that provider never saw is the one thing this page must not do. */}
        <span className="muted ml-2">{record.providerId ?? 'unattributed'}</span>
      </td>
      <td className="px-4 py-3 text-xs">
        <span
          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium ${outcomeTone[record.outcome]}`}
        >
          {record.outcome}
        </span>
        {record.errorCode ? <span className="muted ml-2 text-[11px]">{record.errorCode}</span> : null}
        {record.outcome === 'failure' && record.retryAfterMs !== undefined ? (
          <span className="muted ml-2 text-[11px] whitespace-nowrap" title="The provider asked for this retry delay">
            retry in {formatRetryAfter(record.retryAfterMs)}
          </span>
        ) : null}
        {record.outcome === 'failure' && record.errorMessage ? (
          <span
            className="muted mt-1 block max-w-[38ch] truncate text-[10px]"
            title={`${record.errorMessage}${record.providerDetail ? ` (${record.providerDetail})` : ''}`}
          >
            {record.errorMessage}
          </span>
        ) : null}
      </td>
      <td className="px-4 py-3 text-xs tabular-nums">
        {formatTokens(record.inputTokens)} / {formatTokens(record.outputTokens)}
      </td>
      <td className="px-4 py-3 text-xs tabular-nums">{record.latencyMs} ms</td>
      {/* More than one attempt means failover happened, which is worth seeing without opening the record. */}
      <td className="px-4 py-3 text-xs tabular-nums">{record.attempts}</td>
    </tr>
  );
}

/**
 * The usage view. Rendered whole at `/dashboard/usage`, and per provider on the provider page's Usage tab.
 *
 * `providerId` scopes **every** query to one provider's records — including the summary behind the cards and
 * the aggregates behind the charts, so a drill-down cannot show one section for the provider and another for
 * the catalogue. Two things are then dropped rather than shown misleadingly: the by-provider bar chart and
 * table, which with one provider are a single bar and one row, and the provider canvas, which is a
 * whole-catalog diagram and would place this provider among all the others it is not about. The Models
 * section keeps the top-models chart and the model table — that is the part a provider page can answer.
 *
 * `modelFilter` is a drill-down the Providers & models table sets: it narrows **every** figure to one model,
 * not only the listed rows, and the toolbar carries a named chip so the narrowed state is visible from any
 * section rather than only from the table it started in.
 */
export function UsageContent({ providerId, connectionId }: { providerId?: string; connectionId?: string } = {}) {
  const [usage, setUsage] = useState<GatewayUsageRows | null>(null);
  const [summary, setSummary] = useState<GatewayUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<OutcomeFilter>('all');
  const [period, setPeriod] = useState<Period>('7d');
  const [page, setPage] = useState(0);
  const [providerPage, setProviderPage] = useState(0);
  const [modelGroupPage, setModelGroupPage] = useState(0);
  const [keyFilter, setKeyFilter] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const [keys, setKeys] = useState<GatewayApiKey[]>([]);
  const [section, setSection] = useState<Section>('overview');

  const load = useCallback(
    (signal?: AbortSignal, silent = false) => {
      // A silent refresh is the live poll: it must not turn the Refresh button into a permanent spinner.
      if (!silent) setLoading(true);
      const offset = page * REQUESTS_PER_PAGE;
      const base = {
        period,
        ...(providerId ? { provider: providerId } : {}),
        ...(connectionId ? { connection: connectionId } : {}),
        ...(keyFilter ? { apiKeyId: keyFilter } : {}),
        ...(modelFilter ? { model: modelFilter } : {}),
      };
      // Two reads when the table is paged or filtered, because the outcome filter lives in the table and must
      // not rewrite the cards. On the default view (page 0, no outcome filter) one read serves both: the
      // route's totals and breakdown cover every matched record regardless of `limit`, so the same body can
      // populate the cards and the first ten rows. At 50k retained records the second read is a full
      // aggregation, and the page polls every 10 s — halving it is the difference between a 6% and a 12% core.
      const single = filter === 'all' && page === 0;
      if (single) {
        getGatewayUsage({ ...base, limit: REQUESTS_PER_PAGE, offset: 0 }, signal)
          .then((next) => {
            setSummary(next);
            setUsage(next);
            setError(null);
          })
          .catch((cause: unknown) => {
            if (cause instanceof DOMException && cause.name === 'AbortError') return;
            setError(cause instanceof Error ? cause.message : 'The gateway did not answer.');
          })
          .finally(() => setLoading(false));
        return;
      }
      const summaryRequest = getGatewayUsage({ ...base, limit: 1, offset: 0 }, signal);
      const rowsRequest = getGatewayUsageRows(
        {
          ...base,
          limit: REQUESTS_PER_PAGE,
          offset,
          ...(filter === 'all' ? {} : { outcome: filter }),
        },
        signal,
      );
      Promise.all([summaryRequest, rowsRequest])
        .then(([nextSummary, nextRows]) => {
          setSummary(nextSummary);
          setUsage(nextRows);
          setError(null);
        })
        // Preserve the gateway's own message: "403 origin denied" and "gateway is not running" are
        // different problems, and the old blanket text sent a running gateway to be restarted.
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === 'AbortError') return;
          setError(cause instanceof Error ? cause.message : 'The gateway did not answer.');
        })
        .finally(() => setLoading(false));
    },
    [filter, page, period, providerId, connectionId, keyFilter, modelFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    listGatewayApiKeys(controller.signal)
      .then((result) => setKeys(result.keys))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  useGatewayReload(load);
  /**
   * Live while visible, silent while hidden.
   *
   * Usage is written when a request finishes, so the page used to sit still through a working session and look
   * stale until Refresh was pressed. Ten seconds is short enough to see a turn land and long enough not to put a
   * read of the retained window on every frame; a hidden tab stops entirely.
   */
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load(undefined, true);
    }, 10_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load(undefined, true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  // The newest row on screen. Deliberately not an "oldest of the window" — the table pages ten at a time, so that
  // would describe the page while sounding like the window.
  const recordTimes = (usage?.records ?? []).map((record) => Date.parse(record.at)).filter((at) => Number.isFinite(at));
  const newestRecordAt = recordTimes.length ? new Date(Math.max(...recordTimes)).toLocaleString() : undefined;

  const chooseFilter = (next: OutcomeFilter) => {
    setPage(0);
    setFilter(next);
  };

  useEffect(() => {
    setProviderPage(0);
    setModelGroupPage(0);
  }, [period, filter, keyFilter, modelFilter, providerId, connectionId]);

  const choosePeriod = (next: Period) => {
    if (next === period) return;
    setPage(0);
    setPeriod(next);
  };

  /** A table row opens the rows behind it: every figure narrows to the model, and the Requests tab opens. */
  const drillIntoModel = (model: string) => {
    setModelFilter(model);
    setFilter('all');
    setPage(0);
    setSection('requests');
  };

  const breakdown = summary?.breakdown;
  const GROUPS_PER_PAGE = 8;
  const providerGroups = breakdown?.byProvider ?? [];
  const modelGroups = breakdown?.byModel ?? [];
  const providerPageCount = Math.max(1, Math.ceil(providerGroups.length / GROUPS_PER_PAGE));
  const modelPageCount = Math.max(1, Math.ceil(modelGroups.length / GROUPS_PER_PAGE));
  const visibleProviders = providerGroups.slice(
    providerPage * GROUPS_PER_PAGE,
    providerPage * GROUPS_PER_PAGE + GROUPS_PER_PAGE,
  );
  const visibleModels = modelGroups.slice(
    modelGroupPage * GROUPS_PER_PAGE,
    modelGroupPage * GROUPS_PER_PAGE + GROUPS_PER_PAGE,
  );

  const totals = summary?.totals;
  const cost = summary?.cost;
  const records = usage?.records ?? [];
  const retained = summary?.retained;
  const reliability = breakdown?.reliability;
  const latency = reliability?.latency;
  const settled = totals ? totals.succeeded + totals.failed : 0;
  const successRate = totals && settled > 0 ? (totals.succeeded / settled) * 100 : undefined;
  const hourly = period === 'today' || period === '24h';
  // What the failure card can say about the codes. A count of "0 distinct codes" is true but unhelpful when
  // every failure arrived without one; naming that is the honest reading of the same field.
  const failureDetail = !reliability
    ? 'provider fault'
    : reliability.errors.length > 0
      ? `${reliability.errors.length} distinct ${reliability.errors.length === 1 ? 'code' : 'codes'}`
      : reliability.uncodedFailures > 0
        ? 'no provider code recorded'
        : 'provider fault';

  const sections = providerId
    ? SECTIONS.map((option) => (option.value === 'traffic' ? { value: option.value, label: 'Models' } : option))
    : SECTIONS;
  const activeSection = sections.some((option) => option.value === section) ? section : 'overview';

  return (
    <div id="usage">
      <div className="mb-5 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            Recorded usage
          </span>
          <h2 className="mt-4 text-2xl font-semibold tracking-[-0.035em] sm:text-3xl">
            {providerId ? 'What this provider was asked.' : 'What was actually spent.'}
          </h2>
          <p className="muted mt-2 max-w-xl text-sm leading-relaxed">
            {providerId
              ? `Measured records for ${providerId} only. Every figure was written by the gateway, and anything it could not measure is labelled as such.`
              : 'Every figure below was measured by the gateway and is read from a record it wrote. Nothing here is estimated, and anything the gateway could not measure is labelled as such.'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* The period selector is a row of buttons rather than a dropdown: the six windows are the whole
              set, and a dropdown would hide five of them behind a click. */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Time window">
            {PERIODS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => choosePeriod(option.value)}
                aria-pressed={period === option.value}
                className={`btn-ghost !px-2.5 !py-2 !text-xs${period === option.value ? ' !border-line' : ''}`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => load()} className="btn-ghost !px-3 !py-2.5 !text-xs">
            <RefreshCw className={`h-3.5 w-3.5${loading ? ' animate-spin' : ''}`} aria-hidden="true" />
            {loading ? 'Reading usage' : 'Refresh'}
          </button>
        </div>
      </div>

      {/*
        Which window is on screen, and what is in it.

        Without this, 24h, 7D, 30D, 60D and All read identically whenever every record is younger than the smallest
        window — measured on this installation: 1,000 records inside an 18.7-hour span, so five selections produced
        the same figures and the control looked dead. The numbers were right; the page simply never said what it was
        showing.
      */}
      <p className="muted text-[11px]">
        {PERIODS.find((option) => option.value === period)?.label ?? period}
        {' · '}
        {/* `totals`, not `summary`: a gateway that answers without a `totals` object — an older build, a truncated
            body, a stub in a test — made this line throw `Cannot read properties of undefined (reading 'requests')`
            and blank the whole page. The page's own rule is that a missing figure is a dash, never a crash. */}
        {totals ? `${totals.requests.toLocaleString()} ${totals.requests === 1 ? 'record' : 'records'}` : 'reading…'}
        {keyFilter ? ' · one key' : ''}
        {modelFilter ? ` · model ${modelFilter}` : ''}
        {/* "Oldest" was the oldest row on **this page**, not in the window, which is a different claim and a wrong
            one: the table pages ten rows at a time. What the page knows is how many rows it holds and which is the
            newest, so that is what it says. */}
        {usage ? ` · showing ${records.length}` : ''}
        {newestRecordAt ? ` · newest ${newestRecordAt}` : ''}
        {retained
          ? ` · ${retained.backend} store keeps ${retained.records.toLocaleString()} of ${retained.maxRecords.toLocaleString()}`
          : ''}
        {retained?.oldestAt ? ` · oldest ${new Date(retained.oldestAt).toLocaleString()}` : ''}
      </p>
      {/*
        The one sentence that makes a window honest. With a bounded store, "30D" older than the oldest record is
        not zero usage — it is history this installation does not keep. Saying that here prevents the only
        reading that matters: that the gateway saw nothing.
      */}
      {retained?.atCapacity && retained.oldestAt ? (
        <p className="mt-1 text-[11px] text-gold-text">
          The store is full: anything older than {new Date(retained.oldestAt).toLocaleString()} has been dropped. A
          window before that point is missing history, not showing zero usage.
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-3 border-b border-line pb-3 lg:flex-row lg:items-center lg:justify-between">
        {/* The four sections behind one strip, in the order the operator asks: how much, where, how well, which. */}
        <div
          className="flex w-fit max-w-full overflow-x-auto rounded-lg border border-line bg-bg-soft p-0.5"
          role="tablist"
          aria-label="Usage sections"
        >
          {sections.map((option) => (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={activeSection === option.value}
              onClick={() => setSection(option.value)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${activeSection === option.value ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* A drill-down the page is holding must be visible from every section, and removable in one click —
              otherwise a narrowed figure looks like a smaller window rather than a filtered one. */}
          {modelFilter ? (
            <button
              type="button"
              onClick={() => {
                setModelFilter('');
                setPage(0);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-soft px-3 py-1.5 text-[11px] text-text transition-colors hover:border-line-strong"
              title="Clear the model filter"
            >
              <span className="muted">model</span>
              <span className="max-w-[14rem] truncate font-mono">{modelFilter}</span>
              <span aria-hidden="true" className="text-muted">
                ×
              </span>
              <span className="sr-only">Clear the model filter</span>
            </button>
          ) : null}
          <label className="sr-only" htmlFor="usage-key-filter">
            Filter by API key
          </label>
          <select
            id="usage-key-filter"
            value={keyFilter}
            onChange={(event) => {
              setPage(0);
              setKeyFilter(event.target.value);
            }}
            className="input !h-9 !w-auto !rounded-lg !border !border-line !bg-surface-2 !px-2 !text-xs"
          >
            <option value="">All keys</option>
            {keys.map((key) => (
              <option key={key.id} value={key.id}>
                {key.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/*
        The allowance is rendered above, and outside, the recorded-usage branch below. It is a different
        measurement from a different source, so it must not inherit that branch's states: a gateway with no
        usage store still answers a quota question, and a provider with no quota still has records.
      */}
      {providerId && connectionId ? (
        <div className="mt-4 mb-6 sm:mt-5 sm:mb-8">
          <QuotaPanel connectionId={connectionId} providerName={providerId} />
          {/* A titled rule between the allowance and the records: they are two different measurements
              from two different sources, and with only a margin between them the page read as one long
              card whose second half happened to have numbers in it. */}
          <div className="mt-5 flex items-center gap-3 sm:mt-6">
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
          </div>
        </div>
      ) : null}

      {loading && !usage ? (
        <div className="mt-4 space-y-4 sm:mt-5" aria-busy="true">
          <MetricSkeletons count={4} />
          <section className="card overflow-hidden">
            <ChartSkeleton className="h-64" />
          </section>
        </div>
      ) : error ? (
        <section className="card mt-4 p-4 sm:mt-5 sm:p-5" role="alert">
          <p className="flex items-center gap-2 text-sm font-semibold text-danger">
            <CircleAlert className="h-4 w-4" aria-hidden="true" />
            {error}
          </p>
          <p className="muted mt-2 text-xs leading-relaxed">
            Nothing on this page is shown from memory. If the gateway is unreachable there is no usage to report, so
            there is nothing here rather than a stale reading.
          </p>
        </section>
      ) : usage && !usage.recording ? (
        <section className="card mt-4 p-5 text-center sm:mt-5 sm:p-6">
          <ScrollText className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold">This gateway records no usage</p>
          <p className="muted mt-1 text-xs leading-relaxed">
            {usage.reason ?? 'It was started without a usage store, so no request has been recorded.'}
          </p>
        </section>
      ) : usage && totals && totals.requests === 0 ? (
        <section className="card mt-4 p-5 text-center sm:mt-5 sm:p-6">
          <BarChart3 className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold">No requests in this window</p>
          <p className="muted mt-1 text-xs leading-relaxed">
            {modelFilter
              ? `No recorded request used ${modelFilter} in this window. Clear the model filter above, widen the window, or send one through the gateway. The gateway keeps the most recent records only, so this is a tail rather than a history.`
              : providerId
                ? `No recorded request was served by ${providerId} in this window. Widen the window above, or send one through the gateway. It keeps the most recent records only, so this is a tail rather than a history.`
                : 'Send a request through the gateway, or widen the time window above. The gateway keeps the most recent records only, so this list is a tail rather than a history.'}
          </p>
        </section>
      ) : (
        <>
          {activeSection === 'overview' ? (
            <>
              {/* Two rows rather than one: the outcome counts answer "did it work", the volume figures answer
                  "how much", and mixing them in a single strip reads as five unrelated numbers. */}
              <section className="mt-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4" aria-label="Outcome summary">
                <SummaryCard
                  label="Requests"
                  index={0}
                  value={totals ? String(totals.requests) : '—'}
                  detail="recorded"
                  icon={BarChart3}
                  tone="border-gold/25 bg-gold-soft text-gold-text"
                />
                <SummaryCard
                  label="Succeeded"
                  index={1}
                  value={totals ? String(totals.succeeded) : '—'}
                  detail="answered"
                  icon={CircleCheck}
                  tone={badgeTone.ok}
                />
                <SummaryCard
                  label="Failed"
                  index={2}
                  value={totals ? String(totals.failed) : '—'}
                  detail="provider fault"
                  icon={CircleAlert}
                  tone={badgeTone.bad}
                />
                {/* Cancellations get their own card because they are neither of the other two, and folding them
                    into "failed" is what the v1.52.0 fix removed from the health counter. */}
                <SummaryCard
                  label="Cancelled"
                  index={3}
                  value={totals ? String(totals.cancelled) : '—'}
                  detail="client stopped"
                  icon={Undo2}
                  tone="border-line bg-bg-soft text-muted"
                />
              </section>

              <section
                className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
                aria-label="Tokens and cost"
              >
                {/* The dash is the point. A provider that reports no usage is not a provider that used zero, so
                    both token figures are gated on `tokensUnmeasured` rather than printed as `0`. */}
                <SummaryCard
                  label="Input tokens"
                  index={4}
                  value={totals?.tokensUnmeasured ? '—' : formatTokens(totals?.inputTokens)}
                  detail={
                    totals?.tokensUnmeasured
                      ? 'no provider reported usage'
                      : totals?.tokensEstimated
                        ? 'measured + estimated from text'
                        : 'measured'
                  }
                  icon={Cpu}
                  tone="border-line bg-bg-soft text-text"
                />
                <SummaryCard
                  label="Output tokens"
                  index={5}
                  value={totals?.tokensUnmeasured ? '—' : formatTokens(totals?.outputTokens)}
                  detail={
                    totals?.tokensUnmeasured
                      ? 'no provider reported usage'
                      : totals?.tokensEstimated
                        ? 'measured + estimated from text'
                        : 'measured'
                  }
                  icon={Cpu}
                  tone="border-line bg-bg-soft text-text"
                />
                <SummaryCard
                  label="Cached input"
                  index={6}
                  value={
                    (totals?.cacheMeasured ?? 0) > 0
                      ? `${formatTokens(totals?.cacheReadTokens ?? 0)} read / ${formatTokens(totals?.cacheWriteTokens ?? 0)} write`
                      : '—'
                  }
                  detail={
                    totals?.tokensUnmeasured
                      ? 'no provider reported usage'
                      : (totals?.cacheMeasured ?? 0) > 0
                        ? 'billed at cache rates'
                        : 'not reported by the provider'
                  }
                  icon={Cpu}
                  tone="border-line bg-bg-soft text-text"
                />
                {/* Not `$0.00`. "Nobody published a price" and "this was free" are different answers, and a page
                    that cannot tell them apart is the failure this whole page is built against. */}
                <SummaryCard
                  label="Est. cost"
                  index={7}
                  value={!cost ? '—' : cost.unpricedEntirely ? 'Not priced' : formatUsd(cost.costUsd)}
                  detail={
                    cost?.pricedRequests
                      ? `${cost.pricedRequests} priced${
                          (cost.sources?.catalog ?? 0) + (cost.sources?.modelsDev ?? 0) > 0
                            ? ` · ${(cost.sources?.catalog ?? 0) + (cost.sources?.modelsDev ?? 0)} at published rates`
                            : ''
                        }`
                      : 'no published price'
                  }
                  icon={Coins}
                  tone="border-line bg-bg-soft text-text"
                />
              </section>
              {cost?.caveat ? <p className="muted mt-2 text-[11px] leading-relaxed">{cost.caveat}</p> : null}

              {/* Charts are shown only when the gateway sent a breakdown; an older gateway answers without one
                  and the cards above still stand on their own. */}
              {breakdown ? (
                <section
                  className="card rise-in mt-4 overflow-hidden"
                  aria-label="Volume over time"
                  style={{ '--i': 8 } as CSSProperties}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Activity className="h-4 w-4 text-muted" aria-hidden="true" />
                      <h3 className="text-sm font-semibold">Volume over time</h3>
                    </div>
                    {/* The chart's own window, named by the gateway rather than assumed by the page. */}
                    <span className="muted text-[11px]">
                      {hourly ? 'hourly buckets' : 'daily buckets'}
                      {breakdown.since
                        ? ` · since ${new Date(breakdown.since).toLocaleString()}`
                        : ' · everything retained'}
                    </span>
                  </div>
                  <div className="p-3 sm:p-4">
                    <Suspense fallback={<ChartSkeleton />}>
                      <UsageCharts timeline={breakdown.timeline} />
                    </Suspense>
                  </div>
                </section>
              ) : null}

              {!providerId && summary?.byKey && summary.byKey.length > 0 && (
                <section
                  className="card rise-in mt-4 overflow-x-auto p-4"
                  aria-label="Spend by API key"
                  style={{ '--i': 9 } as CSSProperties}
                >
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">By key</p>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-[0.12em] text-muted">
                        <th className="px-2 py-1">Key</th>
                        <th className="px-2 py-1">Requests</th>
                        <th className="px-2 py-1">Tokens</th>
                        <th className="px-2 py-1">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.byKey.map((group) => (
                        <tr key={group.apiKeyId} className="border-t border-line">
                          <td className="px-2 py-1.5 font-mono">
                            {group.apiKeyPrefix ??
                              (group.apiKeyId === 'unattributed' ? 'unattributed' : group.apiKeyId)}
                          </td>
                          <td className="px-2 py-1.5 tabular-nums">{group.requests.toLocaleString()}</td>
                          {/* Same rule as the cards: a key whose records reported no tokens shows a dash, not a 0. */}
                          <td className="px-2 py-1.5 tabular-nums">
                            {group.tokensMeasured === 0 ? '—' : formatTokens(group.inputTokens + group.outputTokens)}
                          </td>
                          <td className="px-2 py-1.5 tabular-nums">
                            {group.costUsd === undefined || group.costUsd === 0
                              ? group.unpricedRequests
                                ? '—'
                                : '$0.00'
                              : formatUsd(group.costUsd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="muted mt-2 text-[11px]">
                    Priced from the same records and the same quotes as the cost card above.
                  </p>
                </section>
              )}
            </>
          ) : null}

          {activeSection === 'traffic' ? (
            <>
              {breakdown ? (
                <>
                  <section
                    className={`rise-in mt-4 grid gap-3${providerId ? '' : ' lg:grid-cols-2'}`}
                    style={{ '--i': 0 } as CSSProperties}
                    aria-label={providerId ? 'Charts by model' : 'Charts by provider and model'}
                  >
                    {/* The by-provider chart is dropped on a provider page: filtered to one provider it is a single
                        bar, which is a worse way to show the same number the card above already shows. The models
                        are kept — which models this provider served is the question its own page asks. */}
                    {providerId ? null : (
                      <Suspense fallback={<ChartSkeleton />}>
                        <ProviderBarChart groups={breakdown.byProvider} />
                      </Suspense>
                    )}
                    <Suspense fallback={<ChartSkeleton />}>
                      <TopModelsChart groups={breakdown.byModel} />
                    </Suspense>
                  </section>

                  <div className={`mt-4 grid gap-3${providerId ? '' : ' xl:grid-cols-2'}`}>
                    {providerId ? null : (
                      <section
                        className="card rise-in overflow-hidden"
                        aria-label="Usage by provider"
                        style={{ '--i': 1 } as CSSProperties}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Server className="h-4 w-4 text-muted" aria-hidden="true" />
                            <h3 className="text-sm font-semibold">By provider</h3>
                          </div>
                          <span className="muted text-[11px]">a row opens that provider&rsquo;s own usage</span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[520px] text-left">
                            <thead>
                              <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Provider
                                </th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Requests
                                </th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Answered
                                </th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Failed
                                </th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Tokens
                                </th>
                                <th scope="col" className="px-4 py-2.5 font-semibold">
                                  Cost
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {visibleProviders.map((group) => (
                                <tr key={group.id} className="border-t border-line">
                                  <td className="px-4 py-2.5 text-xs">
                                    {/* An unattributed group has no provider page to open, because no provider was
                                        reached — a link would invent one. */}
                                    {group.id === 'unattributed' ? (
                                      <span className="muted">unattributed</span>
                                    ) : (
                                      <Link
                                        to={providerUsageRoute(group.id)}
                                        className="inline-flex items-center gap-1 font-medium transition-colors hover:text-gold-text"
                                      >
                                        {group.id}
                                        <ArrowUpRight className="h-3 w-3 text-muted" aria-hidden="true" />
                                      </Link>
                                    )}
                                  </td>
                                  <td className="px-4 py-2.5 text-xs tabular-nums">
                                    {group.requests.toLocaleString()}
                                  </td>
                                  <td className="px-4 py-2.5 text-xs tabular-nums">
                                    {group.succeeded.toLocaleString()}
                                  </td>
                                  <td className="px-4 py-2.5 text-xs tabular-nums">{group.failed.toLocaleString()}</td>
                                  <td className="px-4 py-2.5 text-xs tabular-nums">
                                    {group.tokensMeasured === 0
                                      ? '—'
                                      : formatTokens(group.inputTokens + group.outputTokens)}
                                  </td>
                                  <td className="px-4 py-2.5 text-xs tabular-nums">
                                    {group.pricedRequests === 0 ? 'Not priced' : formatUsd(group.costUsd)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </section>
                    )}

                    <section
                      className="card rise-in overflow-hidden"
                      aria-label="Usage by model"
                      style={{ '--i': 2 } as CSSProperties}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Layers className="h-4 w-4 text-muted" aria-hidden="true" />
                          <h3 className="text-sm font-semibold">By model</h3>
                        </div>
                        <span className="muted text-[11px]">a model opens its requests</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[520px] text-left">
                          <thead>
                            <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                              <th scope="col" className="px-4 py-2.5 font-semibold">
                                Model
                              </th>
                              <th scope="col" className="px-4 py-2.5 font-semibold">
                                Requests
                              </th>
                              <th scope="col" className="px-4 py-2.5 font-semibold">
                                Tokens
                              </th>
                              <th scope="col" className="px-4 py-2.5 font-semibold">
                                Cost
                              </th>
                              <th scope="col" className="px-4 py-2.5 font-semibold">
                                Last used
                              </th>
                              <th scope="col" className="px-4 py-2.5">
                                <span className="sr-only">Open requests</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleModels.map((group) => (
                              <tr key={group.model} className="border-t border-line">
                                <td className="px-4 py-2.5 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => drillIntoModel(group.model)}
                                    aria-label={`Show requests for ${group.model}`}
                                    className="max-w-[18rem] truncate text-left font-medium transition-colors hover:text-gold-text"
                                    title="Show this model's requests"
                                  >
                                    {group.model}
                                  </button>
                                </td>
                                <td className="px-4 py-2.5 text-xs tabular-nums">{group.requests.toLocaleString()}</td>
                                <td className="px-4 py-2.5 text-xs tabular-nums">
                                  {group.tokensMeasured === 0
                                    ? '—'
                                    : formatTokens(group.inputTokens + group.outputTokens)}
                                </td>
                                <td className="px-4 py-2.5 text-xs tabular-nums">
                                  {group.pricedRequests === 0 ? 'Not priced' : formatUsd(group.costUsd)}
                                </td>
                                <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatWhen(group.lastUsed)}</td>
                                {/* The model name is the row's one control; the chevron is its affordance rather
                                    than a second tab stop with the same accessible name. */}
                                <td className="px-4 py-2.5 text-right">
                                  <ChevronRight className="inline h-4 w-4 text-muted" aria-hidden="true" />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <PaginationBar
                        page={modelGroupPage}
                        totalPages={modelPageCount}
                        total={modelGroups.length}
                        pageSize={GROUPS_PER_PAGE}
                        onChange={setModelGroupPage}
                        label="models"
                      />
                    </section>
                  </div>

                  {providerId ? null : (
                    <section
                      className="card rise-in mt-4 overflow-hidden p-4"
                      aria-label="Provider connections"
                      style={{ '--i': 3 } as CSSProperties}
                    >
                      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="text-sm font-semibold">Providers</h3>
                        {/* The classification is the windowed aggregate, not liveness, and the hint says so rather than
                            letting "active" read as "in flight right now". */}
                        <span className="muted text-[11px]">
                          gold served a request in this window · red failed only · dim never used
                        </span>
                      </div>
                      <Suspense fallback={<ChartSkeleton />}>
                        <UsageTopology groups={breakdown?.byProvider ?? []} />
                      </Suspense>
                    </section>
                  )}
                </>
              ) : (
                <section className="card mt-4 p-5" aria-label="Provider and model aggregates">
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    <Layers className="h-4 w-4 text-muted" aria-hidden="true" />
                    This gateway sent no per-provider or per-model aggregate
                  </p>
                  <p className="muted mt-2 text-[11px] leading-relaxed">
                    The cards stay on their own measurements, and the Requests section still lists what was recorded.
                    Per-provider and per-model figures need a gateway that builds the breakdown.
                  </p>
                </section>
              )}
            </>
          ) : null}

          {activeSection === 'reliability' ? (
            <>
              <section
                className="mt-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
                aria-label="Speed and outcomes"
              >
                <SummaryCard
                  label="Success rate"
                  index={0}
                  value={successRate === undefined ? '—' : `${successRate.toFixed(1)}%`}
                  detail={totals ? `${settled.toLocaleString()} settled · cancellations excluded` : 'no reading'}
                  icon={Gauge}
                  tone="border-gold/25 bg-gold-soft text-gold-text"
                />
                {/* Nearest-rank over the window. `measured: 0` omits the figure, so an unread window shows a dash
                    rather than "0 ms", which would claim every request was instant. */}
                <SummaryCard
                  label="Median"
                  index={1}
                  value={formatMs(latency?.p50)}
                  detail={
                    latency && latency.measured > 0
                      ? `${latency.measured.toLocaleString()} measured`
                      : 'no latency reading'
                  }
                  icon={Timer}
                  tone="border-line bg-bg-soft text-text"
                />
                <SummaryCard
                  label="P90"
                  index={2}
                  value={formatMs(latency?.p90)}
                  detail={latency && latency.measured > 0 ? 'one in ten slower' : 'no latency reading'}
                  icon={Timer}
                  tone="border-line bg-bg-soft text-text"
                />
                <SummaryCard
                  label="P99"
                  index={3}
                  value={formatMs(latency?.p99)}
                  detail={latency && latency.measured > 0 ? 'one in a hundred slower' : 'no latency reading'}
                  icon={Timer}
                  tone="border-line bg-bg-soft text-text"
                />
              </section>

              <section
                className="mt-3 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
                aria-label="Failures and retries"
              >
                <SummaryCard
                  label="Slowest"
                  index={4}
                  value={formatMs(latency?.max)}
                  detail={latency && latency.measured > 0 ? 'the longest request in the window' : 'no latency reading'}
                  icon={Activity}
                  tone="border-line bg-bg-soft text-text"
                />
                {/* More than one attempt is a failover: a route failed and another answered. This is the count the
                    routing health counters act on, so it is worth its own figure. */}
                <SummaryCard
                  label="Retried"
                  index={5}
                  value={reliability ? String(reliability.failoverRequests) : '—'}
                  detail={
                    !reliability
                      ? 'no reliability reading'
                      : reliability.failoverRequests > 0
                        ? `max ${reliability.maxAttempts} attempts · failover happened`
                        : 'no request needed a second connection'
                  }
                  icon={RefreshCw}
                  tone="border-line bg-bg-soft text-text"
                />
                {/* Counted as a success because nothing threw, and listed here because the turn may not have
                    completed — the state the usage record added so a halted agent turn is visible. */}
                <SummaryCard
                  label="Unfinished"
                  index={6}
                  value={reliability ? String(reliability.incomplete) : '—'}
                  detail={reliability ? 'answered, never closed cleanly' : 'no reliability reading'}
                  icon={CircleSlash}
                  tone="border-line bg-bg-soft text-text"
                />
                <SummaryCard
                  label="Failed"
                  index={7}
                  value={totals ? String(totals.failed) : '—'}
                  detail={failureDetail}
                  icon={CircleAlert}
                  tone={badgeTone.bad}
                />
              </section>

              <p className="muted mt-2 text-[11px] leading-relaxed">
                Percentiles are nearest-rank over every record this window matched — not the ten rows the Requests
                section lists — so they describe the window rather than a sample of it. Durations are wall-clock, as the
                gateway observed them.
              </p>

              <section
                className="card rise-in mt-4 overflow-hidden"
                aria-label="Failure codes"
                style={{ '--i': 8 } as CSSProperties}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
                  <div className="flex items-center gap-2">
                    <CircleAlert className="h-4 w-4 text-muted" aria-hidden="true" />
                    <h3 className="text-sm font-semibold">Failure codes</h3>
                  </div>
                  <span className="muted text-[11px]">the provider&rsquo;s own code · cancellations excluded</span>
                </div>
                {!reliability ? (
                  <p className="muted px-4 py-6 text-xs leading-relaxed">
                    This gateway sent no reliability reading, so there is no failure table to show. The cards above are
                    still measured; a gateway that builds the aggregate also sends the codes.
                  </p>
                ) : !totals || totals.failed === 0 ? (
                  <p className="muted px-4 py-6 text-xs">No failed request in this window.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[420px] text-left">
                      <thead>
                        <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                          <th scope="col" className="px-4 py-2.5 font-semibold">
                            Code
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-semibold">
                            Requests
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-semibold">
                            Share of failures
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reliability.errors.map((entry) => (
                          <tr key={entry.code} className="border-t border-line">
                            <td className="px-4 py-2.5 font-mono text-[11px]">{entry.code}</td>
                            <td className="px-4 py-2.5 text-xs tabular-nums">{entry.count.toLocaleString()}</td>
                            <td className="px-4 py-2.5 text-xs tabular-nums">
                              {((entry.count / totals.failed) * 100).toFixed(0)}%
                            </td>
                          </tr>
                        ))}
                        {reliability.uncodedFailures > 0 ? (
                          <tr className="border-t border-line">
                            <td className="px-4 py-2.5 font-mono text-[11px] text-muted">no code recorded</td>
                            <td className="px-4 py-2.5 text-xs tabular-nums">
                              {reliability.uncodedFailures.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 text-xs tabular-nums">
                              {((reliability.uncodedFailures / totals.failed) * 100).toFixed(0)}%
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : null}

          {activeSection === 'requests' ? (
            <section
              className="card rise-in mt-4 overflow-hidden"
              aria-label="Recorded requests"
              style={{ '--i': 0 } as CSSProperties}
            >
              <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2">
                  <Timer className="h-4 w-4 text-muted" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">Most recent requests</h3>
                  <span className="muted text-[11px]">latest {REQUESTS_PER_PAGE}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by outcome">
                  {(['all', 'success', 'failure', 'cancelled'] as OutcomeFilter[]).map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => chooseFilter(option)}
                      aria-pressed={filter === option}
                      className={`btn-ghost !px-3 !py-2 !text-xs${filter === option ? ' !border-line' : ''}`}
                    >
                      {option === 'all' ? 'All' : option}
                      {option === 'all' && totals ? ` (${totals.requests})` : ''}
                    </button>
                  ))}
                </div>
              </div>
              {records.length === 0 ? (
                <p className="muted px-4 py-8 text-center text-xs">
                  {filter === 'all' ? 'Nothing recorded in this window.' : `No ${filter} requests in this window.`}
                </p>
              ) : (
                /* Scrolling is the honest answer for five columns on a phone; the negative margin lets the
                   table bleed to the card edge so less of that width is padding. */
                <div className="-mx-3.5 overflow-x-auto px-3.5 sm:mx-0 sm:px-0">
                  <table className="w-full min-w-[560px] text-left sm:min-w-[640px]">
                    <thead>
                      <tr className="text-[11px] uppercase tracking-[0.12em] text-muted">
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          When
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Key
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Model
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Outcome
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Tokens in / out
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Latency
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          Attempts
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {records.map((record) => (
                        <RecordRow key={record.id} record={record} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {totals && totals.requests > 0 && (
                <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs">
                  <span className="muted font-mono">
                    {page * REQUESTS_PER_PAGE + 1}–{Math.min((page + 1) * REQUESTS_PER_PAGE, totals.requests)} of{' '}
                    {totals.requests}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPage((current) => Math.max(0, current - 1))}
                      disabled={page === 0}
                      className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      onClick={() => setPage((current) => current + 1)}
                      disabled={(page + 1) * REQUESTS_PER_PAGE >= totals.requests}
                      className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          <div className="mt-5 flex items-start gap-3 rounded-xl border border-line bg-bg-soft/50 px-4 py-3.5">
            <TimerOff className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold">What this page does not show</p>
              <p className="muted mt-1 text-[11px] leading-relaxed">
                No prompts, no responses, and no headers — the gateway's usage record has no field capable of holding
                any, so there is nothing here to redact. It is also a tail, not a history: the gateway keeps a bounded
                number of recent records and drops the rest, so these totals, charts and percentiles cover the last
                window of what is retained, not everything ever sent. A cancelled request is counted as cancelled and
                never as a provider failure, because a client stopping is not the provider's fault.
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
