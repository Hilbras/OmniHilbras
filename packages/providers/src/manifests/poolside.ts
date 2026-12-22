import type { ProviderManifest } from '../manifest.ts';

/** Poolside: manifest-only. OpenAI-compatible inference at inference.poolside.ai. */
export const poolside: ProviderManifest = {
  id: 'poolside',
  name: 'Poolside',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://inference.poolside.ai/v1',
  docsUrl: 'https://poolside.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
