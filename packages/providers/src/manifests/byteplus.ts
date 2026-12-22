import type { ProviderManifest } from '../manifest.ts';

/** BytePlus: manifest-only. The international Volcengine Ark (coding plan) endpoint. */
export const byteplus: ProviderManifest = {
  id: 'byteplus',
  name: 'BytePlus',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/coding/v3',
  docsUrl: 'https://docs.byteplus.com/en/docs/ModelArk',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
