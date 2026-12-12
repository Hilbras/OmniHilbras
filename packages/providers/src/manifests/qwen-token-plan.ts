import type { ProviderManifest } from '../manifest.ts';

/**
 * Qwen (Token Plan): manifest-only. Alibaba Cloud Qwen models through the QwenCloud Token Plan OpenAI-compatible mode.
 */
export const qwen_token_plan: ProviderManifest = {
  id: 'qwen-token-plan',
  name: 'Qwen (Token Plan)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
  docsUrl: 'https://console.qwencloud.com/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
