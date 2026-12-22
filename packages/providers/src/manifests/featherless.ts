import type { ProviderManifest } from '../manifest.ts';

/** Featherless: manifest-only. OpenAI-compatible serverless model host. */
export const featherless: ProviderManifest = {
  id: 'featherless',
  name: 'Featherless',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.featherless.ai/v1',
  docsUrl: 'https://featherless.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
