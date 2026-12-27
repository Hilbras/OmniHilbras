import { BarChart3, CircleAlert, ScrollText, TimerOff } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  type GatewayApiKey,
  type GatewayUsage,
  type GatewayUsageRows,
  getGatewayUsage,
  getGatewayUsageRows,
  listGatewayApiKeys,
} from '../lib/gatewayClient';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { ChartSkeleton, MetricSkeletons } from '../ui/Skeleton';
import { GROUPS_PER_PAGE, REQUESTS_PER_PAGE } from './usage/constants';
import { UsageHeader } from './usage/header';
import { UsageOverviewSection } from './usage/overview';
import { UsageReliabilitySection } from './usage/reliability';
import { UsageRequestsSection } from './usage/requests';
import { UsageStatus } from './usage/status';
import { UsageToolbar } from './usage/toolbar';
import { UsageTrafficSection } from './usage/traffic';
import { type OutcomeFilter, type Period, QuotaPanel, SECTIONS, type Section } from './usage-parts';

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
  const providerGroups = breakdown?.byProvider ?? [];
  const modelGroups = breakdown?.byModel ?? [];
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
  const hourly = period === 'today' || period === '24h';

  const sections = providerId
    ? SECTIONS.map((option) => (option.value === 'traffic' ? { value: option.value, label: 'Models' } : option))
    : SECTIONS;
  const activeSection = sections.some((option) => option.value === section) ? section : 'overview';

  return (
    <div id="usage">
      <UsageHeader
        providerId={providerId}
        period={period}
        loading={loading}
        onChoosePeriod={choosePeriod}
        onRefresh={() => load()}
      />

      <UsageStatus
        period={period}
        totals={totals}
        keyFilter={keyFilter}
        modelFilter={modelFilter}
        showingCount={usage ? records.length : undefined}
        newestRecordAt={newestRecordAt}
        retained={retained}
      />

      <UsageToolbar
        sections={sections}
        activeSection={activeSection}
        onSectionChange={setSection}
        modelFilter={modelFilter}
        onClearModelFilter={() => {
          setModelFilter('');
          setPage(0);
        }}
        keyFilter={keyFilter}
        onKeyFilterChange={(value) => {
          setPage(0);
          setKeyFilter(value);
        }}
        keys={keys}
      />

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
            <UsageOverviewSection
              providerId={providerId}
              totals={totals}
              cost={cost}
              breakdown={breakdown}
              byKey={summary?.byKey}
              hourly={hourly}
            />
          ) : null}

          {activeSection === 'traffic' ? (
            <UsageTrafficSection
              breakdown={breakdown}
              providerId={providerId}
              visibleProviders={visibleProviders}
              visibleModels={visibleModels}
              modelGroups={modelGroups}
              modelGroupPage={modelGroupPage}
              modelPageCount={modelPageCount}
              onModelGroupPageChange={setModelGroupPage}
              onDrillIntoModel={drillIntoModel}
            />
          ) : null}

          {activeSection === 'reliability' ? (
            <UsageReliabilitySection totals={totals} reliability={reliability} />
          ) : null}

          {activeSection === 'requests' ? (
            <UsageRequestsSection
              records={records}
              totals={totals}
              filter={filter}
              page={page}
              onChooseFilter={chooseFilter}
              onPageChange={setPage}
            />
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
