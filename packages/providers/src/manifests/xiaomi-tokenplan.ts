import type { ProviderManifest } from '../manifest.ts';

/** Xiaomi MiMo Token Plan: manifest-only. The SGP-hosted token-plan lane. */
export const xiaomiTokenPlan: ProviderManifest = {
  id: 'xiaomi-tokenplan',
  name: 'Xiaomi MiMo (Token Plan)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
  docsUrl: 'https://platform.xiaomimimo.com',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
