import type { ProviderManifest } from '../manifest.ts';

export const ollama: ProviderManifest = {
  id: 'ollama',
  name: 'Ollama',
  group: 'local',
  authType: 'local',
  baseUrl: 'http://127.0.0.1:11434/v1',
  docsUrl: 'https://ollama.com',
  /** Model-dependent: Ollama's /v1 surface forwards tools for models that declare them. */
  capabilities: ['chat', 'streaming', 'embeddings', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
