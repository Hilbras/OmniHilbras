import { descriptor } from '../auth/descriptors.ts';
import type { ProviderManifest } from '../manifest.ts';

function oauthManifest(id: string): ProviderManifest {
  const config = descriptor(id);
  if (!config) throw new Error(`Missing OAuth descriptor for ${id}.`);
  return {
    id: config.id,
    name: config.name,
    group: 'oauth',
    authType: 'oauth',
    ...(config.authModes ? { authModes: config.authModes } : {}),
    baseUrl: config.baseUrl,
    wire: config.wire,
    ...(config.headers ? { headers: config.headers } : {}),
    probe: { mode: 'credential' },
    ...(config.catalog ? { catalog: { kind: config.catalog } } : {}),
    capabilities: ['chat', 'streaming', 'tools'],
    models: config.models.map((model) => ({ id: model.id, name: model.name })),
  };
}

export const cline = oauthManifest('cline');
export const clinepass = oauthManifest('clinepass');
export const codebuddyCn = oauthManifest('codebuddy-cn');
export const codebuddyIntl = oauthManifest('codebuddy-intl');
export const minimaxCode = oauthManifest('minimax-code');
export const minimaxCodeGlobal = oauthManifest('minimax-code-global');
export const kimiCode = oauthManifest('kimi-code');
export const kimiCodeGlobal = oauthManifest('kimi-code-global');
export const opencodeConsole = oauthManifest('opencode-console');
export const claudeCode = oauthManifest('claude-code');
