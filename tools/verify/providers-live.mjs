#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Live provider verification.
 *
 * Asks a *running* gateway one tiny question per saved connection and records what it answered:
 * does the catalog read back, and does a one-token completion succeed. The output is a redacted
 * fixture per connection under `docs/reports/providers-verified/<date>/`, plus a summary table —
 * the evidence `docs/provider-matrix.md` requires before a provider may be called "live verified".
 *
 * It never runs in CI: it needs real accounts and it spends tokens. It also never writes a
 * credential: the token is read from a file or the environment and only the *result* is recorded.
 *
 * Usage:
 *   pnpm verify:providers                     # gateway 127.0.0.1:20198, token from the snap workspace
 *   pnpm verify:providers --url=http://127.0.0.1:20138 --token=<dashboard token>
 *   pnpm verify:providers --provider=groq --provider=openrouter
 *   pnpm verify:providers --dry-run           # list what would be probed, send nothing
 *
 * Environment: OMNIHILBRAS_GATEWAY_URL, OMNIHILBRAS_DASHBOARD_TOKEN.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');

const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const providers = args
  .filter((arg) => arg.startsWith('--provider='))
  .map((arg) => arg.slice('--provider='.length))
  .filter(Boolean);
const dryRun = args.includes('--dry-run');

const gatewayUrl = (flag('url') ?? process.env.OMNIHILBRAS_GATEWAY_URL ?? 'http://127.0.0.1:20198').replace(/\/+$/, '');
const token =
  flag('token') ??
  process.env.OMNIHILBRAS_DASHBOARD_TOKEN ??
  readTokenFromSnapWorkspace() ??
  readTokenFromConfigWorkspace();

function readTokenFromSnapWorkspace() {
  const home = process.env.HOME;
  if (!home) return undefined;
  for (const name of ['dashboard-token-20198', 'dashboard-token']) {
    try {
      const value = readFileSync(join(home, 'snap/omnihilbras/common/omnihilbras', name), 'utf8').trim();
      if (value) return value;
    } catch {
      // Try the next location.
    }
  }
  return undefined;
}

function readTokenFromConfigWorkspace() {
  const home = process.env.HOME;
  if (!home) return undefined;
  try {
    return readFileSync(join(home, '.config/omnihilbras/dashboard-token'), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

if (!token) {
  console.error(
    'no dashboard token: pass --token=, set OMNIHILBRAS_DASHBOARD_TOKEN, or run against a workspace that has one',
  );
  process.exit(1);
}

const headers = { 'x-omnihilbras-dashboard-token': token, 'content-type': 'application/json' };

/** Strip anything that could be a credential or an account identifier from a recorded string. */
function redact(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/\b(sk|pk|rk|nvapi|thk|apx)[-_][A-Za-z0-9_-]{8,}/gi, '$1-***')
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/wrk_[A-Za-z0-9]+/g, 'wrk_***');
}

async function get(path) {
  const response = await fetch(`${gatewayUrl}${path}`, { headers, signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 500) };
  }
  return { status: response.status, body };
}

async function post(path, payload, timeoutMs = 60_000, extraHeaders = {}) {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${gatewayUrl}${path}`, {
      method: 'POST',
      headers: { ...headers, ...extraHeaders },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 800) };
    }
    return { status: response.status, body, latencyMs: Date.now() - startedAt };
  } catch (error) {
    return {
      status: 0,
      body: { error: { message: error instanceof Error ? error.message : String(error) } },
      latencyMs: Date.now() - startedAt,
    };
  }
}

function errorSummary(body) {
  const error = body?.error;
  if (!error) return undefined;
  // The connection probe reports its refusal as a plain string; the chat route reports an envelope.
  if (typeof error === 'string') {
    return { message: redact(error).slice(0, 300) };
  }
  return {
    code: typeof error.code === 'string' ? error.code : undefined,
    providerCode: typeof error.providerCode === 'string' ? error.providerCode : undefined,
    provider: typeof error.provider === 'string' ? error.provider : undefined,
    message: redact(String(error.providerMessage ?? error.message ?? '')).slice(0, 300),
    retryAfterMs: typeof error.retryAfterMs === 'number' ? error.retryAfterMs : undefined,
  };
}

const connectionsResponse = await get('/v1/connections');
if (connectionsResponse.status !== 200) {
  console.error(`could not read /v1/connections (HTTP ${connectionsResponse.status})`);
  console.error(JSON.stringify(connectionsResponse.body).slice(0, 500));
  process.exit(1);
}

const all = connectionsResponse.body?.data ?? [];

/**
 * The manifest's own probe model, when it declares one.
 *
 * A provider that answers `/models` with a full catalog (NVIDIA does) may still refuse most of it on
 * the chat endpoint, while the model its manifest names is the one known to work. That id is often
 * absent from the saved catalog, so it has to come from `/v1/providers`, not from the connection.
 */
const manifestProbeModels = new Map();
{
  const providersResponse = await get('/v1/providers');
  const rows = providersResponse.body?.data ?? providersResponse.body ?? [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const model = row?.probe?.model;
    if (typeof row?.id === 'string' && typeof model === 'string' && model) manifestProbeModels.set(row.id, model);
  }
}

const selected = providers.length > 0 ? all.filter((row) => providers.includes(row.providerId)) : all;
if (selected.length === 0) {
  console.error(providers.length > 0 ? `no saved connection for ${providers.join(', ')}` : 'no saved connections');
  process.exit(1);
}

console.log(`gateway ${gatewayUrl} · ${selected.length} connection(s)`);
if (dryRun) {
  for (const row of selected) {
    console.log(`  would probe ${row.providerId} (${row.name ?? row.id}) models=${(row.modelIds ?? []).length}`);
  }
  process.exit(0);
}

const date = new Date().toISOString().slice(0, 10);
const outputDir = join(repo, 'docs/reports/providers-verified', date);
mkdirSync(outputDir, { recursive: true });

const results = [];
for (const connection of selected) {
  const providerId = connection.providerId;
  const connectionId = connection.id;
  const models = Array.isArray(connection.modelIds) ? connection.modelIds : [];
  const fixture = {
    date,
    gatewayVersion: undefined,
    providerId,
    connectionLabel: redact(connection.name ?? ''),
    credentialType: connection.credentialType,
    catalog: { count: models.length, sample: models.slice(0, 5) },
  };

  // 1. Catalog refresh through the saved-connection probe: proves the credential against /models.
  const probe = await post(`/v1/connections/${encodeURIComponent(connectionId)}/test`, {}, 60_000);
  const probeModels = Array.isArray(probe.body?.models) ? probe.body.models : [];
  fixture.probe = {
    status: probe.status,
    /**
     * A completion-mode probe (NVIDIA) spends a token instead of reading a catalog, so a catalog it
     * returned beside a refusal is not the same thing as a rejected credential. Treat a non-empty
     * catalog as a readable credential unless the probe named a credential-class refusal.
     */
    ok:
      probe.body?.ok === true || (probeModels.length > 0 && !['auth', 'permission'].includes(probe.body?.providerCode)),
    latencyMs: probe.body?.latencyMs ?? probe.latencyMs,
    modelCount: probeModels.length,
    ...(errorSummary(probe.body)?.message ? { error: errorSummary(probe.body) } : {}),
  };

  // 2. One tiny completion, pinned to this provider and account.
  //
  // Pick a *chat* model: catalogs list embedding, reranking and vision-classifier ids first
  // (NVIDIA's starts with `bigcode/starcoder2-15b`), and asking those for a chat completion fails
  // with a 404 that says nothing about the account.
  const NON_CHAT = /embed|rerank|classif|moderation|whisper|tts|image|video|diffusion|pii|starcoder|guard/i;
  const CHAT_SHAPED =
    /chat|instruct|flash|luna|mini|small|qwen|llama|mistral|gpt|claude|glm|kimi|deepseek|gemma|nemotron|command|sonnet|opus|haiku|nova|grok/i;
  const candidates = (probeModels.length > 0 ? probeModels : models).filter((id) => !NON_CHAT.test(id));
  /**
   * Try a few candidates. A catalog is not a promise: NVIDIA lists ids its chat endpoint 404s
   * (`google/gemma-3-12b-it` is one), so one wrong pick must not mark a working account failed.
   * Stop at the first model that answers; cap the attempts so a dead account does not take minutes.
   */
  const declared = manifestProbeModels.get(providerId);
  const ordered = [
    ...(declared ? [declared] : []),
    ...candidates.filter((id) => CHAT_SHAPED.test(id)),
    ...candidates.filter((id) => !CHAT_SHAPED.test(id)),
  ]
    .filter((id, index, list) => list.indexOf(id) === index)
    .slice(0, 4);
  if (ordered.length === 0) {
    fixture.completion = { skipped: 'the connection lists no chat-capable model' };
  } else {
    let last;
    for (const model of ordered) {
      // Pin the provider *and* the account. A bare model id is claimed by whichever provider
      // registered it first, so an unpinned probe would verify a different account than this row.
      const chat = await post(
        '/v1/chat/completions',
        { model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 16, stream: false },
        90_000,
        { 'x-omnihilbras-provider': providerId, 'x-omnihilbras-connection': connectionId },
      );
      const choices = Array.isArray(chat.body?.choices) ? chat.body.choices : [];
      const message = choices[0]?.message ?? {};
      const error = errorSummary(chat.body);
      last = {
        model,
        status: chat.status,
        latencyMs: chat.latencyMs,
        ok: chat.status === 200 && choices.length > 0,
        answeredWith: message.content ? 'content' : message.reasoning_content ? 'reasoning' : 'none',
        ...(error ? { error } : {}),
      };
      if (last.ok) break;
      // Only a model-not-found refusal is worth another candidate; a credential or quota refusal
      // applies to every model, so it ends the loop with the provider's real reason.
      if (error && !['model_not_found', 'not_found'].includes(error.providerCode)) break;
    }
    fixture.completion = { ...last, attempted: ordered.slice(0, ordered.indexOf(last.model) + 1) };
  }

  /**
   * A real completion is the strongest evidence and is what the matrix claims: it exercises the
   * credential, the route, and the provider's chat endpoint. The catalog probe is a separate,
   * weaker question (and a provider that publishes no catalog answered 200 with no rows), so a
   * failed probe must not overturn a successful turn. When the completion is skipped (no model id),
   * fall back to the probe.
   */
  fixture.verified =
    fixture.completion.ok === true ? true : fixture.completion.error === undefined && fixture.probe.ok === true;
  results.push({ providerId, connectionId, fixture });

  const status = fixture.verified ? 'ok  ' : 'FAIL';
  // Name the cause from whichever step actually refused, in the provider's own vocabulary.
  const refusal =
    fixture.completion.error?.providerCode ?? fixture.completion.error?.code ?? fixture.probe.error?.providerCode;
  const reason = refusal ?? fixture.completion.error?.message ?? fixture.probe.error?.message ?? 'no error recorded';
  const skipped = fixture.completion.skipped ? ` (${fixture.completion.skipped})` : '';
  const detail = fixture.verified
    ? `${fixture.probe.modelCount} models · ${fixture.completion.latencyMs}ms`
    : `${reason}${skipped}`;
  console.log(
    `  ${status} ${providerId.padEnd(22)} ${String(fixture.completion.model ?? '-')
      .slice(0, 34)
      .padEnd(34)} ${detail}`,
  );
}

// One file per provider, keeping the newest connection's result for that provider.
const byProvider = new Map();
for (const entry of results) byProvider.set(entry.providerId, entry.fixture);
for (const [providerId, fixture] of byProvider) {
  writeFileSync(join(outputDir, `${providerId}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
}

const verified = [...byProvider.values()].filter((fixture) => fixture.verified).length;
const summary = {
  date,
  gatewayUrl,
  checked: byProvider.size,
  verified,
  failed: byProvider.size - verified,
  providers: Object.fromEntries(
    [...byProvider].map(([id, fixture]) => [
      id,
      {
        verified: fixture.verified,
        models: fixture.probe.modelCount,
        latencyMs: fixture.completion.latencyMs ?? fixture.probe.latencyMs,
        ...(fixture.probe.ok === false && fixture.probe.error
          ? {
              probeError:
                fixture.probe.error.providerCode ?? fixture.probe.error.code ?? fixture.probe.error.message ?? 'error',
            }
          : {}),
        ...(fixture.completion.error
          ? { completionError: fixture.completion.error.providerCode ?? fixture.completion.error.code ?? 'error' }
          : {}),
        ...(fixture.completion.skipped ? { skipped: fixture.completion.skipped } : {}),
      },
    ]),
  ),
};
writeFileSync(join(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

const lines = [
  `# Provider live verification — ${date}`,
  '',
  `Gateway: \`${gatewayUrl}\` · checked **${summary.checked}** · verified **${verified}** · failed **${summary.failed}**`,
  '',
  'Recorded by `pnpm verify:providers` (`tools/verify/providers-live.mjs`). One tiny completion per',
  "connection, pinned with the provider and connection headers. Failures name the provider's own",
  'error class, not a gateway guess.',
  '',
  '| Provider | Verified | Models | Latency | Error |',
  '|---|---|---|---|---|',
  ...Object.entries(summary.providers).map(([id, row]) => {
    const error = row.completionError ?? row.probeError ?? row.skipped;
    return `| \`${id}\` | ${row.verified ? '✅' : '❌'} | ${row.models} | ${row.latencyMs ?? '—'} ms | ${error ?? ''} |`;
  }),
  '',
];
writeFileSync(join(outputDir, 'README.md'), `${lines.join('\n')}\n`);

console.log(`\nwrote ${outputDir}`);
console.log(`verified ${verified}/${summary.checked}`);
process.exit(verified === summary.checked ? 0 : 1);
