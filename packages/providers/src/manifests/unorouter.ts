import type { ProviderManifest } from '../manifest.ts';

/**
 * UnoRouter: manifest-only. One key over OpenAI, Anthropic, Google, DeepSeek, Moonshot, Zhipu and Qwen models through an OpenAI-compatible endpoint.
 */
export const unorouter: ProviderManifest = {
  id: 'unorouter',
  name: 'UnoRouter',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.unorouter.com/v1',
  docsUrl: 'https://api.unorouter.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
