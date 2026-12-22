import type { ProviderManifest } from '../manifest.ts';

/**
 * ZCode (Start Plan) and ZCode coding-plan API keys.
 *
 * Two credential shapes share this card:
 *
 * - The **Start Plan** account: the JWT the ZCode app keeps, obtained through ZCode's own CLI polling
 *   sign-in (`zcode/oauth.ts`). Its Anthropic-compatible endpoint is the one in `baseUrl`; signing v4
 *   does not apply (`docs/zcode-4-protocol.md`).
 * - A **coding-plan API key** (`<apiKeyId>.<secret>`): the ZCode client signs every request
 *   (handshake + Ed25519 + PoW) in `zcode/signing.ts`, and the gateway routes it to the coding-plan
 *   endpoint. The route uses `authModes` so a pasted key can be saved; the signer adds the
 *   per-request headers.
 */
export const zcode: ProviderManifest = {
  id: 'zcode',
  name: 'ZCode',
  group: 'oauth',
  authType: 'oauth',
  authModes: ['oauth', 'api-key'],
  baseUrl: 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1',
  docsUrl: 'https://zcode.z.ai',
  wire: 'anthropic-messages',
  headers: {
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'mid-conversation-system-2026-04-07',
    'user-agent': 'ZCode/4.2.1',
    'x-app-version': '4.2.1',
  },
  capabilities: ['chat', 'streaming', 'tools'],
  // The endpoint publishes no model list; these are the two Start Plan models the reference verifies.
  models: [
    { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 1_000_000 },
  ],
  probe: { mode: 'credential' },
};
