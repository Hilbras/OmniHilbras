# Provider parity audit vs 9router — 2026-12-22

Baseline: OmniHilbras **5.4.0** (`packages/providers/src/manifests`, 69 registered provider ids)
vs 9router registry `/mnt/sda3/work/projects.old/9router/open-sse/providers/registry`
(148 registry entries). The comparison is by registry `id`; names that differ but are the same
product (e.g. `claude` vs `claude-code`, `xai` vs `grok`) are counted as missing and noted below.
9router is a behaviour reference only — no code, tests or fixtures are imported (`pnpm guard:no-9router`
enforces the clean-room rule).

Totals: **69 present**, **111 absent** (148 registry entries − 37 already covered by id).
Note: some entries in 9router are non-LLM tools (audio, image, search, embeddings); they are
listed for completeness but are **not** in scope for a chat gateway parity wave.

> **Updated 5.5.0:** the Tier 1 batch shipped — 26 providers added (`agnes`, `api-airforce`,
> `baidu`, `bazaarlink`, `byteplus`, `chutes`, `cohere`, `featherless`, `kilo-gateway`, `kimchi`,
> `llm7`, `minimax`, `minimax-cn`, `morph`, `opencode-zen`, `poolside`, `sensenova`,
> `sensenova-intl`, `synthetic`, `tencent`, `v1m`, `venice`, `vercel-ai-gateway`,
> `volcengine-ark`, `xiaomi-mimo`, `xiaomi-tokenplan`). Registry is now **95**; **85** 9router ids
> remain absent, of which the remaining chat-capable Tier 1 rows are `xai` and `cloudflare-ai`
> (both need an account-scoped URL/header check before adding). The Tier 1 rows below are kept as
> the original analysis; strike them mentally once added.

## Tier 1 — OpenAI-compatible API-key chat (cheap, manifest-only)

These are plain `/v1/chat/completions` providers that fit the existing `openai-compatible` wire;
each is one manifest + a model catalog probe + a matrix row + tests. Recommended first batch
(ordered by likely user interest):

| id | notes |
|---|---|
| `minimax`, `minimax-cn` | MiniMax API keys (MiniMax Code OAuth already exists) |
| `xai` | xAI/Grok API key (distinct from `grok` manifest; verify base URL) |
| `cohere` | Cohere compatibility endpoint |
| `cloudflare-ai` | Cloudflare Workers AI (account id in URL) |
| `venice`, `chutes`, `featherless`, `llm7`, `morph`, `nace`, `synthetic` | OpenAI-compatible relays |
| `tencent`, `baidu`, `volcengine-ark`, `sensenova`, `sensenova-intl` | China region APIs |
| `xiaomi-tokenplan`, `xiaomi-mimo` | Xiaomi API key |
| `opencode-zen` | OpenCode Zen API-key lane (OpenCode Console OAuth already exists) |
| `kilo-gateway` | Kilo gateway API key |
| `vercel-ai-gateway` | Vercel AI Gateway |
| `api-airforce`, `agnes`, `bazaarlink`, `byteplus`, `kimchi`, `poolside`, `v1m` | smaller relays |

Remaining `apikey` ids that are **not** chat LLMs (out of scope): `assemblyai`, `aws-polly`,
`cartesia`, `coqui`, `dahl`, `deepgram`, `edge-tts`, `elevenlabs`, `fish-audio`, `google-tts`,
`inworld`, `playht`, `topaz`, `tortoise`, `brave-search`, `exa`, `firecrawl`, `google-pse`,
`jina-ai`, `jina-reader`, `linkup`, `ollama-search`, `searchapi`, `searxng`, `serper`, `tavily`,
`youcom`, `fal-ai`, `nanobanana`, `recraft`, `runwayml`, `stability-ai`, `black-forest-labs`,
`comfyui`, `sdwebui`, `voyage-ai`, `selfhosted-embedding`, `selfhosted-stt`, `selfhosted-tts`,
`runcrate`, `tinyfish`, `xquik`, `mmf`, `perplexity-agent` (agent/search), `dahl` (image).

## Tier 2 — native wires (dedicated adapter or new translator)

| id | wire |
|---|---|
| `azure` | Azure OpenAI (deployment path + `api-key` header) |
| `vertex`, `vertex-partner` | Google Vertex AI (OAuth service account) |
| `bedrock`, `bedrock-xai` | AWS Bedrock (SigV4) |
| `local-device` | local device/LLM discovery |
| `ollama-local` | local Ollama (the `ollama` manifest exists; this id is a local-lane variant) |

## Tier 3 — OAuth / web-session executors (behavioural rebuild per PLAN §6)

| id | kind |
|---|---|
| `cursor`, `windsurf`, `zed`, `github`, `gitlab` | OAuth or PAT device flows |
| `grok-cli`, `gemini-cli`, `devin-cli` | CLI-client protocols |
| `trae`, `qoder-cn`, `antigravity`, `commandcode`, `blackbox`, `iflow` | OAuth / coding-tool lanes |
| `chatgpt-web`, `deepseek-web`, `gemini-web`, `grok-web`, `muse-web`, `perplexity-web`, `uc-web` | browser session (web cookie) |
| `muse` | OAuth/web |

Each needs a captured request/response fixture before it can be marked live-verified; they are
deliberately last.

## Tier 4 — already covered under a different id

- `claude` → OmniHilbras has `claude-code` (OAuth) and `anthropic` (API key).
- `cline`, `clinepass`, `codebuddy-cn`, `codebuddy-intl`, `kimi-code`, `kimi-code-global`,
  `minimax-code`, `minimax-code-global`, `opencode-go`, `codex`, `glm`, `glm-cn`, `kilocode`,
  `nvidia`, `openrouter`, `openai`, `gemini`, `deepseek`, `groq`, `mistral`, `together`, etc.
  exist under their OmniHilbras ids (these are not in the missing list).
- `free`-category entries (`devin-cli`, `gemini-cli`) overlap Tier 3.

## Recommendation

1. Build **Tier 1** as manifest-only additions (one release, ~10–15 providers with live probe
   when an account exists); the catalog probe and matrix row come from the existing machinery.
2. **Tier 2** only for providers users ask for (Azure/Vertex/Bedrock are large asks but need
   real credentials to verify).
3. **Tier 3** stays behind the live-verification harness (Workstream 3) — no OAuth/web lane is
   claimed without a recorded fixture.
4. Keep `docs/provider-matrix.md` as the single source of truth; add a `Live verified` date
   column only where `tools/verify/providers-live.mjs` recorded a fixture.

## How this list was generated

```
node --input-type=module -e "
import { createProviderRegistry } from './packages/providers/src/index.ts';
import { readFileSync, readdirSync } from 'node:fs';
const omni = new Set([...new Set(createProviderRegistry().list().map(p => p.id))]);
const dir = '/mnt/sda3/work/projects.old/9router/open-sse/providers/registry';
const nine = [];
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.js') || f === 'index.js') continue;
  const t = readFileSync(dir + '/' + f, 'utf8');
  const id = t.match(/^\\s*id:\\s*['\"]([^'\"]+)['\"]/m)?.[1];
  const cat = t.match(/^\\s*category:\\s*['\"]([^'\"]+)['\"]/m)?.[1] ?? '?';
  if (id) nine.push({ id, cat });
}
const missing = nine.filter(x => !omni.has(x.id)).sort((a,b) => a.id.localeCompare(b.id));
console.log('missing', missing.length, 'of', nine.length);
console.log(JSON.stringify(Object.groupBy ? Object.groupBy(missing, x => x.cat) : missing));
"
```
