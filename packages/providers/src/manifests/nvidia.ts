import type { ProviderManifest } from '../manifest.ts';

export const nvidia: ProviderManifest = {
  id: 'nvidia',
  name: 'NVIDIA NIM',
  group: 'hosted',
  authType: 'api-key',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  docsUrl: 'https://docs.api.nvidia.com',
  // NVIDIA's model list answers without authentication, so a key check has to send one real request.
  // The catalog was read on 2026-12-08: 32 models, the llama-3.3 seed had been retired (410 Gone).
  probe: { mode: 'completion', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
