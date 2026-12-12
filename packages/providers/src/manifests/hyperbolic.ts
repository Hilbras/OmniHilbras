import type { ProviderManifest } from '../manifest.ts';

export const hyperbolic: ProviderManifest = {
  id: 'hyperbolic',
  name: 'Hyperbolic',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.hyperbolic.xyz/v1',
  docsUrl: 'https://docs.hyperbolic.xyz',
  acceptsAnyModel: true,
  capabilities: ['chat', 'streaming'],
  models: [],
};
