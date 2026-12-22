import type { ProviderManifest } from '../manifest.ts';

/** SenseNova (China): manifest-only. SenseTime's OpenAI-compatible token endpoint. */
export const sensenova: ProviderManifest = {
  id: 'sensenova',
  name: 'SenseNova',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://token.sensenova.cn/v1',
  docsUrl: 'https://platform.sensenova.cn',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
