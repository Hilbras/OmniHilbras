/**
 * Skills that ship with the gateway and are readable by any connected coding agent.
 *
 * They are not stored in `settings.v5.skills`: a restore must not be able to delete the operating
 * instructions that make this gateway self-explanatory. The dashboard lists them read-only beside
 * the operator's own skills, and the MCP server exposes them through `skills_list`/`skills_get`.
 */
export interface BuiltinSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: true;
  builtin: true;
  createdAt: string;
  updatedAt: string;
}

const AT = '2026-12-12T00:00:00.000Z';

function skill(id: string, name: string, description: string, content: string): BuiltinSkill {
  return { id, name, description, content, enabled: true, builtin: true, createdAt: AT, updatedAt: AT };
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  skill(
    'gateway/usage-audit',
    'Gateway usage audit',
    'Read the local gateway usage ledger and explain spend, tokens, cache hits and unpriced requests.',
    [
      'Use this when a user asks what a coding agent has spent or why a cost looks wrong.',
      '',
      '1. Call the gateway MCP tool `gateway_usage` with a period (`today`, `24h`, `7d`, `30d`, `all`).',
      '2. Report totals: requests, input/output/cache tokens, cost and priced/unpriced counts.',
      '3. Cost sources: `catalog` is the provider quote, `models.dev` is the public list, `list-price` is the gateway table, `free` is a free model with no paid sibling. A free model with a paid sibling is priced at the sibling rate, so its cost is value, not a charge.',
      '4. Never claim a request was free when its row says `unpriced`; that means nobody published a rate.',
      '5. For model detail call `gateway_models`, and for account health call `gateway_connections`.',
    ].join('\n'),
  ),
  skill(
    'gateway/provider-recovery',
    'Provider recovery',
    'Diagnose a refused or failing provider connection without guessing at the wire.',
    [
      'Use this when a provider returns 401/402/429/5xx or a network error.',
      '',
      '1. Call `gateway_connections` and identify the provider, account label, credential state and last probe.',
      '2. 401/403 means re-sign-in or replace the key; do not retry it as a transient failure.',
      '3. 402/429 is billing or quota: report the provider sentence and stop; retrying spends nothing but time.',
      '4. Timeouts and EPIPE on a single edge are often transient; the gateway already retries once. If it persists, test another account or a proxy pool.',
      '5. A model with no published price stays unpriced; never invent $0.',
      '6. If the provider catalog is stale, run Test all on the Providers page, then re-read usage.',
    ].join('\n'),
  ),
  skill(
    'engineering/code-review',
    'Code review',
    'Review a change for correctness, security and maintainability before it ships.',
    [
      'Start from the diff, not the summary. Read every changed call site and its error path.',
      '',
      '- Correctness: does the change handle empty, missing, duplicate and concurrent input?',
      '- Boundaries: validate external data at the edge; keep secrets out of logs and browser storage.',
      '- Failure: every awaited call needs an outcome; silent catches are findings unless the failure is explicitly non-fatal.',
      '- Tests: assert behavior, not implementation detail. A test that passes with the feature removed is not a test.',
      '- Compatibility: check wire formats, persisted schemas and migrations in both directions.',
      '- Report findings by severity with file:line and a concrete fix; do not rewrite unrelated code.',
    ].join('\n'),
  ),
  skill(
    'engineering/debugging',
    'Debugging loop',
    'Reproduce, isolate and prove a fix instead of changing code until the symptom disappears.',
    [
      '1. Reproduce with the smallest command or request that fails; record the exact output.',
      '2. Locate the layer: client, gateway, provider wire, state, or environment. Logs and usage rows usually say which.',
      '3. Form one hypothesis and test it with one change. Do not combine unrelated fixes.',
      '4. Verify the original reproduction now passes, then run the nearest regression tests.',
      '5. State what was not verified. A mock proves the gateway logic; it does not prove the provider accepts the request.',
    ].join('\n'),
  ),
  skill(
    'engineering/context',
    'Context and tool-result hygiene',
    'Keep long agent runs inside the context window without losing the facts the next turn needs.',
    [
      'The gateway token saver shortens tool output and can store the original behind a retrieval id.',
      'Assistant turns are never rewritten, so a model cannot echo a compression marker from its own earlier answer.',
      '',
      '- Prefer reading the smallest range of a file needed for the next decision.',
      '- Keep tool calls paired with their results; never drop a tool message without its call.',
      '- A `<<token-saver:id ...>>` marker can be resolved at `/v1/token-saver/<id>` while it is retained.',
      '- Summarize a long investigation into the few facts the next turn needs instead of replaying every output.',
    ].join('\n'),
  ),
  skill(
    'engineering/security-review',
    'Security review',
    'Check a change for credential exposure, injection, SSRF and unsafe defaults.',
    [
      '- Secrets: never log, render or persist them outside the vault; redact error bodies before they reach a client.',
      '- Input: validate and bound every external field; treat provider and model output as untrusted.',
      '- Network: keep SSRF guards on user-supplied URLs, redirects and webhooks; do not follow redirects across origins blindly.',
      '- Auth: check both the authentication and authorization decision; a valid key is not automatically an owner.',
      '- Files and commands: use argument arrays, no shell interpolation, and constrain paths to the intended root.',
      '- State: migrations must be forward-safe and restore must not resurrect revoked credentials silently.',
    ].join('\n'),
  ),
];
