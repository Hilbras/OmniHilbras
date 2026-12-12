import type { ProviderManifest } from '../manifest.ts';

/**
 * Zro: manifest-only. Zro relay by the Moonmath team. Its API surface is not publicly documented — the endpoint below is the conventional guess, and the save dialog lets you edit it if yours differs.
 */
export const zro: ProviderManifest = {
  id: 'zro',
  name: 'Zro',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://zro.moonmath.ai/v1',
  docsUrl: 'https://zro.moonmath.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
