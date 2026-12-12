import type { ProviderManifest } from '../manifest.ts';

export const sambanova: ProviderManifest = {
  id: 'sambanova',
  name: 'SambaNova',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.sambanova.ai/v1',
  docsUrl: 'https://docs.sambanova.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
