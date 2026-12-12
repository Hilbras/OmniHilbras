import type { ProviderManifest } from '../manifest.ts';

/**
 * TokenHarbor: manifest-only. Unified OpenAI-compatible gateway for GPT, Claude, Gemini and DeepSeek. Key from tokenharbor.ai/dashboard; selected models have a standing free tier.
 */
export const tokenharbor: ProviderManifest = {
  id: 'tokenharbor',
  name: 'TokenHarbor',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://tokenharbor.ai/v1',
  docsUrl: 'https://tokenharbor.ai/dashboard',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
