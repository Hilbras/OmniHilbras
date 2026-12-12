import type { ProviderManifest } from '../manifest.ts';

/**
 * NaraRouter: manifest-only. OpenAI-compatible router at router.bynara.id. Add an API key to serve its models here.
 */
export const nara_router: ProviderManifest = {
  id: 'nara-router',
  name: 'NaraRouter',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://router.bynara.id/v1',
  docsUrl: 'https://router.bynara.id/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
