import type { ProviderManifest } from '../manifest.ts';

/**
 * Kilo Gateway: manifest-only. The API-key lane of Kilo's gateway.
 *
 * Distinct from `kilocode`, which signs in with Kilo's device flow and reads
 * `/api/gateway/models`; this card takes a gateway key and uses the plain chat path.
 */
export const kiloGateway: ProviderManifest = {
  id: 'kilo-gateway',
  name: 'Kilo Gateway',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.kilo.ai/api/gateway',
  modelsUrl: 'https://api.kilo.ai/api/gateway/models',
  docsUrl: 'https://kilocode.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
