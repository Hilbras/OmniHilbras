import { Activity, CircleAlert, CircleSlash, Gauge, RefreshCw, Timer } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { GatewayUsageReliability, GatewayUsageTotals } from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';
import { formatMs, SummaryCard } from '../usage-parts';

export function UsageReliabilitySection({
  totals,
  reliability,
}: {
  totals: GatewayUsageTotals | undefined;
  reliability: GatewayUsageReliability | undefined;
}) {
  const latency = reliability?.latency;
  const settled = totals ? totals.succeeded + totals.failed : 0;
  const successRate = totals && settled > 0 ? (totals.succeeded / settled) * 100 : undefined;
  // What the failure card can say about the codes. A count of "0 distinct codes" is true but unhelpful when
  // every failure arrived without one; naming that is the honest reading of the same field.
  const failureDetail = !reliability
    ? 'provider fault'
    : reliability.errors.length > 0
      ? `${reliability.errors.length} distinct ${reliability.errors.length === 1 ? 'code' : 'codes'}`
      : reliability.uncodedFailures > 0
        ? 'no provider code recorded'
        : 'provider fault';

  return (
    <>
      <section className="mt-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4" aria-label="Speed and outcomes">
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
            latency && latency.measured > 0 ? `${latency.measured.toLocaleString()} measured` : 'no latency reading'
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

      <section className="mt-3 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4" aria-label="Failures and retries">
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
        Percentiles are nearest-rank over every record this window matched — not the ten rows the Requests section lists
        — so they describe the window rather than a sample of it. Durations are wall-clock, as the gateway observed
        them.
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
            This gateway sent no reliability reading, so there is no failure table to show. The cards above are still
            measured; a gateway that builds the aggregate also sends the codes.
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
                    <td className="px-4 py-2.5 text-xs tabular-nums">{reliability.uncodedFailures.toLocaleString()}</td>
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
  );
}
