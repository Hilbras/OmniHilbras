import type { ProviderManifest } from '../manifest.ts';

/**
 * Cohere: manifest-only. Cohere's OpenAI-compatible chat endpoint (`/v1/chat/completions`), which
 * is the v2 compatibility layer rather than the native `/v2/chat` shape.
 */
export const cohere: ProviderManifest = {
  id: 'cohere',
  name: 'Cohere',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.cohere.ai/v1',
  docsUrl: 'https://docs.cohere.com',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
