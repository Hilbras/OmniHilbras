import type { ProviderManifest } from '../manifest.ts';

/**
 * SiliconFlow: manifest-only. SiliconFlow model serving over its OpenAI-compatible endpoint. The key is kept in the gateway vault and sent only to siliconflow.com.
 */
export const siliconflow: ProviderManifest = {
  id: 'siliconflow',
  name: 'SiliconFlow',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.siliconflow.com/v1',
  docsUrl: 'https://cloud.siliconflow.com/account/ak',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
