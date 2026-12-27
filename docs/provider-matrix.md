# Provider matrix

The registry is declarative (`packages/providers/src/manifests/index.ts`). Every entry starts with the
OpenAI-compatible adapter; a dedicated executor is added only when the wire differs.

| Provider | Id | Auth | Models | Wire | Client chat | Client stream |
|---|---|---|---|---|---|---|
| 100milionseek | `100milionseek` | api-key | fetched | openai-compatible | ✅ | ✅ |
| AgentRouter | `agentrouter` | api-key | fetched | responses (Claude CLI fingerprint) | ✅ | ✅ |
| Agnes AI | `agnes-ai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Aion Labs | `aion-labs` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Anthropic | `anthropic` | api-key | fetched | anthropic-messages | ✅ | ✅ |
| AnyRouter | `anyrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| APInex | `apinex` | api-key | fetched | openai-compatible | ✅ | ✅ |
| apmix | `apmix` | api-key | published | openai-compatible | ✅ | ✅ |
| BeatAPI | `beatapi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Cerebras | `cerebras` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Coarena | `coarena` | api-key | fetched | openai-compatible | ✅ | ✅ |
| DeepInfra | `deepinfra` | api-key | fetched | openai-compatible | ✅ | ✅ |
| DeepSeek | `deepseek` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Fireworks AI | `fireworks` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Google Gemini | `gemini` | api-key | fetched | gemini | ✅ | ✅ |
| GLM (China) | `glm-cn` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Z.ai GLM Coding | `glm` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Grok | `grok` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Groq | `groq` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Hugging Face | `huggingface` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Hyperbolic | `hyperbolic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kilo Code | `kilocode` | oauth | fetched | openai-compatible | ✅ | ✅ |
| Kimi | `kimi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| KiraAI | `kiraai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kiro | `kiro` | oauth | fetched | kiro (CodeWhisperer EventStream) | ✅ | ✅ |
| LM Studio | `lmstudio` | local | fetched | openai-compatible | ✅ | ✅ |
| MiMo Code Free | `mimo-free` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Mistral | `mistral` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Moonshot | `moonshot` | api-key | fetched | openai-compatible | ✅ | ✅ |
| NaraRouter | `nara-router` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Nebius | `nebius` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Nous Research | `nous` | oauth + api-key | fetched | openai-compatible | ✅ | ✅ |
| Novita AI | `novita` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Numes | `numes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| NVIDIA NIM | `nvidia` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Ollama | `ollama` | local | fetched | openai-compatible | ✅ | ✅ |
| OpenAI | `openai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenAI Codex | `codex` | oauth | published | codex (ChatGPT Responses) | ✅ | ✅ |
| OpenCode Console | `opencode-console` | oauth | fetched | per-model: openai / anthropic (free Zen lane) | ✅ | ✅ |
| OpenCode Go | `opencode-go` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenCode Zen | `opencode` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenRouter | `openrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Perplexity | `perplexity` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Qwen (Token Plan) | `qwen-token-plan` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Qwen | `qwen` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SambaNova | `sambanova` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SiliconFlow | `siliconflow` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Tiarina | `tiarina` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Together AI | `together` | api-key | fetched | openai-compatible | ✅ | ✅ |
| TokenHarbor | `tokenharbor` | api-key | fetched | openai-compatible | ✅ | ✅ |
| TokenRouter | `tokenrouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| UnoRouter | `unorouter` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Vengetic | `vengetic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| vLLM | `vllm` | local | fetched | openai-compatible | ✅ | ✅ |
| xAI | `xai` | api-key | fetched | openai-compatible | ✅ | ✅ |
| xKiro | `xkiro` | api-key | fetched | openai-compatible | ✅ | ✅ |
| ZCode | `zcode` | oauth (CLI device) + api-key (signing v4) | fetched at sign-in | anthropic-messages | ✅ | ✅ |
| Zhipu AI | `zhipu` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Zro | `zro` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Claude Code | `claude-code` | oauth | published | anthropic-messages (OAuth) | ✅ | ✅ |
| Cline | `cline` | oauth | published | openai-compatible | ✅ | ✅ |
| ClinePass | `clinepass` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| CodeBuddy (China) | `codebuddy-cn` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| CodeBuddy (Global) | `codebuddy-intl` | oauth + api-key | published | openai-compatible | ✅ | ✅ |
| Kimi Code (China) | `kimi-code` | oauth | published | anthropic-messages | ✅ | ✅ |
| Kimi Code (Global) | `kimi-code-global` | oauth | published | anthropic-messages | ✅ | ✅ |
| MiniMax Code | `minimax-code` | oauth | published | anthropic-messages | ✅ | ✅ |
| MiniMax Code (Global) | `minimax-code-global` | oauth | published | anthropic-messages | ✅ | ✅ |
| OpenAI-Compatible | `openai-compatible` | api-key | pass-through | openai-compatible | ✅ | ✅ |

### Added 5.5.0 (9router parity, Tier 1 — manifest-only OpenAI-compatible chat)

| Provider | Id | Auth | Models | Wire | Client chat | Client stream |
|---|---|---|---|---|---|---|
| Agnes (Free Tier) | `agnes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| API Airforce | `api-airforce` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Baidu Qianfan | `baidu` | api-key | fetched | openai-compatible | ✅ | ✅ |
| BazaarLink | `bazaarlink` | api-key | fetched | openai-compatible | ✅ | ✅ |
| BytePlus | `byteplus` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Chutes AI | `chutes` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Cohere | `cohere` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Featherless | `featherless` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kilo Gateway | `kilo-gateway` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Kimchi | `kimchi` | api-key | fetched | openai-compatible | ✅ | ✅ |
| LLM7 | `llm7` | api-key | fetched | openai-compatible | ✅ | ✅ |
| MiniMax | `minimax` | api-key | fetched | openai-compatible | ✅ | ✅ |
| MiniMax (China) | `minimax-cn` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Morph | `morph` | api-key | fetched | openai-compatible | ✅ | ✅ |
| OpenCode Zen (API key) | `opencode-zen` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Poolside | `poolside` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SenseNova | `sensenova` | api-key | fetched | openai-compatible | ✅ | ✅ |
| SenseNova (International) | `sensenova-intl` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Synthetic | `synthetic` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Tencent Hunyuan | `tencent` | api-key | fetched | openai-compatible | ✅ | ✅ |
| V1M | `v1m` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Venice AI | `venice` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Vercel AI Gateway | `vercel-ai-gateway` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Volcengine Ark | `volcengine-ark` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Xiaomi MiMo | `xiaomi-mimo` | api-key | fetched | openai-compatible | ✅ | ✅ |
| Xiaomi MiMo (Token Plan) | `xiaomi-tokenplan` | api-key | fetched | openai-compatible | ✅ | ✅ |

95 manifests across six wire families and four client lanes. No manifest seeds a model list: the catalog is fetched from the provider when a key is saved (POST /v1/connections probes immediately) and stored on the connection. Providers that publish no list route by model id. The coding-tool OAuth cards (Cline, ClinePass, CodeBuddy ×2, MiniMax ×2, Kimi Code ×2, Claude Code) and Codex/apmix carry their provider-published lists; OpenCode Console reads `/api/config` and `/api/v2/config` on sign-in and on **Update models** (lanes and entitlement are the server's, a disabled model is not offered) because no anonymous catalog endpoint exists; Cline and ClinePass read live catalogs on sign-in and on **Update models** (Cline: the whole `/api/v1/models` catalog plus the recommended feed's `free[]`; ClinePass: `cline-pass/*` rows plus the feed's `clinePass[]`), and an empty live read keeps the saved list instead of erasing it.

Tool calling: every manifest declares `tools` except `hyperbolic` and `perplexity` (their APIs do not accept function definitions); `lmstudio`, `ollama` and `vllm` pass tools through for whichever local model supports them. MCP servers add their own `mcp__<server>__<tool>` definitions at request time, so every tool-capable provider can call them.

Quota: `GET /v1/connections/:id/quota` reads the provider's own meter for Codex, Kiro, Cline/ClinePass and Kimi Code, and otherwise returns the gateway's measured 24-hour use for that connection (requests, tokens, priced cost, quota refusals) labelled `source: gateway`. Long lists are paged in the dashboard (Providers 24, provider models 24, Prompts 10, operator stores 25, MCP servers 8). Skills are stored at `/v1/skills` in the settings store (GET/POST/PUT/DELETE); MCP servers are real stdio/HTTP clients with a persisted test result. Testing: `POST /v1/connections/probe-all` probes every saved account in parallel (10 at a time, 20 s bound each; a catalog checked in the last five minutes is reported immediately and refreshed in the background); `/health` reads stored probes, and a passive per-provider check is reused for five minutes. Transport: provider requests share an HTTP/2+HTTP/1.1 keep-alive pool (idle sockets kept two minutes); when an edge closes its HTTP/2 session (`GOAWAY`, `REFUSED_STREAM`) before answering, the request is retried once over HTTP/1.1 and that origin is pinned to HTTP/1.1 for five minutes — otherwise undici surfaced a request the provider never saw as a network failure. A 429 before any output is retried up to twice with a short backoff (an explicit `Retry-After` up to 2 s is honoured; a longer reset is surfaced), retrying only the accounts that answered 429. A streamed route waits up to 10 s for the provider's first event so a refusal before output keeps the provider's real HTTP status instead of becoming a 200 SSE error frame; later failures stay in-stream, and `: keep-alive` comments cover slow or buffered turns. Provider quirks handled by the shared adapter: Cline/ClinePass return completions inside a `{"data": {choices…}}` envelope (unwrapped for JSON and SSE chunks), and providers may report a failure inside an HTTP 200 as `{error}` or an SSE `data: {"error":…}` event — both become a real `ProviderRequestError` with the provider's status so the new error envelope and account failover see it. Usage accounting: every request records cache read (`cached_tokens`) and cache write (`cache_creation_tokens`). Cost is billed from the connection's own provider-catalog quote first, then the public models.dev list for providers that publish no price, and only then the gateway's hand-maintained table; the rate source (`catalog`, `models.dev`, `list-price`, `free`) is stored with the row. Catalogs refresh on Test all, and rows are repriced at startup and whenever a catalog changes, so history is not a mix of old estimates and new quotes. Free namespaces/suffixes (`cline-free/`, `:free`, `-free`, `/free`) are billed at $0 and a model with no trusted list price stays unpriced rather than free. Model metadata: `/v1/models` publishes OpenRouter-shaped `architecture` (input/output modalities), context limits, pricing and supported parameters, taken per model from the provider catalog when it states them and from the provider's wire otherwise. That is what lets a client attach a PDF instead of extracting it locally. Attachments: the chat contract carries `image_url`, `file` (PDF/document data URL, URL or file id), `input_audio` and `video_url` parts. OpenAI-compatible providers receive them unchanged; Anthropic maps PDFs to `document`, Gemini to `inlineData`/`fileData`, and Responses to `input_image`/`input_file`/`input_audio`/`input_video`. OpenRouter is the reference provider for all five shapes — its live catalog (2026-12-10) lists **475 models**: 349 image, 199 file, 118 video and 54 audio inputs. Because OpenRouter's `/models` is public, its manifest probes with one cheap completion (`openai/gpt-4o-mini`) so an invalid key cannot pass as healthy.

## Status vocabulary

- **Chat/Stream** — the OpenAI-compatible adapter forwards the request; verified against a mock
  upstream in `packages/providers/test/providers.test.ts`.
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
returns a string error now keeps it (previously `openai` and `grok` were reported as "no
chat-capable model" instead of their real 401 `invalid_api_key` / 403 no-credits refusals). ZCode's
Start Plan account now surfaces the provider's own `PROVIDER_ERROR` ("Insufficient Start Plan
balance…") instead of `INTERNAL_ERROR`; it is not live-verified until an account with balance
records a passing completion. No fixture exists for the ZCode coding-plan API-key signed path yet.

## Sign-in blockers (re-probed 2026-12-22)

- **Nous Portal OAuth** — was blocked by a Vercel Security Checkpoint (2026-11-29). Re-probed
  2026-12-22: `POST https://portal.nousresearch.com/api/oauth/device/code` answers 200 with a
  device code, the token poll answers `authorization_pending` as expected, and
  `POST /v1/oauth/nous/start` through the gateway returns a session. No code change was needed.
- **Kilo Code device auth** — was blocked on the grant (2026-11-29). Re-probed 2026-12-22:
  `POST https://api.kilo.ai/api/device-auth/codes` answers 200 and `GET …/codes/<code>` answers
  202 pending; `POST /v1/oauth/kilocode/start` returns a session. No code change was needed.
- Completing either sign-in still needs an account; the start/poll paths are live.

## Not yet reimplemented

The 9router-only provider families (OAuth/web-session executors and native protocols) are learned
from behavior and rebuilt clean-room, never imported (no code, tests or fixtures; see
`tools/oracle/guard-no-9router-imports.mjs`). They are tracked here as they land.

## Layout

- One file per provider: `packages/providers/src/manifests/<id>.ts`, listed in `manifests/index.ts`.
- Wire-family adapters live in `packages/providers/src/adapters/` (OpenAI-compatible today).
- A dedicated executor is added only when a provider's wire cannot be expressed by the family
  adapter; it is one file per family, not one package per provider.
- There is no per-provider npm package. The registry is one package with subpath exports if a
  consumer ever needs a single manifest.

## Wire families

- `openai-compatible` — default for most providers.
- `anthropic-messages` — native `/v1/messages` adapter.
- `gemini` — native `generateContent` adapter.
- `responses` — upstream `/responses` adapter (OpenAI/Codex-style providers).

Select with `OMNIHILBRAS_PROVIDER_WIRE=<family>`.

## Client lanes

- `POST /v1/chat/completions` — full JSON/SSE chat with tools.
- `POST /v1/messages` — Anthropic Messages compatibility (text/tool blocks, SSE).
- `POST /v1/responses` — Responses lane (`response.created` … `response.completed`), with function calls: streamed `function_call` items (`response.output_item.added` → `function_call_arguments.delta`/`.done` → `output_item.done` → `response.completed`) and `function_call` / `function_call_output` input items for multi-turn tool loops.

`GET /v1/translators` returns the pairs the adapters actually implement; the dashboard Translators page
reads that inventory and shows nothing else.
