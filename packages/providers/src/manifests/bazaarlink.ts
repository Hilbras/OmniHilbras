import type { ProviderManifest } from '../manifest.ts';

/** BazaarLink: manifest-only. OpenAI-compatible relay at bazaarlink.ai. */
export const bazaarlink: ProviderManifest = {
  id: 'bazaarlink',
  name: 'BazaarLink',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://bazaarlink.ai/api/v1',
  docsUrl: 'https://bazaarlink.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
