import type { ProviderManifest } from '../manifest.ts';

/**
 * Grok: manifest-only. xAI Grok models through the OpenAI-compatible endpoint.
 *
 * `xai` is the same platform (9router's id for it): connections migrated from v4 were rewritten to
 * `grok`, and the alias keeps the 9router id resolvable for old configs.
 */
export const grok: ProviderManifest = {
  id: 'grok',
  name: 'Grok',
  aliases: ['xai'],
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.x.ai/v1',
  docsUrl: 'https://console.x.ai/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
