import { Timer } from 'lucide-react';
import type { CSSProperties, Dispatch, SetStateAction } from 'react';
import type { GatewayUsageRecord, GatewayUsageTotals } from '../../lib/gatewayClient';
import { type OutcomeFilter, RecordRow } from '../usage-parts';
import { REQUESTS_PER_PAGE } from './constants';

export function UsageRequestsSection({
  records,
  totals,
  filter,
  page,
  onChooseFilter,
  onPageChange,
}: {
  records: GatewayUsageRecord[];
  totals: GatewayUsageTotals | undefined;
  filter: OutcomeFilter;
  page: number;
  onChooseFilter: (filter: OutcomeFilter) => void;
  onPageChange: Dispatch<SetStateAction<number>>;
}) {
  return (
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
              onClick={() => onChooseFilter(option)}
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
              onClick={() => onPageChange((current) => Math.max(0, current - 1))}
              disabled={page === 0}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => onPageChange((current) => current + 1)}
              disabled={(page + 1) * REQUESTS_PER_PAGE >= totals.requests}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
