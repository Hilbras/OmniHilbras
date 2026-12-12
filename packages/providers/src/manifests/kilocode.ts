import type { ProviderManifest } from '../manifest.ts';

/**
 * Kilo Code: OAuth through its custom device flow, then an OpenAI-compatible gateway.
 *
 * The chat path is `<baseUrl>/chat/completions`; the catalog lives beside it at `/api/gateway/models`,
 * which is why the manifest names `modelsUrl` separately.
 */
export const kilocode: ProviderManifest = {
  id: 'kilocode',
  name: 'Kilo Code',
  group: 'oauth',
  authType: 'oauth',
  baseUrl: 'https://api.kilo.ai/api/openrouter',
  modelsUrl: 'https://api.kilo.ai/api/gateway/models',
  docsUrl: 'https://kilocode.ai',
  probe: { mode: 'models' },
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
