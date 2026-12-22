import type { ProviderManifest } from '../manifest.ts';

/** LLM7: manifest-only. OpenAI-compatible relay at api.llm7.io. */
export const llm7: ProviderManifest = {
  id: 'llm7',
  name: 'LLM7',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.llm7.io/v1',
  docsUrl: 'https://llm7.io',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
