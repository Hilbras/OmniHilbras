import type { ProviderManifest } from '../manifest.ts';

/** Xiaomi MiMo: manifest-only. API-key lane of Xiaomi's MiMo platform. */
export const xiaomiMimo: ProviderManifest = {
  id: 'xiaomi-mimo',
  name: 'Xiaomi MiMo',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.xiaomimimo.com/v1',
  docsUrl: 'https://platform.xiaomimimo.com',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
