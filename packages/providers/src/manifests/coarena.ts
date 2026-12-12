import type { ProviderManifest } from '../manifest.ts';

/**
 * Coarena: manifest-only. OpenAI-compatible gateway to 22 models (Claude, GPT, Gemini, Grok, Kimi, Qwen, DeepSeek and more) with a free daily allowance paid by Coarena.
 */
export const coarena: ProviderManifest = {
  id: 'coarena',
  name: 'Coarena',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://coarena.ai/api/v1',
  docsUrl: 'https://coarena.ai/account/api',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
