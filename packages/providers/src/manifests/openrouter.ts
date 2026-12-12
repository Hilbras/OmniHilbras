import type { ProviderManifest } from '../manifest.ts';

export const openrouter: ProviderManifest = {
  id: 'openrouter',
  name: 'OpenRouter',
  aliases: ['or'],
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://openrouter.ai/api/v1',
  docsUrl: 'https://openrouter.ai/docs',
  /**
   * OpenRouter publishes `/models` without authentication, so a list-only probe accepts any key.
   * One tiny completion with a cheap model is the honest check; the catalog is fetched alongside it.
   */
  probe: { mode: 'completion', model: 'openai/gpt-4o-mini' },
  acceptsAnyModel: true,
  capabilities: ['chat', 'streaming', 'tools', 'vision', 'files', 'audio', 'video'],
  models: [],
};
