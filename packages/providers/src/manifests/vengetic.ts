import type { ProviderManifest } from '../manifest.ts';

/**
 * Vengetic: manifest-only. Indonesian OpenAI-compatible relay. Its free tier is a developer trial: 15 requests/minute, 100/day and one concurrent request.
 */
export const vengetic: ProviderManifest = {
  id: 'vengetic',
  name: 'Vengetic',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.vengetic.biz.id/v1',
  docsUrl: 'https://vengetic.biz.id/login',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
