import type { ProviderManifest } from '../manifest.ts';

/**
 * OpenCode Go: manifest-only. The OpenCode team’s subscription lane: a flat monthly plan over the same gateway, keyed from opencode.ai/auth.
 */
export const opencode_go: ProviderManifest = {
  id: 'opencode-go',
  name: 'OpenCode Go',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://opencode.ai/zen/go/v1',
  docsUrl: 'https://opencode.ai/auth',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
