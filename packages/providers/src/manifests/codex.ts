import { CODEX_CLIENT_VERSION, codexIdentityHeaders } from '../auth/codex.ts';
import { CODEX_MODELS } from '../codex/models.ts';
import type { ProviderManifest } from '../manifest.ts';

/**
 * OpenAI Codex — the ChatGPT subscription surface, not the metered OpenAI API.
 *
 * The backend is ChatGPT's Responses endpoint with forced streaming and `store:false`; the OAuth
 * token is bound to one ChatGPT account, carried in the `ChatGPT-Account-ID` header. The catalog is
 * the Codex CLI's published list (the backend has no anonymous model endpoint).
 */
export const codex: ProviderManifest = {
  id: 'codex',
  name: 'OpenAI Codex',
  aliases: ['cx'],
  group: 'oauth',
  authType: 'oauth',
  baseUrl: 'https://chatgpt.com/backend-api/codex/responses',
  wire: 'codex',
  docsUrl: 'https://chatgpt.com/codex',
  headers: codexIdentityHeaders(CODEX_CLIENT_VERSION),
  probe: { mode: 'credential' },
  catalog: { kind: 'codex' },
  capabilities: ['chat', 'streaming', 'tools', 'vision', 'reasoning'],
  models: CODEX_MODELS.map((model) => ({
    id: model.id,
    name: model.name,
    ...(model.upstreamId ? { upstreamId: model.upstreamId } : {}),
  })),
};
