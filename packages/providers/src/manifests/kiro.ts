import type { ProviderManifest } from '../manifest.ts';

/**
 * Kiro: AWS IAM Identity Center sign-in, a live CodeWhisperer catalog, and an EventStream wire.
 *
 * The catalog is fetched from the account (`ListAvailableModels`), like every other provider: a
 * seeded list would be a guess that goes stale the day Kiro changes its model set. `probe` stays
 * `credential` only for generic callers; the gateway's test and refresh routes use `catalog`.
 */
export const kiro: ProviderManifest = {
  id: 'kiro',
  name: 'Kiro',
  group: 'oauth',
  authType: 'oauth',
  baseUrl: 'https://q.us-east-1.amazonaws.com',
  docsUrl: 'https://kiro.dev',
  wire: 'kiro',
  probe: { mode: 'credential' },
  catalog: { kind: 'kiro' },
  capabilities: ['chat', 'tools'],
  models: [],
};
