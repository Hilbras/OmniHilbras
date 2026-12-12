import type { ProviderManifest } from '../manifest.ts';

export const anthropic: ProviderManifest = {
  id: 'anthropic',
  name: 'Anthropic',
  aliases: ['claude'],
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.anthropic.com/v1',
  wire: 'anthropic-messages',
  docsUrl: 'https://docs.anthropic.com',
  capabilities: ['chat', 'streaming', 'tools', 'vision', 'reasoning'],
  acceptsAnyModel: true,
  models: [],
};
