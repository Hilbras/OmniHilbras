import type { ProviderManifest } from '../manifest.ts';

/** MiniMax (China): manifest-only. The same API on MiniMax's China-region host. */
export const minimaxCn: ProviderManifest = {
  id: 'minimax-cn',
  name: 'MiniMax (China)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.minimaxi.com/v1',
  docsUrl: 'https://platform.minimaxi.com/docs',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
