import { useEffect, useMemo, useState } from 'react';

/**
 * Page a long list instead of scrolling through it.
 *
 * The item count comes from the loaded data, so a filter that shrinks the list pulls the current page
 * back into range instead of showing an empty page. The full list is still owned by the caller; this
 * only selects the window the page renders.
 */
export function usePagedList<T>(items: T[], pageSize = 24) {
  const [page, setPage] = useState(0);
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, totalPages - 1);
  useEffect(() => {
    if (page !== current) setPage(current);
  }, [current, page]);
  const visible = useMemo(() => items.slice(current * pageSize, (current + 1) * pageSize), [items, current, pageSize]);
  return { page: current, setPage, totalPages, visible, total: items.length, pageSize };
}
