import type { ProviderManifest } from '../manifest.ts';

/**
 * Nous Research: Nous Portal's OpenAI-compatible inference API. A free Portal account signs in with
 * the `hermes-cli` device grant; an API key from the Portal works equally well.
 */
export const nous: ProviderManifest = {
  id: 'nous',
  name: 'Nous Research',
  group: 'free-tier',
  authType: 'oauth',
  authModes: ['oauth', 'api-key'],
  baseUrl: 'https://inference-api.nousresearch.com/v1',
  docsUrl: 'https://portal.nousresearch.com/api-keys',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
