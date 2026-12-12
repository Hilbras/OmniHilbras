import type { ProviderManifest } from '../manifest.ts';

/**
 * BeatAPI: manifest-only. OpenAI-compatible relay with chat, a responses lane and a /v1/usage credit report. The old project routed it at api.beatapi.io — that is the endpoint this card carries.
 */
export const beatapi: ProviderManifest = {
  id: 'beatapi',
  name: 'BeatAPI',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://api.beatapi.io/v1',
  docsUrl: 'https://beatapi.io/dashboard/apikeys',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
