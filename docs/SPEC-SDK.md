# Spec: OmniHilbras Gateway and Provider SDK

**Status:** Current — release 4.14.5

This document is the contract behind the gateway and its provider packages. It is intentionally more
specific than the [README](../README.md): a route, an error code or a provider boundary written here is
something the tree is expected to serve, and the repository has guards that fail when the two disagree.

The original “first vertical slice” plan is history. The project is now organised as one gateway, one
standalone token saver, and one private package per provider; the capability table below describes that
shape rather than the pre-restructure `sdk-core` plan.

## Current module map

| Module | Responsibility | Depends on |
| --- | --- | --- |
| `Kernel/API` | Local HTTP gateway, route dispatch, routing, health, retries, usage, vault, API keys, token-saver integration | `Kernel/SDK/*`, `Kernel/TokenSaver` |
| `Kernel/SDK/<provider>` | One provider package: its adapter, local wire types and provider-specific helpers | `Kernel/SDK/_shared` |
| `Kernel/SDK/_shared` | Canonical adapter machinery: errors, URL safety, SSE, bounded map, catalog normalization and shared types | — |
| `Kernel/SDK/_shared` (manifests) | One provider description: card fields, tool capability row and registry row, projected by the dashboard, `Kernel/Tools` and the gateway | `Kernel/Tools`, `src` |
| `Kernel/TokenSaver` | Standalone reversible compressor, RTK filters, history trimming, CCR store | — |
| `src` | React dashboard and marketing pages | `Kernel/API` HTTP surface |
| `site` | Static HTML entries for Home, Download, Docs and legal pages | Vite |
| `desktop` | Electron main process, preload bridge, supervisor and update runtime | `Kernel/API`, `src` |

Build order is dependency order, enforced by `pnpm build`:

```text
Kernel/SDK/* → Kernel/TokenSaver → Kernel/API → dashboard/desktop
```

`Kernel/API` — the gateway — and the provider
packages are private; the desktop installers and a build from source are the supported distribution paths.

## Objective

Expose one provider-neutral gateway for the providers an operator has connected, while keeping each
provider's native authentication and wire protocol inside its adapter. A new provider should be an adapter
and a registration, not an edit to routing or request execution.

## Capability map

| Capability | Where it lives |
| --- | --- |
| Normalized request, response and stream types | `Kernel/SDK/_shared` and each provider's local `lib/types.ts` |
| Provider contract, registry and transport | `Kernel/API` core + provider adapters |
| Routing, health, retries and hedging | `Kernel/API/src/core/` |
| OpenAI-compatible HTTP surface | `Kernel/API/src/routes/inference.ts` |
| Token saving and cache-aware accounting | `Kernel/TokenSaver` + `Kernel/API` usage store |
| Dashboard and marketing | `src/`, `site/` |
| Desktop lifecycle and updates | `desktop/` |

## Technical Assumptions

- Runtime: TypeScript. The gateway and the monorepo tooling require Node.js 24+, matching CI and `.nvmrc`.
  The gateway and the per-provider packages under `Kernel/SDK/` are private; the published package is
  `cli/` — the client — since 3.50.0.
- Package manager: pnpm workspaces.
- SDK code is runtime-agnostic and uses standard `fetch` and Web Streams.
- The first gateway binds to `127.0.0.1:20138` and has no authentication in local mode.
- Local mode rejects non-loopback binds and wildcard CORS; browser access uses an explicit dashboard-origin allowlist.
- Credentials are injected through a `SecretStore` boundary; the first implementation reads environment variables and, for the OpenRouter local flow, persists a validated key in an encrypted gateway-owned vault. Secret values are never logged or returned by the API.
- The SDK does not require a web framework. The local gateway starts with a small Node HTTP adapter and keeps the service layer framework-independent.
- Provider-native payloads stay inside adapters. The normalized SDK contract is the only contract shared by the gateway and routing code.
- The gateway's first public HTTP routes are OpenAI-compatible for client convenience, but adapters are not required to use OpenAI's wire format.
- The first implementation slice contains the four core adapters below, plus the real OpenRouter adapter needed for the initial connection-management flow; the capability-based extension path remains part of the contract, and no fake provider is required.

### Where a provider URL is allowed to point

A connection's `endpoint` is operator-supplied, so it is the one string in the system that decides where a
request carrying a credential actually goes. `assertSafeProviderRequestUrl` (`Kernel/SDK/_shared/src/url.ts`)
is the single decision point, and it is called in two places: on save, in `routes/connections.ts`, and again
at the transport, in `transport.ts`. Both matter — a connection written before a rule tightened, or a
resolved base URL that drifted, must not bypass the check that admission applied.

The rules, in order:

| Rule | Why |
| --- | --- |
| scheme must be `https:`, or `http:` to a loopback host | cleartext to a remote host would put a credential on the wire in the clear; local Ollama and LM Studio over `http` is the supported exception |
| no `user:password@` in the authority | a secret smuggled into a URL ends up in logs and error messages |
| no query or fragment on a base URL | they are not part of an endpoint's identity, and `resolveProviderUrl` compares against the base |
| not a private, loopback, link-local, or unspecified destination | SSRF: `169.254.169.254` is the cloud instance-metadata endpoint, and reaching it from a gateway that holds provider credentials is the whole attack |

**A private IPv4 address is also private when it is written as IPv6.** `isPrivateHostname` unwraps an
IPv4-mapped (`::ffff:a.b.c.d`) or IPv4-compatible (`::a.b.c.d`) address and judges the embedded IPv4 by the
same rules. This is not theoretical: `https://[::ffff:169.254.169.254]/` was accepted and stored by a
running gateway while the plain form was correctly refused, and it carried a real TCP connection to a
loopback listener. Note that `new URL()` normalises the address to `[::ffff:a9fe:a9fe]` before the guard
sees it, so the hex spelling is the only one that ever arrives.

`isLoopbackHostname` is deliberately **narrower** than `isPrivateHostname` — it is what permits cleartext
`http:`, so it must not accept the mapped form, or arbitrary private hosts become reachable without TLS.

Known gap, recorded rather than fixed: a hostname that resolves to a private address (`localtest.me` →
`127.0.0.1`) is allowed, because deciding that requires resolving at request time — which needs a policy
for DNS failure and adds a lookup to every provider call. That is a design decision, not a missing check.

## SDK Contract

The core package exposes:

- `ChatRequest`, `ChatResponse`, `ChatChunk`, `ChatMessage`, `Model`, and `TokenUsage`.
- `ProviderAdapter` with capability-specific contracts for chat, models, embeddings, images, audio, search, and future media.
- `ProviderCapabilities` to describe which operations a provider supports; unsupported operations return a typed `NOT_SUPPORTED` error.
- `ProviderRegistry` for adapter lookup and capability checks without provider-specific conditionals in the gateway.
- `ProviderError` with stable machine-readable codes and provider metadata.
- `HttpTransport` for timeout, cancellation, JSON requests, and streamed responses. It is a trusted adapter transport, not an arbitrary tenant URL fetcher. The gateway supplies its own connector (`Kernel/API/src/core/provider-http.ts`): two keep-alive agents shared by every adapter, a 90-second idle window, the destination check's judged address reused for the socket lookup, and transparent gzip/deflate/brotli decoding. The SDK's own default stays `fetch`-based, because the SDK is also bundled into a browser. `OMNIHILBRAS_PROVIDER_POOL=off` restores global `fetch` for the gateway; `OMNIHILBRAS_PROVIDER_KEEPALIVE_MS` changes the idle window.
- `SecretStore` for credential lookup; adapters receive credentials only for the duration of a request.

The normalized contract must be provider-neutral. Provider-specific options are namespaced under `providerOptions` and validated by the adapter that owns them; options that an adapter does not implement are rejected rather than silently discarded.

Provider URLs are adapter-owned trusted configuration in local mode. Before exposing tenant-provided endpoints to a cloud gateway, add an explicit hostname allowlist and DNS-rebinding policy.

## First Provider Behavior

### OpenAI

- Bearer authentication.
- Chat completions and server-sent event streaming.
- Model listing and connection health.
- Native request/response conversion isolated in one adapter.

### Anthropic

- API-key and version headers.
- Native Messages API request conversion, including system instructions.
- Native SSE event conversion into normalized `ChatChunk` values.
- Model listing/health support.

### Gemini

- API-key authentication using Google's supported header/query mechanism.
- Native `generateContent` and streaming conversion.
- Model listing and health support.

### OpenAI-compatible

- Configurable base URL, API-key header, model-list path, and chat path.
- No provider-specific assumptions beyond the OpenAI-compatible protocol.
- Safe URL and header configuration; no arbitrary credential forwarding.

### OpenRouter

- Uses the OpenAI-compatible model, chat, and streaming protocol.
- Uses the authenticated `GET /api/v1/key` metadata route for credential checks; an unauthenticated model catalog request is not sufficient validation.
- Rejects management keys that cannot be used for inference.
- Overrides health checking so revoked credentials become unavailable instead of relying on the public model list.
- Model import supports `free` and `all` policies and defaults to `free` when the request omits a policy. Free mode requires both provider-reported prompt and completion pricing to be zero; all mode imports the text model catalog.

### Other and future providers

The three native adapters are not an exhaustive list. A provider that does not speak the OpenAI, Anthropic, or Gemini protocol gets its own adapter implementing the capability it supports. For example, a search provider implements a search capability, an image provider implements an image capability, and a speech provider implements audio capabilities. The shared registry and gateway do not need to change when a new provider or capability is added.

Provider modules may share small protocol-family helpers, but provider-specific authentication, request conversion, response parsing, and stream parsing remain inside the owning adapter.

## Gateway API

**Every response carries `x-request-id`** — one 32-character hex id generated at the entry, before any route can
answer, so a 200, a 401, a 403 and a 404 all quote the same kind of id. It is the same string that appears as
`gateway.requestId` on a chat or Responses reply, as `error.requestId` in a refusal envelope, and as `requestId` on the
usage record — which is what makes "my request failed, here is the id" a sentence an operator can act on. The header is
listed in `access-control-expose-headers` for an allowlisted origin, because a browser decides per-header whether a
script may read it and `x-request-id` is not CORS-safelisted. Before this, the id existed on the record and in the
envelope and reached no client at all.

The first local gateway exposes:

- `GET /v1/system/update` — the newest published release, read **by the gateway** and cached for six hours. Returns
  `{version, url, publishedAt}`, or `{unavailable: true, reason}` when GitHub cannot be reached or refuses. The dashboard
  used to ask `api.github.com` from the browser, so a proxy or a rate limit turned every load into a console error about
  a feed the user had not asked about; server-side it is one cached request, and a failed check is a stated result
  rather than an error.
- `GET /metrics` — the gateway in the Prometheus text exposition format (`text/plain; version=0.0.4`), rendered from
  the same usage records `/v1/usage` reads, so the two cannot disagree. Series: `omnihilbras_up`, `omnihilbras_build_info{version}`,
  `omnihilbras_requests_total{provider,outcome}`, `omnihilbras_attempts_total{provider}` (one request may be several
  attempts), `omnihilbras_request_duration_ms_sum{provider}` with `_count` (a quantile computed here could not be
  aggregated across instances, so the sum and count are given instead), and `omnihilbras_tokens_total{provider,kind}`
  only for providers that actually reported tokens. A record no provider served is counted under
  `provider="unattributed"` rather than dropped, and a gateway with no usage store answers with only `up` and
  `build_info` instead of inventing zeros. The exposition is rendered at most once per 10 s per gateway
  process, so a retry or a second collector shares one pass over the retained records; the response still
  says `cache-control: no-store` and the snapshot is at most 10 s old. Budget enforcement adds
  `omnihilbras_budget_checks_total` and
  `omnihilbras_budget_refusals_total{kind="usd"|"tokens"|"policy"}`; a gateway with no budget store omits them. The
  provider connection pool adds `omnihilbras_provider_http_requests_total`, `_connections_total` and `_reused_total`
  (process-lifetime; a request that reused a socket paid no TCP/TLS handshake). **A management path**, like `/v1/usage`: it names every provider the gateway
  can reach and how it is failing, so it is refused with 401 without a credential.
- `GET /` — what this port is. A browser is redirected (`302`, `no-store`) to the dashboard when the
  launcher that started this gateway supplied one (`OMNIHILBRAS_DASHBOARD_URL`); a gateway started alone
  answers a small page naming the command that starts a dashboard. A **non-browser** caller always gets
  JSON — a `302` with an empty body tells `curl`, a container health probe and an agent nothing — and that
  index carries `dashboard` when one exists and omits it otherwise, rather than guessing a port. It
  answered a bare `404 {"code":"NOT_FOUND"}` before, which is correct for an API and wrong for the URL the
  startup box prints directly under the dashboard's: a person who typed it read a red error and concluded
  the server was broken.
- `GET /health` — gateway and configured adapter health
, plus a **`build`** object naming the version
  this process is and, when supplied at build time, the commit — read once at startup and never
  re-read. It is here, and not only on the admin-gated settings route, because health is the call an
  operator makes when something looks wrong: twice during the Codex work a change was reported live
  while the process still served the previous build, and nothing on screen could tell. `commit` is
  omitted rather than invented when no build supplied one, and `GET /v1/connections` carries the same
  object so the dashboard's existing probe can compare it for free.
  Each provider entry carries
  **`verified`**: `credential` means the credential was accepted and the catalog or session is
  readable; `inference` means a request actually completed. The field is **required**. A
  health poll runs every 60 seconds on every adapter, so a real completion per poll would be
  a real bill every minute, and a verdict that does not say which question it asked cannot be
  read as a claim about traffic. Two OpenCode connections reported `healthy` with
  `verified: 'credential'` while every model on them was refused by the provider, and the
  dashboard rendered that as "Route health 100%". A consumer that needs the stronger claim
  has to make a request.

  **Every surface that shows a verdict names what it established**, and reads the same report. The
  provider detail page used to read health only when **Test provider** was pressed, so it reported
  "ROUTE HEALTH: Pending" for a connection the providers page was simultaneously showing a poll for —
  two pages, one fact, two answers. The providers summary used to read a hardcoded `92%` labelled
  "last 24 hours", with `GET /health` called on every load and its result merged into the cards and
  then discarded. Both now read the report they display, and both label a credential check as one.
- `GET /v1/models` — normalized models from configured adapters, carrying **every fact the provider's
  catalog stated**: context window, max output tokens, description, aliases, release/knowledge/expiry
  dates, status, canonical name, tokenizer, supported parameters, reasoning shape, stated modalities and
  all published price dimensions. A provider that states only an id gets only an id — absent fields are
  never defaulted to zero, `"text"`, or an inferred price. Records carry `source: 'provider'` or
  `'static-catalog'` so a labelled heuristic is never passed off as measured. The same fields survive
  connection save, restart and `POST /v1/connections/:id/models/refresh` and are shown on the provider
  page; prices are indexed by a fixed slot order, so an output-only quote cannot become an input price.
  The projection is cached against the connection revision and served with a weak `ETag`; a matching
  `If-None-Match` answers `304` without reading the vault or serializing the catalogue.
- `GET /v1/connections` — connection metadata without credentials, plus `credentialExpiresAt` and `credentialState` (`valid`, `expiring`, `expired`, `unknown`, `none`). The expiry is the OAuth credential's own, the same field the renewal pass filters on: `expiring` means the pass will renew it inside its window, `expired` means renewal did not happen or was refused, and `none` is a deliberately keyless connection rather than an unreadable one. A connection's refused refresh is recorded against **that connection**, not its provider, so one dead account cannot mark a live sibling.
- `POST /v1/connections/:providerId/check` — validate a candidate API key for any provider without
  saving it. Accepts `{ apiKey }`, and optionally `endpoint` for a proxied or self-hosted provider; a
  supplied endpoint goes through the same address check as a saved one. `/openrouter/check` is this
  route with that provider in the path, not a second route — see below. **The dashboard's Check button
  uses this for every provider**, and reports only what comes back; a check that cannot be performed is
  stated in the UI rather than simulated. What "can be performed" means is declared per registration:
  `credential` runs the adapter's own validator, `models` proves the key with an authenticated catalog
  read (never one whose list is public), and `none` answers `501 NOT_SUPPORTED` with a sentence saying
  why — the sign-in or device flow is the proof, and a browser-backed validator must not be launched
  by a Check. The strategy lives beside the adapter factory, and a guard refuses a registration that
  leaves it undeclared.
- `PUT /v1/connections/openrouter` — validate again, discover the selected model policy, then upsert the single local OpenRouter connection.
- `POST /v1/connections/:id/models` — add validated model IDs to a saved connection. A non-empty array is
  required: adding nothing is a mistake.
- `DELETE /v1/connections/:id/models` — body `{"modelIds": ["…"]}`; forgets model IDs **this gateway added**,
  which is the operator's own list (`customModelIds`) and the reason a hand-typed ID is no longer permanent. An
  empty or absent `modelIds` clears every added ID. A model the provider reported cannot be removed this way —
  the next `POST …/models/refresh` republishes the provider's catalogue, so a removal there would come back.
  A request naming nothing that was added is a 404 rather than a silent success.
- `POST /v1/connections/:id/probe` — validate **one** saved connection with its own stored credential, returning `valid`, `checkedAt` and a measured `latencyMs`. `/v1/health/:providerId` answers about a provider, and a provider with several accounts has no single answer — the resolver picks the first connection — so a row's Test button calls this and tests its own account.
- **A model test spends the account it was clicked on.** `POST /v1/chat/completions` accepts `x-omnihilbras-connection`, and the model-test button sends it. It did not, so the test carried only `x-omnihilbras-provider` and was routed to whichever account came first: with two accounts, testing a model on account B spent account A, and when A was out of quota the refusal was reported against B. A provider pin (`x-omnihilbras-provider`) is deliberately *not* narrowed to one account — it returns every usable account of that provider as a candidate, which is what lets a rate-limited account hand off to its sibling. The account pin is the narrower verb and the one a per-row test must use.
- **Accounts are tried one by one, and an exhausted one is not the request's failure.** With several accounts for a provider the gateway walks them in order — the pinned account first, then the rest by priority — until one answers. Three rules decide whether a failure means "try the next account":
  - **The provider's wording is read before its status code.** An exhausted plan is not reliably a `429`: aggregators answer `422`, `400` or `403` with `insufficient_quota`, `insufficient balance`, `quota exceeded`, `rate limit`, `billing`, `capacity` or `overloaded` in the body. Matching the words first is what makes a spent plan rotate, and it is the reference implementation's rule (`ERROR_RULES` there). **The rule was a phrase list and had to become a rule.** "quota exceeded" was on it; "exceed quota limit" — the wording ZCode actually uses, arriving inside a `200` and inside an SSE error event, with no HTTP status at all — was not, so the account stayed terminal and its siblings were never asked. It now also rotates when the sentence mentions `quota` beside a scarcity word (`exceed`, `limit`, `insufficient`, `exhaust`, `depleted`, `out of`, `reached`), which is what makes it hold for phrasings nobody has seen yet. A quota word with no scarcity word beside it is about something else and does not rotate. Wording describing *the request* is not on that list, so a malformed body still stops instead of being sent to every account in turn.
  - **`402`, `403`, `404`, `429` and any `5xx` rotate.** They describe the account's allowance or the host's health, never the request, and a sibling with quota answers the same request — which is the point of holding several accounts.
  - **An account *restriction* stops the walk, and is checked before every rule below.** CodeBuddy answers a flagged account with `403 {"code":11140,"msg":"request illegal","displayMsg":{"en":"Your account has been restricted due to unusual activity"}}`. A `403` used to read as "the allowance is gone" and rotate to the sibling — through the same IDE fingerprint, from the same address, one request later, which is the shape the provider is objecting to. Rotating there spreads the restriction instead of routing around it, so the request stops, that account-and-model is cooled down, and the provider's own sentence is what the caller is shown. Matched in both languages, because the browser-facing field is localised and only `msg` is reliably English. A `403` about an *allowance* (`insufficient_quota`) still rotates — the two are different answers and the wording decides which.
  - **`401`/`AUTHENTICATION_FAILED` hands off to a sibling and stops when none is left.** A revoked key on one account says nothing about a different key on another account. The failure is still recorded against the account that owns it, and the account is ejected once its failures accumulate, so rotating does not hide the broken credential. With no sibling, the request stops and names that account. A **local concurrency saturation** stops immediately, and `INVALID_REQUEST`/`NOT_SUPPORTED` stop because every account refuses them identically.
  - **A `PIN` is a preference, not a fence.** `x-omnihilbras-connection` used to confine routing to that one connection, so a model test pinned to an exhausted account could only report the failure. The named account is spent **first**, regardless of priority, and its siblings remain behind it. A **disabled** named account is still refused rather than replaced: "no quota left" is a fact a sibling can help with, "paused" is an instruction, and serving from a sibling would quietly undo it.
  - **The cool-down is per account *and* model, it escalates, and it survives a restart.** A refusal stands down that one account for that one model — the account is still used for every other model it serves — keyed `<connectionId>:<modelId>` in the vault's metadata (`cooldowns`), the way the reference implementation keeps `modelLock_<model>` on the connection record. The wait is `60 s × 2^(level-1)` capped at 30 minutes, escalating on each consecutive refusal of the same pair, because an account that keeps saying no should be asked less often rather than every minute forever. A provider that states its own reset (`Retry-After`) is believed instead and its level left alone: a known expiry is better information than a guess. A **success clears the pair**, which is the half that keeps the ladder honest — without it the level only ever climbed, so a pair that had since been served still waited out a cooldown it had already disproved. **Persistence is the part that was missing and the part that mattered:** the cooldown lived in a `Map` in the running process, and that process restarts on every release, so an account that had just been told to wait was immediately eligible again and the first request after each restart re-hammered it. Measured after the fix: a refusal writes `{"acct-1:m":{"until":…,"level":1}}`, and a *new* process over the same vault skips the candidate as `model-cooling-down` with **zero upstream calls**. Expired entries are dropped on write rather than accumulating, and a malformed entry is ignored rather than making the vault unopenable — it is bookkeeping about the next request, not state worth refusing to start over.
  - **A stated `Retry-After` is waited, and an unmatched 4xx is not a provider fault.** The header was parsed into `details.retryAfterMs` and then ignored on the retry itself: the second request fired immediately, collected the same refusal and was paid for twice. A retry now waits the stated interval, capped at five seconds and ended early by caller cancellation; a longer wait is a model cooldown, not a retry pause. An unmatched 4xx (a model id that is not on the plan, a wrong shape) is **request-scoped** — the account is still usable for the next caller. The 401/402/403/429 statuses keep their account-level rules, so this does not let a quota refusal hide behind "bad request".

- **Per-account adapters.** An adapter that carries account state must be built per connection, never per provider. ZCode was the exception: one `ZcodeAdapter` served every account while holding `deviceId` and `accountUuid`, which `setLocalIdentity` overwrites. Signing in a second account therefore relabelled the first, and because Start Plan meters quota per account, a request routed to account A was attributed and refused as account B — so failover never reached the second account at all. The reference implementation solved this by carrying the account id with the connection (`buildRequest(model, request, options, connection.accountUuid)`); every on-demand adapter here now memoises by connection id, and `multi-account-routing.test.js` lists ZCode among the ones it checks.
- `DELETE /v1/connections/:id` — remove a local connection. The dashboard reaches it from every
  account row: **Delete** asks first, names the account, and says the credential cannot be
  recovered, because the switch beside it is the reversible action and a delete is not.
- `GET /v1/keys` — gateway key metadata plus the enforcement flag; never returns a secret. Each key carries `requests` (how many calls it has authenticated) and `lastUsedAt`; the counter moves in memory on every call and reaches disk on the same throttle as `lastUsedAt`, so it is exact for the life of the process and may lag the file by one flush interval.
- `POST /v1/keys` — mint a key; the response is the only time the secret is returned. The body takes `name`, optional `workspaceId` and optional `role`: `owner` (the historical admin key, the default) or `viewer` (read-only). A viewer may `GET` the observation surface — connections without credentials, providers, usage, logs, events, health, routing, observability, token-saver, virtual models, skills, workspaces, tunnels, pool and node metadata — and is refused with `403 FORBIDDEN` for every management write and for `GET /v1/keys`, `/v1/backup`, `/v1/oauth`, `/v1/mitm`, `/v1/settings` and `/v1/runtime`. A key written before roles existed loads as `owner`, so enforcement changes nothing for an existing install until a viewer is minted.
- `PATCH /v1/keys/:id` — **exactly one of four intents per request**: `{"enabled": boolean}` pauses or resumes, `{"name": string}` renames (1–80 characters, trimmed), `{"rpm": number | null}` sets or clears a per-minute limit (1–100000), `{"expiresAt": ISO string | null}` sets or clears an expiry. A body carrying two is refused, because each answers a different question and "which one happened" must not depend on field order. A rename never touches the secret, its prefix or its hash, so a client already using the key keeps working; an unknown id is 404.
  Both limits are enforced at the **auth gate**, before routing: an expired key is `AUTHENTICATION_FAILED` naming the date (the fix is a new key), and a key over its rate is `RATE_LIMITED` with `retryable` (the fix is waiting). The counter is a sliding minute held in memory — exact per process, reset by a restart — because a disk write per request to enforce a limit measured in minutes is the worse trade.
- `DELETE /v1/keys/:id` — revoke a key.
- `GET /v1/jobs?limit=N` — durable history of background passes (`health`, `token-renewal`), owner only. Each run carries `name`, `at`, `durationMs`, `outcome` (`ok` or `error`) and a short `detail`; the history is bounded to 1,000 runs and is a record of what ran, not a scheduler. `limit` is 1–1000, default 50.
- `GET /v1/openapi` — the served route inventory as an OpenAPI 3.1 document. Each path carries `x-omnihilbras-served`; a trailing-slash entry is a prefix the routes match under and is repeated in `x-omnihilbras-prefixes`. This is discovery, not a typed request/response contract: `tests/gateway-routes.test.js` fails if the list and the dispatcher disagree. Owner/viewer management auth applies.
- `GET /v1/audit?limit=N` — the management-write audit trail (owner only; a viewer is refused). Each record carries `id`, `at`, `actor` (`key:<id>`, `dashboard`, or `system`), `action` (the HTTP method), `target` (the path), `outcome` (the response status) and the gateway `requestId`. The body of the request, credentials and connection records are never included. The trail is recorded at the HTTP boundary for every authenticated management write, so a route added later is covered; `limit` is 1–1000, default 100. The trail is a local document and is not part of the backup envelope yet.
- `PUT /v1/connections/:id/enabled` — pause or resume **one** account, body `{enabled: boolean}`. Metadata, like the responsibility note: a full `PUT /v1/connections/:id` would re-validate the credential and re-read the catalog, which is not what flipping a switch means. Routing reads `enabled` per request, so a paused account stops taking traffic at once and stays saved.
- `PUT /v1/connections/:id/responsibility` — record who is accountable for one connection and what it is for. Two optional strings, `owner` and `purpose`, both bounded (120 and 500 characters); an empty string is normalised away rather than stored, so "cleared" and "never written" are the same state. Its own verb because this is a note about the connection, not configuration of it: saving one must never re-validate a credential or re-read a catalog, which a full `PUT /v1/connections/:id` would do. The note is how two accounts of the same provider are told apart — the connection id distinguishes them to a machine, the owner to a person.
- `GET /v1/connections/:id/quota` — what the account behind a connection has left: the `plan`, and per resource `used`, `limit`, `remaining` and `resetsAt`. Served for any provider whose adapter implements `quota`; a resource whose figures the provider does not report is left out, never shown as zero. It reads the same refreshed credential context as chat, and is refused with 401 when no sign-in exists.
  - **A provider that publishes no quota is refused with 501 `NOT_SUPPORTED`, never answered with an empty balance.** "This provider does not say" and "this account has nothing left" look identical to a consumer and mean opposite things, so the refusal names the adapter and the capability instead of returning an empty `resources`. Most providers are in that state: several decide entitlement per request and reveal it only by refusing a call.
  - The route names no provider, so a second metered provider needs an adapter that implements `quota` and no change to the gateway. It replaces the earlier `/v1/connections/kiro/quota`, which was this provider's alone and reached through a per-provider branch in the service.
- `POST /v1/messages/count_tokens` — Anthropic-shaped estimate. Accepts `model`, `system`, `messages`, `tools`
  and returns `{"input_tokens": N, "estimated": true}`. The count is UTF-8 bytes / 4; the gateway bundles no
  provider tokenizer, so the field is labelled rather than presented as exact. Authenticated like the LLM surface.
- `POST /v1/messages` — the Anthropic Messages shape as a **direct format translation** (Phase 7), for Anthropic SDK clients. `system` (string or text blocks), text/image blocks, `tool_use`/`tool_result` and `tools` translate straight onto the chat request the adapters accept, and the reply is reframed into an Anthropic `message` with content blocks and `stop_reason`. A `tool_result` block becomes its own chat `role: tool` message carrying `tool_call_id` (as a user content part it was refused with `INVALID_REQUEST`, which is how every agent tool loop failed); `tool_choice` (`auto`/`any`/`tool`), `stop_sequences` and `thinking.budget_tokens` (mapped onto the shared reasoning-effort levels) are honoured; replayed `thinking`/`redacted_thinking` blocks become `reasoning_content` rather than a refusal. The registry in `core/format-translation.ts` declares one `source → target` pair, so adding a format needs no route edit. Routing, failover, usage and the key gate are the chat path's. `stream: true` is served as **Anthropic's SSE event protocol** — `message_start`, `content_block_start`/`content_block_delta` (`text_delta`, `thinking_delta` for a reasoning model, `input_json_delta`)/`content_block_stop` with contiguous block indices, `message_delta` (carrying `stop_reason` and the final usage) and `message_stop`; failover is decided before the first byte, so a stream that cannot start stays a JSON error. Authenticated like the LLM surface.
- `POST /v1/responses` — the OpenAI Responses API shape for Codex-style clients. `instructions` becomes the system message; `input` is a string, or a list of items where `input_text`/`output_text`/`input_image` parts, `developer` (as a system message), `function_call` and `function_call_output` items are translated. Flat Responses `tools` are converted to chat tools; `tool_choice` accepts `auto`/`none`/`required`; `reasoning.effort` and `max_output_tokens` are forwarded. `text.format` is refused with a 400 rather than silently dropped. It is served by the chat path, so routing, failover, usage and the key gate are the same. The reply carries `object: "response"`, `status`, `output` (message and `function_call` items), `output_text`, `usage` and `gateway.requestId`. `stream: true` is served as Responses server-sent events in a fixed lifecycle: `response.created` then `response.in_progress` before any work; `response.reasoning_summary_part.added`, `response.reasoning_summary_text.delta`/`.done` and `response.reasoning_summary_part.done` when the provider emits reasoning; `response.output_text.delta` followed by `response.output_text.done`; `response.output_item.added`, `response.function_call_arguments.delta`/`.done` and `response.output_item.done` for each tool call; and one terminal event carrying the same body a non-streaming call returns — `response.incomplete` when the provider stopped for length or the gateway dropped a tool call, otherwise `response.completed`. Message/reasoning occupy output index 0; each function call and extended item gets a distinct index, so a strict client never merges two outputs. A failure emits `response.failed` with the gateway error code and never a `response.completed`; a stream that ends with no output at all is a stall and is refused the same way. `event: error` is still emitted for compatibility, after `response.failed`.
- `GET /v1/translators` — read-only inventory of the format pairs this gateway registers, read straight from `TRANSLATION_PAIRS` in `core/format-translation.ts`. The body is `{object: 'list', data: [{source, target}]}`; today the only row is `messages-api → openai-chat`, the pair `/v1/messages` uses. **Only the two strings cross the wire** — the registry's `translate` function, message bodies and any credential-shaped field are not serialised, and there is no translate, send, load or save endpoint. A caller can ask what is translated but cannot transform a message or write a config through this route. Management route: requires a key when management enforcement is on. The dashboard's `/dashboard/translators` page renders this list and nothing else.
- `POST /v1/fetch` — a bounded document read through the gateway's own transport. Body `{url, provider?, maxBytes?}`: `url` must be a credential-free absolute `https` URL, `maxBytes` a positive integer (default 256 KiB, hard ceiling 1 MiB). The hostname is checked as text and then resolved asynchronously with `assertPublicDestination` (`core/destination-check.ts`); loopback literals, loopback names and names resolving to a private address are refused with 400 `INVALID_REQUEST`, and no refusal reaches the transport. The reply carries the gateway's own status, content type, byte count, `truncated` and `text`, plus `gateway.requestId`. A `provider` that does not declare a web-fetch capability is refused with 501 `NOT_SUPPORTED` naming that provider and capability; no bundled adapter declares it today, so a provider-scoped read is never silently answered by the gateway's HTTP client. Usage records carry only the request id, model `web-fetch`, outcome, attempts and latency — never the fetched content. Management route: requires a key when management enforcement is on.
- **Model aliases.** A saved alias maps a name a client chooses to a provider and model. A request for the alias is routed to that provider and sent the model it publishes. An alias to a provider with no saved connection is refused and nothing is stored.
- **Model ids are `<slug>/<model>`, and the slug is not always the id.** Every id the gateway hands out carries a short per-provider prefix from a fixed table (`PROVIDER_SLUGS` in `provider-slugs.ts`) — two or three characters, because these ids are pasted into client configs — because a card's title can be renamed and an id built from it would then change under a saved client. Kiro's slug is `kr` while its id is `kiro`, so it serves `kr/claude-sonnet-5`; Codex serves `cd/...`, Kimi Code `kc/...`, Claude Code `cc/...`. **A prefix belongs to exactly one provider** — the table was asked for `kc` twice (Kimi Code and Kilo Code), and Kilo Code takes `klc` rather than sharing it, because a collision routes one product's request to the other. A request is resolved against the provider's id, its current slug, **or a prefix the table used to publish** (`LEGACY_SLUGS`: `opencode-zen/…` still resolves to `opencode`), so an id saved by an older client keeps working — only the ids the gateway *publishes* follow the table. `provider-slug-routing.test.js` asserts both the uniqueness of every prefix and that the legacy ones still route.
- **A full id a catalog lists is the model, not a prefix.** NVIDIA publishes `nvidia/nemotron-3.5-super-vl-120b-a12b`, and `nvidia` is also its provider id; stripping that namespace sent `nemotron-3.5-super-vl-120b-a12b` upstream and returned `404 page not found`, while `nv/nvidia/…` worked. When any connected catalog owns the whole string, the request is left intact and routing finds the connection that lists it; a provider prefix is removed only when the whole id is not a catalog entry. The provider still receives the catalog's upstream `u` value when one is recorded. `provider-prefix.test.js` pins the NVIDIA collision and the TokenRouter `deepseek/…` analogue.
- **Bare model names.** A bare name (no `provider/` prefix) that no connection lists is routed only to a provider that declares its family (`claude`, `gpt`, `gemini`). A `claude-*` name with only an OpenAI connection is refused, not billed to OpenAI. A name a connection lists still routes to that connection.
- `GET /v1/logs/stream` — a server-sent event stream of each finished request, as it is recorded. Each event is the usage record's fields: time, model, provider, connection, outcome, error code, attempt count and request id. It carries no message content, prompt or credential. Management route: requires a key when management enforcement is on.
- `GET /v1/events` — a server-sent event stream of **change notifications** for the dashboard (Phase 4). The gateway compares two counters — the connection revision and the health registry's displayed-state revision — once a second; when either changes it emits `data: {"type":"state","at":"…"}`. It does not rebuild or serialize the connection list (that cost 6–91 ms per client per second), and per-request successes/check timestamps are deliberately excluded so a routine request is not a notification. **The channel never carries connections, credentials or usage** — only "something changed, refresh" — so the client refetches its real data and keeps its polling fallback. It detects changes from any source (a route mutation, the periodic health monitor, a token renewal) without instrumenting each one, and a slow consumer drops notifications safely. Management route: requires a key when management enforcement is on.
- `PUT /v1/providers/:providerId/strategy` — set how a provider's connections share traffic: `priority` (the default, the first connection by priority serves), `round-robin` (connections at one priority take turns), or `fastest` (prefer the lowest measured latency). Body `{"strategy": "round-robin"}`; any other value is a 400. Management route: requires a key when management enforcement is on. `GET /v1/routing` reports each set strategy under `strategies`.
- `PUT /v1/connections/:id` — save or update a connection. Credentials are stated as **`apiKey`**, or as **`credential: "none"`** for a provider that needs no key at all: the two are mutually exclusive and the gateway refuses a body that carries both, an unknown `credential` value, or neither — a missing key is still an error, so "no credential" cannot be reached by forgetting. Before 1.86.0 the route called the API-key parser unconditionally, which made every keyless provider unsavable; Ollama is the card that exercises this. A discovered **model metadata map** (display name, context window, modalities, and per-1M prices) is preserved across a save that does not supply one, and replaced by one that does; it was silently dropped on every save before 1.62.0. An **`id`** names the account to write, which is how **Edit** updates one row instead of adding a second; omitting it reuses the provider's existing connection. The response carries **`duplicate`** when the credential is already saved — `identical` for an API key that is already stored (the existing account comes back and nothing is written) and `updated` for the same sign-in again (it renews the account that holds it) — so a client can say which account this is rather than appearing to add a twin. The check compares a vault-local **fingerprint** of the credential within the provider that owns it, so two accounts of one vendor stay distinct. A record that stores its own credential is compared under its own provider id; a migration-era alias that carries `credentialConnectionId` is compared under the owner whose vault entry it reads.
  An optional **`quotaTier`** (`paid` / `cheap` / `free`, Phase 6) marks the account's allowance tier. Routing prefers paid, then cheap, then free, before the existing priority, so a free account is the automatic fallback when a paid sibling can no longer serve; an unknown value is a 400, and a record with no tier keeps its old placement. Combos need no separate surface: a **virtual model** (`/v1/virtual-models`) already resolves one id to an ordered, strategy-driven list of connections — that is the combo.
  - **What the vault itself refuses, and how it says so.** Two bounds, both stated rather than inferred: a vault holds **250** connections (`OMNIHILBRAS_MAX_CONNECTIONS`), and its metadata file may reach **4 MiB** (`OMNIHILBRAS_MAX_METADATA_BYTES`). A value that is not a positive integer in either keeps the default, because a typo must not leave a vault nobody can open. The metadata is written **compact** — the pretty-printing was about 42% of the payload, spent on a file nothing reads by eye — and both refusals name the limit *and* the way out. These numbers were forced by a real vault: it held **262,137 bytes of the 262,144** the old 256 KiB ceiling allowed, so the next provider could not be added at all, and what that told the person adding it was "The request is invalid." A ceiling an ordinary vault reaches is not a bound, it is a surprise.
- `GET /v1/system` — live CPU and memory of the machine running the gateway. CPU is measured over a short interval (two counter reads, not a boot-average), and memory is host total/free, not a provider or gateway-process figure: `cpu.percent`, `cpu.cores`, `cpu.loadAverage`, `memory.totalBytes`, `memory.usedBytes`, `memory.freeBytes`, `memory.percent`, `uptimeSeconds`, and `sampledAt`. It carries no hostname, credential or request content. The sample is cached for 5 s, because the measurement itself takes 120 ms and the Servers page polls it. Management route: requires a key when management enforcement is on.

- `POST /v1/system/shutdown` — stop the gateway. It answers `{"stopping": true}` **before** it stops, because a
  process that has already gone cannot tell anyone it is going; the same graceful shutdown a `SIGTERM` takes
  runs afterwards, so the opencode instance this gateway owns is stopped and the stores drain. `503
  SHUTDOWN_UNAVAILABLE` when the gateway was started without a shutdown hook (an embedder, a test) — a refusal
  rather than a stop that will not happen — and `405` for any method but `POST`. Management route: the same
  gate as every other write, which is why `/v1/system` is in the gateway's management prefixes. The dashboard
  uses it for the update popup's manual path: copy the install command, stop the server, run the command in a
  terminal, start again with `omnihilbras`.
- `GET /v1/routing` — live routing state: budgets, recent failures and successes, ejection, last latency, last error, and `rateLimitWaitMs` (absent when never checked, `0` when checked and free). The same answer carries `capacityAdapter` when the gateway loaded any explicit capability pools.

  **Capacity adapter.** `OMNIHILBRAS_CAPACITY_ADAPTER` is an optional JSON object keyed by the hard input
  capabilities `vision`, `pdf`, `audioInput` and `videoInput`; each value is `{ "models": ["provider/model", …],
  "enabled": true, "roundRobin": false }` (the array form is accepted as an enabled pool). A model's
  capability facts come only from the input modalities its catalog stated — `image`, `pdf`, `audio`,
  `video` — and a request's requirements come from its content parts or an explicit
  `providerOptions.requiredCapabilities` list. When **none** of the planned models declares every
  required capability, the configured pool models that do are resolved as extra candidates and put
  ahead of the originals; a requested model that already declares the capability is never replaced.
  Pool models must be namespaced so the account serving them is stated, and they pass through the same
  health, cooldown and rate-limit checks as any route. The pool model is sent upstream (catalog `u`
  still applies); the usage record and skip reasons name the model the client asked for, as they do on
  every other surface. There is no built-in fallback model — an unconfigured capability stays
  unconfigured. Per-connection and per-model cooldowns already handle a spent account; this is only a
  capability substitution, not a second cooldown system.

  Routing holds two maps keyed by connection id — the recorded waits behind `rateLimitWaitMs`, and the
  timestamps inside each connection's per-minute budget — and **both are released when a connection is
  deleted**, from `RoutingEngine.plan()`, which is the only place in the process where the live set is known
  to be current. Before 1.66.0 neither had a way to forget: dispatching to 2000 connections and then deleting
  all 2000 left 2000 of each retained. Neither was visible — this route filters by the live connections — so
  nothing about the rendered page changed as the maps grew.

  Retention is by **existence**, not age. `SlidingWindowRateLimiter.prune()` already existed and answers a
  different question ("is this timestamp still inside the window?"); it is kept and still needed, since a live
  connection's window grows until pruned. Pruning waits by age would drop a recorded `0` for an
  intentionally idle connection and report it as never checked, which is the distinction `rateLimitWaitMs`
  exists to preserve.
- `GET /v1/settings` — the configuration **this process loaded**, after defaults, parsing and validation.
  Read-only, and it answers `405` to anything else rather than accepting a write that does nothing. Reports
  `host`, `port`, `localOnly` (computed from the bind host, so it is false in container mode), `container`
  (whether `OMNIHILBRAS_CONTAINER` opted into a non-loopback bind), the four resilience values, `corsOrigins`, `dataDir`, the provider base URLs,
  a `codex` readiness block (`configured`, whether the client in effect is the operator's own or the public
  Codex CLI client, and the redirect URI in effect) so the dashboard can explain a sign-in before the user
  clicks rather than after,
  and two lists: `mutableAtRuntime` (`requireApiKey`, the only one) and `mutableByRestart` (everything else),
  so the dashboard does not present a restart-only value as editable. **No secret is served** — the response
  is built from an explicit field allowlist rather than by filtering, and `assertNoSecrets` then refuses
  (rather than redacts) any credential-shaped key that appears, because a loud failure during review beats a
  quiet one that ships. A service constructed without a loaded configuration reports `settings: null` with a
  reason, because inventing defaults here would duplicate `config.ts`'s own and give one gateway two sets of
  numbers.
- `GET /v1/usage` — recorded per-request usage: totals, the newest records first, a `cost` object, and a
  `breakdown`. Rendered by `UsagePage.tsx` at `/dashboard/usage`. Optional query
  parameters `period` (`today`/`24h`/`7d`/`30d`/`60d`/`all`, default `7d`), `provider`, `model`, `connection`,
  `apiKeyId`, `since`, `until`, `outcome` (`success`/`failure`/`cancelled`), `offset`, `view`
  (`rows` returns only the page records, with no totals, cost or breakdown) and `limit` (0–10000); an unknown `period` or `outcome`, or a malformed `limit`, is a 400 rather than a filter
  that silently matches nothing. `period` resolves server-side to one window (local midnight for `today`) that
  applies to the totals, the breakdown and the listed rows alike, so a chart cannot disagree with the card above
  it; an explicit `since`/`until` still wins, and drives the timeline as well as the totals. `breakdown` is built over **every** matched record, not the listed page
  slice, and holds `byProvider`, `byModel` and `timeline` (hourly buckets for `today`/`24h`, daily otherwise,
  padded across the window so a quiet hour draws as zero rather than collapsing the axis). Each group carries
  `inputTokens`, `outputTokens` and `tokensMeasured`, where `tokensMeasured` is the count of records that
  actually reported usage — so a group at `tokensMeasured: 0` is an absence the page labels rather than a
  measured zero — plus `costUsd`, `pricedRequests` and `unpricedRequests`, where `pricedRequests: 0` with a
  non-zero `requests` means no price was published. The same every-record array also builds `reliability`:
  nearest-rank latency percentiles (`measured`, `p50`, `p90`, `p99`, `max`, with the percentiles **omitted**
  when no record carried a reading, so an unmeasured window cannot render as `0 ms`), `failoverRequests` and
  `maxAttempts` from the recorded attempt counts, `incomplete` for successes whose stream never closed, and
  `errors` — provider error codes on failed requests, most frequent first — with `uncodedFailures` for failures
  that carried none. Cancellations never enter the error table. **A record holds no prompt, no response, no headers and no
  credential** — the type has no field capable of holding one, so there is nothing to redact. Token totals sum
  only over records whose provider reported usage, and `tokensUnmeasured` is `true` when *no* record did, so an
  absence is not presented as a measured zero. `cacheMeasured` and `reasoningMeasured` are the counts of records
  that reported cache or reasoning fields at all, because a sum of 0 cannot tell "the provider said zero" from
  "the provider said nothing". **`retained` (4.13.0)** names what the store actually keeps —
  `{ backend, maxRecords, records, oldestAt, atCapacity }` — so a window older than `oldestAt` reads as dropped
  history rather than as zero usage; the page prints that sentence when `atCapacity` is true. The priced
  summary view is cached for at most 15 s per gateway, keyed by the store's record revision and the model
  catalog, so an idle page does not re-price 50k records on every poll while a new request or a price edit
  invalidates it immediately. A gateway started
  without a usage store answers `recording: false`
  with empty totals rather than zeros that read as "nothing was spent". Behind the admin key when enforcement is
  on, with
  `/v1/routing`: a record describes what this machine talks to.
  Each record also carries `requestId`, the logical request's id, and `path`, the ordered list of connections
  tried with each outcome, so a failover shows which connection failed and which one answered. Both are optional:
  records written before they existed show only the total `attempts`. Records written after 4.1 also carry
  `actor` (`key`, `dashboard` or `anonymous`), `apiKeyId`, `apiKeyPrefix` and `workspaceId`; `apiKeyId`,
  `workspaceId` and `actor` are accepted as filters and `byKey` groups the matched records, with each group's
  own `tokensMeasured` so a key whose records reported no usage shows an absence rather than zero tokens. Older
  records have
  no attribution and are grouped as `unattributed` rather than as zero spend. `path` entries record a connection id, a
  provider id, whether the attempt was sent (`dispatched`), its outcome and an error code, and nothing else.
  The page's provider canvas is drawn from `breakdown.byProvider` and **classifies from the window, not from
  live state**: gold means the provider served a request in the window, red means everything it did failed,
  dim means it is configured and unused. There is no in-flight state on this page, so "active" does not mean
  "serving right now". Its animation stops when the tab is hidden or the canvas is off-screen, which is why the
  effect is affordable.
  **Storage backend (4.13.0):** usage persists to SQLite (`usage.db`, via the built-in `node:sqlite`, Node ≥22.5)
  when the runtime has it, and to `usage.json` otherwise. `OMNIHILBRAS_USAGE_STORE` is `auto` (the default),
  `sqlite` or `json`; an explicit `sqlite` still falls back to JSON rather than refusing to start when the driver
  is absent. The SQLite store writes **one row per request** (WAL, `synchronous=NORMAL`), trims by sequence and
  keeps **50,000 records** by default; `OMNIHILBRAS_USAGE_MAX_RECORDS` (100–1,000,000) bounds the SQLite
  backend, while the whole-file JSON fallback keeps its own **5,000-record** ceiling so a runtime without
  `node:sqlite` is not asked to serialize tens of megabytes every flush.
  The JSON store remains one bounded file and keeps its 1,000-record default, because it rewrites the file whole.
  An existing `usage.json` is imported into the database once, on first run, and a database created by the earlier
  opt-in schema (`seq, id, json`) is migrated in place by adding `at`/`at_ms` and backfilling them. Both backends
  share the same query/summary/normalisation helpers and answer identically
  (`Kernel/API/test/usage-store-contract.test.js` runs one contract against both). Before 4.13.0 the default
  1,000-record cap covered 15 hours on a measured installation, so every window above it returned the same rows;
  that is what the larger default fixes.
  **State backend (4.0.0-alpha.3):** every other local store now writes through one `StateDocument` seam
  (`Kernel/API/src/core/state-document.ts`). `OMNIHILBRAS_STATE_BACKEND=sqlite` stores each document in
  `<dataDir>/state.db` with WAL, a `documents` row per store and an append-only `events` journal carrying the
  collection name, byte count and SHA-256 — never the payload. An existing JSON file is imported once on first
  read, and a row that already exists wins over a stale file. An explicit `path` always means a JSON file, so
  fixtures and callers that name a file keep that file. JSON remains the default for the alpha line; the
  default flips after the migration has been exercised against every store. `GET /v1/events` accepts
  `Last-Event-ID` and replays the journal before resuming live notifications. Every store passes an explicit
  byte cap to `read()` (the setting is a boot-time file, refused above 1 MiB before it is read), and every JSON
  document write takes the same interprocess lock the vault uses, so two writers cannot interleave a
  replacement. A store that loaded before another process wrote can still overwrite that process's records:
  closing that needs a per-store read-modify-write under one lock, which the vault does and the other stores
  do not yet.
  **Trace export (4.2.0):** `OMNIHILBRAS_OTEL_ENDPOINT` (an OTLP/HTTP JSON receiver, e.g.
  `http://127.0.0.1:4318/v1/traces`) turns on spans for every finished request. `OMNIHILBRAS_OTEL_HEADERS`
  is a JSON object of header values, `OMNIHILBRAS_OTEL_SERVICE_NAME` defaults to `omnihilbras`, and
  `OMNIHILBRAS_OTEL_SAMPLE_RATE` is 0–1. Attributes are a pinned `gen_ai.*` subset plus
  `omnihilbras.outcome`/`attempts`/key and workspace ids. **Prompts, messages and tool arguments are
  never exported**; the exporter is hand-written (no dependency), bounded (512 spans) and fails open, so a
  collector that is down never costs a request. A second pass also exposes `GET/PUT /v1/guardrails`.
- `GET /v1/spend?scope=key|workspace&id=…&period=day|week|month|total` — what one key or workspace has spent
  from the durable spend ledger, and how much of its budget remains. `spend` carries `usd`, `usdMicros`,
  `tokens`, `requests`, `unpricedRequests` and `heldUsd` (in-flight reservations); `budget` and `status`
  (`remainingUsd`, `remainingTokens`, `resetAt`) are present when a budget is configured. Windows are UTC,
  money is integer micro-USD, and a model with no published price increments `unpricedRequests` rather than
  contributing an invented dollar figure. Owner-only; a gateway started without a ledger answers `ledger: false`
  with a reason instead of zeros. The ledger is an **append-only journal** (one small event per settled request,
  hold or release) rather than a whole-document rewrite every 250 ms; a legacy JSON object is migrated on the
  first flush, and a snapshot compacts the journal past 20k lines.
- `POST /v1/mcp/plugins/approvals/:id` — mint a one-shot approval for a plugin tool that its registry
  entry marks `ask`. The token is bound to that plugin, valid for five minutes, consumed by the next
  `tools/call` carrying `x-omnihilbras-approval`, and held in memory (a restart forgets it). A plugin
  entry may declare `tools.allow` and `tools.ask`; an allow list also filters `tools/list`, and a
  denied tool is refused before it reaches the child's stdin.
- `GET/POST /v1/prompts`, `GET /v1/prompts/:id`, `POST /v1/prompts/:id/versions`,
  `POST /v1/prompts/:id/activate`, `POST /v1/prompts/:id/render`, `DELETE /v1/prompts/:id` — a local,
  versioned prompt registry. Every edit appends a version; activating an older one is one call, and
  rendering refuses a missing variable rather than leaving `{{name}}` for a model to read. Prompts are
  content, exported with the encrypted backup, never credentials.
- `POST /v1/batches` — submit up to 1,000 chat requests as one durable record (`requests[].custom_id`,
  `requests[].body`). Returns `202` with a `batch`; `GET /v1/batches`, `GET /v1/batches/:id` and
  `POST /v1/batches/:id/cancel` follow it. Items run through the ordinary routing, budget gate and
  usage accounting; completion is also a `batch.completed` webhook. A gateway restarted mid-batch
  marks it `interrupted` rather than pretending it finished. Native provider batch APIs are not used
  yet — the gateway runs the items itself with bounded concurrency.
- `GET/POST /v1/webhooks`, `DELETE /v1/webhooks/:id`, `POST /v1/webhooks/test` — signed delivery for
  `batch.completed`, `video.completed`, `budget.threshold` and `test`. Signature is
  `sha256=HMAC(secret, "<timestamp>.<body>")` in `x-omnihilbras-signature` with
  `x-omnihilbras-timestamp` and `x-omnihilbras-event`; retries back off, deliveries are bounded, and
  the signing secret is returned once at creation. Only `https` public destinations are called;
  `OMNIHILBRAS_WEBHOOK_ALLOW_LOCAL=1` is the explicit override for a local receiver. The signing
  secret is stored **encrypted at rest** with the installation key (`secrets.key`, the connection
  vault's key) under a distinct HKDF label; a legacy plaintext record loads and is sealed on its next save.
- `POST /v1/rerank` — `{ model, query, documents: [{ id?, text }] | string[], top_n? }`, served by a
  connection whose adapter declares `rerank`. No connection declares it today, so the route answers
  `501 NOT_SUPPORTED` rather than inventing scores; it is a capability surface, not a lexical
  fallback. Usage is recorded like any other billable request.
- `DELETE /v1/cache` — empties the exact response cache **and** the opt-in semantic cache, answering
  `{cleared: true, exact: <n>, semantic: <n>}` with the entries each held (semantic is `0` when it is not
  enabled). The cache serves direct service calls only;
  **client requests are never deduplicated** (a load invariant asserted in `load.test.js`). TTL,
  entry count, persistence and the opt-in local semantic layer are
  `OMNIHILBRAS_RESPONSE_CACHE_TTL_MS`, `_ENTRIES`, `_PERSIST=1`, and `OMNIHILBRAS_SEMANTIC_CACHE=1`
  with `_THRESHOLD`/`_TTL_MS`.
- `GET /v1/guardrails` / `PUT /v1/guardrails` — the guardrail policy, as data. Rules are `block`,
  `flag`, `redact`, `limit`, `tool` and `injection`; `dryRun` reports findings and a
  `x-omnihilbras-guardrail` header without refusing. A `block` refuses with `422 GUARDRAIL_BLOCKED`
  and names the rule. Request rules run before dispatch; response rules scan a non-streaming answer.
  **Streaming output cannot be unsent** — bytes already sent are not recalled, and the page says so.
  A rule whose shape cannot be read is refused at `PUT` rather than silently dropped.
- `PATCH /v1/keys/:id` — one intent per request, now also `tpm` (tokens per minute), `budget`
  (`{ usd?, tokens?, period }`, or `null` to clear), `allowedProviders`, `allowedModels` (globs) and
  `allowedRoutes`. A budget is checked before dispatch and settled from the usage record; a key over its
  budget is refused with `402 BUDGET_EXCEEDED`, over its token quota with `429 QUOTA_EXCEEDED`, and a
  disallowed model or route with `403 POLICY_DENIED`. Refusals carry `x-omnihilbras-budget-remaining-usd`,
  `-tokens`, `-reset` and, when a window resets, `retry-after`. Every restriction is opt-in.
- `POST /v1/oauth/cline/start` — begin a sign-in; returns the sign-in URL, a session id, and a single-use `state`.
- `GET /v1/oauth/cline/authorize` — build the Cline sign-in URL for a loopback callback.
- `GET /v1/oauth/cline/callback` — where the provider redirects the browser; completes the exchange and reports the outcome.
- `GET /v1/oauth/cline/session/:id` — whether a started sign-in is pending, connected, failed, or expired.
- `POST /v1/oauth/cline/exchange` — exchange a pasted callback URL or code, prove the token against Cline, then save the connection.
- `POST /v1/oauth/clinepass/start` — begin the ClinePass sign-in. It uses Cline's WorkOS grant and callback, but the session records `clinepass`, so the saved connection, credential and model tier belong to this card.
- `GET /v1/oauth/clinepass/session/:id` — whether a started ClinePass sign-in is pending, connected, failed, or expired.
- `POST /v1/oauth/clinepass/exchange` — exchange a pasted callback URL or code, prove the token, then save the connection under `clinepass`.
- `POST /v1/oauth/kiro/start` — begin a Kiro sign-in. A company IAM Identity Center tenant supplies its own `startUrl`; a plain Builder ID sign-in omits it and gets the public one.
- `GET /v1/oauth/kiro/session/:id` — whether a Kiro sign-in is pending, connected, failed, or expired.
- `POST /v1/oauth/kiro/import-token` — spend a refresh token the user exported from Kiro. **The pasted
  token is spent once to obtain an access token, and the access token is what is stored**, so the
  long-lived secret a user pastes is not the credential every later request authenticates with. A
  refresh token is bound to the client it was issued to, so an imported one is redeemed against a
  client registered here; AWS refuses a token from another client with `invalid_grant` and that
  answer is passed through rather than reported as a bad paste.
- `POST /v1/oauth/kiro/api-key` — store a long-lived Kiro/CodeWhisperer key **as given**. It has no
  refresh token, so it cannot be renewed and has to be replaced by hand. This is the one credential
  route that stores the pasted secret itself, which is why it is written down separately.
- `POST /v1/oauth/kiro/social/start` — begin a Google or GitHub sign-in. Returns a device code and
  verification URL; the dialog opens the URL and polls the same session until it is approved, so
  nothing is pasted back.
- `POST /v1/oauth/opencode-console/start` — begin an OpenCode Console device-flow sign-in.
- `GET /v1/oauth/opencode-console/session/:id` — whether a device flow is awaiting approval, connected, or failed. When the account has more than one workspace the status is `pending` and carries `workspaces` (`id`, `name`) to choose from.
- `POST /v1/oauth/opencode-console/session/:id/workspace` — body `{ "workspaceId": "…" }`. Saves the OpenCode Console connection with the chosen workspace. The id must be one offered by the sign-in.
- `POST /v1/oauth/opencode/start` — begin an OpenCode Console device-flow sign-in that saves under the OpenCode Zen provider id.
- `GET /v1/oauth/opencode/session/:id` — poll the OpenCode Zen sign-in to completion.
- `POST /v1/oauth/opencode-go/start` — begin an OpenCode Console device-flow sign-in that saves under the OpenCode Go provider id.
- `GET /v1/oauth/opencode-go/session/:id` — poll the OpenCode Go sign-in to completion.
- `POST /v1/oauth/zcode/start` — begin a standalone ZCode sign-in against ZCode's own OAuth server. Body `{ "provider": "zai" | "bigmodel" }`, defaulting to `zai`, and takes an optional `"addAccount": true`. **`addAccount` decides the
saved id, and it is remembered on the flow rather than only on the paste route**: the poll is what
saves the connection, and it used the fixed provider id, so a second sign-in silently overwrote the
first — the paste path already minted `<id>-<12 hex>`, and the two disagreed about what "another
account" means. Returns `{ authorizeUrl, flowId, expiresAt, pollIntervalSec }`; the server-issued poll token stays in the gateway and is never returned to the browser. This is ZCode's `oauth/cli` flow, so no desktop app and no `zcode://` scheme handler are needed.
- `GET /v1/oauth/zcode/session/:id` — one poll of that sign-in: `pending`, `expired`, `failed`, or `ready`. On `ready` the gateway proves a 1-token turn with `data.token` (the `zcodejwttoken` the OAuth server returns), then saves the connection; a plan that cannot infer on the Start Plan lane is reported instead of stored.
- `PUT /v1/settings/require-api-key` — turn LLM-surface enforcement on or off.
- `POST /v1/backup/export` — body `{"passphrase": "..."}`; returns `{"backup": envelope}`. The envelope is
  AES-256-GCM with a scrypt-derived key; its payload is version 2 and carries one section per file-backed
  store: `connections` (every connection with its credential — API key, OAuth sign-in or keyless — plus the
  provider strategies and model aliases), `apiKeys` (hashes and the enforcement flag), `usage`,
  `virtualModels`, `skills`, `workspaces`, `tunnels`, `proxyPools`, `providerNodes` and `mitm`, plus
  `webProfiles` — the session files (`Default/Cookies`, `Default/Local Storage`, `Default/Session Storage`,
  `Default/IndexedDB`) of the ChatGPT Web and Gemini Web browser profiles, which is where an interactive
  sign-in writes its session. Chromium's caches are deliberately not carried: 6.9 MB per profile against
  ~40 KB of session files, measured, inside a 20 MiB payload. The
  passphrase is not stored; a lost passphrase means the backup is unreadable. **Not carried, deliberately:**
  `secrets.key` and the dashboard token (credentials travel decrypted and are re-wrapped under the
  destination's own master key on import), settings (environment variables, not stored state) and the token
  saver's cache (memory only). A payload version 1 — which carried only `connections`, `strategies` and
  `apiKeys` — still imports. Export checks the envelope's structural size bound before returning instead of
  decrypting its own fresh result, so the importer's ceiling is enforced without a second scrypt pass.
  Management route.
- `POST /v1/backup/verify` — body `{"passphrase": "...", "backup": envelope}`; decrypts and validates the
  same way import does, returning per-section record counts, the payload version/createdAt and the sections
  the file does not carry. It writes nothing, so an import can be previewed before it replaces anything.
- `POST /v1/backup/import` — body `{"passphrase": "...", "backup": envelope, "confirmReplace": true}`.
  **Replaces every section the file carries** and leaves a store the file does not mention untouched. Every
  section is validated before any store is written, so an unreadable payload changes nothing anywhere rather
  than half-replacing the installation. Returns `{connections, strategies, aliases, apiKeys, removed,
  sections, notCarried}` — counts per section, plus the names of the sections the file did not carry. A
  missing confirmation is a 400; a wrong passphrase or a damaged envelope is refused before anything is
  changed. Management route.
- `POST /v1/images/generations` — generate images, OpenAI shape `{model, prompt, n?, size?, quality?, response_format?, user?}`; returns `{created, data:[{url?, b64_json?, revised_prompt?}], provider, gateway}`. Authenticated like the LLM surface.
- `POST /v1/videos/generations` — create a video job (billable surface). Body `{model, prompt, ...}`; `model` may carry a `provider/` prefix, and `x-omnihilbras-connection` pins the account. `POST /v1/videos/edits` and `POST /v1/videos/extensions` are the same job-creation surface. A job that reaches a video-capable adapter returns `{id, connectionId?, status?}` where `id` is the upstream `request_id` verbatim — creation never invents a URL — and the response echoes `x-omnihilbras-connection` so the client can poll the same account. A create may carry `Idempotency-Key`: the first successful response is stored for 24 hours under the caller plus key and replayed with `idempotency-replayed: true`; reusing that key with a different body is `409 CONFLICT`, and no second upstream job is dispatched.
- `GET /v1/videos/:id` — poll a video job. The creating connection is named by `x-omnihilbras-connection` (or `?connection=`); `?provider=` is a fallback only, and a poll naming neither is refused — the gateway keeps no global job table. A successful poll returns the upstream `status` verbatim and `video.url` **only** when the upstream itself reports completion and published a URL; a pending answer has no URL at all.
  `xai` is the one bundled adapter that declares `video`; it POSTs `videos/<action>` and GETs `videos/<id>` through the gateway transport with the pinned connection's credential, and strips only its own `xai/` model prefix before forwarding. Every other provider answers `NOT_SUPPORTED` by name with the one planned attempt in `details.attempts`. Refusals, successes and client aborts are all written to the usage ledger; no path fabricates a job id or a completion URL. A new provider opts in from its own SDK package, never from a changed capability list in the shared source.
- `GET /v1/virtual-models` — every persisted virtual model, enabled or disabled. A virtual model id must
  start with `oh/`; a target names a saved connection and an upstream model that connection lists.
- `POST /v1/virtual-models` — create. Body `{id, name?, enabled?, strategy?, targets[], routerModel?, confidenceThreshold?, sessionSticky?, judgeModel?, quorum?, graceMs?, hardTimeoutMs?}`; `strategy` is
  `priority`, `round-robin`, `fastest`, `smart` or `fusion`. `smart` requires a concrete `routerModel` id and validates `confidenceThreshold` (0–1, default 0.8) and `sessionSticky` (default true); `fusion` requires a concrete `judgeModel` id and validates `quorum` (≥1), `graceMs` and `hardTimeoutMs`. All new fields persist in the store and round-trip through the encrypted backup. Returns `201 {model}`.
  **`smart` spends a real billable router turn.** The router answers with `{"choice": "<upstream model id>", "confidence": number}`; a choice below the threshold, an id outside the target set, a parse failure or a router error leaves declared target order unchanged. With `sessionSticky` the choice is reused for the same conversation (identified by a hash of its first user turn, never stored in prompt form) so later turns do not pay for another router call.
  **`fusion` fans the same prompt to every enabled target in parallel and asks one judge to synthesise.** Panel calls are non-streaming with tools stripped; the judge sees `[Source N]` anonymised answers and keeps the client's tools. Collection uses quorum, a straggler grace window and a hard timeout; a client abort is propagated to every outstanding member. Zero enabled members (a target disabled, or its connection disabled) is refused before any turn; every member failing is a 503, never a fabricated answer. The Models selector states both extra costs in words before the model is saved.
- `PUT /v1/virtual-models/:id` — replace the model. The path id and body id must match; `PATCH` is accepted
  as the same operation. An enabled model needs at least one enabled target.
- `DELETE /v1/virtual-models/:id` — remove the mapping; `404` when it does not exist.
- `GET /v1/skills` — every persisted skill. `GET /v1/skills/:id` — one skill.
- `POST /v1/skills` — create. Body `{id, name?, description?, content?, enabled?}`.
- `PUT /v1/skills/:id` / `PATCH` — replace or update. `DELETE /v1/skills/:id` — remove; `404` when absent.
- `GET /v1/workspaces` / `GET /v1/workspaces/:id` — list/get. `POST /v1/workspaces` — create `{id, name?, description?, enabled?}`. `PUT`/`PATCH`/`DELETE /v1/workspaces/:id` — update/remove.
- `GET /v1/tunnels` / `GET /v1/tunnels/:id` — list/get. `POST /v1/tunnels` — create `{id, name?, provider?, token?, publicUrl?, enabled?}`. `PUT`/`PATCH`/`DELETE /v1/tunnels/:id` — update/remove.
- `GET /v1/mitm` / `GET /v1/mitm/:id` — list/get. `POST /v1/mitm` — create `{id, name?, port?, enabled?, certPath?}`. `PUT`/`PATCH`/`DELETE /v1/mitm/:id` — update/remove.
- `GET /v1/proxy-pools` / `GET /v1/proxy-pools/:id` — list/get. `POST /v1/proxy-pools` — create `{id, name?, proxies?, strategy?, enabled?}`. `PUT`/`PATCH`/`DELETE /v1/proxy-pools/:id` — update/remove.
  A tunnel `token` and every proxy-pool entry (which may carry `user:pass@`) are stored **encrypted at rest** with
  the installation key, under a distinct HKDF label from the connection vault; the API still returns them
  decrypted to a trusted caller, and a legacy plaintext record is sealed by the next save.
- `GET /v1/provider-nodes` / `GET /v1/provider-nodes/:id` — list/get. `POST /v1/provider-nodes` — create `{id, name?, providerId?, connectionId?, enabled?}`. `PUT`/`PATCH`/`DELETE /v1/provider-nodes/:id` — update/remove.
- `GET /v1/observability` — gateway stats: uptime, version, per-store counts.
The dashboard reads these four stores read-only on `/dashboard/mitm`, `/dashboard/proxy-pools`, `/dashboard/tunnels` and `/dashboard/skills`: a page shows only fields the gateway returned, prints a `NOT_SUPPORTED` refusal verbatim, and never starts a timer that changes a success state.
- `GET /v1/observability/request-details` — the opt-in request-detail store, filtered by `?requestId=` and bounded by `?limit=` (max 200). When no store is configured the route answers `{data: [], enabled: false, reason}` rather than inventing details; with one, each row carries only request id, time, model, provider, a sanitised error line, tool names and schema byte counts — never a prompt, response, header or credential. The store is enabled with `OMNIHILBRAS_REQUEST_DETAILS=1`, writes `request-details.json` under the data directory as **one record per line** (a legacy single-object file is migrated on its next record and compacted at twice the record bound), and is bounded by record count (200), age (7 days) and file bytes (512 KiB). It is deliberately separate from `UsageRecord`, whose keys are asserted to contain no content field.
- `GET /v1/pxpipe` — **configuration status, not a health probe.** Answers `{pxpipe: "configured"|"not_configured", probed: false}` from the loaded `OMNIHILBRAS_PXPIPE_URL`; neither value claims the far end answers. `GET /v1/token-saver` reports whether a configured pipe actually ran for a request.
- `GET /v1/locale` — list locales. `GET /v1/locale/:lang` — locale strings.
- `GET /v1/runtime/opencode` — whether the OpenCode server is installed, where, and whether a
  service answers. `POST /v1/runtime/opencode/install` — download the official release for this
  platform into `<dataDir>/runtime/opencode`, run it once to prove it starts, and record the artifact's
  SHA-256 beside it. `POST /v1/runtime/opencode/start` — start `opencode serve --service` when a binary
  exists. `POST /v1/runtime/opencode/*` is the family; nothing else lives under it.
  **Why this exists:** `opencode-console`'s free models are served only through the OpenCode client's
  own service, so a device that has never seen OpenCode cannot use them — measured, the same request
  with the account's own token, org, client headers, session shape, tool-carrying body and even through
  the machine's system proxy is refused `429 FreeUsageLimitError` from Node, from Bun and from curl,
  while the service on the same machine answers in the same minute. These routes close that gap without
  a README: the gateway fetches the same asset the documented installer fetches.
  **No upstream checksum is verified, because none is published** — the official installer checks only
  that the asset exists — so the hash is recorded rather than compared, and the binary is proved by
  running `--version`, which is a different and weaker claim, stated as such.
  **The instance is the gateway's own, not a borrowed one.** It runs with `XDG_CONFIG_HOME` *and*
  `XDG_STATE_HOME` pointed inside the local data directory — `<local data>/runtime/opencode/service/{config,state}`
  — on port `49390` (`OMNIHILBRAS_OPENCODE_PORT` moves it), started when the gateway starts and stopped when
  it stops, with the pid recorded in `<local data>/runtime/opencode/service/service.pid`. `serviceOwned` is
  true when that pid file names the process the registration names and the process is still there, or when an
  orphan of the gateway's own was adopted from `/proc` (see below): an instance someone started by hand
  against the gateway's paths is discovered and used, and is never killed by a gateway that did not start it.
  **Owning the state directory is what keeps the instance alive.** OpenCode reaps the occupant of the
  *canonical* registration file when it starts, so an instance registered there is killed whenever the app is
  opened — measured: ours died within seconds of the app opening, and the canonical file had been rewritten to
  the app's url and pid. Registered in our own state directory, no OpenCode process learns our pid: the same
  measurement now leaves ours running, and the app's own instance untouched.
  **`XDG_DATA_HOME` is deliberately not redirected.** The account credentials the free tier is derived from
  live there — static analysis of `opencode` 2.0.28 found the decision made by `opencode.ai` from those
  credentials, with the refusal sentence relayed back, and nothing in the state directory carrying an
  entitlement at all. A machine with no OpenCode data therefore has no free tier; that is a read, and it is
  the one dependency that remains.
  **A registration whose process is gone is not adopted.** `serviceRunning` answers whether a service is
  there, not whether a file says so: a file outlives the process that wrote it, and treating one as
  running is what made a boot report a running service on an empty port and answer its first turn `502`.
  Stale registrations are skipped and a fresh instance is started instead.
  **An instance of ours that is still answering is adopted, not reported as a conflict.** Both of the
  gateway's records can be lost while the process it started is alive and serving — found three times in one
  day on this machine, once after 42 minutes, with the status reading `running false | owned false |
  portOccupied true` and the OpenCode providers down until a person killed the pid by hand. When the port
  answers and nothing is registered in the gateway's own state directory, Linux `/proc` is read for a process
  whose command line carries the service markers on *our* port **and** whose environment carries **our**
  `XDG_STATE_HOME` (the directory `opencodeOwnServiceEnv` gives the instance we spawn); that pid is written to
  `service.pid` and an endpoint is built from the port and the config password, so the providers work
  immediately even if the instance never registers again. Nothing is signalled — adoption is the opposite of
  the conflict report — and a holder that fails either half (the user's own OpenCode app serves the same
  binary on 49374) keeps the same refusal and the same message it always had. Where there is no `/proc` the
  process table is simply unreadable, and the conflict report is what remains.
  **A remembered endpoint is re-checked before it is used again.** The endpoint used to be cached for the life
  of the process, so the app being closed left every later turn against a dead port — measured, the turn after
  it failed in 14 ms with `502` and no instance was ever started. A TCP probe now drops a dead endpoint and
  re-runs discovery, which starts ours.
  **The instance is kept running, and only when nothing else is.** A supervisor checks every 10 seconds and
  starts ours when no service is live, so the app wins whenever it is open (the provider then uses the app's
  service, which is the same service) and ours returns when it closes — measured, unprompted within 18 seconds.
  It never reaps the app's instance.
  **The runtime's directory is the local data directory, never the connection store's.** Routes used to pass
  `config.dataDir` (`~/.config/omnihilbras`) into every runtime call while the gateway's own boot, supervisor
  and shutdown used `~/.omnihilbras`, so one gateway ran two instances and recorded two pid files: shutdown
  read one and stopped nothing, because the instance actually running was recorded in the other.
- `POST /v1/audio/speech` — TTS route. `POST /v1/audio/transcriptions` — STT route. **No bundled adapter declares `capabilities.audio`**, so both answer `501 NOT_SUPPORTED` by name before a provider is asked; the route shape exists, the provider capability does not. `POST /v1/search` — search (DuckDuckGo instant answer).
- `POST /v1/mcp` — Model Context Protocol JSON-RPC 2.0 endpoint over **Streamable HTTP**. Methods: `initialize`, `tools/list`, `tools/call`; notifications (a request with no `id`) are acknowledged with `202` and no body. Tools: `list_connections`, `list_models`, `gateway_status`. `2025-11-25` is negotiated by default, `2024-11-05` is accepted and returned when a client asks for it, and a version this build does not know falls back to `2025-11-25`; an invalid `MCP-Protocol-Version` header is refused with 400. Clients must send `Accept: application/json, text/event-stream` (otherwise 406), and a browser `Origin` outside the gateway's allowlist is refused with 403. `GET` is answered with an explicit 405 (`Allow: POST, OPTIONS`) because this gateway has no server-initiated messages to stream; the keep-alive tools remain three introspection calls. Authenticated like the LLM surface (gateway API key or trusted dashboard origin). Management route.
- `GET /v1/mcp/plugins` — operator-registered stdio plugin ids from `<gateway state>/mcp-plugins.json` (each entry: `id`, absolute `command`, optional `args`); a request can never name a command. `GET /v1/mcp/plugins/stream/:id` — SSE stream of newline-delimited JSON-RPC frames from that plugin's child, bounded to 50,000 characters per tool-result text block; the child is killed when the last subscriber leaves or the client aborts. `POST /v1/mcp/plugins/message/:id` — send one newline-delimited JSON-RPC frame to that child (202 on accept); a tool named `shell` is refused by name and filtered out of `tools/list` answers. Children spawn with `shell: false` and an argv array, are supervised per id, and require the same gateway key and browser `Origin` gates as `/v1/mcp`. No plugin id is spawned unless the operator registered it.
- `GET /v1/mcp/servers` — the operator's outbound MCP registry, **without credential values**. Each record carries `id`, `name?`, `transport` (`stdio` or `http`), `enabled`, `args`, `toolPolicy` (`allow`/`deny` server-tool names), `timeoutMs`, `headerNames` and `envNames` (names only), plus the last observed `connected`, `toolCount`, `tools?` (the server's own names), `lastError?`, `lastCheckedAt?` and `latencyMs?`. `PUT /v1/mcp/servers/:id` — create or replace one record; the body names the policy `tools` and the response reports it as `toolPolicy`. A `stdio` record needs an absolute `command`; an `http` record needs an `http(s)` `url`. `headers` absent keeps the stored values and an empty object clears them, so an edit form never has to receive a secret back. `GET /v1/mcp/servers/:id` returns one record in the same projection; `DELETE /v1/mcp/servers/:id` removes it and stops its child. `POST /v1/mcp/servers/:id/test` performs a real `initialize` + `tools/list` and answers `{ ok, latencyMs, tools, error? }` — a refused connection is `ok: false` with the server's own error, not an HTTP failure. In every case a server can only be spawned by an id the operator registered; a request never names a command, an argument or a URL. Management route.
- **MCP tools reach providers through the inference path.** When enabled servers exist, their `tools/list` entries are declared to every tool-capable provider as `mcp__<server>__<tool>` (provider-safe, ≤64 characters, hash-suffixed on collision), and a call to one is executed by the gateway, appended as a tool result and followed by another provider round (at most four rounds). The client sees only its own tool calls: a gateway-managed call is never forwarded, and a streamed round forwards function-call deltas when the round completes so a call cannot leak before its name is known. `x-omnihilbras-mcp: off` opts one request out (`on` is accepted for what absence already means). Providers whose capability row says `tools: false` receive nothing. `OMNIHILBRAS_MCP=off` darkens the surface without deleting the registry; `OMNIHILBRAS_MCP_MAX_TOOLS` (default 200) and `OMNIHILBRAS_MCP_RESULT_BYTES` (default 65536) bound the whole surface and one tool result. The `/v1/mcp/plugins` bridge is unrelated: it serves a browser, not a provider.
- `GET /v1/models` includes every enabled virtual model with `virtual: true` and `providers`, the target
  provider ids. The upstream model override is a routing detail; clients send the `oh/` id.
- `POST /v1/token-saver/analyze` — body `{"messages": [...]}` or `{"text": "..."}`. Runs the configured
  savers in memory and returns before/after bytes, estimated tokens saved and one row per saver (`ran` or
  `skipped` with the reason). The text is not stored, and no provider request is made; external savers are
  called only when configured and still fail open.
- `GET /v1/token-saver/stats?period=` — per-saver and per-provider savings from usage records:  requests with telemetry vs with savings, estimated tokens/bytes saved, ran/skipped counts per saver,
  and provider cache read/write. A request with no compression telemetry is counted but not attributed to
  a saver. Management route.
- `GET /v1/token-saver/:id` — returns `{"id","content"}` for the original behind a
  `<<token-saver:<id> ...>>` marker. Only ids in the gateway's bounded in-memory store resolve; a miss is
  a 404, never a fabricated empty prompt. Management route. Compression itself is opt-in with
  `OMNIHILBRAS_TOKEN_SAVER=1`; `x-omnihilbras-token-saver: off` disables it for one request.
- **History trimming and cache anchoring** are opt-in configuration, not routes. With
  `OMNIHILBRAS_HISTORY_TRIM_TOKENS` set, the gateway stubs whole old turns once the estimated input
  exceeds it, preserving the system prompt, the first user message, the last
  `OMNIHILBRAS_HISTORY_TRIM_KEEP_RECENT` messages and `is_error` tool results; the original is retrievable
  from the same store. With `OMNIHILBRAS_CACHE_ANCHOR=1`, adapters that support provider cache breakpoints
  re-anchor them on the final body after the savers run. `/v1/settings` reports both. The persistent form is
  `$XDG_CONFIG_HOME/omnihilbras/settings.json` — `{"historyTrim":{"maxInputTokens":200000,"keepRecent":8}}` —
  read by the gateway entry point before configuration is loaded; an explicitly exported variable wins over
  the file, per key, and a malformed file is printed and ignored rather than preventing startup.
- **Prompt shaping and external savers** are opt-in configuration, not routes.
  `OMNIHILBRAS_CAVEMAN` and `OMNIHILBRAS_PONYTAIL` append one system instruction (idempotently) and are
  reported as `ran` with no invented input saving. `OMNIHILBRAS_HEADROOM_URL` posts `{messages, model}` to
  `{url}/v1/compress` and accepts `{messages, tokens_saved?}`; a reported delta with less than 5% message
  shrink is rejected as phantom savings. `OMNIHILBRAS_PXPIPE_URL` runs only for adapters that advertise
  Anthropic image context (currently `anthropic`) and posts `{messages, model, options}` to
  `{url}/v1/transform`, accepting
  `{messages, applied, reason?, imageCount?, imageTokens?}`. Both time out and fail open: any error leaves
  the conversation untouched and records `state: "skipped"` with a reason. `x-omnihilbras-token-saver: off`
  opts out of all of them for one request.
- `POST /v1/web-cookie/deepseek-web-v2/connect` — body `{ "userToken": "..." }`. Stores the DeepSeek
  Web V2 connection after DeepSeek accepts the token. Called by the desktop app's **sign-in window**,
  which loads `chat.deepseek.com` and hands over the session that window ends up holding, and by the
  paste field. **Why a window:** measured, `POST /api/v0/users/login` carries a 224-byte opaque blob we
  cannot build, and requesting the emailed code needs an hCaptcha token minted on DeepSeek's own origin
  against their sitekey — so credential entry happens in a page DeepSeek accepts, and the gateway takes
  the session it produced. There is **no refresh token** (`users/auth_token/check_device` answers
  `{"rotate": null}`), so an invalidated session reports "sign in again" rather than retrying.
- `POST /v1/web-cookie/tokenharbor/check` — verify a pasted Token Harbor session cookie against
  `tokenharbor.ai` by reading the account profile, and store nothing. A credential check, not a
  completion: it says whether the session is accepted, not whether a model can answer.
- `POST /v1/web-cookie/tokenharbor/connect` — store the session cookie as a connection after it is
  verified. Accepts the whole `Cookie:` header or the `sb-auth-auth-token` value alone, rejoins its
  numbered chunks, and honours `freeOnly`.
- `POST /v1/web-cookie/grok/check` — check the pasted `sso` cookie against
  `grok.com/rest/app-chat/conversations/new` with the web client's browser-fingerprint headers, storing
  nothing. A `401`/`403` is a dead session; a `400`/`429` means the credential was accepted and the
  deliberately small probe body or the rate limit refused the turn.
- `POST /v1/web-cookie/grok/connect` — store the Grok Web subscription after the check accepts it. The
  credential is a live subscription session, not an inference key; the card carries that warning.
- `POST /v1/web-cookie/perplexity/check` — check the pasted `__Secure-next-auth.session-token` against
  `perplexity.ai/rest/sse/perplexity_ask`, storing nothing.
- `POST /v1/web-cookie/perplexity/connect` — store the Perplexity Web session after the check accepts it.
  The seven `pplx-*` ids are the old registry's catalog; a turn is SSE and the adapter forwards real chunks.
- `POST /v1/web-cookie/zcode/check` — prove the pasted Start Plan token with one 1-token “Reply only OK.”
  turn to `zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages`, storing nothing. The model list is static,
  so a catalog read would prove nothing about the token.
- `POST /v1/web-cookie/zcode/connect` — store the token as a `zcode` connection after that turn succeeds.
  The card sits in the OAuth group but the credential is a pasted session, not a redirect flow.
- `POST /v1/web-cookie/gemini/check` — open `gemini.google.com` in a browser with the pasted
  `__Secure-1PSID`/`__Secure-1PSIDTS` cookies and report whether the session is signed in, storing nothing.
  It costs a page load because a local check cannot tell a working session from a revoked one, and it is a
  credential check rather than a completion. Accepts the whole `Cookie:` header or the bare
  `__Secure-1PSID` value; the models reported are the web UI's modes, not Google's API model ids.
- `POST /v1/web-cookie/gemini/connect` — store the cookies as a connection, after the check accepts them, so
  a refused cookie never becomes a connection that reads as connected and answers nothing. A turn is served by
  driving the page in a browser, so a request is more expensive than an API call and the refresh of the
  rotating cookies is written back to the connection.
- `POST /v1/web-cookie/duckduckgo/check` — report whether `duck.ai` answered and served an anti-bot challenge
  this gateway solved, and store nothing. **The cookie is optional on this route**, unlike every other route
  under `/v1/web-cookie/`: duck.ai gates on a challenge rather than on a session, so an absent cookie is the
  normal case rather than a missing input. A pasted cookie is carried but not claimed as valid — the service
  does not read one, so a check cannot verify it and the `note` says which of the two happened. The free
  models are read from the top-level `accessTier` on each model, not from `reasoningEffortAccess`.
- `POST /v1/web-cookie/duckduckgo/connect` — store the Duck.ai connection after the check accepts it, so an
  endpoint that served no solvable challenge never becomes a connection that reads as connected and answers
  nothing. `cookieHeader` is **optional here** and stored as `{ "type": "none" }` when absent, which is a
  routable credential rather than a fabricated secret. A turn is served over HTTP — no browser is involved —
  by reading `data-version-tag`/`data-version-sha` from the homepage to assemble `x-fe-version`, solving the
  `x-vqd-hash-1` challenge, and streaming the answer out of the `message` field. A `418` is a back-off, not a
  retry: the same byte-identical request was measured failing 43 s after a success and succeeding 4.9 min
  later.
- `POST /v1/oauth/kimi-code/start` — begin a Kimi Code sign-in. Kimi's device flow, so the response
  carries a `userCode` and a `verificationUrl` for the user to approve in their own browser; there is no
  redirect back. Both halves of the flow are **form-encoded**, which is measured: Kimi answers a JSON
  body with `400 client_id is required` even when the parameter is present, and returns a device code
  only from `application/x-www-form-urlencoded`. The session id is shape-checked before it reaches the
  store, and the device id minted at the start is carried on the session so the poll presents the same
  one — Kimi ties the two halves of a grant together by it.
- `GET /v1/oauth/kimi-code/session/:id` — whether the Kimi Code sign-in is pending, connected, failed or
  expired. The device code is never in this response. A well-formed id that does not exist is `404`; an
  id that is not a plausible session id is `400`, refused before any lookup.
- `POST /v1/oauth/nous/start` — begin a Nous Research sign-in at `portal.nousresearch.com`
  (`client_id: hermes-cli`, scope `inference:invoke inference:mint_agent_key`). The response carries a
  `userCode` and a `verificationUrl`; the gateway polls until the grant is approved. Both halves are
  **form-encoded** — the portal is an RFC 8628 device flow, and a pending poll answers
  `400 {"error":"authorization_pending"}`, so the poll reads the body and treats that as a wait rather
  than a failure. On approval the access token is exchanged for an **agent key** (`/api/oauth/agent-key`,
  `min_ttl_seconds: 7200`), which is the bearer the inference host accepts; the mint is best-effort and
  the access token is used if it fails. `addAccount` and `connectionId` select the connection saved to,
  exactly as every other start route here does. The card also accepts an API key through
  `PUT /v1/connections/nous`; both end as the same bearer.
- `GET /v1/oauth/nous/session/:id` — whether the Nous Research sign-in is pending, connected, failed or
  expired. The device code is never in this response; a malformed id is `400`, a well-formed unknown one
  is `404`.
  **Nous's inference wire is not the plain OpenAI wire.** Every chat and stream body sent to the resolved
  Nous chat URL carries three attribution tags (`product=`, `client=`, `user=`); without a `user=` tag the
  inference host answers `400 missing user tag`. A requested reasoning effort is sent as Nous's nested
  `reasoning: { enabled, effort }`, not the generic top-level `reasoning_effort`. Both rewrites live in the
  Nous adapter and are asserted by `Kernel/SDK/tests/nous.test.js`, so the shared
  `openai-compatible.ts` stays identical across providers. A Nous stream's `reasoning_content` (or nested
  `reasoning`) delta is now **meaningful and forwarded** in `delta.reasoning`: a reasoning-only ending used
  to be reported as `INVALID_RESPONSE` and lose the thinking — the actual cause of agent turns on free
  reasoning models failing with 2 attempts each. It now yields the reasoning plus one explicit empty text
  chunk with `finishReason: stop`. A stream with no payload or no `[DONE]` is still an invalid response.
  **Vengetic validates candidate keys with an authenticated catalog read.** Its `GET /v1/models` answers
  401 with no key and 401 with a bogus key, so listing models through it is a real credential check;
  `NvidiaAdapter` must not borrow this shortcut because NVIDIA's catalog is public. Vengetic's
  `/v1/usage` response shape is not published, so `quota()` reports only fields it can positively
  interpret (`rpm`, `tpm`, `rpd`, concurrency) and refuses with `NOT_SUPPORTED` rather than showing a
  guessed zero. Both behaviours are asserted in `Kernel/SDK/tests/vengetic.test.js`, and the adapter now
  runs the shared provider contract.
  **NVIDIA validates keys with a real inference probe.** Its `/v1/models` is public (HTTP 200 with no key
  and with a bogus key), so a catalog read proves reachability only: `healthCheck` reports `degraded` with
  that reason, and `validateCredential` sends a 1-token `chat/completions` request through the free tier
  before reporting a key valid. The probe tries up to five catalog entries, chat-shaped metadata first,
  because the catalog contains entries that are not chat models: measured on 2026-11-27, the first entry
  (`bigcode/starcoder2-15b`) answered `404` while another catalog model served a real turn in 541 ms. A
  400/404/422 moves to the next model; a 401/403 is the key refused. NVIDIA interprets `reasoning_effort` as the UI-level field described
  on its model pages; the wire receives `chat_template_kwargs` (`enable_thinking`, `medium_effort`, and
  `force_nonempty_content` when tools are declared), and only that narrow provider option is passed
  through. Provider-stated `supports_tools`, `supports_thinking` and `model_type` are carried into the
  catalog. Asserted in `Kernel/SDK/tests/nvidia.test.js`.
- `POST /v1/oauth/kilocode/start` — begin a Kilo Code sign-in. A custom device flow: the response carries
  a `userCode` and a `verificationUrl`, and the same code is polled until Kilo Code approves it. Kilo
  Code answers `202`/`403`/`410` for pending/denied/expired rather than the RFC 8628 error codes, so the
  status decides the outcome.
- `GET /v1/oauth/kilocode/session/:id` — whether the Kilo Code sign-in is pending, connected, failed or
  expired.
- `POST /v1/oauth/codebuddy-cn/start` — begin a CodeBuddy (China) sign-in against `copilot.tencent.com`.
  Upstream calls it a device flow and names the key `state`, but there is **no code to type**: the start
  returns a `verificationUrl` and no `userCode`, the user approves in a browser, and the session is
  polled until `GET /v2/plugin/auth/token` answers `code: 0` with an access token (`11217` is still
  pending).
- `GET /v1/oauth/codebuddy-cn/session/:id` — whether the CodeBuddy (China) sign-in is pending, connected,
  failed or expired.
- `POST /v1/oauth/codebuddy-intl/start` — begin a CodeBuddy (Global) sign-in. The same flow against
  `www.codebuddy.ai`, which differs in its `platform` (`ide` rather than `CLI`) and its `User-Agent`.
- `GET /v1/oauth/codebuddy-intl/session/:id` — whether the CodeBuddy (Global) sign-in is pending,
  connected, failed or expired.
- `POST /v1/oauth/minimax-code/start` — begin a MiniMax Code (China) sign-in. An RFC 8628 device flow with
  a PKCE S256 challenge (`client_id=mcode-public`, `scope=agent.default`, `audience=agent-backend`); when
  MiniMax omits `device_code` the `user_code` is polled with instead.
- `GET /v1/oauth/minimax-code/session/:id` — whether the MiniMax Code (China) sign-in is pending,
  connected, failed or expired.
- `POST /v1/oauth/minimax-code-global/start` — begin a MiniMax Code (Global) sign-in. The same flow as the
  China variant, against `account.minimax.io` and `agent.minimax.io`.
- **MiniMax's catalog shape is `providers[].config.models`, not `data[]`.** Measured from a signed-in
  account on 2026-11-19: the body carries `version`, `ttlSeconds` and a `providers` array, whose first
  entry has `config.models` (an object keyed by model id, each with `name` and `limit.context`),
  `model_order` and `whitelist`. The adapter reads `model_order` first, then any table entry it did not
  name, and a non-empty `whitelist` gates the result because it is the account's entitlement. The legacy
  `data` array is still accepted. An unrecognised shape is refused; a recognised shape with an empty
  table is an empty list, not a failure. The previous parser required `data[]`, so a live sign-in saved
  a valid credential with zero models and its health read "unreadable model catalog".
- `GET /v1/oauth/minimax-code-global/session/:id` — whether the MiniMax Code (Global) sign-in is pending,
  connected, failed or expired.
- `POST /v1/oauth/qoder/start` — begin a Qoder sign-in. A custom device flow with a locally-minted PKCE
  verifier, nonce, and machine id; the response carries a `userCode` and the URL to approve it, and the
  nonce is polled until a token appears.
- `GET /v1/oauth/qoder/session/:id` — whether the Qoder sign-in is pending, connected, failed or expired.
- `POST /v1/oauth/claude-code/start` — begin a Claude Code sign-in: the Anthropic **subscription**, reached
  by OAuth, not the metered `anthropic` API key. Returns the URL to open and the session id to poll. The
  flow is authorization-code with PKCE — the verifier is minted here and **never leaves the session**, and
  the session id rides in the redirect **path** so a callback can be tied to its verifier even if Claude
  does not echo `state`. `claude.ai/oauth/authorize` answers a server-side fetch with a Cloudflare
  interstitial rather than a code, so this flow is a browser redirect rather than an API call.
- `GET /v1/oauth/claude-code/callback/:sessionId` — where Claude redirects the browser; completes the
  exchange and reports the outcome on a small HTML page. The raw query is handed over rather than the
  parsed `code`, because Claude repeats the code after a `#` and both halves are needed. Exempt from the
  cross-site guard and from the API-key gate alongside Cline's callback, because a top-level navigation
  carries no `Origin` and could not carry a key either. The
  session is claimed **before** the exchange, since an authorization code is single-use.
- `GET /v1/oauth/claude-code/session/:id` — whether a started Claude Code sign-in is pending, connected,
  failed, or expired. A well-formed id that does not exist is `404`; an id that is not a plausible session
  id is `400`, refused before any lookup. The PKCE verifier is never in this response.
- `POST /v1/oauth/claude/start` — begin a `claude` sign-in: authorization code with PKCE S256 in the user's browser, on the `claude` card's own connection rather than Claude Code's. Returns the URL to open and the session id to poll; the verifier and state stay on the session.
- `GET /v1/oauth/claude/callback/:sessionId` — where Claude redirects the browser. The session id rides in the path, and an authorization code is claimed before the single exchange. Exempt from the cross-site guard and the API-key gate because a top-level navigation carries neither.
- `GET /v1/oauth/claude/session/:id` — pending, connected, failed or expired; a well-formed unknown id is `404` and a malformed one is `400`. The PKCE verifier is never part of this answer.
- `POST /v1/oauth/claude/exchange` — finish a sign-in from a pasted `{sessionId, code, redirectUri, codeVerifier?}`. `redirectUri` must equal the one stored at start, byte for byte; a presented `codeVerifier` must match the stored verifier in constant time. The value sent upstream is always the session's own, so a wrong verifier is refused before the code is spent.
- `POST /v1/oauth/codex/start` — begin a Codex OAuth authorization-code flow with PKCE. With no local
  configuration this uses the public Codex CLI OAuth client and its registered loopback redirect
  (`http://localhost:1455/auth/callback`); because that port is not the gateway's own, the gateway
  opens a loopback listener there for the duration of the sign-in and closes it when the callback
  lands. Setting `OMNIHILBRAS_CODEX_CLIENT_ID` and `OMNIHILBRAS_CODEX_REDIRECT_URI` switches to an
  operator's own client; both are required together, and an overridden redirect must match the
  gateway listener's origin and avoid a gateway route, or startup refuses it. The verifier remains in
  the gateway's expiring session; the response includes only a session id, authorization URL and expiry.
  The authorization request identifies itself the way the Codex CLI does (`originator`,
  `codex_cli_simplified_flow`, `id_token_add_organizations`).
- `GET /v1/oauth/codex/callback` — this exact path, permitted as a cross-site GET navigation without a
  dashboard key. The route is always served, so a browser returning here before the gateway is configured
  for Codex gets a status page rather than a routing error; only an active session can exchange anything.
  Its `state` must match one pending session before its one-time code can be exchanged. Provider rejection
  resolves that matching session as failed; replayed or mismatched callbacks exchange nothing. The HTML
  callback page never renders the code or tokens. The same handler answers on the registered loopback
  port, so state correlation and the one-time claim are identical on either socket.
- `GET /v1/oauth/codex/session/:id` — pending, connected, failed or expired Codex sign-in status. A
  connected response carries only connection metadata, never the OAuth credential or PKCE verifier.
  Codex's SDK adapter uses the Responses SSE protocol and requires a terminal `response.completed` event;
  unsupported tool calls and non-text content are rejected rather than silently flattened. Refreshes are
  coalesced and preserve available account identity metadata.
  **The model list is discovered, not written down.** The adapter asks
  `GET https://chatgpt.com/backend-api/codex/models?client_version=<cliVersion>` with the connection's OAuth
  token, after renewing it if it has expired. An empty answer is raised as a named failure rather than
  returned as an empty or placeholder catalog, because that endpoint filters entries by
  `minimal_client_version` and answers `200` with the missing ones silently dropped — a stale client
  version is therefore reported, not mistaken for an account with no models. `POST
  /v1/connections/:id/models/refresh` re-reads it on demand from the provider page.
  **Credential validation asks that catalog too**, rather than returning `valid` from the token's shape: a
  revoked or expired Codex token used to pass Check because nothing was asked. The read is free and
  authenticated, and the result carries the measured `latencyMs`.
  **The shipped `clientVersion` is `0.171.0`**, raised from `0.159.2` to match the published client.
  That is a catalog-gate inference, not a measured backend acceptance: no live Codex turn was made to
  prove that this identity is accepted, only that it is the version npm publishes and that every
  identity string the adapter emits is derived from the one constant. The historical curl-probe note at
  the end of this document is a dated observation and is deliberately left as it was.
- `POST /v1/chat/completions` — normalized gateway chat request/response.
  `tool_choice` accepts the string vocabulary (`auto`/`none`/`required`) **and the object forms agent clients
  send**: OpenAI's `{type:"function", function:{name}}` and Anthropic's `{type:"tool", name}` / `{type:"any"}`
  become `required`. Forcing with no definitions is still refused by name (the tool contract), which is why an
  object choice must travel with a `tools` array.
  **The reply names who answered:** `provider`, and `connection` — the *account* — taken from the failover
  ledger, so it is the account that actually served rather than the one that was planned. That is what lets a
  virtual model report which of its members answered: its targets are accounts, and two targets of one provider
  are indistinguishable by provider id. `gateway.requestId` is always present, and `gateway.attempts` appears
  when more than one attempt was made, so a hand-off can be read rather than inferred.
  The body limit is **32 MiB**, not the 1 MiB it used to be, and
  `OMNIHILBRAS_MAX_BODY_BYTES` overrides it. This was a real failure, not a precaution: a coding
  agent's turn — repository context, tool schemas, prior messages — is bigger than 1 MiB, and the
  gateway answered `400 Request body is too large.` **before any provider saw the request**, so it
  read as "the provider failed" against a provider that was never asked. 1 million tokens of text is
  roughly 4 MB before JSON escaping; a model advertising a 1M context cannot be used at all behind a
  1 MB cap. A value that is not a positive integer is ignored and the default kept, because a typo in
  an environment variable must not leave a gateway that refuses every request.
- `POST /v1/embeddings` — normalized embeddings, one vector per input. `input` is a non-empty
  string or a non-empty array of them; `encoding_format` must be `float` (base64 is refused rather
  than silently returned as floats). `dimensions` is echoed per vector **only when the adapter
  measured it** — it is derived from the vector's own length, so it cannot disagree with the vector,
  and it is omitted when the provider reports nothing. A provider with no embeddings endpoint returns
  `501 NOT_SUPPORTED` naming that provider rather than an empty vector list. Served only by adapters
  that declare `capabilities.embeddings` — `OpenAIAdapter` does, the general `openai-compatible`
  adapter does not, because an OpenAI-shaped base URL is not evidence that the server implemented an
  embeddings endpoint.
- `POST /v1/chat/completions` with `stream: true` — normalized SSE chunks.
- The dashboard provider test uses live adapter health; each model test uses a bounded real chat completion through the same route.
- A model test must fail when the model returns no visible output. A well-formed
  envelope with empty content is not a working model, and a `Ping` badge beside a
  model that answers nothing is a false report. A response carrying tool calls
  counts as an answer even with no text.

**One provider must not be written into a route that already handles every provider.** The
credential check existed twice: a generic `POST /v1/connections/:providerId/check` and a copy
pinned to `openrouter`, registered *ahead* of it. The copy accepted fewer fields, so the same body
was refused for OpenRouter and accepted for Anthropic:

```
openrouter check with an endpoint → 400  Request contains unsupported fields.
anthropic  check with an endpoint → 200  valid
```

Nothing asked for that difference. The copy is gone; the generic route answers for every provider,
and `/openrouter/check` is that route with a provider in the path. The rule that follows: if a route
has to name a provider to work at all, that is the signal to ask what the generic route was missing
— not to add a branch in front of it. A second handler for a case the general one covers is a copy
that is free to disagree, and it will, because the narrower one is the one that gets registered
first.

- **The test budget is 1024 tokens.** Reasoning models spend their budget on
  chain-of-thought before emitting an answer, so a small probe starves the reply:
  `max_tokens: 16` yields `finish_reason: length` with no content and the model
  looks broken. Cost is bounded by what a model generates, not by the cap.
- **A reasoning-only reply is a pass, not a failure.** A model that spends the
  whole budget thinking and emits no text has still proved the connection works.
  When the content is empty but the response carries reasoning — under any of
  `reasoning`, `reasoning_content`, `thinking`, `thinking_content` — the test
  passes and the row is labelled `reasoning only`. Treating this as a failure is
  what made working models look broken here while they behaved elsewhere.
- **A genuinely empty response still fails**, and one truncated by the budget is
  retried once at 2x. A response carrying tool calls counts as an answer.
- **The probe prompt is `hi`.** The test measures whether a model answers, not
  what it can write, so a longer prompt only adds tokens to reason about.

### Why a model can fail here and work elsewhere

Four causes, only two of which are the gateway's:

| Cause | Whose | Example |
| --- | --- | --- |
| Reasoning model outgrows the test budget | gateway, fixed by escalating | `ling-3.0-flash-fin` needs 151 tokens |
| Free-tier quota shared across users | provider | `:free` models answering `429` |
| Provider refuses that model on this key | provider | `thinkingmachines/inkling:free` answering `401` |
| Provider answers with an unusable shape | provider, now explained | `nemotron-3-nano-omni-...-reasoning` answering 4 of 5 requests |

A provider whose API is not one shape is a fifth and is not fixed: OpenCode Zen
routes different models to `/zen/v1/responses`, `/zen/v1/messages`, and
`/zen/v1/chat/completions`, and the generic adapter speaks only the last.

An unusable response names the part that was missing — an empty `choices` array is
reported differently from a choice without a message — because a provider that
answers inconsistently is otherwise indistinguishable from one that is simply
broken.


Gateway errors use one shape:

```json
{
  "error": {
    "code": "PROVIDER_REQUEST_FAILED",
    "message": "The provider request failed.",
    "provider": "anthropic",
    "status": 502,
    "retryable": true
  }
}
```

Connection-management responses are metadata-only and use `Cache-Control: no-store`.
The OpenRouter Save route always performs a fresh server-side validation before
writing the credential, discovers the requested model policy, and writes the
validated model IDs to connection metadata. Manually added model IDs are kept
separately so a later re-import does not erase them; the policy describes the
discovery filter, not the total catalog. Connection metadata is kept in a
separate JSON file; credentials are encrypted with AES-256-GCM in a separate
vault file. The default
vault directory is `$XDG_CONFIG_HOME/omnihilbras` (or `~/.config/omnihilbras`),
with `0700` directory and `0600` file permissions. A generated local key file is
supported for first-run convenience; deployments that need stronger key custody
should provide `OMNIHILBRAS_MASTER_KEY` or replace the store with an OS keychain.
Encryption at rest does not protect against a compromised same-user process. On startup, credentials without a matching credential-bearing metadata record are discarded before the gateway can use them, preventing an interrupted two-file write from activating an unlisted key.

The gateway must validate request boundaries, apply request timeouts, never return raw secrets, and preserve provider error codes in structured metadata.

## Publishing: what a consumer actually receives

The SDK is published as `@hilbras/omnihilbras`. Two facts about the artifact are not visible from
inside this repository, and both have caused defects:

- **`@types/node` is a devDependency here and absent from the published surface.** Anything inferred
  from `process.*` or `Buffer` into an emitted declaration becomes a type the consumer may not have. This
  shipped: `clineHeaders` had `'X-PLATFORM': process.platform`, which infers as `NodeJS.Platform`, and
  `tsc` writes that inference straight into `dist/providers/cline/index.d.ts`. Packed into a consumer with no
  `@types/node`, it failed to compile — `error TS2503: Cannot find namespace 'NodeJS'`, exit 2.
- **Four independent reasons hid it here:** the SDK typechecks against its own `@types/node`; the root
  `tsconfig.json` sets `skipLibCheck: true`; the dashboard consumes the `workspace:*` link rather than
  the tarball; and nothing compiled the artifact *from outside*.

**The rule that follows: annotate a return type wherever a `process.*` value enters an object that is
returned.** Inference is fine internally and is exactly what leaks. `tests/published-types.test.js`
asserts the general property — no emitted declaration may name `NodeJS.*` or `Buffer` — rather than the
one line, because the next instance would be a different file with a different suffix.

The consumer check that found it is worth keeping: `npm pack`, install the tarball into a project with no
`@types/node`, and compile with `skipLibCheck: false`. Capture `tsc`'s exit code directly — piping to
`head` reports *head's* status, which is zero whether or not the compile failed.

### A version is released when three things exist, and that is now a command

A tag on `main`, a GitHub release for it, and a version on npm. The rule was written in `AGENTS.md`
and enforced by a `for` loop pasted beside it, so it ran when somebody remembered: `v1.60.0` was
tagged on 2026-10-04 with neither an npm version nor a release, and `v1.72.0` with no npm version, and
thirty releases passed before anything noticed. `pnpm release:audit` is that loop as a command that
exits non-zero, `.github/workflows/release-audit.yml` runs it daily so a new gap is found by a schedule
rather than by attention, and the half of it knowable offline runs inside `pnpm verify` as
`tests/release-trail.test.js`.

## Gateway API Keys

Keys authorize the LLM surface **and the management surface**; management routes
additionally stay reachable from the local dashboard, which is identified by an
allowlisted browser origin. The contract:

- A key is `ohk_` plus 32 random bytes in base64url. Only its SHA-256 hash is
  persisted, so the secret is unrecoverable after creation and rotation means
  creating a replacement.
- Presented keys arrive in `Authorization: Bearer <key>`, `x-api-key`, or
  `x-goog-api-key`. Query-string keys are rejected so secrets stay out of logs
  and shell history.
- Hashes are compared in constant time across every stored key, and paused or
  deleted keys fail immediately.
- Enforcement defaults to on and guards `GET /v1/models`,
  `POST /v1/chat/completions` and `POST /v1/embeddings`. Requests carrying an allowlisted dashboard
  `Origin` are exempt: they are already protected by the origin allowlist and
  the cross-site request check, and the dashboard must keep working without
  holding a key. Anything else — CLI tools, IDE extensions, scripts — must
  present a key while enforcement is on.

- **Enforcement also guards the management surface** (1.46.0). Until then the
  only consumer of `ctx.auth` in the route layer was `handleInferenceRoute`, so
  the routes that *mint* a key and *disable enforcement* sat outside the gate.
  Measured against a running gateway with no `Origin` and no `Authorization` —
  a plain local process — `POST /v1/keys` returned a full secret and
  `PUT /v1/settings/require-api-key` turned the gate off. The gate now sits at
  the single dispatch point in `server.ts` and covers
  `/v1/connections`, `/v1/keys`, `/v1/oauth`, `/v1/settings`, `/v1/web-cookie`
  and `/v1/routing`. `authorize()` returns early when enforcement is off, so
  local mode and every test that builds a gateway without a key store are
  unchanged.
- **The provider callbacks are the one carve-out from the management gate**
  (1.75.2). `/v1/oauth` is on that list, and a provider's callback is a
  top-level navigation the browser is *sent* to, so it is the one request in the
  product that cannot carry an `Authorization` header. With enforcement on it
  answered `401 AUTHENTICATION_FAILED` — *"This gateway requires an API key…"* —
  which made the sign-in unreachable rather than secure. `GET
  /v1/oauth/cline/callback/:sessionId` and `GET
  /v1/oauth/claude-code/callback/:sessionId` are now exempt, using the *same*
  predicate that already exempts them from the cross-site guard so the two
  exemptions cannot drift apart. What that costs, stated: those two GET paths are
  reachable by an unauthenticated local process. They render an HTML page whose
  only content is a short outcome message; no token is in it or in the response,
  and a callback can only act on a session this gateway minted — the session id
  carries 256 random bits for Cline and 122 for Claude Code — with the provider's
  code as the other half. The routes that carry the result, `/v1/oauth/*/session/*`,
  and the ones that mint credentials, `/*/start` and `/cline/exchange` (and `/clinepass/exchange`), stay
  gated. The predicate is GET-only and path-exact, so a `POST` to a callback path
  is refused like any other management route.
- **Known limitation, recorded not papered over.** `kind: 'dashboard'` is derived
  from the `Origin` *header*, which any non-browser client can set, so a local
  process can claim to be the dashboard and skip the gate. Closing that needs a
  per-launch secret the browser presents, which is a design change rather than a
  patch. Until then the gate raises the bar from *any local process* to *a local
  process that also knows the key* — the difference between an accidental
  postinstall script and a deliberate attacker.
- **The bundled CLI server presents that secret the way the dev proxy does (3.74.1).** The published
  `@hilbras/omnihilbras` ships the gateway and the dashboard and starts both; the dashboard token is, by
  design, never in the browser. So `cli/server-src/static.mjs` does what Vite's dev proxy does — it serves the
  shell with the gateway address set to the page's own origin, and forwards `/v1` and `/health` to the gateway,
  adding the `Origin` and `x-omnihilbras-dashboard-token` headers itself, **only for a request the browser
  marks `sec-fetch-site: same-origin`**. A cross-site page reaching the dashboard's port gets no token and is
  refused, and the gateway's trust rule is unchanged. Without this the shipped dashboard could only run with
  enforcement off: a fresh install that minted a key answered *"Gateway needs sign-in"* forever, because the
  browser had no token to present and "reload" cannot supply one. `tests/cli-dashboard-proxy.test.js` starts a
  real gateway that publishes its token through the gateway's own writer and drives the shipped proxy against
  it, so the reader and the writer cannot drift to two files.
- `AUTHENTICATION_FAILED` maps to `401` with a `WWW-Authenticate: Bearer`
  challenge and an actionable message.
- `lastUsedAt` is best effort: it is written at most once per 30 seconds so
  request handling never blocks on disk.

## Provider independence

Every catalog provider id is a first-class provider, the way `opencode-go` is:

- one row in `Kernel/Tools/src/providerRegistry.ts` owns its base URL, model catalog, auth mode and wire formats. A
  saved connection may override the base URL with a custom endpoint, but the dashboard card is no longer the only
  source of that fact;
- one private package under `Kernel/SDK/<id>/` owns its adapter, id and base URL. The 24 ids that used to exist only
  as a card plus a generic OpenAI-compatible endpoint now have packages of their own;
- one explicit `.onDemand('<id>', …)` registration in the gateway makes the id readable to the collision guards;
- an OAuth route surface exists for every provider whose own config declares OAuth (including `clinepass`, whose
  start, session and exchange routes save under its own id). API-key providers keep the generic connection-save
  route instead of being given a sign-in flow that does not exist.

`tests/provider-registry.test.js` and `tests/provider-oauth-routes.test.js` enforce the two tables.

## The tool contract

A client that sends `tools` and reads `tool_calls` is the shape every coding agent uses. The gateway used to forward
whatever it was given and return whatever came back, which meant three different outcomes depending on the provider,
none of them announced: tools worked, tools were silently dropped, or a `tool_choice` was ignored while the model
answered in prose.

`Kernel/Tools` owns the decision now. One table states, per provider, whether tools are served and which `tool_choice`
values can be honoured; the gateway applies it before the request and validates the answer after it.

### Tool history healing (9router translation layer)

Tool definitions are client-owned; the gateway translates and heals the history before every provider turn:

- tool-call ids are sanitized to `^[A-Za-z0-9_-]+$` and a deterministic fallback (`call_msgN_tcM_<name>`) replaces a
  missing, invalid or duplicate id; the same healed id is written to the matching `role: "tool"` result;
- an assistant tool call with no following result gets an empty result inserted under that healed id, so DeepSeek
  and Anthropic do not refuse the replayed turn;
- Claude-family providers that already declare an Exa/Tavily/Claude-in-Chrome MCP web tool do not also receive the
  built-in `WebSearch`/`WebFetch` definitions — a measured 400 in 9router;
- an `isError: true` tool result is never compressed by the token saver: the failure sentence is the trace a reader
  needs.

These are translation decisions, not new provider capabilities; the caps table, explicit `501` refusals, returned-call
validation and no-shell boundary are unchanged.

### Gateway-local read-only tools (opt-in)

Some providers cannot call functions at all: the web sessions drive a page, and Codex refuses tool definitions on
its wire. For those, and for providers that do serve tools, the gateway can execute a small **read-only** tool set
itself. `Kernel/Tools` owns the definitions (`local_read`, `local_glob`, `local_grep`); `Kernel/API` executes them.

The surface is deliberately narrow:

- no `bash`, no shell, no process execution, no write and no network tool — only file reads, globs and literal greps;
- disabled unless `OMNIHILBRAS_LOCAL_TOOLS=1` **and** `OMNIHILBRAS_LOCAL_TOOL_ROOTS` lists absolute directories;
- every path is resolved with `realpath` inside an approved root, so `..` and symlinks cannot escape it;
- results are capped at 64 KiB, glob/grep results at 200 entries, and a tool round is bounded to four turns.

A provider with native function calling gets the definitions in `tools` and answers with a real tool call; the gateway
runs it, appends the `tool` result and asks again. A provider without function calling gets the same tools as an
instruction in the system message and answers with a fenced `local-tool` JSON block, which the gateway parses and
replays as a user message. Streaming requests never expose local tools.

This is an execution surface on the machine that holds provider credentials. It is off by default, and a root list
without the flag grants nothing.

### The table

| Group | Providers | Behaviour |
| --- | --- | --- |
| Forced | OpenAI-compatible wires, `anthropic`, `gemini`, `codebuddy-*`, `kilocode`, `minimax-code*`, `zcode`, `opencode`, `opencode-go` | `auto`, `none` and `required` are honoured, each in the provider's own vocabulary; on `opencode`/`opencode-go` a **gated free model** refuses `required` by name, because its upstream accepts only `auto`/`none` |
| No forcing | `claude-code`, `kimi-code`, `kiro`, `qoder`, `opencode-console`, `codex` | tools are served; `required` is refused |
| Refused | — | no provider currently has an adapter that refuses tools outright |
| Web sessions | `chatgpt-web`, `gemini-web`, `duckduckgo-web`, `deepseek-web`, `deepseek-web-v2`, `tokenharbor-web`, `grok-web`, `perplexity-web`, `qwen-web` | tools are removed before the adapter sees them |

Codex serves tools on its Responses wire: definitions are flat `{type:'function', name, parameters}`, an
assistant call is a `function_call` item, and a result is a `function_call_output` keyed by `call_id`. A
tool-only turn is not an empty answer — it ends with `finish_reason: tool_calls`. Forced choice is not
advertised, because the backend's support for it has not been measured; the gateway refuses it by name.

Web sessions are excluded on purpose. They drive a page, not an API with a function-calling surface; smuggling a schema
into a chat box produced prose that looked like a refusal and cost a turn to discover. `tests/tools-caps.test.js` fails
if a catalogue card has no row, and `tests/tools-behaviour.test.js` fails if a row claims forcing that the adapter does
not actually send. A client that **declares tools** to any of those providers now gets a stated
`501 NOT_SUPPORTED` before dispatch instead of a text-only answer that silently ends its agent loop —
the failure mode when a conversation started with a tool-capable provider is continued through one
that is not. `tool_choice: 'none'` is the caller's own choice and is still served. Each usage record
carries `toolContract: { declared, forwarded, stripped, dropped }` — counts only, no names or schemas —
and the Logs page labels a record whose tools were stripped or dropped. A turn whose returned call the gateway
refused to forward is additionally marked `incomplete: true`: the client still sees `finish_reason: "stop"`,
but the record no longer claims the agent's tool loop finished.

### What the gateway does with it

- **`tool_choice: "required"` on a provider without forcing** answers `501` with code `NOT_SUPPORTED`, naming the
  provider, the sentence a user can act on and the values it does support. It used to be forwarded and ignored, which
  told the client its constraint had been honoured when it had not.
- **`tool_choice: "none"`** removes the definitions before the adapter runs, whatever that adapter would have done.
- **Definitions** are sanitised: the name must be 1–64 characters of letters, digits, `_` or `-`; a description is
  capped at 2 000 characters; duplicates are dropped. The cumulative schema budget is
  `OMNIHILBRAS_TOOL_SCHEMA_BYTES` (default 256 KiB, clamp 32 KiB–8 MiB), passed to the Tools package per call;
  raising it forwards more of a tool-heavy agent's definitions but costs input tokens on every turn, and values
  near 1 MiB can exceed a model's context window. Each drop is logged with its reason.
- **Returned calls** are validated. A call must name a tool the client declared and carry a JSON object after bounded
  repair (trailing comma, single quotes, bare keys, a markdown fence). Anything else is dropped and logged, and a turn
  whose only call was dropped no longer reports `finish_reason: "tool_calls"`.
- **Streamed calls** are checked by name as they arrive. Arguments are not repaired on a stream: that would mean
  buffering the call, and a client that receives its tool call only when the turn ends thinks the model stalled.
- **Gateway-declared MCP tools** are merged before the contract is applied, so they pass the same sanitiser and byte
  budget as a client's definitions. They are skipped for a provider whose row says `tools: false`, for
  `tool_choice: "none"`, and for `x-omnihilbras-mcp: off`. `OMNIHILBRAS_MCP=off` disables the surface for the
  process; `OMNIHILBRAS_MCP_MAX_TOOLS` (default 200) and `OMNIHILBRAS_MCP_RESULT_BYTES` (default 65 536) bound the
  whole surface and one result. A tool the sanitiser dropped is not executable: the registry lookup and the
  provider allow-list are the same set.

### How a client learns its tools were not used

| Surface | What it says |
| --- | --- |
| `GET /v1/models` | `tools: false` on a model whose provider cannot serve them; omitted otherwise, because supporting tools is the norm |
| `POST /v1/chat/completions` | `gateway.tools: "unsupported"` when the client sent tools to such a provider |
| `POST /v1/chat/completions` (stream) | the same note on the stream's first, empty-delta chunk — the head is written before the provider is known |
| `POST /v1/responses` | `gateway.tools: "unsupported"` in the response, and in the streamed `response.completed` event |
| Every inference surface | `gateway.tools: "call-dropped"` in the terminal body/chunk when a returned call was refused; the usage record is `incomplete` |

## Additional Providers

### OpenCode Zen

OpenCode Zen is a hosted gateway from the OpenCode team, OpenAI-compatible at
`https://opencode.ai/zen/v1`, authenticated with a Bearer key from
`opencode.ai/auth` and charged per request. It needs no adapter: the generic route
serves it, and its catalog is public, so the model list imports without a
credential.

**Its API surface is mixed per model.** Per the published table at
`opencode.ai/docs/zen`, GPT, Grok and Muse come from `/zen/v1/responses`, Claude and
Qwen from `/zen/v1/messages`, Gemini from `/zen/v1/models/{id}`, Jev from
`/zen/v1/systemone`, and the rest from `/zen/v1/chat/completions`. `ZenAdapter`
picks the lane per model, translating to and from each wire format:

| Lane | Endpoint | Auth header | Body naming |
| --- | --- | --- | --- |
| `chat` | `/zen/v1/chat/completions` | `Authorization: Bearer` | `max_tokens` |
| `responses` | `/zen/v1/responses` | `Authorization: Bearer` | `max_output_tokens`, content as typed `input_text` parts |
| `messages` | `/zen/v1/messages` | `x-api-key`, plus `anthropic-version` | `max_tokens`, system turns hoisted out of the message list |

**The messages lane does not take a bearer token.** It takes the raw key in
`x-api-key`. Sending `Authorization: Bearer` there is answered with a `401` even when
the key is valid — which is exactly what happened before this was corrected.

Two lanes are **not implemented** and are refused by name rather than guessed at:
Gemini, which Zen serves from its own path, and Jev, a decision model on
`/systemone`. Streaming is refused on the `messages` and `responses` lanes rather
than silently answered without a stream.

Credential validation reads the catalog **with the key**, which costs no tokens.
Zen's listing is public only when no credential is sent — measured 2026-11-08:
`GET /zen/v1/models` answers `200` with no credential, and `401 {"message":"Invalid
credential"}` for a bad one. So the endpoint does judge the credential when it is
presented, and passing it makes the catalog read a real check. It used to be
presence-and-shape only, on the premise that a public listing cannot speak about a
token; that reported `valid` for a key Zen answered `401 This API key has expired`
to on every chat. Health reads the same listing.

### OpenCode Go — the same gateway, a subscription

`opencode-go` is the OpenCode team's **monthly plan** over the same gateway as Zen: the same three wire
formats (chat/completions, messages, responses) and the same per-model lane table, under
`https://opencode.ai/zen/go/v1` instead of `/zen/v1`, with **its own key**. The reference project ships it
as a separate provider (`ocg`) and so does this one — a Zen key is not a Go key, and the card, the slug
(`ocg/`) and the stored credential are all separate.

Its catalog is read from `/zen/go/v1/models`, and its usage from `/zen/go/v1/usage`, where the plan reports
three percentage meters — `rolling`, `weekly` and `monthly` — each `{ percent, resetsAt }`. `percent` is the
**used** side, so it is carried as `used` against a limit of 100; a meter the account does not report is left
out rather than drawn as zero.

**It is its own package, `Kernel/SDK/opencode-go/`, and that is a correction.** It used to be one class with a
different base — `new ZenAdapter({ id: 'opencode-go', base: 'https://opencode.ai/zen/go' })` — and the class only
applied the CLI identity headers (`x-opencode-session`, `x-opencode-client`, `x-opencode-project`,
`x-opencode-request`, the `opencode/…` user agent) on the **free-tier** path. A paid Go model went out through
the plain chat lane without them and was answered:

```
Request is missing x-opencode-session and cannot be routed efficiently.
https://opencode.ai/v2/docs/console/go/#where-can-i-use-it
```

A message about routing, not about the key, which is why it read as a broken provider. Go now sends the identity
on every provider-bound request — chat, messages, responses and streaming — and derives the session from the
**first user turn plus the model**, so a conversation's turns share one session (the whole-message seed the free
tier uses changes as the conversation grows, which is right for a per-request id and useless as a session).

`opencode-zen`, `opencode-go` and `opencode-console` are therefore three packages with three header contracts,
not one family sharing a flag. `Kernel/SDK/tests/opencode-go.test.js` pins the header on a loopback socket, and
`Kernel/API/test/opencode-go-wiring.test.js` pins that the gateway hands Go's adapter the transport it configured.

### Why a Zen refusal looks like a bare status code

Zen returns an **empty body to an authenticated caller and a descriptive one to an
unauthenticated one.** With a real key a refusal surfaces here as `HTTP 403 with an
empty response body`; the same request with the sentinel key `Bearer public` returns

```json
{"type":"error","error":{"type":"FreeTierError",
 "message":"Error from provider (Console): OpenCode's free tier can only be used from within OpenCode"}}
```

So a bare status in the dashboard is a provider that chose not to explain itself to a
caller holding a key, not a gateway that lost the message. To read a real reason,
re-issue the request unauthenticated.

### Measured state of the catalog

Measured against the live catalog, which holds **82 models, 11 of them free**:

| Outcome | Models |
| --- | --- |
| Answers | `space-bunny-free` |
| `403`, free tier restricted to the OpenCode client | `mimo-v2.6-flash-free`, `mimo-v2.5-free`, `ling-3.0-flash-fin-free`, `longcat-2.5-preview-free`, `nemotron-3-ultra-free`, `nemotron-3.5-lightning-free`, `muse-spark-1.2-contributor-free`, `muse-spark-1.3-contributor-free` |
| `400`, upstream reports the model unavailable | `deepseek-v4-flash-free` |
| Refused by name, served from `/zen/v1/systemone` | `jev-1.13-free` |
| `402`, the account holds no credits | the paid models |

**The restriction is a request contract, not a key and not a header in isolation.**
Corrected in 1.42.0, after this document claimed otherwise. It previously read:

> The restriction is not a header, a key, or a stream setting: it survives `x-opencode-client: desktop`,
> an `opencode/…` User-Agent, the sentinel `Bearer public`, and `stream: true`, and it is not lifted by a
> valid key.

Each of those was tested **alone**, and the conclusion drawn was that the combination must not matter. It
does. `/home/gin/work/OmniRoute` serves the same free models through the same base URL with
`authType: "apikey"` — a Zen API key, not a session token — and records the four conditions the upstream
requires together:

1. `stream: true` in the body,
2. a non-empty `tools` array (a single `_noop` placeholder was measured to answer 403; the declared tools answer 200
   for the same request),
3. an `x-opencode-session` header shaped `ses_` + 12 hex + 14 base62 (the shape is checked, the value is
   not),
4. a `User-Agent` carrying `opencode/<version>` with version ≥ 1.17.

Removing any one of the four turns a 200 into a 403. `ZenAdapter` now sends all four for any model whose
id ends `-free`, and streams upstream to satisfy condition 1 — there is no non-streaming path, so a
caller asking for JSON gets the permitted request decoded.

**Measured from a datacenter egress, the contract is necessary but still not sufficient.** All four
applied and the upstream answers 403 `FreeTierError`. The working implementation names the likely reason
twice: the CLI identity headers exist because *"Cloudflare requires [them] on VPS egress"*, and the free
tier *"rejects generic client UAs from datacenter IPs"*. That is a hypothesis, recorded as one — proving
it needs a request from a residential IP. What is not a hypothesis is the error: a free model refused
**after** the contract was applied is not a credential problem, and the message says so rather than
sending the operator to rotate a working key.

The declaration was once a per-SDK quartet including `bash`. It now lives in one catalog in
`Kernel/Tools` (`GATEWAY_TOOL_NAMES = ['glob', 'grep', 'read']`) and is applied by `Kernel/API` before the adapter
sees a request; no SDK declares a tool of its own, and the shell tool is gone. A caller's own tools are kept and
a casing variant (`Read`) is folded onto the canonical name rather than declared twice. A forced call keeps only
the caller's definitions, so a generated "unavailable" tool can never win `tool_choice: "required"`. The client
version stays configurable through `OMNIHILBRAS_ZEN_USER_AGENT`. Which models are gated is decided by the `-free` suffix rather
than a list, because the upstream rotates its free lineup — six models were delisted and replaced inside a
week.

One `gatewayToolNameMap` is the canonical wire→caller name map. The non-streaming guard, the stream
guard and the local-tool round all apply it; a local round that omitted it used to return `read` to a
client that declared `Read`, which an agent saw as a call it never offered. Streaming on the Messages
and Responses lanes refuses before the first byte with `NOT_SUPPORTED` rather than answering with a
finished non-stream turn, and the refusal costs no upstream request. Every adapter package is covered
by a caps row or a named alias, asserted at test time rather than left to a reader.

### Where the refusal actually happens

The gate is **not** at Zen's edge, and it is not a credential check. Zen proxies each
model to an upstream provider, and when that provider returns an error Zen relays the
status and prefixes the message with the provider's name. OpenCode's own server does
this in `packages/console/app/src/routes/zen/util/handler.ts`:

```ts
json.error.message = `Error from provider${providerInfo.displayName ? ` (${providerInfo.displayName})` : ""}: ${json.error.message}`
```

The refusal therefore arrives as `Error from provider (Console): …` — the parenthetical
names the upstream provider that refused, and the text is that provider's, not Zen's.

Zen's edge is in fact *open* to these models. Its handler reads the key, treats the
sentinel `public` as no key at all, and admits an anonymous caller whenever the model's
own `allowAnonymous` flag is set, rate-limiting by IP instead of by key:

```ts
const zenApiKey = rawZenApiKey === "public" ? undefined : rawZenApiKey   // handler.ts:107
const rateLimiter = modelInfo.allowAnonymous                            // handler.ts:126
  ? createIpRateLimiter(modelInfo.id, modelInfo.rateLimit, ip, input.request)
  : createKeyRateLimiter(modelInfo.id, modelInfo.rateLimit, zenApiKey, input.request)
```

So an anonymous request is admitted and then refused downstream. The full matrix
confirms the refusal is independent of everything a client controls:

| Axis | Variants tried | Result |
| --- | --- | --- |
| Credential | none, `Bearer `, `Bearer public`, real API key | identical per model |
| Client headers | `x-opencode-client`, `x-opencode-session`, `x-opencode-request`, `x-opencode-project`, `opencode/…` User-Agent | 403 |
| Transport | `stream: true` and `false`, HTTP/2 | 403 |
| Lane | chat, responses, messages, systemone, `zen/go`, `/api/v1`, `zen/v2` | 403 or a lane-specific 500/404 |
| Retries | 5 per model | stable |

Only `space-bunny-free` answers, and it answers anonymously on both the chat and
messages lanes.

### What actually unlocks them: a Console OAuth session

The gate is **credential-scoped, not IP-scoped**, and the credential is the one the
OpenCode client obtains for itself.

OpenCode's client has two credential paths. Signed out, it sends the sentinel
`apiKey: "public"` and keeps only the zero-cost models enabled. Signed in, it holds an
**OpenCode Console** device-flow credential and sends that instead:

```ts
const defaultServer = "https://console.opencode.ai"
const clientID = "opencode-cli"
const hasKey = Boolean(process.env.OPENCODE_API_KEY || connected || item.provider.request.body.apiKey)
if (!hasKey) provider.request.body.apiKey = "public"
```

and the inference credential is the session token, not a key:

```ts
const token = value.type === "oauth" ? value.access : value.key
```

A stored Console credential is recognisable by its **label**: the client renders
`credential.metadata.orgName` as the label, and an org name only exists on a
device-flow credential. `opencode auth list` showing `OpenCode Console  Personal` is
therefore an OAuth session even when the user believes they pasted a key.

**Measured.** A Console session answers the restricted models at zero cost:

```
opencode run -m opencode/mimo-v2.6-flash-free "Reply with exactly OK."
  -> {"type":"text","text":"OK"}  cost 0
```

The same model with an API key is refused on every lane tested, under every header
combination, on both Node and Bun. So the refusal tracks the credential, exactly as the
message says.

**The authenticated lanes are not the Zen ones.** A Console-authenticated request to
`GET console.opencode.ai/api/config` returns the real provider config, and its base URL
is not `/zen/v1`:

| Lane | Models |
| --- | --- |
| `https://opencode.ai/inference/openai/v1` | 54, including all 7 free models |
| `https://opencode.ai/inference/anthropic/v1` | 16, the Claude models |
| `https://opencode.ai/inference/google/v1beta` | 7, the Gemini models |

That config also carries a per-account `x-opencode-org-id` header. Sending the API key
with that header, on that lane, streaming or not, still earns a `403` — the org id is
not the gate either. Those lanes are worth using regardless: they return real billing
answers, where `/zen/v1` on a paid model returns a bare `402`.

### OpenCode Console: the credential that works

The restricted free models are reachable, and the credential that reaches them is an
**OpenCode Console session**, not an API key. The provider signs in with the same device
flow the OpenCode client runs for itself.

| Step | Call |
| --- | --- |
| Request a code | `POST console.opencode.ai/auth/device/code` with `client_id: opencode-cli` |
| Read the approval | `POST console.opencode.ai/auth/device/token` with the device-code grant |
| Identify the account | `GET console.opencode.ai/api/user` and `/api/orgs` |
| Read the live config | `GET console.opencode.ai/api/config` |

A pending poll answers **HTTP 400** with `error: authorization_pending`, so the status has
to be read from the body rather than treated as a failure. `expires_in` is 600 seconds and
`interval` is 5.

**The verification URI is relative, and it belongs to the web host, not the API host.**
The Console serves its API from `console.opencode.ai` and its pages from `opencode.ai`, so
joining `/console/device` to the API host yields `/console/console/device`, which renders
a blank page and presents as a sign-in that did nothing. It must be joined to
`https://opencode.ai`.

**The device page requires a Console session.** Unauthenticated, it redirects to
`/console/login?next=/console/device?user_code=…&reason=device`, carrying the device query
through, so signing in returns to the approval with the code already filled in. The dialog
says so, because a blank console page otherwise reads as a broken flow.

`OpencodeConsoleAdapter` then serves the catalog from the lanes the server names rather
than one fixed base URL:

| Lane | Models | Dispatch |
| --- | --- | --- |
| `/inference/openai/v1` | 54, all 7 free models | `OpenAICompatibleAdapter` |
| `/inference/anthropic/v1` | 16, the Claude models | `AnthropicAdapter` |
| `/inference/google/v1beta` | 7, the Gemini models | refused by name |

Two details worth stating, because both were bugs before they were tests:

**The lane adapters take a bare token and reject an OAuth credential.** Rather than widen
their contract for one caller, the access token is handed across as an `api-key`
credential at the adapter boundary. The org id rides on the adapter config, which is the
only place either adapter accepts extra headers.

**A request resolves the credential more than once** — once to read the lanes, once to
send — so a renewal is memoised against the token it replaced. Without that, one request
burns two refresh grants and the second invalidates the first.

A session is renewed when the access token is within a minute of expiry, and the renewed
credential is written back to the vault so it outlives the request that triggered it.
Validation reads `/api/user`, which is free and never bills.

**Two header names, for two different calls.** This was the cause of a connection that
saved with zero models. Measured:

| Call | Header | Without it |
| --- | --- | --- |
| `GET /api/config` | `x-org-id` | `400 {"code":"org_required","message":"x-org-id is required"}` |
| inference (`/inference/*`) | `x-opencode-org-id` | tolerated, but the org is still required upstream |

The org id itself comes from `GET /api/orgs`, which needs only the bearer token, and the
config then echoes back the same value for inference. So the read order is fixed: orgs
first, then config. An adapter that reads the config without an org fails every time, and
a credential saved before the org was captured would fail forever, so the org is looked up
from the account when the credential does not carry one.

**A correction.** v0.9.2 of this document claimed the config issues a `wrk_` workspace id
while the orgs list carries `org_` ids, and that the inference lane refuses the latter
with `403 Workspace access denied`. That was wrong, and the measurement behind it was
faulty: the test built an `org_` id by swapping the prefix onto a `wrk_` value, which
invented an organization that does not exist. The refusal was real; the conclusion drawn
from it was not. The config issues an `org_` id and it matches the orgs list. Two things
here cost real time because a plausible-sounding measurement was believed without being
re-examined.

**The Anthropic lane must not keep its trailing `/v1`.** `AnthropicAdapter` appends
`v1/messages` to the base it is given, and the config's lane already ends in `/v1`, so
passing it as-is asks for `/inference/anthropic/v1/v1/messages` — a `404`. Measured: the
doubled path answers `404`, and the corrected path answers `402 Insufficient account
funds`, which is the endpoint working. The OpenAI lane has no such problem, because the
compatible adapter appends the whole chat path.

**A connection can be re-scanned.** `POST /v1/connections/:id/models/refresh` re-reads a
saved connection's catalog and stores the result, keeping custom models. Without it a
connection saved with no models has no way back short of signing in again, which for a
device flow means another browser approval.

#### OpenCode agent tool loops

Three silent halt points were repaired: a caller's `Read`/`Glob` is folded to the gateway's lowercase
tool name on the wire but mapped **back** before the allow-list check and before the reply reaches the
agent (`gatewayToolNameMap`); the free-tier replay in Zen, Go and the Console direct lane now carries
assistant `tool_calls` beside the `tool_result` they answer; and an agent turn that declares tools uses
the native free lane rather than the Console local bridge, whose prompt is a flattened string that
cannot express a function call. OpenCode's capability rows now state `auto`/`none` only — the free tier
has always refused `required`, and claiming otherwise made the refusal terminal mid-request. Asserted
in `tests/opencode-tool-loop.test.js`. `finish_reason` still reaches the client from the stream unchanged.

#### The free tier is served through the OpenCode app's own service

Measured from this machine, a **free** model refuses a direct request:

```
POST https://opencode.ai/inference/openai/v1/chat/completions
429 {"type":"error","error":{"type":"FreeUsageLimitError", ...}}
```

That is not a credential problem and not a header problem. The same request, with the
account's own session credential and the client's own headers, was issued from **Node and
from Bun** and refused identically; a paid model on the same credential answers `402
Insufficient balance. Top up at …/billing`, which is the endpoint working. Seconds later
the OpenCode app served the same free model.

So the transport that qualifies is the **app's own local service**, and the gateway uses
it when it is present:

| Piece | Where |
| --- | --- |
| Discovery | `~/.local/state/opencode/service.json` → `{url, pid, password, version}` |
| Auth | HTTP Basic, user `opencode`, password from that file |
| A turn | `POST /api/session` → `GET /api/event` (SSE) → `POST /api/session/:id/prompt` → read deltas → `GET /api/session/:id/message` → `DELETE /api/session/:id` |

There is no `/v1/chat/completions` on the service — it is an agent session, so the whole
conversation is flattened into one prompt with the roles kept as text.

**The turn is streamed, and that is not decoration.** The first version drove
`POST /api/experimental/session/:id/wait` and read the answer afterwards: the client saw nothing for
two to three minutes, its 120 s first-byte deadline fired, and the failure read
`504 The provider request timed out.` — with no streaming and no thinking, because both only existed
once the turn was already over. The service publishes a per-turn event stream, measured live on a free
model:

```
session.reasoning.delta   {sessionID, assistantMessageID, ordinal, delta}
session.text.delta        {sessionID, assistantMessageID, ordinal, delta}
session.text.ended        {sessionID, assistantMessageID, ordinal, text}
session.usage.updated     {sessionID, cost, tokens:{input, output, reasoning, cache}}
session.execution.succeeded | session.execution.failed   {sessionID, error?}
```

The subscription is opened **before** the prompt, or a delta published in between is lost; the
stored message is read at the end anyway, because it is the record and supplies `model` and `finish`.
Reasoning deltas become `reasoning_content`, so a thinking model's thinking arrives as it happens.
Measured through the gateway: first byte at 2.7–5.3 s, four SSE chunks, assembled answer exact.

**A session created this way is an agent, and that is a security boundary.** It inherits OpenCode's
`build` agent, whose ruleset is `*: allow`. Measured: a prompt saying "list the files in the current
directory using a tool" ran the tool, and the answer began ``Contents of `/home/gin` (108 entries)``.
Any caller holding a gateway key could therefore read files and run commands on the operator's
machine and send the result to the provider.

The gateway therefore creates the session with `*` **denied** and only `read`, `grep` and `glob`
allowed back. That order matters: a later rule wins, so this is an allow list by construction, and a
tool this code has never heard of — `question`, a to-do tool, a goal tool, an MCP tool — is denied
without anyone updating a list. The first version enumerated what to deny, which is a promise to keep
enumerating someone else's surface.

**Denying every tool loses the turn.** Measured: with `*: deny` and nothing allowed back, a plain
"reply with exactly OK" fails with the Console's `Free usage limit reached …` — the request no longer
carries the tool-carrying shape the free tier is granted to. Read-only tools are therefore not only
the useful case, they are what keeps the turn admissible.

**`external_directory` is the rule that decides how far "read-only" reaches, and it is allowed by
default.** Denying it was measured to break the provider's main use case: the session root is the
**gateway's own working directory**, nowhere near the project the caller's agent works on, so the model
was refused every file it was actually asked about —

```json
{"error":{"type":"permission.rejected","message":"Permission denied: external_directory"}}
```

— delivered inside an otherwise *successful* turn, which the model relays as prose. Nothing looks
broken while nothing works. Measured with the same three allows and `external_directory: allow`:
`read /etc/hostname` answers with the file's contents and `glob /etc/*.conf` with the listing.

| `OMNIHILBRAS_OPENCODE_SERVICE_TOOLS` | Reads | Writes, shell, network tools |
| --- | --- | --- |
| unset (default) | anywhere the gateway user can read — `read`, `grep`, `glob` | denied |
| `project` | inside the session root only | denied |
| `all` | the client's own agent ruleset | **allowed** — the whole machine |

`OMNIHILBRAS_OPENCODE_DIRECTORY` names the session root, for an operator who wants `project` mode to
mean something real rather than "the directory the gateway happens to run in".

The exposure is stated rather than implied: in the default mode a model can read anything the gateway
user can read and send it to the provider. That is the same set the agent app calling the gateway
already has, and it is why a gateway key is a credential worth guarding.

**A refused turn reports the Console's sentence, with a code.** The service reports a failure as
`session.execution.failed` and carries the Console's own words — `Free usage limit reached. Free models
work in OpenCode (…); subscribe to OpenCode Go to keep going`. Throwing a bare `Error` there made the
gateway answer `502 Every provider route failed`, which names neither the provider's reason nor a reason
at all; a client retried ten times with nothing to act on. The bridge now throws a `ProviderError`: the
quota sentence becomes `RATE_LIMITED` (not retryable — retrying a spent daily quota is the loop to stay
out of), the balance sentence stays `PROVIDER_REQUEST_FAILED` and not retryable, and the Console's own
sentence rides along as `providerMessage`, which is the field the dashboard reads. Measured with a
provider that fails this way: the aggregate carries `code: RATE_LIMITED` and the sentence in
`details.providerMessage`.

**One thinking block, then the answer.** A session is an agent loop, so one turn can be several
steps, and each step emits its own reasoning and text parts — concurrently. Measured on a live turn:
`reasoning.delta` … `text.started` … `text.delta` ×18 … **`reasoning.ended`**. Forwarded in arrival
order that reads as *thinking, answer, thinking, and then the answer continues in the first block*,
because `content` is one string while a client opens a new thinking block wherever a reasoning delta
lands. Reasoning deltas are therefore forwarded only until the first text delta; reasoning produced
afterwards is still accumulated and still returned in the non-streaming result, it is just not
spliced into the middle of the answer.

The bridge lives in the gateway (`Kernel/API/src/core/opencode-service.ts`) because it
needs the filesystem; the SDK takes a `localService` hook, so the SDK stays browser-safe.
When the service is not running the hook throws `OpencodeServiceUnavailable`, and the turn
falls back to the direct lane — which reports the Console's own refusal rather than a
generic failure. **A turn that started and failed reports its own error**; it is not
retried on the lane this network always gets refused on.

Two consequences worth stating plainly:

- `opencode-console` now depends on the OpenCode app running locally for its free models.
  With the app closed, free models answer with the Console's `FreeUsageLimitError`, and
  paid models keep working through the direct lane.
- The gateway strips the provider prefix before an adapter sees a model
  (`opc/deepseek-v4.1-flash-free` arrives as `deepseek-v4.1-flash-free`), so the adapter
  rebuilds the service reference as `opencode/<bare>` — the service's own provider id.

### Model metadata and filters

A model is more than an id, and the dashboard can only filter on what a provider actually
publishes. `Model` therefore carries optional `inputModalities`, `outputModalities` and
`pricing`, and only the catalogs that state them fill them in:

| Provider | context | modalities | pricing |
| --- | --- | --- | --- |
| OpenRouter | `context_length` | `architecture.input_modalities` | `pricing.prompt` / `completion`, **per token** |
| OpenCode Console | `limit.context` | `modalities.input` | `cost.input` / `output`, **per 1M** |
| Cline, Zen API key, generic | not published | not published | not published |

`Model.upstreamModelId` records a wire id that differs from the public id (a vendor tier prefix,
a rotating free suffix). It is persisted as `ModelMeta.u`, restored on `/v1/models`, and preferred at
dispatch only when explicitly stated — an absent field leaves the ordinary prefix strip in place, so
an adapter that restores its own tier cannot be double-prefixed. ClinePass is the first provider to
declare one.

Tool capability is checked at **two** keys, not one. The provider row in `Kernel/Tools/src/caps.ts`
stays the authority; a catalog may narrow a specific model with `capabilities.tools === false`, looked
up by full id before the stripped id and then spelling variants. A catalog cannot widen a provider
that has no function-calling surface, and `/v1/models` reports the narrower answer too.

An unowned **namespaced** model id is no longer sent to every usable connection. Bare names keep the
documented fallback; `vendor/model` names a provider in its first segment, so only that provider's
connections may serve it, and an unknown prefix is refused instead of trying a dozen paid routes.

The two quoting styles are the reason prices are normalised at the edge. OpenRouter
publishes per-token strings (`"0.0000025"`), Zen publishes per-1M numbers (`2.5`), and
converting both to **per 1M** at the adapter means the dashboard never has to know which
provider a model came from. Guessing the unit instead would render a price a million
times out, so the converters are separate and both are tested against the real shapes.

**An absent field is never a zero.** This is the rule the whole feature rests on:

- A model with no published price is **unknown**, not free. A free filter selects models
  that stated zero, and a separate "no price listed" filter finds the rest.
- A provider that says nothing about modalities has not been shown to lack them, so an
  unstated model does not satisfy a modality filter.
- A model with no stated context window does not satisfy a minimum-context filter.
- A filter is **only offered when the provider published the field it filters on**, so a
  minimal catalog does not present three controls that can never match.
- Untested models sort last in *both* latency directions. A column of blanks at the top of
  a "slowest first" list reads as a broken sort.

Metadata is captured while discovery already runs, so a save or a
`POST /v1/connections/:id/models/refresh` costs no extra provider request. It is stored
compactly — short keys, since a full catalog runs to hundreds of entries per connection —
and validated on read like the rest of the metadata file, because it is the one field
that can grow without bound.

The filter rules live in the SDK rather than the dashboard: they are rules about provider
pricing semantics, and that is where they can be tested.

### Kiro, and the caution it carries

Kiro is in the OAuth group with a working sign-in, and it carries a standing warning
because **its terms prohibit third-party proxy and harness use** — which is exactly what
this gateway is. The reference project this was built from flags it the same way:

```ts
subscriptionRisk: true,
riskNoticeVariant: "deprecated",
freeNote: "Free tier: 50 credits/month (~25K–100K tokens). ⚠️ Kiro ToS prohibits third-party proxy/harness use."
```

The warning is not decoration and not dismissible. It appears on the card in both the
compact and full views, again on the provider page, and once more inside the sign-in
dialog, where **nothing is sent to AWS until it is acknowledged**. A caution that only
appears in one place, or that a single click can bypass, is not a caution.

Kiro is not an OpenAI-compatible endpoint, so there is no generic adapter for it. It is
CodeWhisperer's streaming service:

| | |
| --- | --- |
| Sign-in | AWS SSO OIDC **device authorization**, with the public client registered per sign-in |
| Inference | `POST codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse` |
| Framing | `X-Amz-Target: AmazonCodeWhispererStreamingService.GenerateAssistantResponse`, `Accept: application/vnd.amazon.eventstream` |
| Request | a `conversationState` envelope, with the model id on the current message and earlier turns in `history` |
| Response | an AWS eventstream: `:event-type:` metadata lines with `data:` payloads |

Two things about it that are easy to get wrong, and were:

**The device authorization needs a start URL.** AWS answers `400 Start URL is required`
without one, so it is part of the grant rather than a preference.

**A pending grant is an HTTP 400, and the state is in the body** —
`{"error":"authorization_pending","error_description":"Authorization is still pending"}`.
The provider transport deliberately flattens an error body into a human sentence, and the
flattened detail keeps only the description, so the grant reads as a *failure* and the
sign-in dies while the user is still approving it. OAuth token endpoints are therefore
read directly, and inference still goes through the transport where that flattening is
what we want. This is the same shape as the OpenCode Console poll, and the reason both
auth paths bypass the transport.

A system turn is folded into the user content, because the envelope has no system role.
A model Kiro does not offer is refused *before* a request is spent, since an unknown id
comes back as `400 Invalid model` and the catalog has no wildcard to fall back on.

### The binary eventstream, and a parser that was confidently wrong

Kiro's answer is the **binary** AWS eventstream, and the first version of this adapter
parsed a text framing that the service never sends. Every request returned 200 and every
one of them failed with `INVALID_RESPONSE` — indistinguishable, from the outside, from a
provider that had answered nothing. The tests passed the whole time, because they were
built from the same wrong assumption as the parser.

The layout, read off a real captured response:

```
u32 total_length     frame length, INCLUDING these four bytes
u32 headers_length
u32 prelude_crc
headers              name_len u8 | name | type u8 | value
                     type 7 (string) -> value_len u16 | value
payload              total_length - headers_length - 16
u32 message_crc
```

Three things are worth recording, because each was a wrong guess first:

**The header names carry a leading colon.** The bytes are `:event-type`,
`:content-type`, `:message-type`. That is why the text rendering of the same stream shows
`:event-type:` and why a parser written against that text rendering looks for the same
prefix. A parser that strips or omits the colon matches no frame.

**The payload is flat.** A frame carries `{"content":"Hey","modelId":"claude-haiku-4.5"}`,
not a body nested under a key named after the event. The event name is in the header and
nowhere else.

**There is no `messageStopEvent` and no `usageEvent`.** A real response is
`assistantResponseEvent`, `contextUsageEvent` and `meteringEvent`. An adapter that waits
for a stop event waits forever, and one that reports `usage` for Kiro is inventing it.

`total_length` counts itself, so a frame occupies exactly that many bytes and frames can be
walked by length rather than scanned for a separator. A frame claiming an impossible length
ends the walk: a truncated body must not be read as a complete one.

The transport could not carry this at all — it decoded bodies as text, and a UTF-8 decode
of a binary stream mangles its length prefixes and CRCs into something that looks like an
empty response. `HttpRequest` therefore takes `responseAs: 'bytes'`, bounded by the same
limit as the text path.

**Kiro meters credits, not tokens.** `meteringEvent` carries `usage` in credits, and there
is no token count anywhere in the response. `usage` is left unset rather than reported as
zero — an absent field is not a zero — and the credit cost is carried in its own `meters`
field so a metered call is never reported as a free one. `contextUsageEvent` becomes
`contextUsagePercent`.

The captured response is committed as `test/fixtures/kiro-stream.bin` and the framing tests
run against those bytes. A hand-built fixture for a guessed format is what made the original
parser look correct.

### Kiro's six ways in

The reference project this was built from offers six, and they are not variations on one
thing, so the dialog asks first and each method does only what is true of it.

| Method | Exchange |
| --- | --- |
| AWS Builder ID | the device flow above, on the public start URL |
| Your Organization | the same device flow, pointed at the company's own start URL |
| Google / GitHub | PKCE against `prod.us-east-1.auth.desktop.kiro.dev` |
| Import Token | a refresh grant: the pasted token is spent once, the access token is stored |
| API Key | stored as a bearer credential with no refresh token |

Two of these are worth spelling out.

**A company start URL is validated before it is sent anywhere.** Only `https` on
`*.awsapps.com` is accepted. That value becomes the `startUrl` of a device grant, so an
unvalidated one would turn the sign-in dialog into an open redirect carrying a user's
approval. When AWS rejects a well-formed one it says `Invalid start url provided`, and that
is passed through: a user who just typed their organisation's name needs to be told the
name is wrong, not that "it did not work".

**Social sign-in cannot return to this gateway.** The registered redirect is
`kiro://kiro.kiroAgent/authenticate-success` — a custom scheme, because the identity
provider whitelists only that one — so the browser hands the code to the Kiro desktop app
instead of returning here. The code has to be pasted back, and the dialog says so rather
than opening a tab that silently fails. The PKCE verifier stays in the gateway: the browser
only ever holds the challenge, so a pasted code cannot be exchanged without it. A code is
single-use, so the session is claimed before the exchange and released if the exchange
fails, leaving a mistyped code retryable without letting a spent one through twice.

An API key is stored as given, with no refresh token and no invented expiry. It cannot be
renewed, so that connection has to be replaced by hand — a property of the key, stated
rather than hidden.

### Availability is per account, and says so

Kiro answers `400 Invalid model. Please select a different model` for an id the signed-in
plan does not carry. That is an entitlement, not a broken connection, and it is reported as
such: the model name is in the message, so the row reads *"Your Kiro plan does not offer
claude-sonnet-5"* instead of a bare failure. Verified against a live account: the Claude
4.5/4.5-Haiku, DeepSeek, GLM, MiniMax and Qwen ids answer; the Sonnet 5 and GPT-5.6 tiers
do not on this plan.

The risk warning gates **all six** methods, not just the first — a method reached by
scrolling past a checkbox is still a method, and nothing is sent to Kiro or AWS until it is
acknowledged.

### Web Cookie providers, and what they are not

A **Web Cookie** provider is not an integration and not an auth method. There is no ChatGPT
endpoint that accepts a browser session, so the only way to reach a model this way is to
load `chatgpt.com` in a real browser, let its own page run the anti-automation challenges,
type the prompt into the composer, and read the answer out of the DOM.

The credential is therefore not a token scoped to inference. It is **a live session for a
whole OpenAI account** — the thing a `__Secure-next-auth.session-token` grants is everything
the person who exported it can do. That is a different class of secret from every other
credential here, and the card says so in a different colour from a terms flag:

```ts
riskNotice: 'OpenAI's terms do not permit automating chatgpt.com, and the credential here is
a live session for your whole account — not a token limited to inference. …',
riskSeverity: 'high',
```

`riskSeverity: 'high'` is what separates "this provider's terms forbid it" from "this
credential is your account". Rendering both identically would understate the second.

**Streaming is a capability, not a transport fact.** The gateway checks
`capabilities.streaming` before calling `streamChat`; an adapter that declares it false
returns `NOT_SUPPORTED` for a `stream: true` request even if it has a method that could
yield one chunk. The current web-cookie set is:

| Provider | Upstream | `stream: true` |
| --- | --- | --- |
| ChatGPT Web | browser page; answer arrives complete | `NOT_SUPPORTED` |
| Qwen Web | probe only; no chat adapter | `NOT_SUPPORTED` |
| DeepSeek Web | HTTP; answer read to `FINISHED` then returned | one completed chunk |
| Token Harbor Web | SSE upstream, read whole then returned | `NOT_SUPPORTED` |
| Gemini Web | browser page; answer arrives complete | `NOT_SUPPORTED` |
| Duck.ai | HTTP challenge; answer read whole | one completed chunk |
| Grok Web | NDJSON token frames | real chunks |
| Perplexity Web | SSE markdown blocks | real chunks |

Grok and Perplexity stream because their upstream really sends incremental content.
DeepSeek Web and Duck.ai accept a stream request but return one completed chunk. DeepSeek checks
`FINISHED` first, because a cut-off body must not be presented as a short answer. The other four
web-cookie providers return `NOT_SUPPORTED`. A client that needs incremental chunks must
select Grok, Perplexity, or a non-web-cookie provider that declares the capability.

**Nothing is stored before the warning is acknowledged**, and the pasted blob is cleared on
failure. A whole-account session sitting in a textarea next to an error message is how one
ends up in a screenshot.

### The parts that are actually verifiable

The browser lives in the gateway, lazily imported, so the published package stays free of a
browser dependency. The SDK owns the parts that can be reasoned about without one, and those
are tested:

- **A pasted export is filtered, not trusted.** Only `chatgpt.com` and `openai.com` cookies
  survive. A blob that happens to carry a session for another site does not get forwarded
  to OpenAI, and neither does `notopenai.com` or `chatgpt.com.evil.example`.
- **A bare cookie array is accepted**, because that is what a cookie-editor extension
  exports and it is the format people actually have. Anything else says what to paste
  instead of a JSON syntax error.
- **Expired cookies are dropped.** A stale `__Secure-next-auth.session-token` fails like a
  wrong password, and telling somebody their paste was bad when it was merely old is worse
  than useless.
- **A signed-out page is told apart from a blocked one.** A browser with stale cookies still
  renders a page, and it renders it perfectly well; the only honest difference is a missing
  composer beside a sign-in link. Separately, a refused request renders a *different* real
  page, caught by its own wording — because "no composer" alone would send a user off to
  re-export a perfectly good session when the actual problem is the network.
- **The last assistant turn is the answer.** ChatGPT streams into the final node and leaves
  earlier turns on the page, so reading the first assistant element answers a message from
  several turns ago.

### The export format people actually have

A Playwright storage state is not what a ChatGPT account hands you. The real format is the
CLI/Codex auth export, and it shares **no keys** with a storage state:

```jsonc
{
  "accessToken": "<JWT>",
  "sessionToken": "<the __Secure-next-auth.session-token cookie value>",
  "expires": "2026-12-26T17:00:52.429Z",
  "authProvider": "openai",
  "account": { "planType": "free", "structure": "personal" }
}
```

There is no `cookies` key in it, so a parser written for the storage-state shape rejects a
genuine export with *"That JSON has no `cookies` array"* — which is exactly what happened
when a real one was pasted. Four shapes are now accepted: this export, a storage state, a
bare array of cookie objects, and a plain `Cookie` header.

Two fields are carried through, because both are worth more than the cookie alone:

- **`expires`** makes a dead session knowable *before* a browser is launched. Without it,
  every expired session costs a browser launch to discover.
- **`planType` decides the model catalog.** Which models an account is offered depends on
  its plan, and this is real entitlement rather than a guess. A free plan is not offered the
  paid model set, and a model outside the account's set is refused by name with the plan in
  the message. An unrecognised plan gets the **full** set: showing a model a paid account
  cannot use costs a visible failing test, while hiding one a free account can use hides
  something that works.

### A 5 KB cookie, and a 4096-byte browser

A session token is a compact JWE of roughly 5 KB. **Chrome caps a single cookie at 4096
bytes**, so setting one directly fails the entire `addCookies` batch with:

```
Protocol error (Storage.setCookies): Invalid cookie fields
```

Nothing in that message names the value, and every field is valid — the length is not. It
was found by varying one field at a time against a real session: a short value with the
identical fields is accepted.

NextAuth already solves this for the browser, splitting an oversized session cookie into
numbered chunks (`…session-token.0`, `…session-token.1`) that the page rejoins. The driver
writes them the same way, and a cookie that already fits is passed through unchanged. The
chunks reassemble to the original byte for byte, which is checked rather than assumed.

### The 403 was the user agent, not the network

An earlier version of this concluded the block was environmental — an address chatgpt.com
refuses — and told readers to try a residential connection. **That was wrong.** The address
was fine. Playwright's default user agent for a headless browser is the real Chrome string
with one substitution:

```
Mozilla/5.0 (X11; Linux x86_64) … HeadlessChrome/151.0.7922.34 Safari/537.36
                                            ^^^^^^^^^^^^^^^
```

That single substring is enough for the edge to answer **403 with a bot-protection
interstitial**, before any application code runs. Measured on one machine, one session, one
engine, varying a single thing at a time:

| | result |
| --- | --- |
| default UA | **403**, title `Just a moment...`, empty body |
| real Chrome UA | 200, composer present |
| real Chrome UA, headed | 200, composer present |
| real Chrome UA, full Chromium | 200, composer present |

The engine and the mode make no difference. Only the string did. The reference project
launches **headed with a real Chrome binary and `--disable-blink-features=AutomationControlled`**,
which points the same way — but in this case the UA alone was sufficient, and saying
otherwise would be overclaiming.

### Driving the composer

With the page reachable, three things are needed that are not obvious:

**A persistent profile.** ChatGPT shows a first-use "Temporary Chat" modal. With a
throwaway profile it is shown on *every* request, holding focus and intercepting the click on
Send, so a working flow times out. A real browser remembers; so does this one, via a profile
directory keyed on the connection. It is also the difference between a 20-second page load
per turn and an instant one.

**Real keystrokes, not `fill()`.** The composer is a ProseMirror editor. `page.fill()` sets
the DOM without the input events React listens for, so the send button stays
`aria-disabled="true"` and a click on it hangs forever. `pressSequentially` produces what a
person produces, which is what the button is watching for.

**A dismissed modal.** `data-testid="modal-temporary-chat-onboarding"` does not respond to
Escape. It is clicked through.

Waiting for the turn to end by waiting for the **stop button to disappear** is the obvious
signal and it is wrong: after a turn completes the button stays in the DOM, so that wait
never returns and a finished turn is reported as a timeout. Waiting for the answer text to
stop growing is what "finished" looks like on this page.

`waitForFunction` must also be given a **function, not a string** — a string is evaluated
with `eval`, and chatgpt.com's CSP forbids `unsafe-eval`, so a string fails with an EvalError
on a page that has otherwise worked perfectly.

### The model ids, which were invented — twice

The first catalog was `gpt-5.2`, `gpt-5.1`, `gpt-5-mini` and friends: tidy, plausible, and
**none of them real**. The ids the web tier serves are not tidy, which is exactly why the
tidy ones were so easy to invent.

The correction then got it wrong a second way. `resolveSelection` in the reference does not
map a model id to a model — it maps it to a **UI selection**, which is a model label and an
effort index, and it is that selection the page is driven with:

```ts
if (normalized === "gpt-5-6-luna-free")            return { kind: "free", thinkEnabled: false };
if (normalized === "gpt-5-6-luna-free-thinking")   return { kind: "free", thinkEnabled: true };
if (normalized === "gpt-5-6-pro")   return { kind: "picker", modelLabel: "GPT-5.6 Sol", effortIndex: 4 };
if (normalized === "gpt-5-6")       return { kind: "picker", modelLabel: "GPT-5.6 Sol", effortIndex: 0 };
if (normalized === "gpt-5-5-pro")   return { kind: "picker", modelLabel: "GPT-5.5",     effortIndex: 4 };
if (normalized === "gpt-5-5")       return { kind: "picker", modelLabel: "GPT-5.5",     effortIndex: 0 };
// …and anything else throws `received an unsupported model`
```

So the second mistake was publishing **`auto` as a model id**. `auto` is not a model a client
can ask for; it is the model string the *page* is given when the account is free and the
page has no picker to choose from. The user-facing ids are the `gpt-5-6` / `gpt-5-5` family
and the free pair:

| id | selection |
| --- | --- |
| `gpt-5.6-luna-free` | free, no thinking |
| `gpt-5.6-luna-free-thinking` | free, thinking |
| `gpt-5-6`, `gpt-5-6-instant` | GPT-5.6 Sol, effort 0 |
| `gpt-5-6-thinking`, `gpt-5-6-sol` | GPT-5.6 Sol, effort from the request |
| `gpt-5-6-pro` | GPT-5.6 Sol, effort 4 |
| `gpt-5-5`, `gpt-5-5-instant` | GPT-5.5, effort 0 |
| `gpt-5-5-thinking` | GPT-5.5, effort from the request |
| `gpt-5-5-pro` | GPT-5.5, effort 4 |

`normalizedModel` lowercases, strips a `chatgpt-web/` prefix and **folds every dot into a
hyphen**, so `gpt-5.6-luna-free` and `gpt-5-6-luna-free` are one model. Both spellings are
accepted, because refusing a twin for a full stop is refusing it for no reason.

Effort maps the way the reference maps it: `none`/`off`/`minimal`/`low` → 0, absent or
`medium` → 1, `high` → 2, `xhigh`/`max` → 3, and index 4 is the separate `-pro` id. The
reasoning flag is sent as a boolean, never as an effort-suffixed model.

**An id outside the set is refused locally**, before a browser is launched, because nothing
about it could ever resolve. A *known* id is **not** gated on the plan: `resolveSelection`
never consults one, and a plan field read out of an export is weaker evidence than what the
page actually serves. The plan only scopes which ids the dashboard offers.

### A catalog refresh could never remove anything

Two real bugs, found because the stale `gpt-5.2` ids survived a refresh that reported 200:

**`updateModels` unioned instead of replacing.** A rescan computed the correct list and then
unioned it with the existing one — and the additive path files every addition as a
**custom** model. So a model the provider has withdrawn is kept forever *and* becomes
impossible to remove, because by then it is indistinguishable from something the user typed
in. Refreshes now replace the discovered set; adding is still the default, because that is
what the "add model" control means.

**`LocalConnectionStore.updateModels` never persisted.** The in-memory store does not need
to; the persistent one did, and it already did — which is where the two implementations had
drifted apart.

### Driving the turn, which is not a composer

Typing into the composer **does not work**, and no amount of waiting changes that. The
request is accepted, a placeholder appears with `data-message-id="request-placeholder-…-0"`,
and the page sits at its "Think" indicator indefinitely. Everything about the surrounding
page is fine — signed in, plan known, composer accepts keystrokes, the send button enables,
the message posts. The composer path just is not how a programmatic client makes a turn.

What works is the path the page uses for **itself**: its Sentinel requirements, its
proof-of-work and Turnstile tokens, its request client, and `POST /f/conversation`. That
code lives in a hashed chunk under `/cdn/assets/`, its exports are minified, and both change
on every deployment — so it is found by scanning the page's own asset list for **semantic
markers** and reading the names out of the trailing `export{…}` block:

```
Kc(e=!1,t=`none`,n=Oz){return Oz(`finalized`,e,t,n)}   -> finalizeRequirements
Promise.all([ll.getEnforcementToken(t,{forceSync:!0}), …])  -> proofManager, turnstileManager
U8.safePost(`/sentinel/chat-requirements/prepare`, …)  -> requestClient
function Xc(e,t,n,r,i,a){…o[`OpenAI-Sentinel-Chat-Requirements-Token`]…}  -> buildSentinelHeaders
```

Verified against the live page: all four markers sit in one 2.6 MB chunk, and importing it
directly yields 4 074 exports. Nothing is pinned — the markers are behaviour, the names are
read, and when ChatGPT changes its minified output the failure **names itself** rather than
returning nothing.

Three things that had to be found rather than assumed:

**The asset is imported directly.** A generated blob module that re-exports from it fails
with a bare `Failed to fetch dynamically imported module` that says nothing about the cause,
while importing the asset itself works. So the five functions are lifted out of the module
namespace directly, and a missing one is named at install time instead of failing three
calls later as `undefined is not a function`.

**Only a first-party asset is ever read.** The candidate list comes off a live page, so it
is untrusted input: an origin or path outside `/cdn/assets/*.js` is refused before anything
is fetched.

**The delta stream is JSON Patch objects, and `append` concatenates.**

```json
{"p": "/message/content/parts/0", "o": "append", "v": "working"}
```

Reading `append` as a replace keeps only the final fragment; reading the value out of JSON
Patch's third slot writes `undefined` at every path and builds a document full of empty
containers — both of which read as a model that answered nothing. A message with no path is
a new turn, and `content_type` is not always `text`: a `reasoning_recap` is not the answer.

### Health, and two ways it was silently wrong

`GET /health` probes **every** provider, so it takes seconds to tens of seconds, and two
providers were being probed by the wrong adapter without anyone noticing:

**`deepseek-web` was never registered in `activeAdapters()`.** `chatgpt-web` has an entry;
`deepseek-web` did not, so its connection fell through to a generic OpenAI-compatible adapter
pointed at `chat.deepseek.com` — which is not an OpenAI endpoint. Health reported
`unavailable` with an **empty message**, and the dashboard's "Test provider" said *"DeepSeek
Web is not connected to the local gateway"* on a connection that answered in under eight
seconds. Routing was unaffected, because `resolveAdapter` was already correct — which is what
made it so confusing: the provider worked while reporting that it did not.

**`DeepSeekWebAdapter` had no `healthCheck` at all.** Once registered it reported *"Health
checks are not supported."* It now has one, and it is a **credential check** — `users/current`,
one round trip, no proof of work, no session — which is what makes it cheap enough to run on
every poll rather than being a second completion.

Both are the same shape of bug: a missing registration is silent, and the symptom
("not connected") points at the credential rather than at the wiring.

### Health for one provider: `GET /v1/health/:providerId`

`GET /health` probes **every** active adapter, which is right for a status page and wrong for a
provider card. "Test provider" was calling it to answer a question about one provider, so it
waited for thirteen probes first — long enough on a loaded machine that the button looked
permanently stuck. One route, one provider:

```
GET /v1/health/deepseek-web
200 {"provider":{"providerId":"deepseek-web","status":"healthy","latencyMs":816, ...}}
```

**A provider with no active connection is `NOT_FOUND` and names itself**, rather than
reporting `unavailable`. "This provider is down" and "you never connected it" are different
problems, and the first sends the user to fix a credential that was never the issue.

**The DeepSeek health check bypasses the access-token cache.** `accessToken()` caches for an
hour, which is right for the request path and wrong for a check: the dashboard reported
*"healthy in 0 ms"* from a cache entry, which looks like a successful check because something
was returned. It now asks DeepSeek, and reports the real round trip — 478–823 ms.

### A read that stalls is not evidence of anything

`loadConnection` had `.catch(() => undefined)` and no timeout. When the request hung — sixty
seconds, on this machine — the page kept its initial `false` and asserted **"Not connected"**
about a connection that existed, next to an **Add connection** button inviting a second one.

The detail page now has three states, because the difference is the whole point:

| State | Badge | Connections |
| --- | --- | --- |
| loading | Checking… | — |
| ready, none found | Not connected | 0 |
| ready, found | Connected | 1 active |
| failed | Couldn't read the gateway | — |

### `/health` no longer re-probes on every request

`GET /health` used to call `refreshHealth()` per request, on top of a 60-second background
sweep. It was slow — **8.45 s**, thirteen real requests to thirteen providers' APIs. The part
that actually broke a feature was subtler:

> The browser allows six connections per origin. The page asks for health on load, and a sweep
> that outlives the poll interval queues the next one behind it — so health requests monopolise
> the pool and **ordinary requests to the same gateway queue behind them**. A chat turn that
> answers in six seconds took over a minute, which is indistinguishable from a model that hangs.

`health()` now returns the last sweep and stores it; concurrent callers **share** one sweep
rather than each starting their own. Four consecutive calls: 2.9 s cold, then 3 ms, 15 ms, 4 ms.
`checkedAt` is reported so the age of the report is visible rather than implied.

### Talking to a model: the provider playground

Every provider page ends with a conversation against one of its own models.

**Everything else on the page reports *about* a provider** — a badge, a latency, a model count.
"Test provider" sends `hi` and shows a green tick, which proves the credential works and nothing
about whether the model is usable. This is the surface that answers the question actually being
asked.

**It streams, and it can be stopped.** A chat that shows nothing for eight seconds and then
prints the whole answer is not a chat, and here the wait *is* the observation — it is the
clearest signal of which model is fast.

**Not every provider can stream.** DeepSeek Web declares `streaming: false`, and the gateway
answers a streamed request `501 NOT_SUPPORTED`:

```json
{"error":{"code":"NOT_SUPPORTED","message":"DeepSeek Web does not support streaming. …"}}
```

The client retries the same turn as one request and reports `streamed: false`, so the answer
still appears and the turn is labelled **"no streaming"**. A provider that cannot stream is not a
provider that cannot answer; showing the refusal would have been wrong.

**A failed turn is dropped from the replayed history**, not sent back as an assistant message.
Replaying a refusal as though the model had said it is a subtle way to corrupt every later turn.

**It is not offered when it cannot work.** No connection, or a provider the gateway cannot serve,
gets a sentence saying why instead of a control that can only fail.

### Logo tiles follow the logo, and the index is generated

`ProviderMark` used to hard-code `backgroundColor: logo ? '#ffffff' : …`. Any light mark was
therefore **a white glyph on a white tile**:

- `chatgpt.svg` is `fill="#fff"`
- `qwen.svg` is `fill="#ffff"` — a four-digit hex, i.e. white at full alpha, which a `#rgb` check
  misses entirely

It was never only those two. **151 of the 157 bundled assets are light** — including `anthropic`,
`openai`, `gemini`, `google`, `openrouter` and `kiro` — and **63 are dark**. One tile colour
satisfies one group and hides the other, in whichever theme it did not match. The rule is now the
simple one: **the tile is the opposite of the mark**, which is theme-independent.

The classification is **generated from the asset files by a Vite plugin**, not hand-written:

```
buildStart → read public/providers/*.svg and *.png → src/lib/logoPolarity.generated.ts
```

A hand-written list goes stale the moment a logo is added, and a stale entry fails *silently* —
an invisible logo rather than an error. There is no app test runner to catch that, so the assets
are the input, and both `pnpm dev` and `pnpm build` keep the module true.

**SVGs and PNGs need different rules**, and the difference is the point:

| Format | Rule | Why |
| --- | --- | --- |
| SVG | any fill > 0.72 → dark tile; else any fill < 0.15 → light tile | fills are sparse, so an average hides the part that matters |
| PNG | average > 0.45 → dark tile; else average < 0.25 → light tile | pixels fill the box, so extremes mislead |

`tokenharbor.svg` is a single `#16190e`-scale path — one `#16191e` fill — that averages to a
harmless mid-tone while being invisible on a dark card. `openai.png` is a black knot on a white
field whose brightest pixel is always `1`, so only the average says it belongs on a dark tile.

### Provider cards: the grid follows the container, not the viewport

The card grid is `repeat(auto-fit, minmax(272px, 1fr))` — compact cards — and
`minmax(320px, 1fr)` for the advanced view. **Not** `sm:`/`md:`/`xl:` column counts, because the
dashboard has a sidebar that is 252 px from `lg` up and off-canvas below it:

> The same viewport width yields a content area 252 px narrower on one side of that breakpoint
> than the other, and collapsing the sidebar changes it again. Any fixed column count is
> therefore wrong somewhere.

Measured column counts by content width: 360→1, 480→1, 640→2, 760→2, 900→3, 1024→3, 1200→4,
1440→5, 1920→6. A card is never rendered narrower than it can show its name and status.

Three separate clipping faults lived inside the cards, none of them about the grid:

- **The name shared a row with the caution badge** — badge `shrink-0`, name `truncate` — so a
  badge reading "Account session" took the space and "ChatGPT Web" got 93 px of text in 82. The
  badge now sits on the status line, where it reads better anyway.
- **A planned provider's reason sat in a hard `max-w-[11rem]` box**: 905 px of sentence in 176 px,
  so the first fragment and nothing else. It has its own full-width row now, clamped to two
  lines, with the whole reason still on `title`.
- **The advanced card's Models stat is a composite string** — `77 models · all import` — needing
  158 px in a 121 px cell, so it ellipsised to `77 models · all i…`, which reads as a rendering
  fault rather than as a number. It wraps.

### DeepSeek Web: the answer is mostly bare strings

The stream shape is not what it looks like, and getting it wrong is invisible. A real reply to
"Count from 1 to 5" arrives as:

```text
data: {"v":{"response":{"thinking_enabled":false,"fragments":[{"type":"RESPONSE","content":"1"}]}}}
data: {"p":"response/fragments/-1/content","o":"APPEND","v":","}
data: {"v":" "}
data: {"v":"2"}
data: {"v":","}
data: {"p":"response","o":"BATCH","v":[{"p":"accumulated_token_usage","v":60}]}
data: {"p":"response/status","o":"SET","v":"FINISHED"}
```

**Only the first line is a fragment object.** The path is the *indexed* form, not
`response/fragments`. The rest of the answer is frames whose value is a bare string, most with
**no path at all**. A decoder that recognises only fragment objects keeps the opening character
and drops everything after it — so **"Count from 1 to 10" returned `1`**, with
`finish_reason: stop`, and every answer looked like a terse model that happened to work.

This survived because the one-token test it was written against asked for a one-token answer.
A probe that proves only what it was built to prove passes happily while the feature is broken.

Two consequences, both from the captured body rather than from reasoning:

- **`FINISHED` is a status word with a string value.** Appending every string value writes the
  literal word `FINISHED` onto the end of the answer. It is consumed as status.
- **A body that closes without `response/status: "FINISHED"` was cut off mid-generation** — an
  expired session, a dropped connection. It is now refused by name rather than returned as a
  fragment wearing `finish_reason: stop`.

Only the third row makes a claim about the credential, and only after reading it. The read has
a **10 second ceiling** — generous for an endpoint that answers in single-digit milliseconds,
and there so that a stall resolves into a *failure the user can see* rather than a wrong answer
they cannot.

### The catalog: 13 cards, and why the plan does not narrow them

Five Sol rungs, two Luna free, six for GPT-5.5:

```
gpt-5.6-luna-free            GPT-5.6 Luna (Free)           auto, no thinking
gpt-5.6-luna-free-thinking   GPT-5.6 Luna (Free, Think)    auto, thinking
gpt-5.6-sol-instant          GPT-5.6 Sol (Instant)         gpt-5-6
gpt-5.6-sol-medium           GPT-5.6 Sol (Medium)          gpt-5-6  + thinking
gpt-5.6-sol-high             GPT-5.6 Sol (High)            gpt-5-6  + thinking
gpt-5.6-sol-xhigh           GPT-5.6 Sol (XHigh)           gpt-5-6  + thinking
gpt-5.6-sol-pro              GPT-5.6 Sol (Pro)             gpt-5-6-pro
gpt-5.5-instant              GPT-5.5 (Instant)             gpt-5-5
gpt-5.5-medium               GPT-5.5 (Medium)              gpt-5-5  + thinking
gpt-5.5-high                 GPT-5.5 (High)                gpt-5-5  + thinking
gpt-5.5-xhigh               GPT-5.5 (XHigh)               gpt-5-5  + thinking
gpt-5.5-pro                  GPT-5.5 (Pro)                 gpt-5-5-pro
gpt-5.5-pro-extended         GPT-5.5 (Pro Extended)        gpt-5-5-pro
```

**The cards and the resolver are one table.** The reference's own provider page advertises
effort-suffixed ids that its `resolveSelection` then refuses, so a client that copies one out
of the UI gets `unsupported model`. Deriving both from `CHATGPT_WEB_MODELS` makes that
unreachable, and a test asserts it.

**The effort ladder collapses to one boolean.** `reason` is a system hint, and ChatGPT picks
the effort itself once it is set — so `medium`, `high` and `xhigh` are distinct *cards* and one
*request*. `pro` is different: it is a different model string, and the reference deliberately
withholds the thinking hint for it. `chatGptWebDirectModel` owns that rule in the SDK, because
deriving `reason` as `effortIndex > 0` at a call site sends a hint the page does not honour.

**`gpt-5.5-pro-extended` is an alias of `pro`, not a distinct request.** ChatGPT exposes no
separate wire model for it, and inventing one would produce a model id the page rejects. It is
kept so a client that sends it is answered rather than refused.

**The plan does not narrow the list.** A free account is offered all 13. `resolveChatGptWebSelection`
never consults the plan either — it maps an id onto a selection and lets the page refuse,
because a `planType` read out of an export is weaker evidence than what the page serves. Gating
the catalog on it was a second, different rule, and the wrong one: a wrong gate is not
symmetric. Showing a model the account cannot use costs one visible test failure that names
itself; hiding a model it *can* use hides something that works, with no way to tell that apart
from "not supported". The plan is still **reported** — the connect dialog shows it.

### DeepSeek Web

The second web-session provider, and the one that shows what the shape is *for*.

**No browser is in the request path.** chat.deepseek.com is an HTTP API behind a session
token, so a turn is a `fetch` with a bearer credential — the same shape as any other HTTP
provider. A browser is involved only in *getting* the credential, and only once.

```
POST /api/v0/users/current            userToken  ->  data.biz_data.token   (an accessToken, ~1h)
POST /api/v0/chat/create_pow_challenge { target_path }  ->  a challenge
POST /api/v0/chat_session/create                              ->  a chat session
POST /api/v0/chat/completion         X-Ds-Pow-Response: <base64 proof>
```

Three things are load-bearing and none is obvious:

**The token is exchanged, not used.** `userToken` authorises `users/current` and nothing else.
Sending it at the completion endpoint gets a 401 that looks exactly like an expired session.
The access token is cached for an hour with a minute of slack, so a turn does not spend two
round trips before it sends anything.

**Every completion is gated by a proof of work.** `DeepSeekHashV1` is SHA3-256's sponge at
**23** Keccak rounds instead of 24, which is why `node:crypto` cannot do it. The nonce is found
by scanning `<salt>_<expireAt>_<nonce>` for a full 32-byte digest match, bounded at 250 000, and
returned base64 in `X-Ds-Pow-Response`. A challenge is taken per completion, not cached: the
answer is bound to the target path and carries its own expiry.

**The endpoint takes one flat `prompt`, not messages.** History is flattened with the turns
labelled, because a bare join of `["You are terse.", "2+2?"]` loses which was which and the
instruction is the part that gets lost.

**Agent turns use prompt-level DSML, not a native tools field.** When `tools` are present the
prompt asks for this exact block:

```text
<||DSML|| calls>
<||DSML|| invoke name="tool_name">
<||DSML|| parameter name="arg">value</||DSML|| parameter>
</||DSML|| invoke>
</||DSML|| calls>
```

The adapter parses fullwidth bars and arbitrary whitespace back into OpenAI `tool_calls`,
sets `finish_reason: "tool_calls"`, and replays assistant calls plus tool results into the
next prompt. A tool round is therefore a real multi-turn agent loop, but it is **not native
function calling** and the schema prompt is part of the token cost.

**Images use the web upload route, not a data URL in the prompt.** `image_url` parts are
allowed only as `data:image/...` or `https:`, capped at four images and 8 MB each. Remote
URLs must not target localhost, link-local, private or metadata ranges. The adapter uploads
to `/api/v0/file/upload_file`, polls `file/fetch_files` briefly, and sends the ids in
`ref_file_ids`; the old project's `/file/upload` path is an HTML page, not the route.

**Long histories are bounded.** Past 60,000 characters, turns older than the last 12 are
compacted: tool results at 1,200 characters and ordinary turns at 3,000, with an explicit
truncation marker. The newest turn is never truncated. Chat sessions are reused for 15
minutes, keyed by a hash of the userToken rather than the raw credential, with a 100-entry
cap and deletion on 401/403.

The SSE answer arrives in two frame shapes and both are read:

```json
{"v":{"response":{"thinking_enabled":true,"fragments":[{"type":"THINK","content":"…"}]}}}
{"p":"response/fragments","o":"append","v":[{"type":"ANSWER","content":"working"}]}
```

The append frames often arrive with **no `type`**, addressed relative to the current message —
so `thinking_enabled` from the last whole response decides which side of the split a bare
fragment belongs to. Treating every append as the answer is how a model that thinks first ends
up answering with its reasoning.

**The credential is `userToken` in localStorage, not a cookie.** `context.cookies()` returns
nothing useful and the connection looks signed out forever. DeepSeek stores it sometimes as
`{"value":"…"}` and sometimes bare, so both are read.

**`{"value":null}` is the signed-out placeholder, and it is refused by name.** Probed against
the live site: that is exactly what the page stores when nobody is signed in, and falling
through to "treat the raw string as the token" turned it into a credential that looked valid,
was accepted, and surfaced much later as DeepSeek refusing a session nobody could explain. The
decision is on the **presence of the `value` key**, not its emptiness — `{"other":"x"}` is some
other object pasted by mistake and is used as-is, while `{"value":null}` is the signed-out state
and is named:

> That userToken is empty, which is what chat.deepseek.com stores when you are not signed in.
> Open chat.deepseek.com, sign in, and copy it again.

Extraction is a **console one-liner** rather than a DevTools navigation, because the navigation
is where people go wrong — a mis-click yields a cookie object or the signed-out placeholder, and
neither is obvious at the point of failure:

```
ChatGPT Web   copy(document.cookie)
DeepSeek Web  copy(JSON.parse(localStorage.userToken).value)
```

The request headers are DeepSeek's own web-client fingerprint, and the header *set* is itself
a bot-detection signal: the 2.0.0 build dropped `X-App-Version` and added
`X-Client-Bundle-Id`, so sending the stale stamp is itself suspicious. `x-hif-leim`, a signed
client-attestation token from obfuscated JS, is deliberately omitted — reproducing it means
porting that JS, and the endpoint does not currently require it. If it ever does, requests will
fail with a 401 that says nothing about attestation, which is when to come back to it.

### The gateway badge, and recovering from an outage

The sidebar badge used to be the literal string **"Gateway online"**. It asserted rather than
asked, so during an outage the dashboard reported the one thing that was false — and looked
correct afterwards, so there was no reason to distrust it.

A page that failed its only request made **no further requests**, so nothing could notice the
gateway coming back. The offline message was the last thing the tab ever said, and the only way
out was a manual reload — the wrong instinct when the fix is "nothing, it already recovered".
This is what made the same complaint appear four times.

Both are fixed by polling `/v1/connections` every four seconds. It answers in about five
milliseconds, so the poll is free, and it is the only way a page that has already failed can
learn it stopped failing. Verified end to end: with the gateway stopped the badge read
`Gateway offline` / `not answering · pnpm dev:gateway`, and with it restarted — **no reload** —
it read `Gateway online` again.

### Getting the credential: one button, in your own browser

There is one control, and it opens the provider in a **new tab in the current browser**. Sign in
there, copy the one value, paste it.

There used to be a second path: OmniHilbras launching its own Chromium and reading the session
out of that. It opened a window on the desktop that the user could not tell from an unrelated
browser, and it was **broken** — the window showed the provider's home page and the flow never
detected the sign-in, so it sat there indefinitely. Two buttons, one of them broken and
unexplained, is worse than the paste path alone.

So the window flow is **removed rather than demoted**: both sign-in modules, both session
stores, four service methods, four routes and thirteen tests are gone. The persistent profile
is still used for *turns* when it happens to be signed in; it is simply no longer how a
connection is made.

```
POST /v1/web-cookie/chatgpt/connect    { storageState }        -> 201
POST /v1/web-cookie/deepseek/connect   { userToken }           -> 201
POST /v1/web-cookie/chatgpt/check      { storageState }        -> 200
POST /v1/web-cookie/tokenharbor/check  { cookieHeader }        -> 200
POST /v1/web-cookie/tokenharbor/connect { cookieHeader, freeOnly } -> 201
```

### Token Harbor Web — a session cookie over a gateway whose terms forbid it

Token Harbor is itself a gateway, and its terms prohibit constructing a proxy over it. This is
one: `/api/direct-chat/stream` is the web chat's own request path, driven with a Supabase session
cookie rather than an API key. The supported path is the `tokenharbor` API-key card
(`https://tokenharbor.ai/v1`, OpenAI-compatible, free on the `:free` models); this card exists
because the operator asked for the session route with that trade stated, and it carries
`riskSeverity: 'high'` so a user meets the warning before pasting a credential.

The cookie is Supabase's, on the `auth` host: `sb-<ref>-auth-token`, chunked `.0`/`.1` when large.

**The wire format is not OpenAI's**, which is the whole adapter:

```
POST /api/direct-chat/sessions  { model, temporary }        -> { session: { id } }
POST /api/direct-chat/stream    { sessionId, content, model, webSearch, tz }
   -> SSE named events: chunk { delta } | thinking { delta } | done | error { code, message }
```

`temporary: true` keeps a gateway request out of the user's sidebar; `chunk` is the answer and
`thinking` is the reasoning, split by event name so a thinking model is not read as answering
with its reasoning. `done` is what makes a truncated body detectable — a stream that closes
without it is reported, not handed back as a half answer labelled complete. Attachment events
(`image`, `file`, `citation`, `tool_use`) are ignored rather than guessed into the answer.

**No live turn is asserted here.** The turn needs a signed-in session this repository has no
credential for, so it is verified by using it; what is asserted offline is the cookie parser
(chunk reunion in numeric order, sibling cookies preserved), the decoder (reasoning split from
the answer, `done` required, `error` codes), and the route. Health is a `credential` check — it
reads `/api/me/profile` and says so rather than claiming `inference`.

**The trade-off, stated plainly.** A pasted credential is replayed into the gateway's browser
on each turn, rather than that browser keeping a fresh session of its own. The Cloudflare
clearance therefore can go stale, and an edge challenge is somewhat more likely than with a
profile that stays signed in. That is the cost of "do not open a window I did not ask for", and
it is the right trade.

### A refusal is not an outage

The gateway answers **`403 CORS_ORIGIN_DENIED`** when a request carries an `Origin` that is not
on its allowlist (`http://localhost:5173`, `http://127.0.0.1:5173`, the Vite fallback port
`5174`, the main dev ports `20137`/`20138`, and the Android shell origins `https://localhost` and
`http://localhost` are). The browser cannot
read that response, so from the dashboard it is indistinguishable from a dead server — and the
badge said `Gateway offline`, which points the user at restarting a server that is running
perfectly and refusing correctly.

This was the actual cause behind four separate "restart the servers" requests. The trigger was
a stray `vite preview` left running on `:4173` by an earlier verification attempt; a `pkill`
whose pattern did not match missed it.

So the two are now distinct states with distinct wording:

| state | badge | hint |
| --- | --- | --- |
| up | `Gateway online` | `localhost:20138 · local mode` |
| nothing answered | `Gateway offline` | `not answering · pnpm dev:gateway` |
| answered, refused this origin | `Gateway refused this page` | `this page's origin is not allowed` |

One trap worth recording: the poll must use the **absolute** gateway base. A relative
`/v1/connections` reaches Vite, which answers `200` with the app's own HTML — so the badge
would have reported the gateway as up for exactly as long as it was down.

### `/health` is 24 seconds, and it was blocking the list

`GET /health` probes **every** provider, so it takes around 24 seconds. `ProvidersPage` awaited
it *before* setting the connections, so the provider list sat empty for 24 seconds on every
load — even though `/v1/connections` answers in five milliseconds and is what the page is
actually about. Connections are now set first and the health pass refines them when it lands.

This is a real cost that remains: the health pass itself is still a full probe of every
provider on every call. Caching it, or separating "is the process up" from "how is each
provider doing", is the honest fix and has not been done.

### Where a Connect click goes, and why it is not the API-key modal

`AddProviderModal` collects an **API key**, and `resolveProviderOption` falls through to
`providerCatalog` for any id it does not recognise. So a web-session provider — which is
signed into, and has no API key — resolved to a catalog entry and opened an API-key dialog
asking for a credential it does not use. The dialog that knows how to sign in
(`WebCookieConnectDialog`) only ever rendered on the provider's **detail** page; the list had
no idea it existed.

Two levels, because one is not enough:

- the list's Connect **navigates to the provider's page** for a web-session provider
- `openAdd` **refuses** one, so no future caller can repeat it by accident

`isWebSessionProvider` is exported from the modal so the check is available rather than
re-derived at each call site.

### The Console cannot supply the ChatGPT credential, at all

NextAuth sets `__Secure-next-auth.session-token` `HttpOnly`, and `document.cookie` cannot read an
HttpOnly cookie. A console one-liner is therefore not a slower route — **it is a route that does
not exist.** It was offered here as the *fastest* path, and it was the only path offered.

What made it worse than not working is the shape of the failure. The header it returns is a
plausible set of chatgpt cookies with no session token, which reads exactly like being signed
out — so it sent a **signed-in** user off to sign in again. `__Secure-next-auth.callback-url` is
not HttpOnly, so a signed-in browser still leaks part of the family, and that is the
discriminator:

| The pasted header contains | What happened | What to do |
| --- | --- | --- |
| any other `__Secure-next-auth.*` | signed in, copied from the Console | the cookie is HttpOnly — use the **Network** tab |
| no `__Secure-next-auth.*` at all | not signed in | sign in, then use the **Network** tab |

The sibling has to be detected from the **raw** cookie names: the allowlist drops `callback-url`
on the way in, so by the time the check runs there is no trace of it.

The two routes that do work are **Network → Headers → Request Headers → Cookie** (copy the whole
line) and **Application → Storage → Cookies**. The whole line matters: a token over the size
limit is split into numbered chunks, and a header copied without its siblings is a broken session
that fails later as an unexplained refusal.

### Qwen Web: refusals arrive in the body, on both origins

Qwen's shape is unusual enough to be worth stating plainly, because **every refusal is HTTP 200**:

```
GET  https://auth.qwen.ai/api/v2/auths/            → 200
     {"success":false,"data":{"code":"Unauthorized","details":"401 Unauthorized"}}

POST https://chat.qwen.ai/api/v2/chat/completions  → 200
     {"ret":["FAIL_SYS_USER_VALIDATE","RGV587_ERROR::SM::哎哟喂,被挤爆啦,请稍后重试"],
      "data":{"url":"…/_____tmd_____/punish?x5secdata=…"}}
```

A client that checks the status code sees a working provider on both. The first version of the
probe did exactly that and reported a guest cookie as `authenticated: true`; the live run is what
caught it. Refusals are read out of the body with `readRefusal`, and never inferred from a status.

Two origins, because **Qwen's auth is not on its chat host**. A guest holds no auth cookie on any
host, which is why there is nothing for an unauthenticated client to present.

**The challenge is not a clearance flow.** Requesting that `_____tmd_____/punish` URL returns 200,
renders "Please connect them in order", **sets no cookie**, and the retry is refused with a freshly
minted challenge. It is a human puzzle, so no client can satisfy it. `GET /api/v1/chat/completions`
is 404 — v2 is the only turn path. And asking the turn from inside the page **kills the renderer**,
because the failing body never ends; a probe has to run from Node with a byte cap, which is why
`readCapped` exists.

### The catalog is read, not remembered — and it moves

`GET /api/v2/models/` answers guests. Two overclaims had to be undone to get here.

**First:** ten plausible ids were written from memory — `qwen3.7-flash`, `qwen3.7-coder-plus`,
`qwen3.7-vl-plus` and so on — and the probe caught it. Guessing a catalog is the same fault as
guessing a capability: the card would have advertised models that do not exist and offered turns
guaranteed to fail, with nothing on the page to say why.

**Second:** replacing those with a flat *"it answers three"* was also wrong. Someone running the
probe minutes later saw **seven**:

```
qwen3.7-plus  qwen3.8-max  qwen3.8-omni-flash  qwen3.7-max
qwen3.6-plus  qwen3.5-plus  qwen3.5-omni-plus
```

while repeated requests from here returned the same **three** every time. Cookies were ruled out —
none, `cna`, `isg`, and a pasted `cna`+`isg` pair all agreed — and the gateway probe agreed with
the direct request. So the guest catalog **varies**, and a constant is wrong by construction: it
will disagree with the provider on some day, and a card listing models the endpoint no longer
serves is worse than one that admits the list moves.

Consequences, both deliberate:

- `QWEN_WEB_MODELS` is a **dated snapshot** for the card, with `QWEN_WEB_MODELS_OBSERVED_AT`.
- **The dialog is the authority** — it always shows the live list the probe read.

Qwen publishes no context length on that endpoint, so none is claimed.

### Qwen is `available`, not `planned`

`planned` meant "there is nothing behind this button", and the page disables it. That was right
while the only thing Qwen could be asked was a guess. There is a flow behind it now — a **probe**,
`POST /v1/web-cookie/qwen/check` — that asks three questions and reports the answers:

| Question | Route | Why it matters |
| --- | --- | --- |
| Does the credential mean anything? | `auth.qwen.ai/api/v2/auths/` | a guest is refused here first, so it separates "no credential" from "the gate is the problem" |
| What models are served? | `chat.qwen.ai/api/v2/models/` | readable by guests, so the catalog is real even when a turn is not |
| **Is a turn actually served?** | `chat.qwen.ai/api/v2/chat/completions` | the one question that decides whether this is a provider |

### The probe has a budget, and asks its three questions at once

The dialog did work, and read as broken — which is the same outcome as broken. The probe answers in
about a second; the problem was that "Ask Qwen" then said nothing at all, so a wait looked
identical to a dead button. Measured rather than assumed: the gateway answers in 0.7–1.8 s by
`curl` and the browser's own fetch took 1.2–1.5 s, so the network was never the bottleneck.

Three changes, none of which depend on the diagnosis being right:

- **A 20-second budget.** A stall becomes an answer instead of an indefinite spinner, and the
  answers gathered so far are *returned rather than discarded* — a slow auth origin with a fast
  refusal on the turn is still a useful answer, and throwing it away would be its own dishonesty.
- **The three questions go out together.** They were sequential: three round trips to a host on
  another continent for no reason. The auth origin and the model catalog are independent, and only
  the turn waits — it names a model id from the catalog, so a hard-coded id would go stale the day
  Qwen renames one and the request would fail for a reason unrelated to the credential.
- **The waiting state says what is being asked and how long it may take**, which is what turns a
  spinner into progress.

A disabled primary button is named too — *"Paste the credential above first."* — because a silently
greyed button reads as a broken feature, and the thing it wants is one field described two steps
above it.

**Nothing is saved.** There is no connect route for Qwen, and the dialog hides Connect because
there is nothing to save — a connection is only worth having once a turn is really served.

**What remains unknown, and cannot be resolved without a signed-in account: does the TMD gate
apply to an authenticated request?** That is exactly the one DeepSeek's `userToken` unblocked, and
it is why this is a probe rather than a verdict. If the answer is no, this becomes a working
provider; if yes, it stays a catalog entry. Either way nobody takes a guess on trust.

### What was found on the way

The catalog is open and the turn is not:

```
GET  chat.qwen.ai/api/v2/models/      200, three models, 1,000,000 ctx each
POST chat.qwen.ai/api/v2/chat/completions   -> 200, with this body:

{"ret":["FAIL_SYS_USER_VALIDATE","RGV587_ERROR::SM::哎哟喂,被挤爆啦,请稍后重试"],
 "data":{"url":".../_____tmd_____/punish?...&action=captchaconnect",
         "dialogSize":{"width":"375px","height":"665px"}}}
```

That is Alibaba's TMD anti-bot, and it returns a captcha that has to be **rendered in a
browser**. A guest session has no XSRF cookie at all, so the `X-XSRF-TOKEN` header the bundle
sends is not even obtainable without an account. The models endpoint is free and easy; the turn
needs a solved captcha per challenge — a harder version of the problem ChatGPT Web already
turned out to be, with no reference implementation anywhere to lean on. So there is a catalog
and no card, and the honest state is "known, not built".

Two findings kept from that probe: the endpoint is a plain `POST /api/v2/chat/completions` with
`X-XSRF-TOKEN` / `X-Request-Id` / `x-request-origin` and no obfuscation, and calling it from
inside the page kills the renderer — which is what buffering an endless SSE stream with
`response.text()` does. Both are why a Qwen driver must read its body incrementally with a cap.

### One dialog, driven by a descriptor

The connect dialog is not a ChatGPT dialog with the names swapped. Each provider supplies its
own credential name, extraction steps, sign-in note, routes and paste placeholder, in
`src/lib/webSessionProviders.ts`.

That is not tidiness for its own sake. The ChatGPT guide once told people to paste a Cookie
header the parser refused, because the instruction and the parser were written in different
places. And the generalised dialog still shipped a hardcoded ChatGPT sentence that told
DeepSeek users a chatgpt.com window was about to open — caught by looking at the rendered
dialog rather than the code. Anything provider-specific belongs to the provider.

### Signing in, which is how you get the session

```
POST /v1/oauth/chatgpt/start                    ->  { sessionId, headed }
GET  /v1/oauth/chatgpt/status?sessionId=&freeOnly=
     -> { status: "pending" }
     -> { status: "denied",  error }
     -> { status: "connected", connection, plan }
```

A window opens on **the machine running the gateway** — not inside the dashboard, because a
dashboard on a different machine cannot put a browser on your desktop. `headed` comes back
with the id so the dialog can say so: with no display there is nowhere to type a password, and
the flow points at the paste path rather than waiting for a sign-in nobody can perform.

The session is read out of the browser that created it, so the Cloudflare clearance the edge
set is the one that gets kept — a copied cookie tends to lose it. The paste path stays as the
fallback, and is unchanged.

**The profile is the fast path; the vault is the fallback.** Signing in writes the session into
the persistent profile, so a turn afterwards finds the browser already signed in and injects
nothing. Injecting anyway would overwrite a *fresher* session with a stored one — the
clearance rotates — and replacing a working session with a stale copy is how a working
provider starts failing for no visible reason. So the stored cookies are set only when the
profile turns out not to be signed in, which is also the state the paste flow always lands in.

**A poll is claimed before the page is read.** Two polls arriving together must not both see a
signed-in page and save two connections from one sign-in. `pending` releases the claim so the
next poll can look again; `connected` and `denied` discard the session and close the window.

**Sessions are swept.** A leaked window is a signed-in session left open on someone's desktop,
so one nobody came back for is closed when the next one starts and again at the TTL.

**The terms position is unchanged.** Signing in as yourself does not make automating
chatgpt.com any more permitted than pasting its cookie was. The warning stands.

### Getting the session in, and checking it

The dialog's guide names the cookie, gives both extraction routes, and says to check before
saving:

```
POST /v1/web-cookie/chatgpt/check     { storageState }   ->  { planType, isFreePlan, verified, models }
POST /v1/web-cookie/chatgpt/connect   { storageState, freeOnly }  ->  201 { connection }
```

**The parser accepts the Cookie header**, because the guide tells you to paste one. It did not
before: the error message said "paste the cookie header instead" and then refused one, so the
instruction and the parser disagreed and the only way to find out which was wrong was to paste
a real session and be turned away. A header is split on `;`, allowlisted to ChatGPT's own
cookies (`cf_clearance`, `__cf_bm` and `_cfuvid` included — the edge sets those, and a session
sent without them can be challenged even when the token is valid), and the session token is
**reassembled from its numbered chunks**, which is how a browser splits a long one.

A **cut-short chunk set is refused**, and the check says so. A partial token is not a shorter
session, it is a broken one, and sending it reads as an opaque 401. A lone `.0` is the harder
case: it looks complete on its own, but a browser only splits a token over its size limit, so
one chunk means the header was truncated.

**The check opens the page.** Expiry, cookie presence and browser availability are all local
checks, and none of them can tell a working session from one revoked from another device — so
a check that only parsed would be a button labelled "Check cookie" that accepts a dead
session. It costs one page load, which the connect immediately does again.

Measured against a real session and a deliberately invalid one, **every DOM marker is
identical** — both render two textareas, no profile button, no sign-in link, the same form, the
same URL. A selector picked from either page passes the other. The one difference is the page
text, which carries the plan on a signed-in account and not on a signed-out one, so that is
what is read, polled for 15s because the badge arrives with the account data rather than in
the first paint. A page without it is reported as unconfirmed, not guessed at.

**Every driver failure carries a cause.** A challenge is `PROVIDER_UNAVAILABLE` and a sign-in
wall is `AUTHENTICATION_FAILED`, because the fixes differ — one is the network, one is the
credential. Thrown as bare `Error`s they both arrived as `INTERNAL_ERROR` and "The gateway
encountered an unexpected error", which hides the one thing the user needs to know.

**`freeOnly` is recorded on the connection, and carried through discovery.** A toggle that
lives only in the dialog is a switch that does nothing for anyone connecting over the API.
Gating the refresh on `policy === 'all'` was worse than useless: it made a free-only connection
*unrefreshable*, so the toggle could create a connection that broke the next time anybody asked
the provider what it serves.

### Verified end to end

```
POST /v1/chat/completions  x-omnihilbras-provider: chatgpt-web
  {"model":"gpt-5.6-luna-free","messages":[{"role":"user","content":"Reply with the single word: working"}]}

-> 200  provider: chatgpt-web  model: gpt-5.6-luna-free  finish_reason: stop
   content: "working"          20s, 24s, 37s across three consecutive runs
-> 200  content: "4"           for "What is 2+2? Answer with the number only."
```

**It is not perfectly reliable.** A fetch that ChatGPT's own code makes — its Sentinel or
Turnstile solve — can fail on the network, arriving as `Failed to fetch`, which is
indistinguishable to the caller from a real refusal and is not one. That gets exactly one
retry; anything else is raised as a real failure, so a broken session is never retried into
looking intermittent. Two navigation retries for the same reason.

Attachments are **not** implemented. A text-only turn is the whole of what this does, and
saying so beats a partial upload path.

### Catalog cards added for OpenAI-compatible gateways

A new provider is a catalog card plus, separately, an entry in the add-provider dropdown.
Those are two lists and the duplication is structural; the resolver added in v0.9.6 makes
the *card* authoritative, so a card added on its own still resolves to itself. The dropdown
still reads its own list, so a provider meant to be addable from the providers page needs
an entry in both.

The endpoint is checked before the card is written, not after:

| Card | Base | Probe | Answer |
| --- | --- | --- | --- |
| NaraRouter | `https://router.bynara.id/v1` | `GET /v1/models` | `401 A valid API key is required.` |
| TokenHarbor | `https://tokenharbor.ai/v1` | `GET /v1/models` | `401 Invalid or revoked API key. Rotate your key at …` |
| TokenRouter | `https://api.tokenrouter.com/v1` | `GET /v1/models` | `401 {"error":{"message":"Unauthorized. (request id: …)","type":"api_error"}}` |
| AgentRouter | `https://agentrouter.org/v1` | `GET /v1/models` | `401 unauthorized client detected, contact support for assistance` — a **client-identity gate, checked before the key**; see below |
| Aion Labs | `https://api.aionlabs.ai/v1` | `GET /v1/models` | `200` with a public model list; chat still requires a bearer key |
| 100milionseek | `https://100milionseek.top/v1` | `GET /v1/models` | `401` without a key; with a key, the one `deepseek-v4.1-flash-free` model |

**Together AI and Fireworks AI** are keyed routers with no dedicated SDK package. Their cards in `src/data/providers.ts` carry catalog placeholders only — no model count, latency, request total, last-used time or model list — and their adapters are built by the shared OpenAI-compatible factory in `OWN_PROVIDER_ADAPTERS` (`https://api.together.xyz/v1` and `https://api.fireworks.ai/inference/v1`). Each factory entry declares `validation: 'none'` beside it: a public catalog cannot prove a key, so Check must not report green for any pasted string. Both have a row in `Kernel/Tools/src/caps.ts` with forced tool calls allowed, and a scripted transport test drives a real chat turn through each id without a live key or a bill.

**Cycle 4 adds five more plain keyed routers** — `sambanova` (`https://api.sambanova.ai/v1`), `cerebras` (`https://api.cerebras.ai/v1`), `siliconflow` (`https://api.siliconflow.com/v1`), `nebius` (`https://api.studio.nebius.ai/v1`) and `perplexity` (`https://api.perplexity.ai`, a root path with no `/v1`) — chosen from the 9router backlog because each is an API-key OpenAI-compatible registry entry needing no browser impersonation, client-identity header or OAuth device flow. Each has a placeholder-only catalog card, a literal `resolver.onDemand` registration in `Kernel/API/src/core/service.ts`, an `openAiRouter` factory with `validation: 'none'` beside it, a forced-tools-allowed row in `Kernel/Tools/src/caps.ts`, and a scripted transport test that sends a real chat turn to the named host with no live key and nothing billed. `perplexity` is a separate product from the `perplexity-web` cookie session: different credential, different endpoint, different id. No card claims a model count, latency, request total, last-used time or model list, and Check refuses to prove a key from a public catalog.

**Cycle 5 adds `glm`**, a paid Z.ai coding-plan API key on the plain OpenAI chat path. Its base URL is `https://api.z.ai/api/coding/paas/v4` and the shared adapter appends `/chat/completions`, so the key reaches `https://api.z.ai/api/coding/paas/v4/chat/completions` with a bearer header and no client identity. It has a placeholder-only card in `src/data/providers.ts`, a literal `resolver.onDemand` registration in `Kernel/API/src/core/service.ts`, an `openAiRouter` factory in `OWN_PROVIDER_ADAPTERS` with `validation: 'none'`, a forced-tools-allowed row in `Kernel/Tools/src/caps.ts`, a defect-register row, and a scripted transport test in `Kernel/SDK/tests/glm.test.js` that asserts the exact path and refuses a public-catalog key check. The card says the key is billed by Z.ai and is **not** the ZCode Start Plan subscription on the `zcode` card or a ZCode CLI OAuth grant. The reference registry's Claude-header transport, forged client identity and CLI sign-in are deliberately not ported, as are `cursor`, `gemini-cli`, `zed` and `commandcode`: they impersonate a client or are unverifiable here. (`mimo-free` was listed here in cycle 5 and is now served as the plain keyed router described below.) No model count, latency, request total, last-used time or model list is claimed, and no live request was made.

**Cycle 6 adds `glm-cn`**, the mainland BigModel coding-plan key. Its reference registry entry is a plain `apikey` router on `https://open.bigmodel.cn/api/coding/paas/v4/chat/completions`; the gateway stores the base without `/chat/completions` because the shared adapter appends it. It has a placeholder-only card (`src/data/providers.ts`) whose text names both the Z.ai key (`glm`) and the ZCode Start Plan subscription (`zcode`) as different products, a literal `resolver.onDemand` registration in `Kernel/API/src/core/service.ts`, its own row in `Kernel/Tools/src/providerRegistry.ts`, an `openAiRouter` factory in `OWN_PROVIDER_ADAPTERS` with `validation: 'none'`, a forced-tools-allowed row in `Kernel/Tools/src/caps.ts`, a defect-register row, and a scripted transport test in `tests/provider-validation.test.js` that asserts the host, the exact `/api/coding/paas/v4/chat/completions` path, the forwarded model, the bearer header and the absence of Claude/CLI identity headers. The reference's usage-quota endpoint and model list are not copied: nothing here measures either, and the card claims no model count, latency, request total, last-used time or model list. `glm-cn` keeps its own vault entry — it is not an alias of `glm`'s Z.ai key — and no live request was made.

**Cycle 8 adds `tokenrouter`**, a keyed OpenAI-compatible gateway with vendor-namespaced model ids
(`anthropic/claude-sonnet-4.6`, `openai/gpt-5.4`, `google/gemini-3.6-flash`, …). Its base is
`https://api.tokenrouter.com/v1`, the shared adapter appends `/chat/completions`, and the model prefix is
`tkr/` because `tokenrouter/...` keeps the vendor namespace intact while `anthropic/...` alone would route
to the Anthropic card. It has its own SDK package (`Kernel/SDK/tokenrouter`), a placeholder-only card with
the committed mark, a literal `resolver.onDemand` registration, a forced-tools-allowed row, and a scripted
transport test (`Kernel/SDK/tests/tokenrouter.test.js`) that asserts the host, the exact `/v1/chat/completions`
path, the preserved namespaced model id, the bearer header and the forced tool choice. **`GET /v1/models`
was measured unauthenticated and answered 401**, so `validation: 'models'` is an evidence-backed key check,
not an assumption. Embeddings and image generation are enabled because the reference registry lists both
service kinds; no model count, latency, request total, last-used time or model list is claimed.

**Cycle 7 adds `mimo-free`**, Xiaomi MiMo Code Free, as a plain API-key OpenAI-compatible router. Its published endpoint is the chat path itself, `https://api.xiaomimimo.com/api/free-ai/openai/chat`, so the shared adapter is given that exact `chatPath` instead of appending `/chat/completions` to it; no model path was measured, so none is set and the card claims no model list. It has a placeholder-only card in `src/data/providers.ts` with no bundled mark (the `M` initial is the fallback), a literal `resolver.onDemand` registration in `Kernel/API/src/core/service.ts`, its own row in `Kernel/Tools/src/providerRegistry.ts`, an `openAiRouter` factory in `OWN_PROVIDER_ADAPTERS` with `validation: 'none'` declared beside it, a forced-tools-allowed row in `Kernel/Tools/src/caps.ts`, a defect-register row, and a scripted transport test in `Kernel/SDK/tests/mimo-free.test.js` that asserts the host, the exact chat path, the forwarded model and the bearer header. No browser impersonation, client-identity header, OAuth grant or fabricated key check is ported, and no live request was made.

A `401` with a JSON error body is the useful result: it shows the route exists, the service
is live, and it wants a bearer key, which is what the generic on-demand adapter sends. A
`404` or an HTML page means the guessed path is wrong and the base URL needs finding first.
NaraRouter's site root returns HTML and `/api/v1` 404s, so only `/v1` is the API.

Aion Labs is the exception to that reading: its `200` proves the host and path, not the key,
because the catalog is public. Its adapter therefore has a real `validateCredential` — one
one-token completion after the catalog read — and the card does not treat a public listing as
evidence about the key. The probe costs a request, which is why it is a save/check action rather
than the minute-by-minute health sweep.

**AgentRouter's `401` is the exception in the other direction — it is not about the key at
all.** It is a client-identity gate the relay applies *before* it reads the bearer token: a
valid key, a deliberately bogus one and no key at all produce the byte-identical
`unauthorized client detected` body, which is why the Add-connection flow reported "Provider
authentication failed. UNAUTHENTICATED" and never saved, whatever was pasted in. Measured
against `GET https://agentrouter.org/v1/models` on 2026-11-16, one deliberately-bogus key
throughout, changing only `User-Agent`: `claude-cli/2.1.296 (external, cli)`,
`codex_cli_rs/0.159.2 (...)`, `Cline/3.5.54` and `opencode/1.18.34` all get the gate past
(`401 无效的令牌`, an ordinary token error), while `curl/8.5.0`, `node` and an
`OmniHilbras/1.0` `User-Agent` all get `unauthorized client detected`. Their relay accepts a
short allowlist of coding-CLI fingerprints, their own documentation does not say so, and the
Discord invite in the refusal is their blocked-client support channel.

So the gateway sends `User-Agent: claude-cli/2.1.296 (external, cli)` and `x-app: cli` for
**this provider and no other** — the table is `Kernel/API/src/core/provider-client-identity.ts`,
and the adapter config `ProviderResolver` builds for a generic endpoint carries it. `x-app: cli`
is not what opens the gate: with a stock `curl` `User-Agent` it was refused exactly as `curl`
alone was. Sending another vendor's client identity is impersonation of that client, it may
stop working the moment the allowlist moves, and it is deliberately scoped to this one provider
rather than applied globally, because a global rewrite would misattribute this gateway's
traffic everywhere else. `OMNIHILBRAS_AGENTROUTER_USER_AGENT` replaces the `User-Agent` value
for this provider when the relay's list changes.

**Some of AgentRouter's models are served from the OpenAI Responses API and nowhere else.** A
turn on 2026-11-16 was refused with the relay's own sentence, on a connection whose credential had
already been accepted (the `HTTP 502` is this gateway's status for a provider failure; the relay's
own status is not in the transcript, and a bogus key cannot recover it because the relay judges the
token before any model routing):

```
HTTP 502 provider=agentrouter
{"error":{"message":"模型 gpt-6-astra 不支持 /v1/chat/completions 接口,请改用 /v1/responses(OpenAI
 Responses API). Model gpt-6-astra does not support /v1/chat/completions, please use /v1/responses
 instead. (request id: ...)"}}
```

Other models on the same connection (`glm`, `deepseek` families) answer `/v1/chat/completions`, so
the lane is a property of the **model** and not of the connection or the credential. The relay
publishes no table of which model is on which lane, so the gateway learns it from the refusal
instead of guessing from the name: a body naming both `/v1/chat/completions` and `/v1/responses`
sends that one request to `/v1/responses` and records the model as being on the lane for the life
of the process — one extra round trip per model per process, and no list to keep in step with them.
The **message is the discriminator and the status is an exclusion list**: only 401, 403, 408 and 429
disqualify a refusal whatever it says, because those are the cases where a second request is wrong on
its own terms — a rejected credential, a refusal not meant to be worked around, an aborted request, a
rate limit. Any other 4xx and any 5xx is retried, so an envelope nobody has seen yet does not make
the lane silently stop working; a body that names only one of the two endpoints is still refused as
before, at every status. If the Responses attempt also fails, that failure is the one reported, with
the original refusal attached as its cause.

The translation is `Kernel/SDK/openai/lib/responses-lane.ts`, carried from Zen's Responses lane
(which selects by a published per-family table rather than by refusal), and the table of providers
that have a second lane is `Kernel/API/src/core/provider-responses-lane.ts`, whose only entry is
AgentRouter. A provider absent from it carries no `responsesPath` and therefore no second lane at
all. The Responses wire shapes are OpenAI's documented ones; this machine has no working
AgentRouter key, so **the refusal is measured and the wire shapes are not**.

A card never borrows another provider's logo. There is a `tokenrouter` asset in
`public/providers` belonging to a different, unrelated service, and `tokenharbor` uses the
letter mark rather than it.

### A provider id must never resolve to a different vendor

The add-connection dialog keeps its own list of providers, and it used to resolve an
unknown id to the *first* entry, which is OpenAI. So a card the dialog did not know about
became OpenAI, with OpenAI's endpoint — and the key typed for one provider was validated
against, and transmitted to, a different company. The failure looks like a wrong key,
because the error comes back from the wrong vendor in exactly that shape:

```
Provider authentication failed. Incorrect API key provided: sk-nry-…
You can find your API key at https://platform.openai.com/account/api-keys.
```

Two rules now hold, and the second is the one that matters:

1. A card in `providerCatalog` resolves to its own option, endpoint and all, whether or
   not the dialog's list has been updated. The list is no longer a second source of truth
   that can fall behind the catalog.
2. **An id that resolves to nothing resolves to the neutral custom option, never to a
   named vendor.** A key must not be able to reach a company the operator did not name,
   and "I have never heard of this provider" is not a reason to pick one.

A catalog card and the dialog's option list are the same data in two places, and that is
the structural cause. The resolver reads the catalog as the authority and the list as an
override, so a card can be added in one place and still resolve correctly.

### How a refusal is reported

Two rules, and getting either wrong costs an operator an afternoon.

**A 403 is a refusal, not an authentication failure.** Only a 401 is a credential failure
on status alone. `AUTHENTICATION_FAILED` is a *terminal route code*, so treating every 403
as one meant a single refused request ejected the whole connection and took every working
model with it — a refused free model could take down a connection serving seventy others. A
provider that knows a particular 403 *is* an auth failure says so itself: Cline and
OpenRouter both raise `AUTHENTICATION_FAILED` deliberately rather than relying on status.

| Status | Code | Message |
| --- | --- | --- |
| 401 | `AUTHENTICATION_FAILED` | Provider authentication failed. |
| 403 | `PROVIDER_REQUEST_FAILED` | The provider refused the request. |
| 429 | `RATE_LIMITED` | The provider rate limit was reached. |
| 408, 504 | `PROVIDER_TIMEOUT` | The provider request timed out. |
| ≥500 | `PROVIDER_UNAVAILABLE` | The provider is temporarily unavailable. |
| other 4xx | `PROVIDER_REQUEST_FAILED` | The provider rejected the request. |

**The error body must be read.** The transport used to cancel it unread and hand the
classifier `undefined`, so `providerErrorDetail` was never given anything to work with and
*every* refusal on *every* provider arrived with no reason attached. It is now read on both
the request and stream paths, bounded to 64 KB, and parsed as JSON when it is JSON.

This is what finally explained the Console refusals. On `/zen/v1` Zen withholds the body
from a caller holding a key, so a bare status is all there is — but on `/inference/*` with
a Console session the body is present, and the reason is the provider's own:

```
The provider request failed. OpenCode's free tier can only be used from within OpenCode
```

The dashboard reads `providerMessage` in preference to the neutral `message`. That field is
only sent to a trusted local dashboard origin, which is the operator who needs it; API
clients still receive a provider-neutral message.

**A device code is single-use, so the exchange is claimed before the Console is called.**
The poll that receives the token kills the grant. The dashboard polls every second and
saving a connection is slower than that, so two polls overlap; without a claim the losing
poll spends the dead code, is told `The device code is invalid`, and overwrites a success
that had already happened. The symptom is unmistakable once seen: the Console says
*Device authorized* and the dashboard immediately says *the device code is invalid*. A
pending claim is released so the next poll may try again; a completed one is not.

**The dialog starts one sign-in, not one per render.** `onConnected` and `onClose` arrive
as inline arrows, so their identity changes on every render, which rebuilds the callback
that starts the flow. A plain `useEffect(begin, [begin])` therefore requests a fresh
device code on every render and sends the browser to whichever was minted last while the
poll watches another. A ref guard makes the start happen exactly once. For a redirect flow
the same mistake is merely wasteful; for a device flow it is fatal.

**A catalog that will not read must not discard a session the user just approved.** A
device-flow sign-in has already proven the credential, so model discovery is allowed to
fail there: the connection is saved with no models and the reason is carried on the
sign-in status, rather than the whole sign-in failing on a catalog read. Discovery
failures anywhere else still throw.

### The one variable left is the egress IP

No request shape works around it — and that is now tested against 9router's own
request rather than a hand-written one. 9router keeps a dedicated keyless executor at
`open-sse/executors/opencode.js` whose `buildHeaders` hardcodes the sentinel
`Authorization: Bearer public` and requires both ids to match OpenCode's canonical
format (`OPENCODE_SESSION_RE`, 30 characters, `ses_` + 12 hex + 14 base62, and the
`msg_` equivalent for the request id), alongside `x-opencode-client: desktop` and
`x-opencode-project: global`. Reproducing that exactly — canonical ids, the sentinel
key, the OpenCode user agent — still returns `403` on every restricted model from an
ordinary egress address. The request shape is therefore not the differentiator.

What remains is the address the request leaves from, and both projects say so
in their own UI. 9router's OpenCode Free page offers a **Proxy Pool** and describes it
as a way to "bypass IP-based limits", defaulting to `None (direct)`. Zen's handler is
consistent with that reading: the free tier is keyed on the client address, read from
the `x-real-ip` request header and enforced with `createIpRateLimiter` (`:104-127`).

**This section is superseded.** Reading further showed the gate is the credential, not
the address, and a Console OAuth session reaches these models from an ordinary
connection with no proxy at all. The proxy-pool behaviour in 9router's UI remains
unexplained, but it is not the mechanism: the same request that a proxy cannot fix is
fixed by signing in. Kept for the record because the reasoning was sound and the
conclusion was not.

Treat the restricted models as unavailable to an API key, and reachable only through a
Console sign-in.

A side observation from reading that handler, worth reporting to OpenCode rather than
exploiting: the rate-limiting address is taken from a request header, `x-real-ip`
(`:104-105`). If the edge does not overwrite it, a caller can choose its own rate-limit
bucket. It is a weakness in their deployment, not a route to these models.

### The other two projects do not reach these models either

Both advertise a keyless OpenCode free lane, and both would hit the refusal above.

**OmniRoute never calls Zen for this.** Its `open-code` MITM target installs a root
certificate and routes `opencode.ai` DNS into itself so the real OpenCode CLI connects
to OmniRoute instead. The handler then rewrites the model and forwards to OmniRoute's
own router — `payload.model = mappedModel` then `this.fetchRouter(payload, …)` in
`src/mitm/handlers/openCode.ts`. It is a model-swap shim, not a path to Zen's free
tier. Its provider blurb nonetheless reads "public OpenCode endpoint with Kimi, GLM,
Qwen, MiMo, MiniMax models … No signup or API key needed" in
`src/shared/constants/providers/noauth.ts`, which is catalog copy describing the one
request shape that receives a 403.

**9router's free lane is aspirational and stale.** `registry/opencode.js` sets
`noAuth: true`, `forceStream: true` and `baseUrl: "https://opencode.ai"` as a
placeholder, then hardcodes four models — one of which, `union-alpha`, is absent from
the catalog and refused by every lane. Its own connection test already knows the lane
can be down: it probes `https://opencode.ai/zen/v1/models` with `Authorization: Bearer
public` and reports `OpenCode free tier unavailable` when that fails.

**The free-tier gate is self-correcting, not predictive.** Which models need the contract is decided
from a `-free` name suffix, because the upstream rotates its free lineup and a list would be stale
the day after it was written. A suffix is a guess, and a guess is wrong in both directions: a free
model the suffix missed fails outright, and a paid model named `*-free` pays for a contract it never
needed. So when the provider answers a request we did **not** gate with its own `FreeTierError`, the
contract is applied and the request is retried **once**. The provider's refusal is an answer where the
suffix was a guess. The cost is one failed round trip in exactly the case that would otherwise have
failed; a refusal that is not a free-tier refusal is rethrown untouched, because a retry there spends
a second request to learn what the first already said.

Related, and the reason the gate above is checked narrowly: `satisfiesZenUserAgentContract` matches
only the form the upstream itself recognises (`opencode/<major>.<minor>[.<patch>]`). It previously
also accepted forms such as `opencode/cli/v1.20.0`, which the upstream does not match — so a header
the provider would reject was reported here as *satisfied* and left in place instead of being replaced
with one known to work. Failing to recognise a UA is harmless, because a known-good one is
synthesised; recognising a bad one suppresses the fix.

A "works in 9router" or "works in OmniRoute" report about these models should be read
as *"that project advertises them"*, not *"that project served them"*. The
`mimo` name collision described above is a third possibility and the cheapest to
check.

### A model name that looks the same and is not

`mimo-v2.6-flash-free` on Zen and `xiaomi/mimo-v2.6-flash` on OpenRouter are
different models from different vendors, and the ids are close enough to be mistaken
for one another. The same holds for `mimo-v2.5-free` against `xiaomi/mimo-v2.5`.
Measured on both: the OpenRouter pair answers with the paid Xiaomi route, while the Zen
free pair refuses with `403`. A report that "Mimo works in my other gateway" is
consistent with having been served `xiaomi/mimo-v2.6-flash` there, so the model id and
the provider both need checking before concluding a route is broken.

A refusal that looks like a routing failure is worth re-testing under the other
provider's id before it is treated as one.

**Every free model is on the path this gateway already speaks.** Measured on the
free tier: `space-bunny-free` answers normally, while `nemotron-3-ultra-free`,
`mimo-v2.6-flash-free` and `ling-3.0-flash-fin-free` are refused with a bare `403`
and an empty body — from the same key, on the same endpoint, all listed as free.
That is a refusal at the provider, not a routing fault here. Zen documents that
admins can disable individual models for a workspace, and the Nemotron free models
are NVIDIA trial endpoints. Nothing in this gateway can change the answer.

A refusal that arrives with no body is reported as one, rather than as silence:
`HTTP 403 with an empty response body`. Silence reads as a gateway problem, and a
stated refusal does not.

A connection is not limited to the built-in adapters. `PUT
/v1/connections/:id` accepts any provider ID with a caller-supplied `endpoint`,
and the gateway builds an `OpenAICompatibleAdapter` for it on demand, cached by
endpoint. That covers Ollama, vLLM, LM Studio, Together, Groq, and any other
OpenAI-compatible server without a code change, and the request still uses the
shared transport and the encrypted credential vault. `POST
/v1/connections/:id/check` validates a candidate key against a registered
provider before saving.

The dashboard reaches that route through `putGatewayConnection`. Adding a
provider other than OpenRouter used to report success without writing anything:
the modal handed the API key over for OpenRouter alone, so every other provider
reached the page with no key, and the page only implemented the OpenRouter save.
A card could therefore look connected with no credential behind it. The key is now
passed for any provider that asks for one, and every other provider is saved
through the generic route.

### Several connections per provider

Credentials are addressed by **connection id**, not by provider id, so one provider
can hold several connections — two Cline accounts, a spare OpenRouter key. The
connection id comes from the request when given, and otherwise reuses the
provider's existing connection, so a plain save still updates in place.

Three things follow, and each is a trap worth naming:

- **The stored credential map is never read by provider id.** Falling back to a
  provider-keyed entry would hand one connection's secret to every other
  connection of the same provider. The only provider-keyed lookup left is the
  environment credential store, which is where `PROVIDER_API_KEY` lives.
- **The orphan sweep compares connection ids.** A stored key matching no
  credential-bearing connection is discarded. For a single-connection provider the
  two are the same string, which is why an existing vault still resolves after
  the change with no migration.
- **Health is a provider-level signal** and is checked with that provider's first
  credentialed connection. Per-connection health is not reported.

Requests resolve the credential through the connection that serves them: routing
already produced a `connectionId` per candidate, and a direct provider call
resolves the owning connection. Reading by adapter id would have used whichever
credential happened to be written last.

Endpoints go through `assertSafeProviderRequestUrl`, so a caller cannot point a
connection at a credential-bearing URL. A provider without a `validateCredential`
capability is saved without a pre-flight check and validated on first use, since
probing every provider costs a real request.

## OAuth Connections

Cline is reached through an OAuth authorization-code flow rather than a pasted
API key, and it is the only provider whose wire format is not plain
OpenAI-compatible.

**The credential.** `ProviderCredential` gains an `oauth` variant:
`{ type: 'oauth', value, refreshToken?, expiresAt?, email? }`. It is stored and
encrypted exactly like an API key. `value` is the access token as issued; the
`workos:` prefix Cline requires is a wire detail the adapter adds per request and
never persists.

**The flow.** Cline redirects the browser to a loopback address the gateway
owns, so the sign-in completes on its own and there is normally nothing to paste:

1. `POST /v1/oauth/cline/start` records a session, mints a 256-bit `state`, and
   returns a sign-in URL. A non-loopback redirect is refused, so a callback can
   never be pointed somewhere else.
2. The dashboard opens that URL in a tab. The tab is opened blank inside the
   click that started the flow, because a browser only allows `window.open`
   during a user gesture, and the dialog navigates it once the URL exists.
3. The user approves in the browser, and Cline redirects to
   `GET /v1/oauth/cline/callback/:sessionId`, which is exempt from both the
   cross-site guard and the API-key gate: a top-level navigation from the
   provider sends `sec-fetch-site: cross-site` and no `Origin`, and it has no way
   to carry an `Authorization` header at all.
4. The exchange proves the token with a real `GET /v1/users/me` before anything
   is written, then discovers the model catalog and saves the connection. A
   rejected code is reported as an authentication failure; an unreachable token
   endpoint stays an upstream failure, so an outage is never misreported as a
   bad sign-in.
5. The outcome is recorded on the session, and the dashboard learns it by
   polling `GET /v1/oauth/cline/session/:id`. A session lives five minutes, so a
   sign-in cannot be resumed after the user has walked away, and a finished
   session is dropped a minute later. The status carries an error message or the
   whole connection record — never a credential.

A connected status carries the **complete** record, the same metadata the
connections route returns. A trimmed subset looks sufficient and is not: the
provider page reads `resilience` and `modelPolicy` off it, and a missing
`resilience` throws on the first access and blanks the page.

Two rules follow, because that page renders the resilience panel as soon as any
connection is set — there is no intermediate state where a partial record is
safe:

- **The gateway is the source of truth.** After a sign-in the page re-reads the
  record from the connections route rather than adopting whatever shape the
  sign-in handed over, so a payload change cannot reach the UI.
- **A required field is never read unguarded.** The resilience panel falls back
  to the documented defaults when a record arrives without a resilience block,
  so an incomplete record degrades to "no tuning" instead of throwing during
  render. A render-time throw here takes down the whole page, not one panel.

**The session id travels in the redirect path, not in `state`.** Cline hands the
sign-in to WorkOS AuthKit, which starts a session of its own and never echoes a
caller-supplied `state` back, so a flow correlated by `state` alone can never
match. The session id therefore goes in the path of `redirect_uri`, which the
provider must honour verbatim in order to redirect at all. A `state` is still
minted and sent, and is still checked whenever it does come back, so a provider
that echoes it gets the stronger guarantee for free.

Two invariants follow, and both are pinned by tests:

- **The same redirect is used twice.** The `redirect_uri` sent to the token
  endpoint must equal the one the authorize request carried, so the session is
  created with its final redirect rather than patched afterwards. Getting this
  wrong makes the provider reject an otherwise valid code.
- **A session is claimed once.** Claiming is tracked by an explicit flag, not by
  the absence of a `state`, because `state` is optional. A replayed or forged
  callback is refused rather than exchanging an attacker's code into the user's
  vault. A callback that carries a *wrong* `state` spends nothing, so a user
  whose provider crossed the value can retry.

A callback that identifies no session is not exchanged, and its message points
at the paste box rather than only telling the user to start over.

The callback page reports the outcome and shows no code, because by the time it
renders the exchange has already happened. It lives on the origin that also holds
the local API keys, so it carries `no-store`, `Referrer-Policy: no-referrer`, a
`default-src 'none'` policy with no script, and a message that is both
HTML-escaped and restricted to a plain-text charset.

`POST /v1/oauth/cline/exchange` remains as the fallback for a provider that does
not hand the code to a browser redirect. It accepts a callback URL, a
`code#state` pair, or a bare code, and Cline sometimes encodes the tokens inside
the code as base64 JSON, which is read directly instead of exchanged.

**Refresh.** The adapter renews an expired access token before use, within a
60-second skew, one refresh at a time so concurrent requests share it. The
renewed token is handed back through `onTokensRefreshed`, which the gateway wires
to the vault, so a refresh is persisted instead of repeated per request.

The refresh request is **camelCase** — `{ refreshToken, grantType: "refresh_token" }`,
the shape Cline's own client sends. Snake_case is refused with `400 Validation failed`
naming `refreshtoken` and `granttype` as missing. The renewed tokens come back inside a
`data` envelope beside `success`, so they are read from `data`. Earlier releases sent
snake_case and read the top level, so every renewal failed and a Cline connection went
stale after its hour; 1.77.2 fixes both.

**A failed renewal is a sign-in problem, whatever shape the refusal takes.** The
refresh endpoint refuses with a plain 4xx, which surfaced as
`PROVIDER_REQUEST_FAILED` for what is really an expired session. It is now reported
as an authentication failure reading "the Cline session expired and could not be
renewed, sign in again", keeping Cline's own wording when there is any.

**A health check carries a reason.** `healthCheck` returns a message rather than a
bare `unavailable`, because the symptom alone is unactionable: an expired token, a
revoked token, an unreachable endpoint, and a cancelled probe all look identical
otherwise. `clineFailureReason` maps the error to a short, safe explanation.

**Token prefixing.** Cline accepts WorkOS JWTs only with an explicit `workos:`
prefix. The adapter applies the prefix only to JWT-shaped tokens and sends
everything else verbatim. ClinePass carries the same WorkOS token — it is the same
account — so it needs no separate rule here; the current keys are a property of
Cline's JWT, not of a ClinePass-specific format.

**Client identification.** Every Cline request carries the header set Cline's own
clients send: `HTTP-Referer: https://cline.bot` (the public site, not the app
host, because that is what Cline attributes a request by), `X-Title`, `User-Agent`,
`X-CLIENT-TYPE`, `X-PLATFORM`, `X-PLATFORM-VERSION`, `X-CLIENT-VERSION`,
`X-CORE-VERSION`, and `X-IS-MULTIROOT`. A request that omits them is answered with
a 4xx that reads like a bad request rather than an unrecognised client.

**The chat envelope.** A non-streaming chat completion comes back wrapped as
`{"success":true,"data":{ …choices… }}`, and a failure as `{"success":false, …}`
inside a 200 response. Reading the wrapper as an OpenAI response is a parse
failure rather than a result, and the failure shape is invisible. The compatible
adapter takes an optional `unwrapResponse` for exactly this, scoped to
non-streaming: a provider whose *streaming* format differs needs its own adapter,
not a hook that reshapes a live event stream. The Cline unwrapper returns the
inner body and raises `{"success":false, …}` as a `ProviderError` carrying Cline's
own reason.

**Expiry units.** Cline reports the expiry in epoch seconds, the unit a JWT `exp`
uses, and not always in milliseconds. A seconds value handed straight to `new Date`
lands in 1970, which makes a valid token look expired and sends every request down
a refresh that then fails. Both the decoder and the adapter's refresh check
normalise the unit, so a value below `1e12` is read as seconds.

### Cline endpoints

Cline serves its whole API under `/api/v1`, so the adapter's base URL is
`https://api.cline.bot/api/v1`. Getting that wrong is silent and fatal: the
generic `models` path then resolves to `api.cline.bot/models`, which Cline
answers with `401 Unauthorized: Please make sure you're using the latest version
of Cline and re-authenticate your Cline account.` — an error that reads like a
credential problem rather than a wrong URL.

Two of these endpoints are deliberately used for different jobs:

| Endpoint | Authenticates? | Used for |
| --- | --- | --- |
| `GET /api/v1/users/me` | yes, `401` without a valid token | proving a sign-in before it is stored |
| `GET /api/v1/models` | **no, `200` to an unauthenticated request** | the model catalog and chat traffic |

The catalog is public, so it cannot tell a good token from a bad one and is never
used as the credential check. A sign-in is proved against the account endpoint,
which is the only one that actually checks.

### ClinePass

ClinePass is Cline's paid model tier, and it is a **separate provider with its own
connection**, its own sign-in and its own model list. Cline's own client registers
`cline` and `cline-pass` against the same host and the same AI SDK provider, and its
auth registry stores one token for them (`storageProviderId: "cline"`). The gateway
used to mirror that literally: the ClinePass card named Cline as its connection owner
and read Cline's credential through an alias. The visible result was two cards showing
the same catalog and the same usage, and a ClinePass card that could not say which
tier it was.

A second sign-in is a second WorkOS authorization grant on the same account, so each
connection holds its own refresh token — rotation is per grant, not per account. The
two cards therefore keep separate connection records, credentials and model lists.
Nothing in Cline's SDK reads a cookie; `app.cline.bot` is only ever opened in a real
browser.

`ClinePassAdapter` therefore **subclasses `ClineAdapter`** and changes only two things:
the id and name it reports (so a failure names the ClinePass card), and the model
filter below. Everything else — the host, the client headers, and the OAuth **token
renewal** — is Cline's, because the wire format and vendor are shared even when the
account records are not.

What distinguishes the two is not on the wire. Same host, same `Authorization:
Bearer`, same client headers; the only difference is the `cline-pass/` model
prefix and whether the account is entitled to it.

Three consequences, all load-bearing:

- **One card, one connection.** `/v1/oauth/clinepass/start` records a session whose
  `providerId` is `clinepass`; the callback exchanges the code and saves the record
  under `clinepass`. The gateway's alias map is empty — there is no cross-provider
  credential lookup left — and the dashboard card carries no `connectionProviderId`.
  A save that stores its own credential clears any `credentialConnectionId` left on
  the record, so a migration-era alias cannot keep serving another provider's token.
- **The list is the recommended feed's tier.** `GET /api/v1/models` does not carry
  the ClinePass tier for every account: an unsubscribed account gets the Cline
  catalog and no `cline-pass/` id at all. So `listModels` reads the `clinePass`
  array of `GET /api/v1/ai/cline/recommended-models`, which is the list Cline's own
  CLI shows, and keeps only ids beginning `cline-pass/`. The feed's tiers sit at the
  top level of the body, with no `data` envelope. An account with no tier gets an
  empty list rather than the general catalog.
- **Entitlement cannot be pre-checked.** It is decided server-side per request,
  from the subscription, and stated in the response body (*"no access to clinepass
  subscription models yet"*). There is no endpoint that answers "is this
  subscription current", so a health check proves this connection's token is live and
  **nothing more** — a green card is not an entitlement check. The model filter is
  what keeps the *model list* honest; the health status does not.

A failed renewal reads as *"sign in again"*, and it refers to this card's sign-in:
ClinePass has its own route, session store entry and connection.

## Model Routing and the Client Catalog

A plain OpenAI-compatible client must work with only a base URL, a key, and a
model ID. That constrains two behaviors:

- **Routing.** `POST /v1/chat/completions` resolves the provider in this order:
  an explicit `x-omnihilbras-provider` header or `provider` body field, then the
  saved connection catalog that lists the requested model, then the single
  enabled credentialed connection, then the `openai` default. Resolution is
  provider-neutral and reads connection metadata only; it never inspects a model
  name for provider hints.
- **Account selection.** `x-omnihilbras-connection` (or the `connection` body field) narrows routing
  to one saved account. An unknown id is `INVALID_REQUEST`; a disabled or credential-less account
  yields no route. The chain never falls back to another account when one was named.
- **Account limits.** `resilience.requestsPerMinute` and `resilience.maxConcurrentRequests` are enforced
  per connection. A concurrency refusal is `RATE_LIMITED`, is not a provider failure, and does not cool
  the model for another account. Authentication failures are terminal for that route.
- **Egress.** `proxyPool` is accepted as metadata but this build has no proxy transport. A non-`none`
  pool is refused with `CONFIGURATION_ERROR`; it is never silently sent direct.
- **Long tool results.** A tool message longer than 250 lines is sent to the
  provider with its first 120 and last 60 lines and a marker giving the omitted
  count. A tool message marked `is_error: true`, and any non-text content, is
  sent whole. A client that needs every line of a result for one request sends
  `x-omnihilbras-token-saver: off`.
- **History trimming.** Opt-in with `OMNIHILBRAS_HISTORY_TRIM_TOKENS`. Above the threshold, whole old turns
  are replaced by a retrieval marker; the system prompt, the first user ask, the last
  `OMNIHILBRAS_HISTORY_TRIM_KEEP_RECENT` messages and error-bearing tool results are kept. The turn count
  does not change: the provider still sees the same roles.
- **Cache anchoring.** Opt-in with `OMNIHILBRAS_CACHE_ANCHOR=1`. Adapters with provider cache breakpoints
  (currently Anthropic) re-anchor the last system block, last tool and last assistant turn on the final body,
  after the savers run.
- **Assistant reasoning.** An assistant message may carry `reasoning_content`. It is kept with that turn and
  sent back to OpenAI-compatible providers as `reasoning_content`, which a thinking model such as DeepSeek
  requires on a multi-turn tool round.
- **Failed tool results.** A tool message with `is_error: true` is sent to Anthropic as a failed `tool_result`.
- **Catalog.** `GET /v1/models` advertises the saved model IDs of enabled,
  credentialed connections. Live provider listing remains the fallback only when
  no such connection exists, so clients never see paid models the operator did
  not import.
  Every id is `<slug>/<model>` (`gm/gemini-2.5-flash`, `or/liquid/lfm-3-1.7b:free`), and the same
  string is repeated in `name`. A client that shows `id` was already fine; the ones that show a
  name field were shown the vendor's own label — "Gemini 2.5 Flash" for three different providers,
  with the prefix gone — so the same model under two accounts could not be told apart in a picker.
  `display_name` stays the vendor's label, because that is what it means; `owned_by` carries the
  provider id.

Disabled or credential-less connections take part in neither.

## Provider Catalog and Auth Modes

`src/data/providers.ts` is catalog metadata, not a connection registry. A card
lists a provider, its auth mode, and its group, and stays `available` with `—`
metrics until a gateway connection backs it. The dashboard only reports a
provider as connected when a saved connection and a health result say so.

An auth mode without a flow behind it is presented as unavailable rather than
faked. A provider is added from its own detail page, where the dialog matches the
auth mode: an API-key provider asks for a key, and an `OAuth` provider opens the
sign-in dialog instead. An auth mode with neither flow stays unaddable, so no
connection can be invented for a provider the gateway cannot call.

Cline is the one implemented `OAuth` mode, and it has a working sign-in flow; see
[OAuth Connections](#oauth-connections). Its card still reads `available` with
`—` metrics until a connection is actually saved, because catalog metadata is not
evidence of a connection.

A provider page loads its saved connection for **every** provider, matched on
`providerId` plus `hasCredential`. Restricting that to the first provider that
shipped with a flow makes every other provider report "No connection" on a fresh
load, however it was added, which reads as data loss rather than as a display
bug.

A provider page filters its own model list. A provider can carry hundreds of
models — Cline alone contributes 458 — so searching within one provider is the
only practical way to find one. The field sits directly above the list, matches
the whole model ID and the part after the vendor prefix, shows `Showing N of M`,
and has a clear control. An empty result says how many models were searched, so
"no match" is distinguishable from "nothing imported".

`Test all` acts on the models the list is showing and says so — `Test 8 shown`
when a filter is active — rather than quietly running a bulk test over the whole
catalog the operator cannot see.

The model list is also narrowed and ordered by test result. A result filter
(`All` / `Untested` / `Passed` / `Failed`) counts what it would show, and a sort
orders by name, fastest, or slowest. Untested models sort last in either latency
order, because they have no latency and a list of blanks at the top reads as a
broken sort. **The result filter is suspended during a bulk run**: applying it
would empty the list as each model flipped to testing, taking the rows out from
under the workers and making progress unreadable.

Failures stay on the row that failed. There is deliberately no aggregate failure
panel — a failed model's reason is on its own row, and the `Failed` filter is one
click away. A separate summary duplicates that and costs screen space on a page
whose list is already the main content.

The providers page also searches models as well as provider names. A model matches on
its whole ID and on the part after the vendor prefix, so `claude-sonnet` finds
`anthropic/claude-sonnet-5`. Only imported models are searchable — a connection's
`modelIds` or a catalog entry — and a model hit keeps its provider card visible so
the result is actionable. Results are grouped by provider, capped per provider,
and labelled with whether that provider is actually serving: `serving`, `saved ·
needs attention`, or `not connected`. A saved connection is never reported as "not
connected", because that hides a credential the operator has.

**Health is recorded from the reported status, not from the absence of a throw.**
An adapter may return `unavailable` instead of raising, and treating that as a
success made routing report a healthy provider with zero failures while `/health`
said unavailable — corrupting the failure counting that drives ejection.

A provider's own wording reaches the operator through `providerMessage` on the
error envelope, but **only** for an allowlisted local dashboard origin. API
clients get the provider-neutral message, so a provider's internal detail is never
exposed to a consumer of the gateway endpoint.

## Connection Reliability

Every connection stores a `resilience` block: `maxRetries` (0–5, default 1),
`timeoutMs` (0–600000, default 0 for the shared default), `requestsPerMinute`
(0–100000, default 0 for unlimited), and `hedgeAfterMs` (0–30000, default 0 for
off). Settings are validated at the store boundary and exposed through `PUT
/v1/connections/:id/resilience`; unspecified fields keep their current value.

Behavior when serving a request:

- A credential that states when it ends is recognised as expired **without a request**. An adapter
  may implement `isCredentialExpired`; it returns `true`, `false`, or `undefined` for *cannot say*,
  and a health probe skips the network round trip only on `true`. A credential that is not expired
  may still have been revoked, so the provider is still asked whenever the answer is not already
  known. An expired session is reported as `AUTHENTICATION_FAILED` — *"sign in again"* — and not as
  an unavailable provider, because those need different things from the user.
- Every request the LLM surface accepts is given an id, and it is the **same** id in three
  places: the `gateway.requestId` on a successful reply, the `requestId` on a refusal, and the
  `requestId` on the `ProviderRequestContext` every adapter is called with. So *"it failed at 3pm,
  4f2a…"* is something a user can write down and an operator can find.
- Candidates are ordered by priority, then name, and a candidate must own the
  model unless the caller pinned a provider explicitly.
- A retryable failure — timeout, rate limit, provider unavailable, an
  unreadable response, or a provider-marked retryable error — spends that
  connection's retry budget and then moves to the next candidate.
  `INVALID_REQUEST`, `AUTHENTICATION_FAILED`, `NOT_SUPPORTED`, `NOT_FOUND`,
  and `CANCELLED` are terminal: they are neither retried nor failed over,
  because another connection cannot fix them.
- The terminal set is drawn by what the code says about the **request**.
  Those four describe this request or this credential — a model the plan does
  not carry, a key the provider refused, a lane that does not exist — so
  another connection refuses them identically. `INVALID_RESPONSE` is not one
  of them: the provider accepted the request and returned a body nobody could
  read, which is a statement about that provider and not about the request. It
  fails over, and the connection is marked unhealthy either way.
- The per-request deadline is enforced by the gateway, not delegated to the
  adapter, so a provider that ignores its abort signal still cannot hold a
  request open. It defaults to **two minutes**; a connection saved without an
  explicit `timeoutMs` gets that default. A `timeoutMs` of `0` means no
  deadline, and is only reachable by asking for it.
- A **stream** has its own budgets, and they are far longer than the connect
  budget on purpose: a reasoning model can be silent for minutes while its
  prompt is prefilled. `OMNIHILBRAS_STREAM_IDLE_TIMEOUT_MS` (default **360 s**)
  is the gap allowed between upstream bytes, reset on every chunk;
  `OMNIHILBRAS_STREAM_TOTAL_TIMEOUT_MS` (default **30 min**) is the absolute
  ceiling. The transport used to apply its 30 s connect timeout to the stream's
  first byte as well, which aborted a slow reasoning turn as `CANCELLED` long
  before the executor's own two-minute deadline — the reason a real request could
  fail as "cancelled" while the provider was working normally.
- The **destination check caches its verdict**. Every request and stream resolves
  the provider hostname before it is sent, to refuse a name that points at a
  private address; that resolve was repeated per request, so a resolver stalling
  for its 2.5 s budget (measured on this network) added that wait to a request
  that was otherwise ready, and a health poll plus the request after it paid
  twice. The verdict is now cached for `OMNIHILBRAS_DNS_CACHE_TTL_MS` (default
  **60 s**; `0` disables it), and concurrent checks for the same host share one
  lookup. The gateway's provider pool now caches the addresses with the verdict
  and hands them to its connector's `lookup`, so the socket dials the address the
  check judged rather than resolving the name again. With
  `OMNIHILBRAS_DNS_CACHE_TTL_MS=0` the verdict is not reused, but the addresses the
  check just judged are bound to the connection for one second, so the same request
  still dials them instead of resolving a second time. Verdict and binding maps are
  pruned and bounded; the documented narrowing remains only for the SDK used without
  the gateway.
- The **gateway refuses its own listening port as a provider destination**. Loopback
  is the deliberate local-inference exemption, so this is checked by port: a
  connection pointed at `127.0.0.1:<OMNIHILBRAS_PORT>` fails with
  `CONFIGURATION_ERROR` instead of making the gateway call (and credential) itself,
  while a local model on another port remains usable.
- **Identical requests already in flight are coalesced.** The response cache
  helps a request that arrives after the first one *finished*; a burst of
  identical requests all missed it and all reached the provider. Requests the
  cache would serve (no streaming, no signal, no pinned connection or provider,
  temperature 0 or unset) now share one upstream call, and every caller gets
  that answer. A request the cache would not serve is never coalesced.
- Rate limiting uses a sliding window per connection, so a burst cannot
  straddle a minute boundary and double the effective rate. A limited
  connection hands the request to the next route **without being retried**,
  on the first attempt as much as any other: a provider that has said
  "you have reached your limit" has said it about the connection, so the next
  request to that connection is one it has already refused. Asking whether a request may
  be sent costs nothing: a refused request spends no budget, because nothing was
  sent, and a request that *was* sent and then failed still spends it, because
  it still cost the provider a call.

  Whether a connection is *over* its limit is asked of the limiter at planning
  time, per request. It is **not** read from the last recorded verdict: the
  refusal records a wait, a plan that skipped on that recorded wait would never
  run the code that records a zero, and a connection would latch itself off for
  the life of the process. The recorded wait is a report for the dashboard
  (`rateLimitWaitMs` on `GET /v1/routing`), never an input to a decision. The
  default limit is none, which is right
  for a local single-user gateway.
- Hedging: when the leading candidate has `hedgeAfterMs` set and another
  candidate can serve the same model, a second request is started after that
  delay while the leader is still in flight. The first success wins and every
  other in-flight request is aborted. The gateway returns as soon as a winner
  exists rather than waiting for the cancelled losers, and the abandoned
  attempts are reported in the trace with `CANCELLED` so a client can see the
  hedge happened. A hedge is never sent when there is no second eligible
  candidate, and a fast leader is never raced.
- Streaming decides its route before the first byte is written, so a stream that
  cannot start returns a normal JSON error. Once bytes are sent, a failure is
  reported as a stream error rather than silently restarting on another route.
- After `failureThreshold` consecutive failures a connection is ejected. It is
  eligible again after a recovery cooldown, so no restart is needed to bring a
  recovered provider back.
- `GET /health` folds live request outcomes into the polled result, and
  background polling can do the same on an interval. `GET /v1/routing` exposes
  the resulting state for the dashboard.
- A non-streaming response includes a `gateway.attempts` trace only when more
  than one attempt was made, so single-route responses are unchanged. Error
  redaction still applies: the aggregate message names providers, never
  third-party response content.

## Project Structure

```text
Kernel/SDK/
  src/
    index.ts
    core/
      types.ts
      errors.ts
      transport.ts
      registry.ts
      secret-store.ts
    providers/        one directory per provider
  package.json
  tsconfig.json

Kernel/API/
  src/
    server.ts
    service.ts
    config.ts
    routes/
  package.json
  tsconfig.json

src/                         # existing React frontend
public/providers/            # existing provider asset library
docs/                        # specifications and architecture decisions
tasks/                       # implementation plans and task lists
```

## Workspaces and scale (Phase 9)

`OMNIHILBRAS_REQUESTS_PER_MINUTE` bounds the LLM surface per caller in a fixed one-minute window. The default
counter is in memory and **process-local**; a gateway that runs in more than one process must not claim it is
global. `RateLimiter` accepts an optional shared window store; `FileRateLimitWindowStore` gives independent
instances one atomic, file-backed counter (re-read before each write, temp file + rename). This coordinates a
count, not a lock-free guarantee — a concurrent read-modify-write across processes can still race, and the
spec says so. `rate-limit-shared.test.js` proves two limiters share a budget through one store.

Connections and API keys may carry an optional `workspaceId` (validated identifier). A workspace-scoped listing
returns that workspace's connections plus unscoped shared ones; the unscoped operator view sees all
(`workspace-isolation.test.js`). This is a **listing filter**, not per-request authorization on every route —
full tenant isolation for a hosted deployment remains a documented future item. The 400-concurrent overhead
harness and its measured result (indicative, not an improvement claim) are in
`docs/reports/concurrency-benchmark-2026-11-20.md`.

## Commands

Target commands after the backend slice is added:

```bash
pnpm install
pnpm dev:gateway
pnpm build
pnpm typecheck
pnpm test
pnpm test:watch
```

The existing Vite commands must continue to build the frontend successfully.

## Code Style

- Use strict TypeScript with explicit input/output types.
- Prefer small functions and discriminated unions over provider conditionals in shared code.
- Keep provider-specific wire details inside adapter modules.
- Validate external responses before exposing them through the normalized contract.
- Never log request headers, API keys, cookies, or raw credential values.
- Use async iterables for provider streams and propagate cancellation through `AbortSignal`.

## Testing Strategy

- Unit-test normalized request/response conversion for every adapter.
- Unit-test error normalization, timeout handling, cancellation, and secret redaction.
- Contract-test the generic adapter against representative OpenAI-compatible responses.
- Integration-test the local gateway with a fake transport; no real provider credentials are required.
- Test streaming chunk boundaries and `[DONE]`/provider-specific termination behavior.
- Add a browser smoke test after the dashboard is connected to the local gateway.

## Boundaries

### Always

- Validate all external input and provider responses.
- Keep credentials behind `SecretStore`.
- Add tests before expanding provider behavior.
- Render every dialog through `createPortal` into `document.body`. The page
  container animates with `transform`, and a `transform` on an ancestor makes
  `position: fixed` resolve against that ancestor instead of the viewport, so an
  in-tree dialog lands at the bottom of the page rather than centred.

### Ask first

- Adding a new runtime dependency or database.
- Changing the normalized SDK contract in a breaking way.
- Adding cloud authentication, billing, or remote persistence.
- Implementing more than the first provider slice in one change.

### Never

- Commit API keys, cookies, or generated credential files.
- Log raw provider requests when they may contain secrets.
- Force a non-OpenAI provider through OpenAI-specific request code.
- Add provider-specific conditionals to the routing or gateway service.

## Success Criteria

**Checked 1.51.0. Nine of these ten were unticked while `tasks/plan.md` read 50/50 complete** — the plan
was finished and the criteria it was finished *against* were never revisited. Each is now verified by
measurement, and `Kernel/API/test/spec-success-criteria.mjs` fails if any stops holding.

- [x] A TypeScript SDK package builds independently of the React app. — its own `tsconfig.json` and
      `build` script; every `Kernel/SDK/<provider>/package.json` declares no React dependency.
- [x] The SDK exposes stable normalized types and a provider registry. — `ProviderRegistry` is exported,
      and the adapter contract suite runs against it.
- [x] Core adapters are implemented: OpenAI, Anthropic, Gemini, and OpenAI-compatible, with a real OpenRouter adapter for authenticated connection management. — **71 files** in `Kernel/SDK/` — 57 provider folders, each with its own `adapter/index.ts` and only provider-specific `lib/` helpers, plus one shared `_shared` package for the canonical types, transport, OpenAI base, `errors`, `url`, `streaming`, `bounded-map` and `model-normalize`. The shared code is a dependency, not a copy: a provider is still removable without touching the rest, and a fix lands once. `openai-compatible` is no longer a provider: it was inlined into the four providers that extended it. The helpers (`deepseek-pow`, `zen-free-tier`, `responses-lane`, `responses-tools`, `qoder/constants`, `qoder/encoding`) and `qwen-web` are not protocol adapters, which is why the capture guard counts 56: it measures providers, this counts files.
- [x] A provider with a different protocol can be added through a capability-specific adapter without
      modifying the gateway core. — **10 registrations in `service.ts`, 0 provider-id conditionals in
      `routing.ts` or `service.ts`.** Proved by 1.43.0, which added nine providers as catalog entries and
      1.45.0, which showed the gateway serves all nine with no adapter at all.
- [x] Native streaming works through one normalized `AsyncIterable<ChatChunk>` contract. — `ChatChunk` is in
      the public types; `provider-contract.js` exercises streaming for every adapter.
- [x] Provider errors have stable codes and never expose secrets. — `ProviderError` codes throughout, and
      the transport redacts token-shaped substrings from any relayed provider body.
- [x] The local gateway starts on loopback and supports health, models, chat, and SSE streaming. — measured
      live: `GET /health` 200, `GET /v1/models` 200, and `POST /v1/chat/completions` streaming.
- [x] Tests run without real provider credentials. — **0** test files in any of the three suites read a real
      provider environment variable.
- [x] The dashboard can use the local gateway without a document reload. — client-side React Router; no
      full-page navigation on any view change.
- [x] Cloud-specific concerns are represented by interfaces but are not implemented in the first slice. —
      `DeploymentConfig` and `tenant` are types; **no cloud SDK appears anywhere in the gateway or SDK**
      (the `aws-sdk` strings in `kiro.ts` are a User-Agent Cline/Kiro expects, not a dependency).

**One criterion is deliberately weaker than it looks.** "Never expose secrets" is enforced against
*gateway* error paths, not against a provider that echoes a credential back in its own body — that is
caught by shape-based redaction in `transport.ts`, which is a heuristic, not a boundary. A provider whose
credential matches none of the redacted prefixes would pass through. Recorded in
`tasks/todo.md` rather than presented as a property the product has.

## Protocol References

The initial adapter implementations are based on these official references:

- Node Fetch and Web Streams: https://nodejs.org/api/globals.html#globalfetch
- OpenAI Chat Completions: https://platform.openai.com/docs/api-reference/chat/create
- OpenAI model listing and bearer authentication: https://developers.openai.com/api/reference/resources/models/methods/list
- Anthropic Messages API: https://platform.claude.com/docs/en/api/messages
- Anthropic streaming events: https://platform.claude.com/docs/en/build-with-claude/streaming
- Gemini GenerateContent: https://ai.google.dev/api/generate-content
- Gemini model listing: https://ai.google.dev/api/models
- OpenRouter API-key metadata: https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key

Provider APIs change independently, so each adapter's request and response conversion must be updated and fixture-tested when its provider changes.

## Open Questions

- Should the first gateway implementation use only Node's HTTP primitives, or add a framework after the first vertical slice? **Recommendation: Node primitives first.**
- Should model discovery be enabled for every adapter in the first release, or only for providers with a documented model-list endpoint? **Recommendation: capability-based; unsupported operations return a typed `NOT_SUPPORTED` error.**
- Should the normalized SDK eventually be published as a standalone npm package? **Recommendation: design it as publishable from the start, but keep it private until the contract stabilizes.**

The response also carries a `cost` object. **A cost is only ever shown for a model whose provider published a
price** — `pricing.ts` already normalises every quote to per-1M tokens, and `/v1/usage` multiplies recorded
tokens by that quote at read time. There is no default price and no fallback: most connections to an API-key
provider carry no price at all, because the provider does not publish one, so `cost.costUsd` sums only the
records that could be priced and `cost.pricedRequests` / `cost.unpricedRequests` say how many. When nothing
could be priced, `cost.unpricedEntirely` is `true` and `cost.caveat` explains that no cost is shown — a page
that renders `$0.00` over three real requests is the failure this prevents. `caveat` is `null` when every
record was priced, because a caveat printed every time is one nobody reads. Cache reads and writes bill at
their own rates and are not folded into the input rate.

## Brand

The logo, favicon and wordmark are **generated**, not hand-drawn: `pnpm brand` writes every artefact from one
geometry in `scripts/generate-brand.mjs`, and `pnpm test:brand` (run by `pnpm verify`) checks them.

**Colours are read from `src/index.css`, never retyped.** Both themes define `--gold`, `--gold-bright` and
`--bg`, so *which block is read* decides what the logo looks like; the generator reads the dark block, because
that is what the shipped `public/favicon.svg` used and gold on a light plate has no contrast at 16 px. A
retype in the generator would make it a second source of truth, and the drift guard would compare two stale
values and agree with itself.

`public/favicon.svg` predates the generator, so it is **asserted equal** to `brand/logo.svg` rather than
replaced. Two copies of one drawing is the drift this project keeps removing elsewhere, and the assertion is
what makes it a checked invariant rather than a habit.

The maskable variant is **not** the normal icon with a different name. Android crops a maskable icon to a
circle inscribed in the square, so the mark is inset to 78% on a full-bleed plate with square corners.
Measured: the mark's bounding box is 124 px of 512 at the shipped scale and 160 px un-inset, and the guard
asserts both bounds — an icon that survives the crop by being invisible is as wrong as one that gets cut.

The npm package carries four of the generated files under `Kernel/SDK/brand/`, because npmjs.com
renders the *package's* README and its image reference is relative to the package. The copy is written by the
generator and asserted byte-identical, since a copy made by hand ships whatever geometry was current when
someone remembered to run `cp`.

The wordmark's plate is sized from a table of glyph advances rather than a guessed ratio. The first version
guessed, and rendering it showed **"Hilbras" clipped, with the final "s" missing** — while every other test
passed, because they all checked colours, sizes and coordinates and none looked at the drawing.

