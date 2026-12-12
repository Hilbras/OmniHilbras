import type { ProviderManifest } from '../manifest.ts';

/**
 * 100milionseek: manifest-only. Free OpenAI-compatible inference for deepseek-v4.1-flash-free: one model, streaming and tools, 100M tokens per account per day.
 */
export const _100milionseek: ProviderManifest = {
  id: '100milionseek',
  name: '100milionseek',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://100milionseek.top/v1',
  docsUrl: 'https://100milionseek.top/dashboard',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
