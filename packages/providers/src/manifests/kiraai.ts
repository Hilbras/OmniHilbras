import type { ProviderManifest } from '../manifest.ts';

/**
 * KiraAI: manifest-only. KiraAI (Vietnam) model service: chat, image generations and audio speech over one keyed API. The old project routed it at kiraai.vn/api/v1 — that is the endpoint this card carries.
 */
export const kiraai: ProviderManifest = {
  id: 'kiraai',
  name: 'KiraAI',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://kiraai.vn/api/v1',
  docsUrl: 'https://kiraai.vn/',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
