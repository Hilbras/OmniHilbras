import type { ProviderManifest } from '../manifest.ts';

/** Volcengine Ark: manifest-only. ByteDance's Ark coding-plan OpenAI-compatible endpoint. */
export const volcengineArk: ProviderManifest = {
  id: 'volcengine-ark',
  name: 'Volcengine Ark',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
  docsUrl: 'https://www.volcengine.com/docs/82379',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
