# Provider matrix

The provider registry is declarative: one manifest per provider in
`packages/providers/src/manifests/`, listed in `manifests/index.ts`. Every entry starts with the
OpenAI-compatible adapter; a dedicated wire adapter is added only where a provider's protocol differs.
The gateway ships **95 manifests** across **7 wire families** and **3 inference lanes**
(`/v1/chat/completions`, `/v1/messages`, `/v1/responses`), plus inbound MCP at `/v1/mcp`.

| Wire family | Manifests |
|---|---|
| `openai-compatible` | 83 |
| `anthropic-messages` | 7 |
| `responses` | 1 |
| `gemini` | 1 |
| `codex` | 1 |
| `kiro` | 1 |
| `qoder` | 1 |

By group: 38 API-key, 20 hosted, 20 free-tier, 14 OAuth and 3 local runtimes. By authentication:
77 API-key, 15 OAuth and 3 local manifests; some providers accept both an OAuth sign-in and an API key.

## Provider table

| Provider | Id | Auth | Models | Wire | Client chat | Client stream |
|---|---|---|---|---|---|---|
| 100milionseek | `100milionseek` | api-key | fetched | openai-compatible | ✅ | ✅ |
| AgentRouter | `agentrouter` | api-key | fetched | responses | ✅ | ✅ |
| Agnes (Free Tier) | `agnes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Agnes AI | `agnes-ai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Aion Labs | `aion-labs` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Anthropic | `anthropic` | api-key | fetched | anthropic-messages | ✅ | ✅ |
| AnyRouter | `anyrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| API Airforce | `api-airforce` | api-key | fetched | openai-compatible | ✅ | ✅ |
| APInex | `apinex` | api-key | fetched | openai-compatible | ✅ | ✅ |
| apmix | `apmix` | api-key | published | openai-compatible | ✅ | ✅ |
| Baidu Qianfan | `baidu` | api-key | fetched | openai-compatible | ✅ | ✅ |
| BazaarLink | `bazaarlink` | api-key | fetched | openai-compatible | ✅ | ✅ |
| BeatAPI | `beatapi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| BytePlus | `byteplus` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Cerebras | `cerebras` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Chutes AI | `chutes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Claude Code | `claude-code` | oauth | published | anthropic-messages | ✅ | ✅ |
| Cline | `cline` | oauth | published | openai-compatible | ✅ | ✅ |
| ClinePass | `clinepass` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| Coarena | `coarena` | api-key | fetched | openai-compatible | ✅ | ✅ |
| CodeBuddy (China) | `codebuddy-cn` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| CodeBuddy (Global) | `codebuddy-intl` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| Cohere | `cohere` | api-key | fetched | openai-compatible | ✅ | ✅ |
| DeepInfra | `deepinfra` | api-key | fetched | openai-compatible | ✅ | ✅ |
| DeepSeek | `deepseek` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Featherless | `featherless` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Fireworks AI | `fireworks` | api-key | fetched | openai-compatible | ✅ | ✅ |
| GLM (China) | `glm-cn` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Google Gemini | `gemini` | api-key | fetched | gemini | ✅ | ✅ |
| Grok (xAI) | `grok` · alias `xai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Groq | `groq` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Hugging Face | `huggingface` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Hyperbolic | `hyperbolic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kilo Code | `kilocode` | oauth | fetched | openai-compatible | ✅ | ✅ |
| Kilo Gateway | `kilo-gateway` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kimchi | `kimchi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kimi | `kimi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kimi Code (China) | `kimi-code` | oauth | published | anthropic-messages | ✅ | ✅ |
| Kimi Code (Global) | `kimi-code-global` | oauth | published | anthropic-messages | ✅ | ✅ |
| KiraAI | `kiraai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kiro | `kiro` | oauth | fetched | kiro | ✅ | ✅ |
| LLM7 | `llm7` | api-key | fetched | openai-compatible | ✅ | ✅ |
| LM Studio | `lmstudio` | local | fetched | openai-compatible | ✅ | ✅ |
| MiMo Code | `mimo-free` | api-key | fetched | openai-compatible | ✅ | ✅ |
| MiniMax | `minimax` | api-key | fetched | openai-compatible | ✅ | ✅ |
| MiniMax (China) | `minimax-cn` | api-key | fetched | openai-compatible | ✅ | ✅ |
| MiniMax Code | `minimax-code` | oauth | published | anthropic-messages | ✅ | ✅ |
| MiniMax Code (Global) | `minimax-code-global` | oauth | published | anthropic-messages | ✅ | ✅ |
| Mistral | `mistral` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Moonshot | `moonshot` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Morph | `morph` | api-key | fetched | openai-compatible | ✅ | ✅ |
| NaraRouter | `nara-router` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Nebius | `nebius` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Nous Research | `nous` | oauth + api-key | fetched | openai-compatible | ✅ | ✅ |
| Novita AI | `novita` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Numes | `numes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| NVIDIA NIM | `nvidia` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Ollama | `ollama` | local | fetched | openai-compatible | ✅ | ✅ |
| OpenAI | `openai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenAI Codex | `codex` | oauth | published | codex | ✅ | ✅ |
| OpenAI-Compatible | `openai-compatible` | api-key | pass-through | openai-compatible | ✅ | ✅ |
| OpenCode Console | `opencode-console` | oauth | fetched | openai-compatible | ✅ | ✅ |
| OpenCode Go | `opencode-go` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenCode Zen | `opencode` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenCode Zen (API key) | `opencode-zen` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenRouter | `openrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Perplexity | `perplexity` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Poolside | `poolside` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Qoder | `qoder` | api-key | published | qoder | ✅ | ✅ |
| Qwen | `qwen` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Qwen (Token Plan) | `qwen-token-plan` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SambaNova | `sambanova` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SenseNova | `sensenova` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SenseNova (International) | `sensenova-intl` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SiliconFlow | `siliconflow` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Synthetic | `synthetic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Tencent Hunyuan | `tencent` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Tiarina | `tiarina` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Together AI | `together` | api-key | fetched | openai-compatible | ✅ | ✅ |
| TokenHarbor | `tokenharbor` | api-key | fetched | openai-compatible | ✅ | ✅ |
| TokenRouter | `tokenrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| UnoRouter | `unorouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| V1M | `v1m` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Vengetic | `vengetic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Venice AI | `venice` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Vercel AI Gateway | `vercel-ai-gateway` | api-key | fetched | openai-compatible | ✅ | ✅ |
| vLLM | `vllm` | local | fetched | openai-compatible | ✅ | ✅ |
| Volcengine Ark | `volcengine-ark` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Xiaomi MiMo | `xiaomi-mimo` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Xiaomi MiMo (Token Plan) | `xiaomi-tokenplan` | api-key | fetched | openai-compatible | ✅ | ✅ |
| xKiro | `xkiro` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Z.ai GLM Coding | `glm` | api-key | fetched | openai-compatible | ✅ | ✅ |
| ZCode | `zcode` | oauth + api-key | published | anthropic-messages | ✅ | ✅ |
| Zhipu AI | `zhipu` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Zro | `zro` | api-key | fetched | openai-compatible | ✅ | ✅ |

## Catalogs and models

No manifest seeds a model list: a provider's catalog is fetched from the provider when its key is
saved (`POST /v1/connections` probes immediately) and stored on the connection. In the table:

- **published** — the manifest carries the provider's published list (coding-tool OAuth cards and a
  few API-key providers such as `apmix`, `qoder` and `zcode`).
- **fetched** — the catalog is read from the provider's models endpoint (or a provider-specific
  catalog such as Kiro's `ListAvailableModels` or OpenCode Console's `/api/config`) on sign-in and on
  **Update models**. `codex`, `cline`, `clinepass`, `codebuddy-*`, `minimax-code*`, `kimi-code*` and
  `claude-code` publish their list; `opencode-console` and `kiro` are fetched through dedicated
  catalog readers.
- **pass-through** — `openai-compatible` accepts any model id against a custom endpoint.

81 manifests accept any model id (`acceptsAnyModel: true`); when a provider publishes no model list,
the router still routes the requested id. Free namespaces and suffixes (`cline-free/`, `:free`,
`-free`, `/free`) are billed at $0; a model with no trusted list price stays unpriced rather than
free.

## Tool calling

Every manifest declares `tools` except `hyperbolic` and `perplexity` (their APIs do not accept
function definitions); `lmstudio`, `ollama` and `vllm` pass tools through for whichever local model
supports them. MCP servers add their own `mcp__<server>__<tool>` definitions at request time, so every
tool-capable provider can call them. Every wire family translates tool definitions, results and
`tool_choice`; Kiro expresses the choice as a prompt policy because its wire has none.

## Attachments and multimodal input

Chat messages accept mixed content parts: `text`, `image_url`, `file` (PDF/documents as a data URL,
HTTP URL or provider file id), `input_audio` (base64 + format) and `video_url` (URL or data URL).
OpenAI-compatible providers receive them unchanged; the native Anthropic, Gemini and Responses
translators map them to `document` / `inlineData` / `input_file` / … and turn media a wire cannot
carry into a visible text placeholder instead of dropping it. OpenRouter is the reference provider
for all five shapes.

## Transport, retries and provider quirks

Provider requests share one HTTP/2 + HTTP/1.1 keep-alive pool (idle sockets kept two minutes). When an
edge closes its HTTP/2 session (`GOAWAY`, `REFUSED_STREAM`) before answering, the request is retried
once over HTTP/1.1 and that origin is pinned to HTTP/1.1 for five minutes. A 429 before any output is
retried up to twice with a short backoff (500 ms, 1.5 s); an explicit `Retry-After` up to 2 s is
honoured once, and a longer reset is surfaced instead of held open. Only the accounts that answered
429 are retried, and a successful retry clears that account's cooldown.

Streaming routes wait up to 10 s for the provider's first event before committing to SSE headers, so a
refusal before output keeps the provider's real HTTP status (429, 402, …) instead of becoming a 200
SSE error frame. Failures after the first event stay in-stream, and `: keep-alive` comments cover slow
or buffered turns.

The shared adapter unwraps Cline/ClinePass `{"data": {choices…}}` envelopes and promotes an `{error}`
body or SSE `data: {"error":…}` event inside an HTTP 200 into a real `ProviderRequestError` with the
provider's status. Provider failures carry a normalized `providerCode` (`auth`, `permission`,
`rate_limit`, `quota`, `model_not_found`, `not_found`, `context_length`, `content_filter`,
`bad_request`, `overloaded`, `timeout`, `network`, `server`, `unknown`) plus a hint and, when known,
`retryAfterMs`.

## Probing, quota and catalog refresh

`GET /v1/connections/:id/quota` reads the provider's own meter for Codex, Kiro, Cline/ClinePass and
Kimi Code, and otherwise returns the gateway's measured 24-hour use for that connection (requests,
tokens, priced cost, quota refusals) labelled `source: gateway`. `POST /v1/connections/probe-all`
probes every saved account in parallel (10 at a time, 20 s bound each; a catalog checked in the last
five minutes is reported immediately and refreshed in the background). `/health` reads stored probes,
and a passive per-provider check is reused for five minutes.

Catalogs refresh on **Test all**, and usage rows are repriced at startup and whenever a catalog
changes so history is not a mix of old estimates and new quotes. Cost is billed from the connection's
own catalog quote first, then the public models.dev list, then the gateway's hand-maintained table;
the source (`catalog`, `models.dev`, `list-price`, `free`) is stored with each usage row.

## Model metadata

`/v1/models` publishes OpenRouter-shaped `architecture` (input/output modalities), context limits,
pricing and supported parameters. `capabilities` always carries `chat` and `streaming`, and adds
`tools`, `vision` or `reasoning` when the (overridden) catalog declares them, so a client that
filters on `capabilities` does not treat every model as text-only. Values come from the provider
catalog when it states them and from the provider's wire otherwise, so a client can decide whether a
PDF or image can be attached instead of extracting it locally. `/v1/translators` returns the wire
pairs the adapters implement, and `GET /v1/models/availability` lists models currently cooling
(`degraded` or account `cooldown`) with the reason and expiry. `GET /v1/models/info` adds the
serving provider/connection and live availability per model; the operator catalog
(`GET`/`PUT /v1/models/catalog`) stores model aliases, custom model descriptors and disabled ids.

Where a provider's catalog overstates a model, `packages/providers/src/model-overrides.ts` corrects
it for that provider and model (applied in the probe, the connection projection, the router and
`/v1/models`). NVIDIA NIM is the first entry: the nemotron rows are chat-only at 128k (no `tools`),
while tool-capable rows (qwen, llama, laguna, deepseek) keep their published facts.

## NVIDIA NIM

- `reasoning_effort` is normalized onto the per-model variants NIM's validator accepts: qwen accepts
  `none`/`low`/`high`/`xhigh`/`ultra` (it answers `400 Invalid request` for `minimal`, `medium`,
  `max`) while the nemotron rows take the full enum. A client picker value (`enabled`/`on`/`auto` →
  `high` for qwen, `medium` for nemotron; `disabled`/`off` → `none`) maps to the nearest accepted
  variant, and nested `reasoning`/`thinking` objects collapse into the top-level field (qwen rejects
  the nested objects with 422).
- A `400 ... DEGRADED function cannot be invoked` rotates to a sibling account and cools only that
  model on the reporting account for 15 minutes; the account stays healthy for other models.
- A bare `nvidia/<model>` id belongs to the NVIDIA connection even when a relay listed the same
  upstream id first; the relay keeps its own qualified route.

## Adding a provider

1. Add `packages/providers/src/manifests/<id>.ts` exporting a `ProviderManifest` (`id`, `name`,
   `group`, `authType`, `baseUrl`, `capabilities`, optional `wire`, `probe`, `headers`, `catalog`,
   `authModes`, `aliases`, `acceptsAnyModel`, `models`).
2. Import it in `packages/providers/src/manifests/index.ts` and add it to `INITIAL_MANIFESTS`.
3. Use an existing wire adapter unless the protocol truly differs; only then add a focused adapter
   under `packages/providers/src/adapters/`.
4. Add a conformance test in `packages/providers/test/` and run `pnpm verify`.
5. For a live-verified badge, run `pnpm verify:providers` against a real account and commit the
   redacted fixture under `docs/reports/providers-verified/<date>/`.

## Status vocabulary

- **Chat/Stream** — the wire adapter forwards the request; verified against a mock upstream in
  `packages/providers/test/providers.test.ts`.
- **Live verified** — a real provider call has passed **and** a redacted fixture was recorded.
  Produced by `pnpm verify:providers` (`tools/verify/providers-live.mjs`), which asks the running
  gateway one tiny completion per connection, pinned with `x-omnihilbras-provider` +
  `x-omnihilbras-connection`, and writes `docs/reports/providers-verified/<date>/<provider>.json`
  plus a summary table. Never run in CI: it needs real accounts and spends tokens. Do not mark a
  provider verified without a fixture.

First recorded run (2026-12-22, gateway 5.4.1): `groq`, `openrouter` and `nvidia` verified
(`docs/reports/providers-verified/2026-12-22/`). Failures record the provider's own error class —
`tokenrouter` refused with `permission` ("Insufficient balance"), which is account state, not a
gateway defect.

Second sweep (2026-12-23, gateway 5.6.0, 43 connections): 15 verified. A connection probe that
returns a string error keeps it (previously `openai` and `grok` were reported as "no chat-capable
model" instead of their real 401 `invalid_api_key` / 403 no-credits refusals). ZCode's Start Plan
account surfaces the provider's own `PROVIDER_ERROR` ("Insufficient Start Plan balance…") instead of
`INTERNAL_ERROR`; it is not live-verified until an account with balance records a passing completion.

## Sign-in blockers (re-probed 2026-12-22)

- **Nous Portal OAuth** — was blocked by a Vercel Security Checkpoint (2026-11-29). Re-probed
  2026-12-22: `POST https://portal.nousresearch.com/api/oauth/device/code` answers 200 with a device
  code, the token poll answers `authorization_pending` as expected, and `POST /v1/oauth/nous/start`
  through the gateway returns a session.
- **Kilo Code device auth** — was blocked on the grant (2026-11-29). Re-probed 2026-12-22:
  `POST https://api.kilo.ai/api/device-auth/codes` answers 200 and `GET …/codes/<code>` answers 202
  pending; `POST /v1/oauth/kilocode/start` returns a session.

Completing either sign-in still needs an account; the start/poll paths are live.

## Not yet reimplemented

The 9router-only provider families (OAuth/web-session executors and native protocols) are learned
from behavior and rebuilt clean-room, never imported (no code, tests or fixtures; see
`tools/oracle/guard-no-9router-imports.mjs`).

## Wire families

- `openai-compatible` — default for most providers (chat completions, stream, tools).
- `anthropic-messages` — native `/v1/messages` adapter (Anthropic, Claude Code, Kimi Code, MiniMax
  Code, ZCode and other anthropic-wire providers).
- `gemini` — native `generateContent` adapter.
- `responses` — upstream `/responses` adapter (AgentRouter and OpenAI/Codex-style providers).
- `codex` — ChatGPT Responses adapter for OpenAI Codex accounts.
- `kiro` — CodeWhisperer EventStream adapter (AWS EventStream frames, profile ARN, tools).
- `qoder` — Qoder's native wire.

Set a default upstream for CLI/quick routing with `OMNIHILBRAS_PROVIDER_WIRE=<family>`; provider
manifests select their own wire per account.

## Client lanes

- `POST /v1/chat/completions` — full JSON/SSE chat with tools.
- `POST /v1/messages` — Anthropic Messages compatibility (text/tool blocks, SSE).
- `POST /v1/responses` — Responses lane (`response.created` … `response.completed`), with function
  calls: streamed `function_call` items (`response.output_item.added` →
  `function_call_arguments.delta`/`.done` → `output_item.done` → `response.completed`) and
  `function_call` / `function_call_output` input items for multi-turn tool loops.
- `POST /v1/mcp` — inbound read-only gateway MCP server (Streamable HTTP) exposing `skills_list`,
  `skills_get`, `gateway_models`, `gateway_connections` and `gateway_usage`.
