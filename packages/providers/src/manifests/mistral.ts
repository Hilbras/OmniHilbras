import type { ProviderManifest } from '../manifest.ts';

export const mistral: ProviderManifest = {
  id: 'mistral',
  name: 'Mistral',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.mistral.ai/v1',
  docsUrl: 'https://docs.mistral.ai',
  capabilities: ['chat', 'streaming', 'tools', 'embeddings'],
  acceptsAnyModel: true,
  models: [],
};
