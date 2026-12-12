import type { ProviderManifest } from '../manifest.ts';

export const deepseek: ProviderManifest = {
  id: 'deepseek',
  name: 'DeepSeek',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.deepseek.com/v1',
  docsUrl: 'https://api-docs.deepseek.com',
  capabilities: ['chat', 'streaming', 'tools', 'reasoning'],
  acceptsAnyModel: true,
  models: [],
};
