import type { ProviderManifest } from '../manifest.ts';

/**
 * AgentRouter: a coding-client gateway with a free allowance. It rejects any client that does not
 * look like the Claude CLI before it looks at the key, so the fingerprint headers below are required
 * on catalog checks and inference alike. Its models accept only the OpenAI Responses lane (the
 * provider answers `/chat/completions` with an explicit "use /v1/responses" refusal), so the wire is
 * `responses`. Models change with capacity, so ids pass through.
 */
export const agentrouter: ProviderManifest = {
  id: 'agentrouter',
  name: 'AgentRouter',
  group: 'free-tier',
  authType: 'api-key',
  baseUrl: 'https://agentrouter.org/v1',
  wire: 'responses',
  docsUrl: 'https://agentrouter.org/console/token',
  headers: {
    'anthropic-version': '2023-06-01',
    'anthropic-beta':
      'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,context-management-2025-06-27',
    'anthropic-dangerous-direct-browser-access': 'true',
    'user-agent': 'claude-cli/2.1.322 (external, sdk-cli)',
    'x-app': 'cli',
    'x-stainless-helper-method': 'stream',
    'x-stainless-retry-count': '0',
    'x-stainless-runtime-version': 'v24.14.0',
    'x-stainless-package-version': '0.80.0',
    'x-stainless-runtime': 'node',
    'x-stainless-lang': 'js',
    'x-stainless-arch': 'x64',
    'x-stainless-os': 'Linux',
    'x-stainless-timeout': '600',
  },
  capabilities: ['chat', 'streaming', 'tools', 'vision'],
  acceptsAnyModel: true,
  models: [],
};
