import type { ProviderManifest } from '../manifest.ts';

export const nebius: ProviderManifest = {
  id: 'nebius',
  name: 'Nebius',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.studio.nebius.com/v1',
  docsUrl: 'https://docs.nebius.com/studio/inference',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
