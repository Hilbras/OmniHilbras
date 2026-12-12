import type { ProviderManifest } from '../manifest.ts';

export const deepinfra: ProviderManifest = {
  id: 'deepinfra',
  name: 'DeepInfra',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  docsUrl: 'https://deepinfra.com/docs',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
