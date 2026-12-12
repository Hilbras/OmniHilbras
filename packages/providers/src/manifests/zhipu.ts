import type { ProviderManifest } from '../manifest.ts';

export const zhipu: ProviderManifest = {
  id: 'zhipu',
  name: 'Zhipu AI',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  docsUrl: 'https://open.bigmodel.cn/dev/api',
  capabilities: ['chat', 'streaming', 'tools', 'vision'],
  acceptsAnyModel: true,
  models: [],
};
