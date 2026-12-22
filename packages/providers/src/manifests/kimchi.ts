import type { ProviderManifest } from '../manifest.ts';

/** Kimchi: manifest-only. OpenAI-compatible endpoint that spells its base path `openai/v1`. */
export const kimchi: ProviderManifest = {
  id: 'kimchi',
  name: 'Kimchi',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://llm.kimchi.dev/openai/v1',
  docsUrl: 'https://kimchi.dev',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
