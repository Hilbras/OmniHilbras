import type { GatewayUsage, GatewayUsageTotals } from '../../lib/gatewayClient';
import { PERIODS, type Period } from '../usage-parts';

export function UsageStatus({
  period,
  totals,
  keyFilter,
  modelFilter,
  showingCount,
  newestRecordAt,
  retained,
}: {
  period: Period;
  totals: GatewayUsageTotals | undefined;
  keyFilter: string;
  modelFilter: string;
  showingCount: number | undefined;
  newestRecordAt: string | undefined;
  retained: GatewayUsage['retained'];
}) {
  return (
    <>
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
        {showingCount !== undefined ? ` · showing ${showingCount}` : ''}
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
    </>
  );
}
