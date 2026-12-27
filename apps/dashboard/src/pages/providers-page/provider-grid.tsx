import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  type ProviderCardMode,
  type ProviderGroup,
  type ProviderRecord,
  providerGroupBadges,
  providerGroupLabels,
} from '../../components/ProviderCard';

export function ProviderGrid({
  groupedProviders,
  cardMode,
  normalizedQuery,
  query,
  renderProviderCard,
}: {
  groupedProviders: Array<{ group: ProviderGroup; providers: ProviderRecord[] }>;
  cardMode: ProviderCardMode;
  normalizedQuery: string;
  query: string;
  renderProviderCard: (provider: ProviderRecord, index?: number) => ReactNode;
}) {
  return groupedProviders.length > 0 ? (
    <div className="space-y-6 p-4 sm:p-5">
      {groupedProviders.map(({ group, providers: grouped }) => (
        <section key={group} aria-labelledby={`provider-group-${group}`}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 id={`provider-group-${group}`} className="flex items-center gap-2 text-sm font-semibold">
              {providerGroupLabels[group]}
              {providerGroupBadges[group] && (
                <span className="rounded-full border border-gold/30 bg-gold-soft px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-gold-text">
                  {providerGroupBadges[group]}
                </span>
              )}
            </h3>
            <span className="muted font-mono text-[10px]">
              {grouped.length} {grouped.length === 1 ? 'provider' : 'providers'}
            </span>
          </div>
          <div
            className={`grid gap-3 ${cardMode === 'simple' ? 'grid-cols-[repeat(auto-fit,minmax(272px,1fr))] xl:grid-cols-4' : 'grid-cols-[repeat(auto-fit,minmax(320px,1fr))] xl:grid-cols-3 2xl:grid-cols-4'}`}
          >
            {grouped.map((provider, index) => renderProviderCard(provider, index))}
          </div>
        </section>
      ))}
    </div>
  ) : (
    <div className="px-5 py-14 text-center">
      <Search className="mx-auto h-7 w-7 text-muted" aria-hidden="true" />
      <p className="mt-3 text-sm font-semibold">No providers found</p>
      <p className="muted mt-1 text-xs">
        {normalizedQuery ? `Nothing matches “${query.trim()}”.` : 'Try a different status filter.'}
      </p>
    </div>
  );
}
