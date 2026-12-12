import type { ProviderManifest } from '../manifest.ts';

export const perplexity: ProviderManifest = {
  id: 'perplexity',
  name: 'Perplexity',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.perplexity.ai',
  docsUrl: 'https://docs.perplexity.ai',
  capabilities: ['chat', 'streaming'],
  acceptsAnyModel: true,
  models: [],
};
