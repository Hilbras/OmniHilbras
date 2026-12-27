import { providerSlug } from '@omnihilbras/kernel-api/public';
import type { ProviderRecord } from '../../components/ProviderCard';
import { ProviderMark } from '../../components/ProviderMark';
import { connectionBadge, modelResultLimit } from './providers-page-helpers';

export function ModelSearchResults({
  query,
  totalModelMatches,
  modelMatches,
  savedProviderIds,
  onOpenProvider,
}: {
  query: string;
  totalModelMatches: number;
  modelMatches: Map<string, { provider: ProviderRecord; models: string[] }>;
  savedProviderIds: Set<string>;
  onOpenProvider: (providerId: string) => void;
}) {
  return (
    <div
      id="model-search-results"
      role="region"
      aria-label="Model search results"
      className="border-b border-line px-4 py-4 sm:px-5"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold">
          {totalModelMatches > 0
            ? `${totalModelMatches} ${totalModelMatches === 1 ? 'model' : 'models'} across ${modelMatches.size} ${modelMatches.size === 1 ? 'provider' : 'providers'}`
            : 'No matching models'}
        </h3>
        <span className="muted font-mono text-[10px]">searches imported models</span>
      </div>
      {totalModelMatches > 0 ? (
        <ul className="space-y-2.5">
          {[...modelMatches.values()].map(({ provider, models }) => (
            <li key={provider.id} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <ProviderMark
                  logo={provider.logo}
                  initial={provider.initial}
                  color={provider.color}
                  className="h-5 w-5 rounded-md"
                />
                <span className="text-[11px] font-semibold">{provider.name}</span>
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${connectionBadge(provider, savedProviderIds.has(provider.connectionProviderId ?? provider.id)).tone}`}
                >
                  {connectionBadge(provider, savedProviderIds.has(provider.connectionProviderId ?? provider.id)).label}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenProvider(provider.id)}
                  className="ml-auto text-[10px] font-medium text-gold-text transition-opacity hover:opacity-70"
                >
                  Open
                </button>
              </div>
              <ul className="flex flex-wrap gap-1.5 pl-0">
                {models.slice(0, modelResultLimit).map((model) => (
                  <li key={model}>
                    <button
                      type="button"
                      onClick={() => onOpenProvider(provider.id)}
                      title={`${providerSlug(provider.id)}/${model} — open ${provider.name}`}
                      className="max-w-[15rem] truncate rounded-md border border-line bg-bg-soft px-1.5 py-0.5 font-mono text-[10px] text-muted transition-colors hover:border-gold/40 hover:text-text"
                    >
                      {providerSlug(provider.id)}/{model}
                    </button>
                  </li>
                ))}
                {models.length > modelResultLimit && (
                  <li className="muted self-center px-1 font-mono text-[10px]">
                    +{models.length - modelResultLimit} more
                  </li>
                )}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted text-[11px]">
          No imported model matches “{query.trim()}”. Only models from a saved connection are searchable.
        </p>
      )}
    </div>
  );
}
