import { Activity, BarChart3, CircleAlert, CircleCheck, Coins, Cpu, Undo2 } from 'lucide-react';
import { type CSSProperties, Suspense } from 'react';
import type {
  GatewayUsage,
  GatewayUsageBreakdown,
  GatewayUsageCost,
  GatewayUsageTotals,
} from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';
import { ChartSkeleton } from '../../ui/Skeleton';
import { formatTokens, formatUsd, SummaryCard } from '../usage-parts';
import { UsageCharts } from './lazy-charts';

export function UsageOverviewSection({
  providerId,
  totals,
  cost,
  breakdown,
  byKey,
  hourly,
}: {
  providerId?: string;
  totals: GatewayUsageTotals | undefined;
  cost: GatewayUsageCost | undefined;
  breakdown: GatewayUsageBreakdown | undefined;
  byKey: GatewayUsage['byKey'];
  hourly: boolean;
}) {
  return (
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

      <section className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Tokens and cost">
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
              {breakdown.since ? ` · since ${new Date(breakdown.since).toLocaleString()}` : ' · everything retained'}
            </span>
          </div>
          <div className="p-3 sm:p-4">
            <Suspense fallback={<ChartSkeleton />}>
              <UsageCharts timeline={breakdown.timeline} />
            </Suspense>
          </div>
        </section>
      ) : null}

      {!providerId && byKey && byKey.length > 0 && (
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
              {byKey.map((group) => (
                <tr key={group.apiKeyId} className="border-t border-line">
                  <td className="px-2 py-1.5 font-mono">
                    {group.apiKeyPrefix ?? (group.apiKeyId === 'unattributed' ? 'unattributed' : group.apiKeyId)}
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
  );
}
