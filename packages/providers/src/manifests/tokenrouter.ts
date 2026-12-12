import type { ProviderManifest } from '../manifest.ts';

/**
 * TokenRouter: manifest-only. OpenAI-compatible gateway over vendor-namespaced models from OpenAI, Anthropic, Google, DeepSeek, Qwen, Kimi, GLM and xAI. Model ids keep their vendor prefix, so route to this card with tkr/; its catalog refuses an unauthenticated read, so a key check is real.
 */
export const tokenrouter: ProviderManifest = {
  id: 'tokenrouter',
  name: 'TokenRouter',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.tokenrouter.com/v1',
  docsUrl: 'https://www.tokenrouter.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
