import type { ProviderManifest } from '../manifest.ts';

/** Baidu Qianfan: manifest-only. Qianfan v2 OpenAI-compatible chat. */
export const baidu: ProviderManifest = {
  id: 'baidu',
  name: 'Baidu Qianfan',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://qianfan.baidubce.com/v2',
  docsUrl: 'https://cloud.baidu.com/doc/qianfan-api',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
