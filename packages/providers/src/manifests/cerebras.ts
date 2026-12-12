import type { ProviderManifest } from '../manifest.ts';

export const cerebras: ProviderManifest = {
  id: 'cerebras',
  name: 'Cerebras',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.cerebras.ai/v1',
  docsUrl: 'https://inference-docs.cerebras.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
