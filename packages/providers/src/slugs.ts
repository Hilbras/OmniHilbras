/**
 * The public model-id prefix per provider, ported from v4.
 *
 * v4 publishes model ids as `<slug>/<model>` (`nv/bigcode/starcoder2-15b`), and the dashboard copies
 * that form. The router must resolve it too, or a copied id cannot be used by a client. The table is
 * fixed by hand for the same reason v4 fixed it: a slug that followed a display name would change the
 * id under every saved client.
 */
export const PROVIDER_SLUGS: Readonly<Record<string, string>> = {
  'opencode-console': 'opc',
  kiro: 'kr',
  cline: 'cl',
  clinepass: 'clp',
  'kimi-code': 'kc',
  'claude-code': 'cc',
  codex: 'cd',
  qoder: 'qd',
  kilocode: 'klc',
  'minimax-code': 'mc',
  'minimax-code-global': 'mcg',
  'codebuddy-cn': 'cb',
  'codebuddy-intl': 'cbg',
  'chatgpt-web': 'cgw',
  'qwen-web': 'qw',
  'deepseek-web': 'dsw',
  'deepseek-web-v2': 'dsw2',
  'tokenharbor-web': 'thw',
  'grok-web': 'gw',
  'perplexity-web': 'pw',
  'gemini-web': 'gmw',
  'duckduckgo-web': 'ddw',
  opencode: 'opz',
  'opencode-go': 'ocg',
  'agnes-ai': 'ag',
  agentrouter: 'agr',
  'aion-labs': 'aio',
  '100milionseek': 'hms',
  nous: 'ns',
  beatapi: 'bt',
  kiraai: 'ka',
  vengetic: 'vg',
  anyrouter: 'ar',
  numes: 'nms',
  zro: 'zro',
  unorouter: 'ur',
  mistral: 'mst',
  openrouter: 'or',
  'nara-router': 'nr',
  tokenharbor: 'th',
  tokenrouter: 'tkr',
  apmix: 'amx',
  apinex: 'apx',
  tiarina: 'tr',
  xkiro: 'xk',
  groq: 'gq',
  nvidia: 'nv',
  ollama: 'ol',
  kimi: 'km',
  deepseek: 'ds',
  qwen: 'qn',
  'qwen-token-plan': 'qtp',
  zcode: 'zc',
  grok: 'gk',
  openai: 'oa',
  anthropic: 'an',
  gemini: 'gm',
  custom: 'ce',
};

/** The prefix for a provider id: its fixed slug, or the id itself when the table has no entry. */
export function providerSlug(providerId: string): string {
  return PROVIDER_SLUGS[providerId] ?? providerId;
}
