import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Previous / page counter / next, for lists that would otherwise be a long scroll. The counter is
 * the list's own count, not a stored estimate.
 */
export function PaginationBar({
  page,
  totalPages,
  total,
  pageSize,
  onChange,
  label = 'items',
}: {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  onChange: (page: number) => void;
  label?: string;
}) {
  if (total <= pageSize) return null;
  const first = page * pageSize + 1;
  const last = Math.min(total, (page + 1) * pageSize);
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
      <p className="muted text-[11px] tabular-nums">
        {first}–{last} of {total} {label}
      </p>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onChange(Math.max(0, page - 1))}
          disabled={page === 0}
          className="btn-ghost !px-2.5 !py-1.5 !text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
          aria-label="Previous page"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Previous
        </button>
        <span className="muted px-1 text-[11px] tabular-nums">
          {page + 1} / {totalPages}
        </span>
        <button
          type="button"
          onClick={() => onChange(Math.min(totalPages - 1, page + 1))}
          disabled={page >= totalPages - 1}
          className="btn-ghost !px-2.5 !py-1.5 !text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
          aria-label="Next page"
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
