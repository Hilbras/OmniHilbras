import type { ProviderManifest } from '../manifest.ts';

/**
 * ZCode (Start Plan).
 *
 * A subscription reached with the JWT the ZCode desktop app keeps, on its Anthropic-compatible
 * endpoint. The sign-in is ZCode's own CLI polling flow (`zcode/oauth.ts`); the token is a session,
 * not an API key. The stock request template is not reproduced here yet: this manifest proves the
 * provider, catalog and sign-in, while a dedicated adapter must carry the template before live turns
 * are claimed.
 */
export const zcode: ProviderManifest = {
  id: 'zcode',
  name: 'ZCode (Start Plan)',
  group: 'oauth',
  authType: 'oauth',
  baseUrl: 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1',
  docsUrl: 'https://zcode.z.ai',
  wire: 'anthropic-messages',
  headers: {
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'mid-conversation-system-2026-04-07',
    'user-agent': 'ZCode/3.14.4',
    'x-app-version': '3.14.4',
  },
  capabilities: ['chat', 'streaming', 'tools'],
  // The endpoint publishes no model list; these are the two Start Plan models the reference verifies.
  models: [
    { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 1_000_000 },
  ],
  probe: { mode: 'credential' },
};
