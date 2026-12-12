import type { ProviderManifest } from '../manifest.ts';

/**
 * Hugging Face Inference Providers.
 *
 * The router is OpenAI-compatible at `https://router.huggingface.co/v1`; `/models` is public, so a
 * bare models probe cannot tell a valid token from an invalid one. The probe runs one 1-token
 * completion instead, while the catalog is still read in parallel and stored on the connection.
 */
export const huggingface: ProviderManifest = {
  id: 'huggingface',
  name: 'Hugging Face',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://router.huggingface.co/v1',
  docsUrl: 'https://huggingface.co/settings/tokens',
  wire: 'openai-compatible',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  probe: { mode: 'completion', model: 'Qwen/Qwen4-35B-A3B' },
  models: [],
};
