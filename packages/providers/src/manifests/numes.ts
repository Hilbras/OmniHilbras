import type { ProviderManifest } from '../manifest.ts';

/**
 * Numes: manifest-only. An inference marketplace behind one OpenAI-compatible API: a single key reaches frontier APIs, OpenRouter and independent providers serving Ollama, vLLM or llama.cpp, with each request routed by live price, speed and reliability. **Paid per request** from a USD or BTC balance, and the balance must cover a request's cost hold before it runs — unlike the genuinely free cards in this group.
 */
export const numes: ProviderManifest = {
  id: 'numes',
  name: 'Numes',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.numes.ai/api/v1',
  docsUrl: 'https://numes.ai/dashboard/keys',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
