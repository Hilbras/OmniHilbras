import type { ProviderManifest } from '../manifest.ts';

/**
 * Z.ai GLM Coding: manifest-only. A paid Z.ai coding-plan API key on Z.ai’s OpenAI-compatible chat endpoint. This is a separate product from the ZCode Start Plan subscription (`zcode`) and from a CLI sign-in; the key is kept in the gateway vault and sent only to api.z.ai. Check cannot prove a pasted key from a public catalog.
 */
export const glm: ProviderManifest = {
  id: 'glm',
  name: 'Z.ai GLM Coding',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.z.ai/api/coding/paas/v4',
  docsUrl: 'https://api.z.ai/api/coding/paas/v4',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
