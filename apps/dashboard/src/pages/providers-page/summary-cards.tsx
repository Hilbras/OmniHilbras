import { Activity, CircleAlert, Network, Server } from 'lucide-react';
import type { GatewayHealth } from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';

function SummaryCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Activity;
  tone: string;
}) {
  return (
    <article className="card min-w-0 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${tone}`}>
          <Icon className="h-[17px] w-[17px]" aria-hidden="true" />
        </span>
        <span className="muted font-mono text-[10px]">{detail}</span>
      </div>
      <p className="muted mt-5 text-[10px] font-semibold uppercase tracking-[0.1em]">{label}</p>
      <p className="mt-1 font-mono text-2xl font-semibold tracking-tight">{value}</p>
    </article>
  );
}

export function ProviderSummaryCards({
  connectedCount,
  attentionCount,
  availableCount,
  healthReport,
  healthReportComplete,
  credentialCheckedCount,
}: {
  connectedCount: number;
  attentionCount: number;
  availableCount: number;
  healthReport: GatewayHealth | undefined;
  healthReportComplete: boolean;
  credentialCheckedCount: number;
}) {
  return (
    <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Provider summary">
      <SummaryCard label="Connected" value={String(connectedCount)} detail="live" icon={Network} tone={badgeTone.ok} />
      <SummaryCard
        label="Needs attention"
        value={String(attentionCount)}
        detail="review"
        icon={CircleAlert}
        tone="border-gold/25 bg-gold-soft text-gold-text"
      />
      <SummaryCard
        label="Available"
        value={String(availableCount)}
        detail="ready to add"
        icon={Server}
        tone="border-line-strong bg-surface-2 text-muted"
      />
      {/*
        This card read `92%` with the detail "last 24 hours", and **both numbers were
        literals** — verified in the running dashboard, where it rendered as
        `ROUTE HEALTH | 92% | last 24 hours` beside three cards that are all counted from
        `providers`. The gateway keeps no request log, no success counter and no timing
        history, so there is no percentage to compute and no 24 hours to compute it over. The
        figure is a leftover from the fabricated Overview page deleted in 1.38.0, which carried
        the same `92 ms` / `1,417` Ollama numbers as the provider cards: the *value* outlived
        the component it belonged to.

        It is replaced with the one health fact this page has actually measured — how many of
        the connections the gateway polled are reporting healthy — and labelled "Credential
        check" rather than "Route health", because that is the question `GET /health` answered
        (see 1.40.0: no adapter completes a request during a poll).
      */}
      <SummaryCard
        label="Credential check"
        value={
          !healthReport
            ? '—'
            : healthReportComplete
              ? `${credentialCheckedCount} of ${healthReport.providers.length}`
              : 'incomplete'
        }
        detail={healthReport && !healthReportComplete ? 'no per-provider list in /health' : 'credential accepted'}
        icon={Activity}
        tone="border-[#83b7ff]/25 bg-[#83b7ff]/10 text-[#5d98e8]"
      />
    </section>
  );
}
