import type { ProviderManifest } from '../manifest.ts';

export const gemini: ProviderManifest = {
  id: 'gemini',
  name: 'Google Gemini',
  aliases: ['google'],
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  wire: 'gemini',
  docsUrl: 'https://ai.google.dev',
  capabilities: ['chat', 'streaming', 'tools', 'vision', 'reasoning', 'embeddings'],
  acceptsAnyModel: true,
  models: [],
};
