import type { ProviderManifest } from '../manifest.ts';

/**
 * MiMo Code: manifest-only. Xiaomi MiMo’s free OpenAI-compatible chat endpoint. A saved key is sent only to api.xiaomimimo.com. Check cannot prove a pasted key from a public free catalog.
 */
export const mimo_free: ProviderManifest = {
  id: 'mimo-free',
  name: 'MiMo Code',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.xiaomimimo.com/v1',
  docsUrl: 'https://api.xiaomimimo.com/v1',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
