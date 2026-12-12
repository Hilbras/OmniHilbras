import type { ProviderManifest } from '../manifest.ts';

/**
 * OpenCode Zen: manifest-only. Curated gateway from the OpenCode team. Sign in at opencode.ai/auth for a key; you are charged per request.
 */
export const opencode: ProviderManifest = {
  id: 'opencode',
  name: 'OpenCode Zen',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://opencode.ai/zen/v1',
  docsUrl: 'https://opencode.ai/auth',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
