/**
 * Loading shapes.
 *
 * One generic skeleton is why every route looked like the same three grey blocks. A page that knows
 * its own layout should say that shape; this module is the one place the shimmer and the
 * reduced-motion rule live.
 *
 * The shimmer is a moving highlight, not `animate-pulse`: a pulse changes the whole block's opacity,
 * which on a card grid reads as flicker, while the highlight travels across the shape and leaves the
 * layout calm. `.skeleton` owns the gradient and keyframes in `index.css`.
 */
import type { CSSProperties } from 'react';

export function Skeleton({ className = '', style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden="true" className={`skeleton rounded-md ${className}`} style={style} />;
}

/** A paragraph: one full line plus shorter ones, so the shape does not read as three identical bars. */
export function SkeletonText({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className={`h-3 ${index === lines - 1 ? 'w-2/3' : index % 2 === 0 ? 'w-full' : 'w-5/6'}`}
        />
      ))}
    </div>
  );
}

/** Rows in a card or table. The first bar is a narrower header; the rest stand in for records. */
export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4" aria-busy="true">
      <Skeleton className="h-3 w-24" />
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="h-8 flex-1" />
          <Skeleton className="hidden h-8 w-28 sm:block" />
        </div>
      ))}
    </div>
  );
}

/** Card-shaped records — a list of accounts, MCP servers or prompts rather than table rows. */
export function CardSkeletons({ count = 3, className = '' }: { count?: number; className?: string }) {
  return (
    <div className={`space-y-3 ${className}`} aria-busy="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="card space-y-3 p-4">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-4 rounded-full" />
            <Skeleton className="h-4 w-40 max-w-[60%]" />
            <Skeleton className="ml-auto h-3 w-20" />
          </div>
          <SkeletonText lines={2} />
        </div>
      ))}
    </div>
  );
}

/** A grid of summary cards, for the top of a page that is still reading the gateway. */
export function MetricSkeletons({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4" aria-busy="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="card flex items-center gap-3 p-4">
          <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A chart box: axis bars and a block, so the height does not jump when the real chart arrives. */
export function ChartSkeleton({ className = 'h-72' }: { className?: string }) {
  return (
    <div className={`flex items-end gap-2 p-4 ${className}`} aria-busy="true">
      <Skeleton className="h-full w-2" />
      {[62, 78, 54, 88, 70, 95, 60, 82, 66, 90, 58, 74].map((height, index) => (
        // Deterministic heights keep the row of bars from looking like a random glitch on every poll.
        <Skeleton key={index} className="flex-1" style={{ height: `${height}%` }} />
      ))}
    </div>
  );
}
