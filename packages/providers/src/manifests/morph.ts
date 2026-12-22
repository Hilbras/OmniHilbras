import type { ProviderManifest } from '../manifest.ts';

/** Morph: manifest-only. OpenAI-compatible chat at api.morphllm.com. */
export const morph: ProviderManifest = {
  id: 'morph',
  name: 'Morph',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.morphllm.com/v1',
  docsUrl: 'https://docs.morphllm.com',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
