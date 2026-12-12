import type { ProviderManifest } from '../manifest.ts';

export const openai: ProviderManifest = {
  id: 'openai',
  name: 'OpenAI',
  aliases: ['gpt'],
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.openai.com/v1',
  docsUrl: 'https://platform.openai.com/docs',
  capabilities: ['chat', 'streaming', 'tools', 'vision', 'reasoning', 'embeddings', 'images', 'audio', 'responses'],
  acceptsAnyModel: true,
  models: [],
};
