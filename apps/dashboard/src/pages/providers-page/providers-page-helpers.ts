import { type NewProvider, providerOptions } from '../../components/AddProviderModal';
import type { ProviderGroup, ProviderRecord, ProviderStatus } from '../../components/ProviderCard';
import { providerCatalog } from '../../data/providers';
import { customOption } from '../../lib/providerOptions';
import { badgeTone } from '../../ui/primitives';

export type Filter = 'all' | 'connected' | 'attention' | 'available';

export const filterOptions: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'connected', label: 'Connected' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'available', label: 'Available' },
];

export function matchesStatus(status: ProviderStatus, filter: Filter) {
  if (filter === 'all') return true;
  return status === filter;
}

export function groupForNewProvider(providerId: string, auth: string): ProviderGroup {
  if (providerId === 'custom') return 'custom';
  // The card's own group decides where a newly saved connection appears. This used to be a chain of
  // per-provider exceptions — `mistral` was the one that said `free-tier` — so a provider the catalog
  // regrouped kept landing in the old section until someone remembered to edit this function too.
  const catalogGroup = providerCatalog.find((item) => item.id === providerId)?.group;
  if (catalogGroup) return catalogGroup;
  if (auth === 'No key') return 'local';
  if (auth === 'OAuth') return 'oauth';
  return 'api-key';
}

/**
 * A card for a provider that has NOT been saved to the gateway.
 *
 * Every field here is a placeholder, because there is nothing to measure yet:
 *   - `status: 'available'`, not `'connected'` — the gateway has no record of this provider,
 *   - `health: 0` — no probe has run,
 *   - `lastUsed: 'never'` — no request has been sent through it,
 *   - `models: '—'` — the model list comes from the provider, not from us.
 *
 * The previous version of this function claimed `connected`, `100`, and `'just now'` for a credential
 * that had never left the browser. `tests/provider-card-merge.test.js` could not catch it: that suite
 * asserts the merge with a *connection*, and this path never had one.
 */
export function recordForUnsavedProvider(newProvider: NewProvider, index = 0): ProviderRecord {
  const option = providerOptions.find((item) => item.id === newProvider.providerId) ?? customOption();
  return {
    id: `${option.id}-${Date.now()}-${index}`,
    catalogId: option.id,
    name: newProvider.name,
    description: option.description,
    category:
      option.id === 'custom' ? 'Custom endpoint' : option.auth === 'No key' ? 'Local runtime' : 'New connection',
    group: groupForNewProvider(option.id, option.auth),
    status: 'available',
    auth: option.auth,
    models: '—',
    latency: '—',
    requests: '0',
    lastUsed: 'never',
    health: 0,
    color: option.color,
    initial: option.initial,
    logo: option.logo,
    endpoint: newProvider.endpoint,
    modelList: [],
  };
}

/** How many matching model IDs to list per provider before summarising. */
export const modelResultLimit = 12;

/** `serving` only when health agrees; a saved connection is never "not connected". */
export function connectionBadge(provider: ProviderRecord, saved: boolean) {
  if (provider.status === 'connected')
    return { label: 'serving', tone: 'border-success/30 bg-success/10 text-success' };
  if (saved) return { label: 'saved · needs attention', tone: badgeTone.warn };
  return { label: 'not connected', tone: 'border-line bg-bg-soft text-muted' };
}
