import type { ProviderManifest } from '../manifest.ts';

export const fireworks: ProviderManifest = {
  id: 'fireworks',
  name: 'Fireworks AI',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.fireworks.ai/inference/v1',
  docsUrl: 'https://docs.fireworks.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
