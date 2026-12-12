import type { ProviderManifest } from '../manifest.ts';

export const vllm: ProviderManifest = {
  id: 'vllm',
  name: 'vLLM',
  group: 'local',
  authType: 'local',
  baseUrl: 'http://127.0.0.1:8000/v1',
  docsUrl: 'https://docs.vllm.ai',
  acceptsAnyModel: true,
  /** Model-dependent: vLLM forwards tools when the served model's chat template supports them. */
  capabilities: ['chat', 'streaming', 'tools'],
  models: [],
};
