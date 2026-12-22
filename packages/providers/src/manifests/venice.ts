import type { ProviderManifest } from '../manifest.ts';

/** Venice AI: manifest-only. OpenAI-compatible chat from api.venice.ai. */
export const venice: ProviderManifest = {
  id: 'venice',
  name: 'Venice AI',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.venice.ai/api/v1',
  docsUrl: 'https://docs.venice.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
