import type { ProviderManifest } from '../manifest.ts';

/** Synthetic: manifest-only. OpenAI-compatible endpoint that spells its base path `openai/v1`. */
export const synthetic: ProviderManifest = {
  id: 'synthetic',
  name: 'Synthetic',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.synthetic.new/openai/v1',
  docsUrl: 'https://synthetic.new',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
