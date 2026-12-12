import type { ProviderManifest } from '../manifest.ts';

/**
 * Tiarina: manifest-only. OpenAI-compatible gateway with a free tier on selected models. Key from the Tiarina dashboard.
 */
export const tiarina: ProviderManifest = {
  id: 'tiarina',
  name: 'Tiarina',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://ai.tiarina.cloud/v1',
  docsUrl: 'https://ai.tiarina.cloud/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
