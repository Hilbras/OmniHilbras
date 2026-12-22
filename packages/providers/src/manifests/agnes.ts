import type { ProviderManifest } from '../manifest.ts';

/**
 * Agnes (free tier): manifest-only. The free-tier card for the same Agnes hub as `agnes-ai`.
 *
 * 9router lists both ids; this one groups the free tier rather than the paid API-key card so a
 * person who wants the free lane finds it in the Free Tier section.
 */
export const agnes: ProviderManifest = {
  id: 'agnes',
  name: 'Agnes (Free Tier)',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://apihub.agnes-ai.com/v1',
  docsUrl: 'https://platform.agnes-ai.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
