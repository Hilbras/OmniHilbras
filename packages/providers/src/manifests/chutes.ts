import type { ProviderManifest } from '../manifest.ts';

/** Chutes AI: manifest-only. OpenAI-compatible LLM gateway at llm.chutes.ai. */
export const chutes: ProviderManifest = {
  id: 'chutes',
  name: 'Chutes AI',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://llm.chutes.ai/v1',
  docsUrl: 'https://chutes.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
