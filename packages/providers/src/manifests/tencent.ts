import type { ProviderManifest } from '../manifest.ts';

/** Tencent Hunyuan: manifest-only. OpenAI-compatible endpoint of Tencent's Hunyuan API. */
export const tencent: ProviderManifest = {
  id: 'tencent',
  name: 'Tencent Hunyuan',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
  docsUrl: 'https://cloud.tencent.com/document/product/1729',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
