import type { ProviderManifest } from '../manifest.ts';

export const groq: ProviderManifest = {
  id: 'groq',
  name: 'Groq',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://api.groq.com/openai/v1',
  docsUrl: 'https://console.groq.com/docs',
  capabilities: ['chat', 'streaming', 'tools', 'audio'],
  acceptsAnyModel: true,
  models: [],
};
