import type { ProviderManifest } from '../manifest.ts';

/**
 * AnyRouter: manifest-only. Free-credit OpenAI-compatible relay; migrating in is swapping the base URL and using an sk-ar- key from anyrouter.dev.
 */
export const anyrouter: ProviderManifest = {
  id: 'anyrouter',
  name: 'AnyRouter',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://anyrouter.dev/api/v1',
  docsUrl: 'https://anyrouter.dev/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
