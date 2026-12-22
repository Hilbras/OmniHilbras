import type { ProviderManifest } from '../manifest.ts';

/** API Airforce: manifest-only. OpenAI-compatible relay at api.airforce. */
export const apiAirforce: ProviderManifest = {
  id: 'api-airforce',
  name: 'API Airforce',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.airforce/v1',
  docsUrl: 'https://api.airforce',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
