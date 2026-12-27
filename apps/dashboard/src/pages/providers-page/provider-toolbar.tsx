import { Search, X } from 'lucide-react';
import type { ProviderCardMode } from '../../components/ProviderCard';
import { type Filter, filterOptions } from './providers-page-helpers';

export function ProviderToolbar({
  query,
  normalizedQuery,
  filter,
  cardMode,
  onQueryChange,
  onFilterChange,
  onCardModeChange,
}: {
  query: string;
  normalizedQuery: string;
  filter: Filter;
  cardMode: ProviderCardMode;
  onQueryChange: (query: string) => void;
  onFilterChange: (filter: Filter) => void;
  onCardModeChange: (mode: ProviderCardMode) => void;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-line p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
      <div>
        <h2 id="provider-list-title" className="text-sm font-semibold">
          All providers
        </h2>
        <p className="muted mt-1 text-xs">Manage connections, inspect health, and add new routes.</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative block">
          <span className="sr-only">Search providers and models</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search providers or models"
            aria-describedby={normalizedQuery ? 'model-search-results' : undefined}
            className="input !h-9 !w-full !py-2 !pl-9 !pr-8 !text-xs sm:!w-64"
          />
          {normalizedQuery && (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              aria-label="Clear search"
              title="Clear search"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted transition-colors hover:text-text"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex overflow-x-auto rounded-lg border border-line bg-bg-soft p-0.5"
            role="tablist"
            aria-label="Filter providers"
          >
            {filterOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filter === option.value}
                onClick={() => onFilterChange(option.value)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[10px] font-medium transition-colors ${filter === option.value ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div
            className="flex rounded-lg border border-line bg-bg-soft p-0.5"
            role="tablist"
            aria-label="Provider card view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={cardMode === 'simple'}
              onClick={() => onCardModeChange('simple')}
              className={`rounded-md px-2.5 py-1.5 text-[10px] font-medium transition-colors ${cardMode === 'simple' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
            >
              Simple
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={cardMode === 'advanced'}
              onClick={() => onCardModeChange('advanced')}
              className={`rounded-md px-2.5 py-1.5 text-[10px] font-medium transition-colors ${cardMode === 'advanced' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
            >
              Advanced
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
