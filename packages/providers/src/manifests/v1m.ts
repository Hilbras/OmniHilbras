import type { ProviderManifest } from '../manifest.ts';

/** V1M: manifest-only. OpenAI-compatible relay whose base path ends in `systemone`. */
export const v1m: ProviderManifest = {
  id: 'v1m',
  name: 'V1M',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://v1m.ir/v1/systemone',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
