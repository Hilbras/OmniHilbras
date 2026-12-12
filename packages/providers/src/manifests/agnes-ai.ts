import type { ProviderManifest } from '../manifest.ts';

/**
 * Agnes AI: manifest-only. Free multimodal platform (text, image, video) behind one OpenAI-compatible API from the Agnes team. Key from platform.agnes-ai.com.
 */
export const agnes_ai: ProviderManifest = {
  id: 'agnes-ai',
  name: 'Agnes AI',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://apihub.agnes-ai.com/v1',
  docsUrl: 'https://platform.agnes-ai.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
