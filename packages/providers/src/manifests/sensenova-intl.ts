import type { ProviderManifest } from '../manifest.ts';

/** SenseNova (International): manifest-only. The international SenseNova host. */
export const sensenovaIntl: ProviderManifest = {
  id: 'sensenova-intl',
  name: 'SenseNova (International)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.sensenova.ai/v1',
  docsUrl: 'https://platform.sensenova.ai',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
