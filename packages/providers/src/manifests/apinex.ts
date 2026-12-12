import type { ProviderManifest } from '../manifest.ts';

/**
 * APInex: manifest-only. One API key for OpenAI-compatible models, web research, Twitter/X and voice, with a single token balance. Key from apinex.bond.
 */
export const apinex: ProviderManifest = {
  id: 'apinex',
  name: 'APInex',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.apinex.bond/v1',
  docsUrl: 'https://api.apinex.bond/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
