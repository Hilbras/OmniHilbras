<div align="center">
  <img src="./brand/wordmark.svg" alt="OmniHilbras" width="380" />

  <h3>One local endpoint for every model provider.</h3>

  <p><strong>Route, fail over, cap spend and account for every token across the accounts you already own — without handing your credentials to a browser or a hosted service.</strong></p>

  <p>
    <a href="https://github.com/Hilbras/OmniHilbras/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/Hilbras/OmniHilbras?style=flat-square&amp;color=c9a227" /></a>
    <a href="https://github.com/Hilbras/OmniHilbras/actions/workflows/verify.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Hilbras/OmniHilbras/verify.yml?branch=main&amp;style=flat-square&amp;label=verify" /></a>
    <a href="https://www.npmjs.com/package/@hilbras/omnihilbras"><img alt="npm" src="https://img.shields.io/npm/v/@hilbras/omnihilbras?style=flat-square&amp;label=cli&amp;color=c9a227" /></a>
    <a href="https://github.com/Hilbras/OmniHilbras/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Hilbras/OmniHilbras/total?style=flat-square&amp;color=c9a227" /></a>
    <a href="https://github.com/Hilbras/OmniHilbras"><img alt="Stars" src="https://img.shields.io/github/stars/Hilbras/OmniHilbras?style=flat-square&amp;color=c9a227" /></a>
    <img alt="Node 24+" src="https://img.shields.io/badge/Node-24%2B-339933?style=flat-square" />
    <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square" />
    <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" />
  </p>

  <p>
    <a href="https://omnihilbras.hilbras.com/download">Download</a> ·
    <a href="https://omnihilbras.hilbras.com/docs">Website docs</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#why-omnihilbras">Why OmniHilbras</a> ·
    <a href="#providers">Providers</a> ·
    <a href="#how-a-request-is-routed">Routing</a> ·
    <a href="#cli">CLI</a> ·
    <a href="#security-and-privacy">Security</a> ·
    <a href="#documentation">Docs</a>
  </p>
</div>

**Current version: 4.14.3**

OmniHilbras sits between your application and the model providers you already use. It gives every client
one OpenAI-compatible endpoint, keeps credentials on your machine, and decides which saved account serves
each request. One repository ships the gateway, the React dashboard, the marketing site, the Electron desktop
app, an Android companion shell and the `omnihilbras` command line.

| **71** | **57** | **5** | **4** |
| :---: | :---: | :---: | :---: |
| provider cards | adapter packages | virtual-model strategies | surfaces |
| <sub>one manifest table</sub> | <sub>`Kernel/SDK/`</sub> | <sub>priority → fusion</sub> | <sub>web · desktop · CLI · Android</sub> |

<sub>Counts are from this tree: the cards come from `Kernel/SDK/_shared/src/provider-manifests.ts`; the packages are the provider directories under `Kernel/SDK/` (which also holds `_shared` and `tests`). Several cards share one adapter package.</sub>

> **Latest:** [4.11.4](./docs/MIGRATION-4.11.4.md) — a completed Nous sign-in survives a refused probe ·
> [4.11.3](./docs/MIGRATION-4.11.3.md) — a paused connection is a refusal, and history trim keeps small and
> user messages · [4.11.1](./docs/MIGRATION-4.11.1.md) — the desktop window on a custom scheme.

## Find what you need

| I want to… | Read |
| --- | --- |
| **Run it now** | [Quick start](#quick-start) · [Desktop app](#desktop-app) · [CLI](#cli) |
| **Point a tool at it** | [Connect your tools](#connect-your-tools) · [Gateway routes](#gateway-routes) |
| **Understand the routing** | [How a request is routed](#how-a-request-is-routed) · [Accounts](#accounts) · [Virtual models](#virtual-models) |
| **Control cost** | [Usage, spend and reliability](#usage-spend-and-reliability) · [Token saver](#token-saver) · [API keys](#api-keys) |
| **Connect a provider** | [Providers](#providers) · [Accounts](#accounts) |
| **Review the security** | [Security and privacy](#security-and-privacy) · [`SECURITY.md`](./SECURITY.md) · [audit report](./docs/reports/security-audit-2026-11-29.md) |
| **Work on the code** | [Architecture](#architecture) · [Development](#development) · [Documentation](#documentation) |

## Why OmniHilbras

**Your credentials stay yours.** Provider credentials live in an encrypted, owner-only vault. The dashboard
token never reaches the renderer, and a repository guard asserts that browser storage holds display
preferences and nothing else.

**Accounts are the routing unit.** One provider may have several accounts, each with its own credential,
model list, priority, concurrency and usage attribution. Selecting one is a preference, not a fence: an
allowance refusal moves to a sibling that still has allowance, while a restriction or a dead credential is
handled for what it is.

**Failover explains itself.** A `401`, a `429`, a restriction, a malformed request and a `5xx` are five
different answers. The gateway walks when a sibling can answer, stops when every account would repeat the
same refusal, and records the ordered attempts either way.

**Measured, or absent.** Tokens, cache reads and writes, latency, attempt order, request ids and error codes
are recorded. A field nobody measured renders as `—`; it is never rounded to `0` and never replaced with a
plausible-looking number.

**Savings you can audit.** Compression, history trimming, output caps and cache anchoring are separate,
reversible savers. A lossy rewrite stores its original and can be retrieved; a skipped saver says it was
skipped.

**One API, many shapes.** OpenAI chat, Anthropic Messages, OpenAI Responses, embeddings, images, search, fetch,
rerank and MCP go through one provider-neutral core. The audio routes exist, but no bundled adapter declares
them yet, so they answer `501` rather than pretending a provider can serve them. Provider wire formats stay in adapters.

### What makes it different

| A thin proxy | OmniHilbras |
| --- | --- |
| Forwards one key | Several accounts per provider, with priorities and per-model cool-downs |
| Says "the provider failed" | Names the account, the cause and the ordered attempts |
| Guesses usage | Records tokens, cache, latency and outcomes; shows `—` when it did not measure |
| Compresses blindly | Separate, reversible savers with per-request telemetry |
| One surface | Dashboard, desktop app, CLI and Android shell on the same gateway routes |

## Use cases

| If you… | Then… |
| --- | --- |
| **already pay for a subscription** | Connect that account; the gateway uses it first and walks to a sibling only when its allowance is gone. |
| **have several free accounts** | Give each one a priority. A refusal cools that account for that model, not the whole provider. |
| **run an agent that must not stop** | `auto`, the routing walk, retries and persistent cool-downs keep each turn on an account that can answer. |
| **need to explain spend** | The usage page shows tokens, cache, price, latency and failures per account; an unmeasured value stays `—`. |
| **do not want keys in every tool** | Point every client at one loopback endpoint and keep the credentials in the vault. |

## Quick start

### 1. Run it

```bash
npm i -g @hilbras/omnihilbras
omnihilbras
```

Since `3.73.0` the package contains the server as well as the client, so a bare `omnihilbras` starts both
halves. Versions before `3.0.0` under this name are a different program and are deprecated with that warning;
see [`NPM-PUBLISH.md`](./NPM-PUBLISH.md).

Bare `omnihilbras` starts the gateway on `127.0.0.1:20138` and the dashboard on `127.0.0.1:20137`, then opens
the dashboard. `--no-browser` keeps the terminal; `--background` (alias `--detach`, `-b`) leaves both running
and returns; `omnihilbras ps`, `stop` and `restart` control exactly the processes this install started.

From a checkout:

```bash
pnpm install
pnpm dev            # dashboard + marketing site on :20137
pnpm dev:gateway    # gateway on 127.0.0.1:20138
```

### 2. Add an account

Open **Providers** and pick a card. The card states how that provider signs in — API key, OAuth, a pasted
web session, a local runtime, or a custom OpenAI-compatible endpoint. The dashboard asks the gateway to prove
the credential with a real request before it calls the account connected.

```bash
omnihilbras providers          # what is already saved
omnihilbras test zcode         # probe one provider's accounts
omnihilbras models             # the ids your accounts actually serve
```

### 3. Point a client at it

```bash
curl http://127.0.0.1:20138/v1/chat/completions \
  -H "Authorization: Bearer $OMNIHILBRAS_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"Hello"}]}'
```

Omit the `Authorization` header while key enforcement is off. `model: "auto"` lets the gateway choose a saved
account; a concrete id (`zc/glm-5.3-flash`, `tkr/…`) routes to the account that lists it. Either way the
decision is deterministic and recorded — see [How a request is routed](#how-a-request-is-routed).

### Desktop app

| Platform | Package |
| --- | --- |
| Windows 10/11 x64 | `OmniHilbras-Setup.exe` |
| Linux x64 | `OmniHilbras-linux-amd64.AppImage` (self-updating) or `OmniHilbras-linux-amd64.deb` |
| macOS | `OmniHilbras-macos.dmg` (built on macOS CI) |

Stable links:

```text
https://github.com/Hilbras/OmniHilbras/releases/latest/download/OmniHilbras-Setup.exe
https://github.com/Hilbras/OmniHilbras/releases/latest/download/OmniHilbras-linux-amd64.AppImage
https://github.com/Hilbras/OmniHilbras/releases/latest/download/OmniHilbras-linux-amd64.deb
https://github.com/Hilbras/OmniHilbras/releases/latest/download/OmniHilbras-macos.dmg
```

The Windows and macOS builds are **not code-signed yet**, so SmartScreen or Gatekeeper asks on first launch.
The updater asks before downloading and asks again before installing, because it cannot prove where the
artifact came from. The AppImage replaces itself without administrator rights; the `.deb` opens the system
installer, which asks for administrator permission.

From source:

| Requirement | Version |
| --- | --- |
| Node.js | 24 or newer (`.nvmrc`) |
| pnpm | 12.5.1 (`packageManager` in `package.json`) |

```bash
pnpm install
pnpm app:dev        # build the gateway and dashboard, then open Electron
pnpm app:check      # build and drive the real binary through its smoke test
pnpm app:pack       # installers for the current platform
```

Installing, first-run checks and removing every version: [`docs/INSTALL.md`](./docs/INSTALL.md).

## Connect your tools

Most coding tools only need a base URL and a model id.

| Client shape | Base URL | Model |
| --- | --- | --- |
| Any OpenAI-compatible SDK | `http://127.0.0.1:20138/v1` | `auto`, or an id from `omnihilbras models` |
| OpenAI Responses API | `http://127.0.0.1:20138/v1` (`/v1/responses`) | same |
| Anthropic Messages API | `http://127.0.0.1:20138` (`/v1/messages`) | an id your accounts serve, or an `oh/…` virtual model |
| Cursor, Cline, OpenCode, ZCode, Continue | the OpenAI-compatible base above | same |

The dashboard's **CLI Tools** page builds the snippet from the gateway's own settings and key metadata, so a
value shown there is one the gateway actually serves. A model id is always `prefix/model`, and
`omnihilbras models` prints the prefixes your saved accounts contribute.

## What is inside

| | |
| --- | --- |
| **Multi-account routing** | Several accounts per provider, ordered per provider strategy, with per-account and per-model cool-downs that persist across restarts. |
| **Virtual models** | One `oh/…` id across accounts and providers, with `priority`, `round-robin`, `fastest`, `smart` or `fusion`. |
| **Usage you can audit** | Requests, tokens, cache, cost, latency percentiles, failovers, unfinished turns and error codes — with `—` for anything unmeasured. |
| **Spend controls** | Per-key budgets and quotas, RPM/TPM limits, route/model/provider allowlists, and a spend ledger that survives restarts. |
| **Keys with boundaries** | Owner and viewer roles; restricted keys are no longer administrators, and management routes enforce their allowlist. |
| **Guardrails** | Request rules, redaction and bounded regex evaluation, validated once on load rather than compiled per request. |
| **Token saver** | RTK filters, generic compression, history trimming, output/thinking caps, cache anchoring, and optional Headroom/PXPIPE with fail-open semantics. |
| **Protocol coverage** | Chat, Responses, Anthropic Messages, embeddings, images, speech, transcription, search, fetch, rerank, MCP, batches, webhooks and a response cache. |
| **Tools, declared once** | `Kernel/Tools/src/caps.ts` decides per provider whether tools are served and whether a forced call can be honoured; a forced call to a provider that cannot force is a stated `501`, not a silently ignored argument. |
| **Local-first security** | Loopback listener, encrypted vault, destination-checked provider URLs, redirect refusal, and no credential in browser storage. |
| **Four surfaces, one truth** | Dashboard, desktop app, CLI and Android shell call the same gateway routes, so they cannot hold two opinions. |
| **Built to be checked** | Repository guards for routes, cards, storage, secrets, publish state, release trail, UI performance and documentation claims. |

## How a request is routed

```mermaid
flowchart LR
  C["Client<br/>OpenAI · Anthropic · Responses"] --> G["Gateway :20138<br/>keys · limits · usage"]
  G --> V{"Virtual model<br/>or concrete id"}
  V --> F["Eligible accounts<br/>enabled · credentialed · not cooling down"]
  F --> W["Walk accounts in order"]
  W --> A["Provider adapter"]
  A --> P[(Provider API)]
  W -. "refusal" .-> K["Per-account, per-model cooldown"]
```

The order is fixed, and each step can be read back from `GET /v1/routing`.

1. **Virtual models first.** An enabled `oh/…` id expands into one route candidate per target. A disabled one
   has no candidates and does *not* fall back to a provider model with the same suffix.
2. **Candidates are filtered, not guessed.** A connection must be enabled, have a credential, not be
   serving-time ejected, and not be cooling down for that model. Whatever is skipped is listed with a reason
   (`unhealthy`, `model-cooling-down`, `no-models`, …).
3. **Ordering.** A named account (`x-omnihilbras-connection`) goes first **regardless of priority**; otherwise
   connections sort by priority then name, with the provider's strategy (`priority`, `round-robin`, `fastest`)
   applied on top.
4. **The walk.** Accounts are tried one at a time. What a failure *means* decides the next step.
5. **Cool-downs are per account and model, and they persist.** A refusal stands down that account for that
   model — it is still used for every other model — for a wait that grows (`60 s × 2^(level-1)`, capped at 30
   minutes) and resets on a success. A provider that states its own reset time is believed instead.
6. **The answer carries its own audit.** The attempt ledger names each account, whether it answered, and the
   error code if it did not; usage records keep the same information afterwards.

| The failure says | The response |
| --- | --- |
| The allowance is gone (`429`, `402`, `403`, `404`, `5xx`, or wording like `quota exceeded`, `insufficient_quota`, `exceed quota limit`) | **Next account** — a sibling has its own allowance |
| The account is *restricted* (`request illegal`, `unusual activity`, `账号存在异常行为`) | **Stop.** Asking the next account through the same fingerprint is how one restricted account becomes several |
| The credential is dead (`401`) | **Next account first** — a sibling has its own key and can answer — then stop and name that account when none is left |
| The request is wrong (`INVALID_REQUEST`, `NOT_SUPPORTED`) | **Stop** — every account refuses it identically |
| The account is busy (our own concurrency cap) | **Stop** with "at its concurrency limit" — nothing was sent |
| The provider is unwell (`5xx`) | **Next account** — a sibling may be on a healthier host; a timeout spends that connection's retry budget first |

## Accounts

A saved connection **is** an account. One provider may have several, each with its own credential, model list,
priority, limits and usage attribution.

- **Explicit selection.** `x-omnihilbras-connection: <id>` or the `connection` body field puts that account
  first. It is a preference, not a fence: when it refuses for an allowance reason, its siblings are tried. An
  unknown id is `INVALID_REQUEST`; a *disabled* named account is refused rather than quietly replaced.
- **Independent limits.** `resilience.requestsPerMinute` and `resilience.maxConcurrentRequests` are keyed by
  account. A concurrency refusal is not a provider failure and does not cool the model for another account.
- **Authentication isolation.** `AUTHENTICATION_FAILED` is terminal for that account; it is not retried on the
  next one, because a dead credential is a fact about one account.
- **Network isolation is not claimed until enforced.** `proxyPool` is stored, but this build has no proxy
  transport: a connection naming a non-`none` pool is refused with `CONFIGURATION_ERROR` rather than sent
  direct. That matters most for providers that flag several accounts on one address.

## Virtual models

A virtual model is one public id that routes to several saved accounts. Every virtual id starts with `oh/` —
the prefix is required, and keeps it distinct from a provider's own ids.

```text
oh/chat
  → openai     / gpt-4o
  → openrouter / openai/gpt-4o
  → ollama     / llama3.3
```

Manage them at `/dashboard/models`: each card shows the public id, name, enabled state, strategy, targets and
provider accounts. Disabling the card stops the alias without deleting its targets.

| Strategy | Behaviour |
| --- | --- |
| `priority` | Lower target priority first — usually a primary plus fallbacks |
| `round-robin` | Rotate the enabled targets in order |
| `fastest` | Prefer the account with a measured faster round trip; unmeasured targets last |
| `smart` | Spend one extra billable router turn; use its choice only above the configured confidence, and reuse it per conversation when sticky |
| `fusion` | Ask every enabled target in parallel (one billable turn each), then one billable judge turn synthesises anonymised `Source N` answers |

`smart` needs a concrete `routerModel` id; a low-confidence or failed router call falls back to declared
order. `fusion` needs a concrete `judgeModel` id, refuses to start with no enabled panel member, forwards a
client abort to every outstanding member, and never invents an answer when all members fail. Both strategies
are disclosed as extra costs on the Models page before saving.

Each target becomes an ordinary route candidate with an upstream model override, so health, credentials, rate
limits, concurrency and the failure rules above apply unchanged. `GET /v1/models` lists enabled virtual models
with `virtual: true`; the management routes are `GET/POST /v1/virtual-models` and
`PUT/DELETE /v1/virtual-models/:id`.

## API keys

Keys are how a client proves who it is when enforcement is on. They are metadata until the moment one is
minted: the secret is returned once, and never again.

- **Roles.** `owner` keys can manage the gateway; `viewer` keys can read only the routes on the viewer set and
  cannot spend.
- **Boundaries.** `allowedRoutes`, `allowedModels` and `allowedProviders` are enforced in the management gate
  and the routing layer, not only in the UI. `rpm`, `tpm`, `budget` and `quota` are per key.
- **Owner keys are administrators.** By design, an owner key can mint another owner key, change its own
  limits and export the vault. Per-key limits are **spend controls, not containment** — a stronger capability
  model is a product decision, not a patch. See the [audit report](./docs/reports/security-audit-2026-11-29.md).

## Usage, spend and reliability

Every finished request becomes a record. The record carries the model and provider, the account that
answered, the ordered attempts, the outcome, tokens, cache reads and writes, latency and a request id. It does
**not** carry the prompt or the answer.

`/dashboard/usage` turns those records into four views:

- **Overview** — requests, tokens, cost and the measured/estimated split.
- **Providers & models** — which account served what, with a drill-down into one model.
- **Reliability** — success rate, median/P90/P99 latency, the slowest request, retries, unfinished turns and
  the failure codes that caused them. A percentile is omitted when nothing was measured, never shown as `0`.
- **Requests** — the paged record list, filterable by time, provider, model, connection, key, workspace and
  outcome.

A request with no published price is **"Not priced"**, not `$0.00`. A cache read is priced as cached input,
and an estimated token count is labelled as estimated. Cache is shown as a measurement only when a record
actually reported it; a provider that says nothing renders `—`, not `0`.

**History is retained, not implied.** Usage is stored in SQLite (`usage.db`) when the runtime has
`node:sqlite` — one row per request, **50,000 records** by default — and in `usage.json` otherwise (1,000
records, one bounded file). `OMNIHILBRAS_USAGE_STORE` is `auto` (default), `sqlite` or `json`, and
`OMNIHILBRAS_USAGE_MAX_RECORDS` bounds either backend. The page states the real retention
(`backend · records · oldest`) and says plainly when the store is full, so a window older than the oldest
record is labelled as dropped history rather than as zero usage. It refreshes silently every 10 s while
visible, so a finishing request appears without pressing Refresh.

**Two receipts.** Provider traffic reuses one keep-alive socket per protocol: four requests 5.5 s apart opened
four connections on global `fetch` and one through the gateway's connector, and `/metrics` reports the reuse
count. The inbound servers keep idle sockets for 65 s because a coding agent pools them and a 5 s close
produced `write EPIPE` instead of an answer.

## Token saver

A separate package, not a mode hidden in an adapter:

- **RTK filters** recognise git, build, grep, find, tree, ls, search and log output shapes.
- **Generic compression** preserves valid JSON, error rows and retrievable originals.
- **History trimming** stubs whole old turns above a threshold, keeping the system prompt, **every** user
  message, the recent window, error-bearing tool results and anything under 600 characters. A 413-character
  message is cheaper to keep than to replace with a marker.
- **Output and thinking caps** clamp requests before routing; Anthropic re-clamps its own thinking budget.
- **`count_tokens`** is an estimate with an explicit `estimated` field; no provider tokenizer is bundled.
- **Cache anchoring** re-anchors Anthropic cache breakpoints on the final body, after the savers run.
- **Optional external savers** — Headroom and PXPIPE — fail open, time out, and report `ran` or `skipped` with
  a reason. PXPIPE runs only for adapters that advertise Anthropic image context.

Every lossy rewrite that stores an original is reversible through `GET /v1/token-saver/:id`. Cache reads and
writes are accounted separately from prompt tokens, and cached input is priced as cached input. The store is
bounded and in memory: eviction or a gateway restart can expire an id, and the retrieval route says so with a
404 rather than pretending the bytes are still there.

```bash
OMNIHILBRAS_TOKEN_SAVER=1
# OMNIHILBRAS_TOKEN_SAVER_RATIO=0.5
# OMNIHILBRAS_TOKEN_SAVER_PROTECT_RECENT=4
# OMNIHILBRAS_TOKEN_SAVER_REVERSIBLE=true
OMNIHILBRAS_HISTORY_TRIM_TOKENS=120000
OMNIHILBRAS_HISTORY_TRIM_KEEP_RECENT=8
OMNIHILBRAS_MAX_OUTPUT_TOKENS=8192
OMNIHILBRAS_THINKING_BUDGET=4096
OMNIHILBRAS_CACHE_ANCHOR=1
OMNIHILBRAS_HEADROOM_URL=http://127.0.0.1:8788     # optional, opt-in by URL
OMNIHILBRAS_PXPIPE_URL=http://127.0.0.1:8789       # optional, opt-in by URL
```

Those variables live as long as the terminal that exported them. The same settings can be kept in
`$XDG_CONFIG_HOME/omnihilbras/settings.json`, which every gateway entry reads at startup, and an explicit
environment variable still wins over the file:

```json
{
  "historyTrim": { "maxInputTokens": 200000, "keepRecent": 8 }
}
```

A malformed file is printed on stderr and ignored rather than preventing startup, and invalid values are
named and dropped. This is the setting for a client that sends a very long conversation: the known case was a
coding agent sending ~850,000 input tokens per turn, where the provider spent 12–56 s prefilling before the
first token, while 8-token requests through the same gateway answered in under a second.

## Providers

Integrations live under `Kernel/SDK/`, one adapter package per provider. The catalog is one manifest table;
the dashboard renders it and the gateway decides with it.

| Kind | How it connects | Examples |
| --- | --- | --- |
| **API key** | The credential is stored in the local encrypted vault | OpenAI, Anthropic, Gemini, Mistral, Groq, xAI, DeepSeek, Qwen, NVIDIA, OpenRouter, Together, Fireworks, Cerebras, SambaNova, Nebius, SiliconFlow, TokenRouter, Token Harbor |
| **OAuth / subscription** | The gateway owns the sign-in session and saves the resulting credential | Claude Code, Codex, Cline, ClinePass, Kimi Code, Kilo Code, MiniMax Code, Qoder, Kiro, OpenCode Go/Console/Zen, ZCode Start Plan |
| **Web session** | A pasted cookie or token is verified against the provider before it is stored | ChatGPT, Qwen, DeepSeek (V1/V2), Gemini, Duck.ai, Grok, Perplexity, Token Harbor Web |
| **Local / keyless** | No credential at all; the connection is saved with `credential: "none"` | Ollama |
| **Custom endpoint** | Any OpenAI-compatible base URL, with optional model and chat paths | your own gateway, a LAN runtime, a compatible proxy |

**Cline and ClinePass are separate cards, connections and credentials.** Both accept a Cline API key; a
ClinePass OAuth account links to its Cline account explicitly rather than through a global alias. **`glm-cn`**
is the mainland BigModel coding key on `open.bigmodel.cn`, separate from the Z.ai `glm` key and the ZCode
Start Plan subscription.

A web session is a page, not an API contract. The spec says which stream and tools each one supports; some
return one completed chunk, some forward a real stream, and some declare `streaming: false` rather than
pretending. The dashboard states which one you are looking at.

Provider cards in `src/data/providers.ts` are **catalog metadata**: they show `—` metrics and `No connections`
until a real connection exists, and never invent a measurement. Provider-specific behaviour and standing
warnings are in the [gateway specification](./docs/SPEC-SDK.md).

## Gateway routes

| Route | Purpose |
| --- | --- |
| `POST /v1/chat/completions` | Chat, streaming and tool calls through the selected provider |
| `POST /v1/messages` | Anthropic Messages shape |
| `POST /v1/responses` | OpenAI Responses shape |
| `GET /v1/models` | Saved models of enabled, credentialed connections, plus enabled virtual models |
| `POST /v1/messages/count_tokens` | Explicit bytes/4 estimate, marked as estimated |
| `POST /v1/embeddings` | Embeddings where the provider supports them |
| `GET /health` | Gateway and provider health, with the reason for each unavailable provider |
| `GET /v1/routing` | Live routing state: failures, ejection, rate-limit waits, measured latency |
| `GET /v1/connections` | Saved accounts and their credentials' kind |
| `POST /v1/connections/:id/probe` | Validate one account with its own stored credential |
| `GET /v1/keys` | Gateway API keys (metadata only; a secret is returned once, at creation) |
| `GET /v1/usage` | Recorded usage, paged and filterable |
| `GET /v1/token-saver/stats` | Per-saver savings, skips and cache figures |
| `GET /v1/logs/stream` | Each finished request as a server-sent event — no prompt content, no credential |
| `GET /v1/settings` | The configuration this process actually loaded |
| `GET /v1/mcp/servers` | Outbound MCP servers; `PUT`/`DELETE` manage one, `POST …/test` is a real connection test |

This table is the core inference and management surface. The full list — images, audio (no bundled provider yet),
search, fetch, rerank, MCP, batches, webhooks, cache, OAuth callbacks and the rest — is in [`docs/SPEC-SDK.md`](./docs/SPEC-SDK.md)
and served as data by `GET /v1/openapi`.

Management routes use the admin key when enforcement is on. The full contract — OAuth callbacks, backup
import/export, error shapes, and every rejection — is [`docs/SPEC-SDK.md`](./docs/SPEC-SDK.md).

## MCP servers (outbound)

`/v1/mcp/servers` makes the gateway an MCP **client**. You register a server once — a stdio command or a
Streamable HTTP URL — and its tools are declared to every tool-capable provider as
`mcp__<server>__<tool>`. When the model calls one, the gateway executes it, appends the result and asks the
model again, for streaming and non-streaming turns alike. The client never sees a call it cannot run: a
gateway-managed call is executed inside the turn rather than handed back.

```bash
curl -X PUT http://127.0.0.1:20138/v1/mcp/servers/fixture \
  -H 'content-type: application/json' \
  -d '{"transport":"stdio","command":"/usr/local/bin/mcp-server","args":["--stdio"]}'
curl -X POST http://127.0.0.1:20138/v1/mcp/servers/fixture/test   # a real initialize + tools/list
```

This is **not** `POST /v1/mcp` (this gateway as an MCP server for Claude Desktop/Cursor) and **not**
`/v1/mcp/plugins` (the browser bridge). Those are inbound surfaces; this one is the gateway connecting out.

- **Only an operator-registered id can start a process.** The command, argv and URL are stored configuration,
  never request data, and `shell: false` is explicit. A header value is a credential for a remote server and is
  never returned; the route reports its name, and `PUT` with `headers` absent keeps the stored value.
- **A call is only offered to a provider that can call a function.** A web-session provider receives nothing.
  A definition dropped by the schema budget is not executable either.
- `x-omnihilbras-mcp: off` opts one request out — use it when your agent already runs its own MCP client, so
  the same tools are not declared twice.
- Every result is bounded (64 KiB per tool result, 200 tools total) and a server that fails is not retried on
  every turn; the dashboard's Test button forces a fresh measurement and reports the server's own error.

## Dashboard

One React Router app mounted at `/dashboard`; client-side navigation never reloads the document.

| Route | Page |
| --- | --- |
| `/dashboard` | Gateway lifecycle, live host CPU/memory, server output and the request feed |
| `/dashboard/providers` | Provider catalog and connections |
| `/dashboard/providers/:providerId` | One provider: its accounts, models and check buttons |
| `/dashboard/providers/:providerId/usage` | Usage scoped to that provider |
| `/dashboard/models` | Virtual `oh/` models and their multi-account targets |
| `/dashboard/routing` | Routing order and connection state |
| `/dashboard/keys` | Gateway API keys |
| `/dashboard/usage` | Requests, tokens, cache, cost, and measured latency/failure readings |
| `/dashboard/prompts` | Versioned prompt content, activation and render |
| `/dashboard/logs` | Live request log |
| `/dashboard/settings` | Loaded configuration and desktop settings |
| `/dashboard/token-saver` | Measured savings from context compression |
| `/dashboard/mitm` | Saved MITM profiles from `GET /v1/mitm` |
| `/dashboard/proxy-pools` | Saved proxy pools from `GET /v1/proxy-pools` |
| `/dashboard/tunnels` | Saved tunnels from `GET /v1/tunnels` |
| `/dashboard/skills` | Saved skills from `GET /v1/skills` |
| `/dashboard/mcp` | Outbound MCP servers whose tools reach every tool-capable provider |
| `/dashboard/translators` | Read-only format pairs from `GET /v1/translators` |
| `/dashboard/cli-tools` | Gateway-reported values for a CLI client snippet |
| `/dashboard/about` | Build provenance and the limits of this installation |

There is no Overview page: the earlier one had no data source and was removed rather than kept. `/dashboard`
is the Servers page; unknown paths under it redirect to providers.

**Cmd/Ctrl+K opens a command palette.** It lists the same destinations the sidebar renders, filters by
label or path, and is a real listbox: arrow keys move, Enter opens, Escape closes and focus returns to
the element that opened it. A destination that is not a route the router serves cannot appear in it.

A static host must send every `/dashboard/*` request to `dashboard.html`. `public/_redirects` covers Netlify
and Cloudflare Pages; the nginx equivalent is:

```nginx
location /dashboard { try_files $uri /dashboard.html; }
```

## Desktop app

The desktop shell owns the local gateway so the app can start and stop it without a terminal.

- **Its own port pair** — the packaged app runs its gateway on `127.0.0.1:20198` and trusts the web dashboard
  origin on `20197`, so it never competes with the development pair (`pnpm dev` on `20137`, `pnpm dev:gateway`
  on `20138`) or the original desktop pair (`20127`/`20128`). An install that saved one of the older gateway
  defaults (`8787`, `20137`, `20138`, `20128`) is migrated to `20198` on launch. If something else already holds
  `20198`, the supervisor takes a free port and the Servers page says which one — it refuses to kill a process
  it did not start. Both ports are overridable without rebuilding: set `OMNIHILBRAS_PORT` and
  `OMNIHILBRAS_WEB_PORT` before launch, or change them in the app's settings.
- **Frameless on Windows/Linux**, with the dashboard header as the title bar and custom window controls.
  macOS keeps its traffic lights.
- **Gateway lifecycle** — start, stop, restart, port changes, and a bounded restart policy: a crash is a
  restart, not a dead app, and five consecutive crashes stop trying.
- **Release-feed updates** — the app checks the GitHub release feed on launch and every six hours, asks before
  downloading and asks again before installing. Declining leaves the badge in place. Windows NSIS and the Linux
  AppImage replace themselves; a `.deb` opens the system installer; macOS needs a zip in the feed, so a
  dmg-only release offers the release page instead of a button that could only fail.
- **Encrypted backup** import and export. The file carries the stores that support export/import — connections
  with their credentials, provider strategies and model aliases, the gateway's API keys, usage history, virtual
  models, skills, workspaces, tunnels, proxy pools, provider nodes, the MITM policy, the audit trail, and the
  session files of the ChatGPT Web and Gemini Web browser profiles. The master key and the dashboard token are
  deliberately excluded: credentials travel decrypted inside the AES-256-GCM envelope and are re-wrapped under
  the destination's own master key. The spend ledger, guardrail policy, job and batch history, webhook
  registrations and `settings.json` have no export shape yet and are left in place by a restore. Import
  validates the whole payload before writing anything and reports the sections it applied.

The renderer never holds the dashboard token and never calls `127.0.0.1` directly: requests, chat streams and
logs cross a narrow preload bridge. The packaged dashboard is served from `app://omnihilbras` out of `dist/`
with a strict CSP, all permission requests denied, navigation away from the app blocked, and DevTools disabled.

## Android companion

A debug Android shell lives under `android/`. It is a Capacitor WebView for the existing dashboard, **not** a
gateway on the phone. On first launch it asks for a gateway URL and a device API key, then stores both in
Android Keystore.

- Local debug: `adb reverse tcp:20138 tcp:20138`, then pair with `http://127.0.0.1:20138`.
- Remote: an HTTPS private tunnel or reverse proxy. Plain HTTP to a non-loopback host is rejected.
- Build: `pnpm build:android` then `pnpm android:apk` →
  `android/app/build/outputs/apk/debug/app-debug.apk`.
- Latest debug APK: `https://github.com/Hilbras/OmniHilbras/releases/latest/download/OmniHilbras-android-debug.apk`.

QR pairing, release signing and physical-device verification are still open — see
[`android/README.md`](./android/README.md).

## CLI

`omnihilbras` with no verb starts the gateway and the dashboard. With a verb it **asks a running gateway
something** — what a script or an agent needs and a page cannot give. Every verb takes `--json`, which prints
the answer as data and nothing else.

| Verb | What it does |
| --- | --- |
| `setup` | First run: what is missing, install it (showing the command first), install the `omnihilbras` command, start the servers |
| `doctor` | The same checks as a report that **changes nothing** — safe in a script or on someone else's machine |
| `status` | Is the gateway up, what version, which providers are unhealthy (`--strict` exits `1`) |
| `providers` | Every saved account: enabled, priority, credential kind, models, ejection, last error |
| `models` | The served model ids, grouped by provider prefix — what you paste into a client |
| `test` | Probe one account, or all accounts of a provider (the repository's account walk at the limit of one request) |
| `keys` | Key metadata; `--mint` creates one and prints the secret once |
| `routing` | Live routing state: failures, ejection, waits, latency, strategy (`--problems` narrows) |
| `logs` | Follow finished requests — model, provider, account, outcome, attempts, error code |
| `ps` | The recorded bundled run: process ownership, ports, uptime and gateway health |
| `open` | Open the recorded dashboard in a browser |
| `stop` | Stop the bundled servers, verifying each recorded PID belongs to this install |
| `restart` | Stop and start the bundled servers, preserving their ports and foreground/background mode |
| `update` | Check for or install a newer published CLI; `--check` only reports |

```bash
omnihilbras status
omnihilbras providers zcode
omnihilbras test zcode --json
omnihilbras routing --problems
```

Each verb calls a route the gateway already serves, so the CLI and the dashboard cannot drift into two
opinions. It has **no dependencies**, and asking what it does starts nothing: `omnihilbras help` reads a
string and exits. Full reference: [`docs/CLI.md`](./docs/CLI.md).

## Configuration

Configured by environment variables; the full list is in [`docs/SPEC-SDK.md`](./docs/SPEC-SDK.md). The ones
most people change:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMNIHILBRAS_HOST` | `127.0.0.1` | Loopback host; non-loopback values are refused in local mode |
| `OMNIHILBRAS_PORT` | `20138` | Gateway port |
| `OMNIHILBRAS_DATA_DIR` | XDG config | Connections, vault, usage and settings |
| `OMNIHILBRAS_REQUIRE_API_KEY` | — | Require an admin/LLM key for management and inference |
| `OMNIHILBRAS_TOKEN_SAVER` | off | Enable local context compression |
| `OMNIHILBRAS_MAX_OUTPUT_TOKENS` | none | Hard output cap |
| `OMNIHILBRAS_THINKING_BUDGET` | none | Thinking-budget cap where supported |
| `OMNIHILBRAS_HISTORY_TRIM_TOKENS` | none | Trim whole old turns above this estimate |
| `OMNIHILBRAS_TOOL_SCHEMA_BYTES` | 256 KiB | Total tool-definition bytes per request |
| `OMNIHILBRAS_USAGE_STORE` | `auto` | `auto` (SQLite when available), `sqlite` or `json` |
| `OMNIHILBRAS_USAGE_MAX_RECORDS` | 50,000 SQLite / 1,000 JSON | Usage records retained |
| `OMNIHILBRAS_MCP` | on | `off` darkens the outbound MCP surface without deleting its registry |
| `OMNIHILBRAS_MCP_MAX_TOOLS` | 200 | Ceiling on the whole MCP tool surface across servers |
| `OMNIHILBRAS_MCP_RESULT_BYTES` | 64 KiB | Largest tool result text one MCP call may return |
| `OMNIHILBRAS_CACHE_ANCHOR` | off | Re-anchor provider cache breakpoints |
| `OMNIHILBRAS_HEADROOM_URL` / `OMNIHILBRAS_PXPIPE_URL` | none | Optional external savers |
| `OMNIHILBRAS_MAX_CONNECTIONS` | 250 | How many connections a vault holds |
| `OMNIHILBRAS_MAX_METADATA_BYTES` | 4 MiB | How large the metadata file may grow |
| `OMNIHILBRAS_FAILURE_THRESHOLD` | 3 | Consecutive failures before a connection is ejected |

`$XDG_CONFIG_HOME/omnihilbras/settings.json` is the persistent form of the settings that support it —
currently `historyTrim` — read by every gateway entry at startup. An explicitly exported variable wins
over the file. See [Token saver](#token-saver) for the schema and why a long conversation needs it.

Secrets are read from the environment or the encrypted vault. A credential must never be committed, pasted
into an issue, or written to browser storage.

## Architecture

```mermaid
flowchart TB
  subgraph Clients
    C1["OpenAI-compatible SDK"]
    C2["Anthropic Messages client"]
    C3["Cursor · Cline · Codex · ZCode"]
  end
  C1 --> G
  C2 --> G
  C3 --> G
  G["Kernel/API — gateway<br/>routing · keys · limits · usage · vault"] --> T["Kernel/TokenSaver"]
  G --> A1["Provider adapter"]
  G --> A2["Provider adapter"]
  G --> A3["Provider adapter"]
  A1 --> P1[(Provider)]
  A2 --> P2[(Provider)]
  A3 --> P3[(Provider)]
  D["Dashboard :20137"] --> G
  E["Desktop app"] --> D
  F["omnihilbras CLI"] --> G
```

The important boundary: **the gateway core does not speak provider wire formats.** A provider is an adapter
plus a registration. Shared machinery — errors, URL safety, SSE parsing, the OpenAI-compatible base — lives
once in `Kernel/SDK/_shared`, and each provider package keeps only its wire format and local types.

| Path | Responsibility |
| --- | --- |
| `Kernel/API/` | Gateway: routes, routing, health, usage, vault, token-saver integration |
| `Kernel/SDK/<provider>/` | Provider adapter and its local wire types, one package per provider |
| `Kernel/SDK/_shared/` | Shared adapter machinery: errors, URL safety, SSE, transport primitives, canonical types |
| `Kernel/TokenSaver/` | Standalone, reversible context compressor and saver telemetry |
| `src/` | React dashboard and marketing pages |
| `site/` | Static entry files for Home, Download, Docs and legal pages |
| `desktop/` | Electron main process, preload bridge and supervisor |
| `cli/` | The published `@hilbras/omnihilbras` client, and `bin/omnihilbras.js`'s verbs |
| `android/` | Capacitor companion shell for the dashboard |
| `docs/` | Specification, architecture notes, reports and tools |
| `tests/` | Repository-wide guards: brand, security, documentation, release trail |

### Tech stack

| Layer | Built with |
| --- | --- |
| Gateway | Node.js, TypeScript strict, no web framework |
| Dashboard | React, Vite, Tailwind CSS v4, React Router |
| Desktop | Electron with a narrow preload bridge |
| CLI | `node:` builtins only; zero runtime dependencies |
| Storage | Atomic JSON stores by default; opt-in SQLite (`OMNIHILBRAS_STATE_BACKEND=sqlite`) |
| Guards | `node:test`, plus Playwright for the visual keys and repository-specific assertions |

## Security and privacy

- **Loopback by default.** `OMNIHILBRAS_HOST` is validated as a loopback address in more than one place, so a
  typo or a second code path cannot widen the listener silently.
- **Encrypted vault.** Credentials are written atomically with owner-only permissions and encrypted at rest.
  Backups use AES-256-GCM with a scrypt-derived key and are unreadable without the passphrase.
- **No credential in browser storage.** Every `localStorage`/`sessionStorage` key is on a short allowlist of
  display preferences, and `sessionStorage`, `document.cookie` writes, IndexedDB and the Cache API are
  asserted at zero by a test that splits camelCase so `apiKey` cannot slip past.
- **No secret-shaped string in the tree.** Every tracked file is scanned for credential shapes on each push.
- **Fail closed on bad configuration.** A malformed cap, URL or master key is a startup error, not a silent
  fallback.
- **Optional services fail open.** Headroom and PXPIPE time out and leave the request untouched; a skipped
  saver is reported as skipped, never as a saving.
- **Provider egress is checked.** Remote image URLs, webhook destinations and search requests are resolved
  against the public-address classifier, redirects are refused, and the SDK's copy of the classifier is held
  to the same table by a parity test.
- **The published CLI has a gate.** `prepublishOnly` refuses a dirty tracked tree, a version the tag does not
  name, or a failing version check.

The threat model, what was audited, and the limits that remain are in [`SECURITY.md`](./SECURITY.md) and the
[audit report](./docs/reports/security-audit-2026-11-29.md).

## Current state

This section exists because the rest of the file describes what *should* happen, and these are the parts that
are known not to:

- **Installers are unsigned.** Windows and macOS builds prompt on first launch, and the updater asks before
  installing anything it cannot prove. Verifying properly needs signing keys, which do not exist yet.
- **`proxyPool` has no transport.** A non-`none` pool is refused rather than ignored, so a provider that flags
  several accounts on one address cannot be fully answered from inside the app.
- **The Android build is a debug shell** — no release signing, no physical-device verification yet.
- **Workspaces scope keys and budgets, not connections.** A workspace-scoped key can still name another
  workspace's connection, so a workspace is not a tenancy boundary yet. Owner keys remain administrators;
  per-key route, model and spend limits are enforced, but full containment is a product decision recorded in
  the [audit report](./docs/reports/security-audit-2026-11-29.md).
- **One gateway owns one data directory.** Only the connection vault has an interprocess lock; running two
  gateways on one state directory can split usage or resurrect a stale map.

## Development

```bash
pnpm install
pnpm dev              # marketing + dashboard on :20137
pnpm dev:gateway      # gateway on :20138
pnpm typecheck
pnpm test             # SDK, gateway, token-saver and repository guards
pnpm build
pnpm analyze          # per-page bundle cost, attributed per package
pnpm verify           # version, brand, typecheck, test, SPEC guard, build, bundle budget
pnpm release:audit    # every tag: pushed, released on GitHub, published to npm
pnpm audit:catalogs   # refresh saved provider catalogs; metadata reads only, no inference
pnpm benchmark:gateway --n 100   # local adapter only: gateway overhead floor
```

`pnpm verify` is the release gate: the same command CI runs, in the order that fails fastest.

### Tests are guards, not decoration

The important part is what the guards assert: provider cards do not invent measurements, credentials never
reach browser storage, every served gateway route has a spec line, every tag is on `main`, every rendered
provider mark is committed, and an update feed missing `latest.yml` fails instead of looking healthy.

A guard is not considered real until it has been **made to fail** on the thing it forbids. Several tests here
record the mutation that first proved them blind; keep that habit when adding one.

## Contributing

- Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) first; they carry the boundaries
  and the release checklist.
- Run `pnpm verify`; it is the same command CI runs, in the order that fails fastest.
- A new provider is more than an adapter: a manifest row, an adapter package, a capability row in
  `Kernel/Tools/src/caps.ts` when it serves tools, a `docs/SPEC-SDK.md` line for a new route, and tests.
- Never commit a credential. A credential that reached a commit has to be rotated, not deleted.

## Documentation

| Document | What it covers |
| --- | --- |
| [`docs/SPEC-SDK.md`](./docs/SPEC-SDK.md) | Gateway routes, provider contract, rejection shapes and success criteria |
| [`docs/CLI.md`](./docs/CLI.md) | The `omnihilbras` verbs, their flags, the auth they use and the exit codes they return |
| [`docs/INSTALL.md`](./docs/INSTALL.md) | Installing, the first-run check, and uninstalling every version on a machine |
| [`docs/MIGRATION-4.11.4.md`](./docs/MIGRATION-4.11.4.md) | A completed Nous sign-in is not re-probed, and the dialog follows the device code's lifetime |
| [`docs/MIGRATION-4.11.3.md`](./docs/MIGRATION-4.11.3.md) | A paused connection is a refusal, and history trimming keeps small and user messages |
| [`docs/MIGRATION-4.11.1.md`](./docs/MIGRATION-4.11.1.md) | The desktop `app://` origin fix, and why a custom scheme has no serialisable origin |
| [`docs/MIGRATION-4.11.0.md`](./docs/MIGRATION-4.11.0.md) | Thinking reaches the client, and the first round of security-audit fixes |
| [`docs/MIGRATION-4.10.md`](./docs/MIGRATION-4.10.md) | The rebuilt usage surface: reliability, filters and the honesty rules |
| [`NPM-PUBLISH.md`](./NPM-PUBLISH.md) | What is published, how, and how to confirm it actually landed |
| [`docs/architecture/README.md`](./docs/architecture/README.md) | Measured architecture, layer boundaries and provider-specific surface |
| [`docs/architecture/embeddings-plan.md`](./docs/architecture/embeddings-plan.md) | Embeddings design and dispatch rules |
| [`docs/reports/`](./docs/reports/) | Performance, reliability, release readiness and provider test reports |
| [`docs/tools.md`](./docs/tools.md) | How to run one-off probes without committing them |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | The rules a change must satisfy |
| [`SECURITY.md`](./SECURITY.md) | Reporting, threat model and known limits |
| [`AGENTS.md`](./AGENTS.md) | Working agreement, release checklist and repository boundaries |

## FAQ

**Is this another free-tier aggregator?**
No. It routes the accounts you already have — paid subscriptions included — and it does not create accounts
or proxy around a provider's terms. Free tiers and web sessions are supported because they are real
credentials, not because the product depends on them.

**Do I need a key for every provider?**
No. Ollama and a custom endpoint can be saved without one, and some providers accept a web session. A card
that needs an API key says so, and a card with no collector is shown as unavailable rather than given a fake
success state.

**Where do my API keys go?**
Into the local encrypted vault. The gateway decrypts them in memory to make the provider request; the
dashboard never receives them, and browser storage is asserted to contain only display preferences.

**Does it store my prompts?**
Not in usage, logs or the request feed. The token saver is the one place an original is stored, and only when
a lossy rewrite happened and the saver is reversible; it stays on your machine, in a bounded in-memory store,
so an id can expire after eviction or a gateway restart.

**Why is a number shown as `—`?**
Because nobody measured it. Latency, cost and tokens are not estimated to fill a column; a missing price is
"Not priced", and an estimated token count says it is estimated.

**Can I run it on a server?**
It binds loopback by default and refuses a non-loopback host unless the deployment explicitly changes the
threat model. Read [`SECURITY.md`](./SECURITY.md) before exposing it; the shipped proxy and key model assume a
single operator.

**How is it different from 9Router or OmniRoute?**
They optimise for provider breadth and free-tier stacking. OmniHilbras optimises for a local-first gateway
with first-class accounts, measured usage and spend, a reversible token saver, and one source of truth across
a dashboard, desktop app, CLI and Android shell. The overlap is real; the trade-offs are different.

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=Hilbras/OmniHilbras&type=Date)](https://star-history.com/#Hilbras/OmniHilbras&Date)

## License

MIT. See [`LICENSE`](./LICENSE).
