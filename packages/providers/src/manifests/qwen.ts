import type { ProviderManifest } from '../manifest.ts';

/**
 * Qwen: manifest-only. Alibaba Cloud Qwen models through the DashScope OpenAI-compatible mode.
 */
export const qwen: ProviderManifest = {
  id: 'qwen',
  name: 'Qwen',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  docsUrl: 'https://dashscope.console.aliyun.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
