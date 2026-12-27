import { RefreshCw } from 'lucide-react';
import { PERIODS, type Period } from '../usage-parts';

export function UsageHeader({
  providerId,
  period,
  loading,
  onChoosePeriod,
  onRefresh,
}: {
  providerId?: string;
  period: Period;
  loading: boolean;
  onChoosePeriod: (next: Period) => void;
  onRefresh: () => void;
}) {
  return (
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
              onClick={() => onChoosePeriod(option.value)}
              aria-pressed={period === option.value}
              className={`btn-ghost !px-2.5 !py-2 !text-xs${period === option.value ? ' !border-line' : ''}`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => onRefresh()} className="btn-ghost !px-3 !py-2.5 !text-xs">
          <RefreshCw className={`h-3.5 w-3.5${loading ? ' animate-spin' : ''}`} aria-hidden="true" />
          {loading ? 'Reading usage' : 'Refresh'}
        </button>
      </div>
    </div>
  );
}
