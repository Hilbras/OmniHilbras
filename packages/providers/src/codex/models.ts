/**
 * Codex's published model catalog.
 *
 * The ChatGPT backend has no anonymous list endpoint, and the CLI ships this set. Ids are the
 * client-facing names; `upstreamId` is what the backend expects when a variant only changes a local
 * feature (extended context, review quota).
 */
export interface CodexModel {
  id: string;
  name: string;
  upstreamId?: string;
  /** Models that take tools/instructions as `additional_tools` input prefix items. */
  responsesLite?: boolean;
  thinkingLevels?: string[];
}

const LITE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const CODEX_MODELS: CodexModel[] = [
  { id: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', responsesLite: true, thinkingLevels: LITE_LEVELS },
  { id: 'gpt-6.1-terra', name: 'GPT 6.1 Terra', responsesLite: true, thinkingLevels: LITE_LEVELS },
  { id: 'gpt-6-astra', name: 'GPT 6.0 Astra' },
  { id: 'gpt-6-astra[1m]', name: 'GPT 6.0 Astra (extended context)', upstreamId: 'gpt-6-astra' },
  { id: 'gpt-6-sol', name: 'GPT 6.0 Sol', responsesLite: true, thinkingLevels: LITE_LEVELS },
  {
    id: 'gpt-6-sol[1m]',
    name: 'GPT 6.0 Sol (extended context)',
    upstreamId: 'gpt-6-sol',
    responsesLite: true,
    thinkingLevels: LITE_LEVELS,
  },
  { id: 'gpt-6-luna', name: 'GPT 6.0 Luna', responsesLite: true, thinkingLevels: LITE_LEVELS },
  {
    id: 'gpt-6-luna[1m]',
    name: 'GPT 6.0 Luna (extended context)',
    upstreamId: 'gpt-6-luna',
    responsesLite: true,
    thinkingLevels: LITE_LEVELS,
  },
  { id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' },
  { id: 'gpt-5.6-sol[1m]', name: 'GPT 5.6 Sol (extended context)', upstreamId: 'gpt-5.6-sol' },
  { id: 'gpt-5.6-sol-review', name: 'GPT 5.6 Sol Review', upstreamId: 'gpt-5.6-sol' },
  { id: 'gpt-5.6-terra', name: 'GPT 5.6 Terra' },
  { id: 'gpt-5.6-terra[1m]', name: 'GPT 5.6 Terra (extended context)', upstreamId: 'gpt-5.6-terra' },
  { id: 'gpt-5.6-terra-review', name: 'GPT 5.6 Terra Review', upstreamId: 'gpt-5.6-terra' },
  { id: 'gpt-5.6-luna', name: 'GPT 5.6 Luna' },
  { id: 'gpt-5.6-luna[1m]', name: 'GPT 5.6 Luna (extended context)', upstreamId: 'gpt-5.6-luna' },
  { id: 'gpt-5.6-luna-review', name: 'GPT 5.6 Luna Review', upstreamId: 'gpt-5.6-luna' },
  { id: 'gpt-daybreak-blue-latest', name: 'GPT Daybreak Blue' },
  { id: 'gpt-reserve', name: 'GPT Reserve' },
  { id: 'codex-auto-review', name: 'Codex Auto Review', upstreamId: 'codex-auto-review' },
];

export function codexModelInfo(model: string): CodexModel | undefined {
  const bare = model.replace(/\[1m\]$/, '');
  return CODEX_MODELS.find((entry) => entry.id === model) ?? CODEX_MODELS.find((entry) => entry.id === bare);
}

export function resolveCodexModel(model: string): { upstream: string; lite: boolean } {
  const info = codexModelInfo(model);
  return {
    upstream: info?.upstreamId ?? model.replace(/\[1m\]$/, ''),
    lite: info?.responsesLite === true,
  };
}

export interface CodexCatalogEntry {
  id: string;
  responsesLite: boolean;
}

/**
 * The models this ChatGPT account can actually use. This endpoint requires the token and the
 * account id, and it is the authority: a model in the CLI list may be absent for a plan.
 */
export async function listCodexModels(
  credential: { accessToken: string; chatgptAccountId?: string },
  options: { fetchImpl?: typeof fetch; clientVersion?: string } = {},
): Promise<CodexCatalogEntry[]> {
  const version = options.clientVersion ?? '0.167.1';
  const url = `https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(version)}`;
  const response = await (options.fetchImpl ?? fetch)(url, {
    headers: {
      authorization: `Bearer ${credential.accessToken}`,
      accept: 'application/json',
      originator: 'codex_cli_rs',
      'user-agent': `codex_cli_rs/${version}`,
      version,
      ...(credential.chatgptAccountId ? { 'ChatGPT-Account-ID': credential.chatgptAccountId } : {}),
    },
  });
  if (!response.ok) {
    throw new Error(`Codex model catalog failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
  const body = (await response.json()) as { models?: Array<{ slug?: unknown; use_responses_lite?: unknown }> };
  const models: CodexCatalogEntry[] = [];
  for (const row of body.models ?? []) {
    if (typeof row.slug !== 'string' || !row.slug) continue;
    models.push({ id: row.slug, responsesLite: row.use_responses_lite === true });
  }
  return models;
}
