import type { ProviderManifest } from '../manifest.ts';

export const together: ProviderManifest = {
  id: 'together',
  name: 'Together AI',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.together.xyz/v1',
  docsUrl: 'https://docs.together.ai',
  capabilities: ['chat', 'streaming', 'tools', 'embeddings'],
  acceptsAnyModel: true,
  models: [],
};
