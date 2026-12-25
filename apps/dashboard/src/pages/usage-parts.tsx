import { type BarChart3, CircleAlert, Coins } from 'lucide-react';
import { type CSSProperties, useEffect, useState } from 'react';
import {
  type GatewayProviderQuota,
  type GatewayUsageRecord,
  getProviderQuota,
  isNotSupported,
} from '../lib/gatewayClient';
import { badgeTone } from '../ui/primitives';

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
export function countdownFrom(iso: string, now = Date.now()): string {
  const remaining = new Date(iso).getTime() - now;
  if (!Number.isFinite(remaining)) return 'an unknown moment';
  if (remaining <= 0) return 'now';
  const minutes = Math.floor(remaining / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  return `${days}d ${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
}

export function QuotaPanel({ connectionId, providerName }: { connectionId: string; providerName: string }) {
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

export type OutcomeFilter = 'all' | 'success' | 'failure' | 'cancelled';

/** The windows the gateway understands. Anything else is refused with a 400 rather than matching nothing. */
export const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: '24h', label: '24h' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '60d', label: '60D' },
  { value: 'all', label: 'All' },
] as const;

export type Period = (typeof PERIODS)[number]['value'];

export type Section = 'overview' | 'traffic' | 'reliability' | 'requests';

/**
 * The four sections. On a provider page the second one is **Models**, not Providers & models: the
 * by-provider chart is a single bar and the provider table one row, which are worse ways to show what the
 * cards already carry — but which models that provider served is exactly what its page is asked.
 */
export const SECTIONS: Array<{ value: Section; label: string }> = [
  { value: 'overview', label: 'Overview' },
  { value: 'traffic', label: 'Providers & models' },
  { value: 'reliability', label: 'Reliability' },
  { value: 'requests', label: 'Requests' },
];

/** Compact token counts. A count of 0 is not the same as an absent one, and is only shown when present. */
export function formatTokens(value: number | undefined): string {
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
export function formatUsd(value: number): string {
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
export function formatMs(value: number | undefined): string {
  if (value === undefined) return '—';
  if (value < 1_000) return `${Math.round(value)} ms`;
  return `${(value / 1_000).toFixed(2)} s`;
}

/** A provider's requested retry wait, short enough to sit beside the error code. */
export function formatRetryAfter(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export function formatWhen(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3_600)}h ago`;
  return new Date(at).toLocaleDateString();
}

export const outcomeTone: Record<GatewayUsageRecord['outcome'], string> = {
  success: badgeTone.ok,
  failure: badgeTone.bad,
  cancelled: 'border-line bg-bg-soft text-muted',
};

export function SummaryCard({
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

export function RecordRow({ record }: { record: GatewayUsageRecord }) {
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
