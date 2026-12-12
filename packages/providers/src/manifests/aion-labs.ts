import type { ProviderManifest } from '../manifest.ts';

/**
 * Aion Labs: manifest-only. OpenAI-compatible API for the Aion model family, built for long-form roleplay, storytelling and production writing. Key from the Aion Labs dashboard.
 */
export const aion_labs: ProviderManifest = {
  id: 'aion-labs',
  name: 'Aion Labs',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.aionlabs.ai/v1',
  docsUrl: 'https://www.aionlabs.ai/app/api-keys/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
