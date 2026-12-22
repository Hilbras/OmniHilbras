import type { ProviderManifest } from '../manifest.ts';

/**
 * OpenCode Zen: manifest-only. The API-key lane of OpenCode's Zen gateway.
 *
 * Distinct from `opencode` (the Zen OAuth/free lane, which needs the `x-opencode-session` header and
 * a subscription) and `opencode-go` (the Go subscription). A Zen API key works without either.
 */
export const opencodeZen: ProviderManifest = {
  id: 'opencode-zen',
  name: 'OpenCode Zen (API key)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://opencode.ai/zen/v1',
  docsUrl: 'https://opencode.ai/docs/zen',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
