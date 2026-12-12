import type { ProviderManifest } from '../manifest.ts';

/**
 * xKiro: manifest-only. One API key for 90+ models from 16 providers, through OpenAI- or Anthropic-compatible requests. Key from xkiro.com; 40+ models are listed as free.
 */
export const xkiro: ProviderManifest = {
  id: 'xkiro',
  name: 'xKiro',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.xkiro.com/v1',
  docsUrl: 'https://api.xkiro.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
