import type { ProviderManifest } from '../manifest.ts';

/** Vercel AI Gateway: manifest-only. OpenAI-compatible gateway at ai-gateway.vercel.sh. */
export const vercelAiGateway: ProviderManifest = {
  id: 'vercel-ai-gateway',
  name: 'Vercel AI Gateway',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://ai-gateway.vercel.sh/v1',
  docsUrl: 'https://vercel.com/docs/ai-gateway',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
