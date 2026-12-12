import type { ProviderManifest } from '../manifest.ts';

export const novita: ProviderManifest = {
  id: 'novita',
  name: 'Novita AI',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.novita.ai/v3/openai',
  docsUrl: 'https://novita.ai/docs',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
