import type { ProviderManifest } from '../manifest.ts';

/**
 * Grok: manifest-only. xAI Grok models through the OpenAI-compatible endpoint.
 */
export const grok: ProviderManifest = {
  id: 'grok',
  name: 'Grok',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.x.ai/v1',
  docsUrl: 'https://console.x.ai/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
