import type { ProviderManifest } from '../manifest.ts';

/**
 * MiniMax: manifest-only. MiniMax Coding API keys on the global endpoint, OpenAI-compatible.
 *
 * Distinct from `minimax-code` / `minimax-code-global`, which are the MiniMax *Code* OAuth cards.
 * This one is the plain API-key lane a person gets from the MiniMax platform console.
 */
export const minimax: ProviderManifest = {
  id: 'minimax',
  name: 'MiniMax',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.minimax.io/v1',
  docsUrl: 'https://platform.minimax.io/docs',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
