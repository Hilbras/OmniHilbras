import type { ProviderManifest } from '../manifest.ts';

export const moonshot: ProviderManifest = {
  id: 'moonshot',
  name: 'Moonshot',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.moonshot.cn/v1',
  docsUrl: 'https://platform.moonshot.cn/docs',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
