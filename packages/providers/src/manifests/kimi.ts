import type { ProviderManifest } from '../manifest.ts';

/**
 * Kimi: manifest-only. Moonshot AI long-context and agentic models on the metered platform API, reached through their OpenAI-compatible endpoint. The Kimi Code coding subscription is the separate `kimi-code` card, signed in with its own account — a key saved here is not a coding subscription.
 */
export const kimi: ProviderManifest = {
  id: 'kimi',
  name: 'Kimi',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://api.moonshot.ai/v1',
  docsUrl: 'https://platform.moonshot.ai/console/api-keys',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
