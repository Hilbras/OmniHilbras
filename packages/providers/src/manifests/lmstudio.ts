import type { ProviderManifest } from '../manifest.ts';

export const lmstudio: ProviderManifest = {
  id: 'lmstudio',
  name: 'LM Studio',
  group: 'local',
  authType: 'local',
  baseUrl: 'http://127.0.0.1:1234/v1',
  docsUrl: 'https://lmstudio.ai/docs',
  acceptsAnyModel: true,
  /** Model-dependent: LM Studio passes tools through for models whose chat template supports them. */
  capabilities: ['chat', 'streaming', 'tools'],
  models: [],
};
