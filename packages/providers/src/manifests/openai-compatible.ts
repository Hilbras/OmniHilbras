import type { ProviderManifest } from '../manifest.ts';

/**
 * A custom OpenAI-compatible endpoint. The manifest base URL is only a placeholder: the connection
 * stores the endpoint the operator typed, and routing/probes use that value.
 */
export const openaiCompatible: ProviderManifest = {
  id: 'openai-compatible',
  name: 'OpenAI-Compatible',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'http://127.0.0.1:8000/v1',
  docsUrl: 'https://platform.openai.com/docs/api-reference',
  capabilities: ['chat', 'streaming', 'tools', 'vision'],
  acceptsAnyModel: true,
  models: [],
};
