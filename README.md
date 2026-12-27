# OmniHilbras 5

Local AI gateway rebuilt from OmniHilbras v4.14.5, with 9router's provider breadth reimplemented
from behavior — not imported.

- Plan and phase log: `.tmp/plans/` (local working notes, git-ignored — not shipped)
- Provider coverage: [docs/provider-matrix.md](./docs/provider-matrix.md)
- Portable backup (one file, merge import): [apps/docs/src/content/docs/backup.md](./apps/docs/src/content/docs/backup.md)
- Token saver: [docs/token-saver.md](./docs/token-saver.md)
- Auto router (`oh/auto`): [docs/oh-auto.md](./docs/oh-auto.md)
- Plan / execute switch (`oh/plan-exec`): [docs/plan-execute.md](./docs/plan-execute.md)
- Design: the v4 tokens, layout and colours are frozen; modernisation stays under the skin.
- API key roles and limits: [README](#api-keys-and-roles) · [docs/backup.md](apps/docs/src/content/docs/backup.md)

## Status

Current: **5.10.0** (2026-12-26). Desktop installers are built under `apps/desktop/release`;
signing is pending the items listed in [CHANGELOG.md](./CHANGELOG.md).

| Phase | State |
|---|---|
| P0 foundation | done — contract, SQLite, design tokens, Hono skeleton, gates |
| P1 core | done — envelope encryption, keys, connections, usage, spend, budgets, chat JSON/SSE |
| P2 providers | started — 69 manifests (API-key, local + OAuth), native Anthropic/Gemini/Responses/Codex wires, `/v1/messages`, `/v1/responses`; **sign-in for Kilo Code, Kiro, OpenAI Codex, Nous, Cline, ClinePass, CodeBuddy ×2, MiniMax Code ×2, Kimi Code ×2, OpenCode Console, Claude Code and ZCode**; provider failures carry a normalized `providerCode`/`hint` (auth, quota, rate limit, context length, …) |
| P3 dashboard | done — the **full v4 frontend lifted** (19 routes, v4 markup/styles/assets) and wired to the v5 gateway |
| P4 resources | done — prompts, **outbound MCP tools**, guardrails, webhooks, batches, cache |
| P5 CLI/desktop | done — CLI, Electron shell, packaging/fuses/updater (signing needs certificates) |
| P6 site/SEO | done — 9 Astro pages, sitemap, SEO and static size gates, Starlight docs merged at `/docs` |
| P7 migration | done — v4 + 9router importers, dual-run 11/11; cutover rehearsal documented |

### Agent tools and attachments

The gateway also **serves MCP** at `POST /v1/mcp` (Streamable HTTP, normal API-key auth). It exposes
`skills_list`, `skills_get`, `gateway_models`, `gateway_connections` and `gateway_usage`, with six
read-only built-in skills beside the operator's own. Any connected coding agent can add it as one
MCP server and read the gateway's operating knowledge without scraping the dashboard.

Every wire family translates tool definitions, results and `tool_choice` (Kiro expresses the choice
as a prompt policy because its wire has none). MCP servers saved at `/v1/mcp/servers` are connected
on demand: their tools are exposed to the model as `mcp__<server>__<tool>`, executed by the gateway,
and returned as tool results before the next round — in JSON, `/v1/messages` and `/v1/responses`
streams alike. stdio and Streamable HTTP transports are supported; `tools.allow`/`tools.deny`
narrows what is exposed and results are capped at 64 KiB.

Chat messages accept mixed content parts: `text`, `image_url`, `file` (PDFs/documents as a data URL,
HTTP URL or provider file id), `input_audio` (base64 + format) and `video_url` (URL or data URL).
OpenAI-compatible providers receive them unchanged (OpenRouter accepts all five shapes); the native
Anthropic, Gemini and Responses translators map them to `document`/`inlineData`/`input_file`/… and
turn media a wire cannot carry into a visible text placeholder instead of dropping it.

## Quick start

```bash
pnpm install
pnpm verify                 # typecheck, dashboard build, tests, lint, site+SEO, design hash, no-9router guard
pnpm oracle:dual            # v4/v5 public-contract differential
pnpm bench:gateway          # autocannon against the bundled gateway

pnpm build:cli              # bundle the gateway for the launcher
node apps/cli/bin/omnihilbras.mjs start
node apps/cli/bin/omnihilbras.mjs status
node apps/cli/bin/omnihilbras.mjs token
node apps/cli/bin/omnihilbras.mjs stop
```

Dashboard (the ported v4 UI) against a running v5 gateway:

```bash
pnpm dashboard:dev          # Vite dev server on 20337, proxies /v1 to 20238
# or the built assets:
pnpm dashboard:build
pnpm dashboard:serve        # http://127.0.0.1:20337/dashboard
```

The dashboard server attaches the gateway's published token, so API-key enforcement stays on and
the browser never holds the secret. `OMNIHILBRAS_GATEWAY_URL` and `OMNIHILBRAS_DASHBOARD_PORT`
override the defaults.

Verification for the ported UI (headless Chromium over CDP, no Playwright dependency):

```bash
node tools/dashboard/smoke.mjs --base http://127.0.0.1:20337            # all 19 routes, zero errors
node tools/dashboard/flows.mjs --base http://127.0.0.1:20339            # add-account + key flows
```

Desktop smoke (Linux, Xvfb + Electron 45):

```bash
OMNIHILBRAS_SMOKE=1 OMNIHILBRAS_PORT=20271 \
  xvfb-run -a apps/desktop/node_modules/electron/dist/electron \
  --no-sandbox --disable-gpu --user-data-dir=/tmp/oh-desktop apps/desktop
```

## The ported dashboard

`apps/dashboard` is the v4 frontend, lifted: the same 19 pages, components, stylesheet, provider
catalogue (78 cards, 312 logos) and router, built with React 19 / Vite 8 / Tailwind 4. The client
keeps v4's function names and page contracts; `apps/gateway/src/v4.ts` projects the v5 SQLite rows
into the envelopes those pages read (`GatewayUsage`, `GatewayConnection`, `GatewayRoutingState`,
`GatewayApiKey`, `GatewaySettings`). `apps/gateway/src/routes/compat.ts` carries the routes v4 had and
v5 did not: events, virtual models, backup, token-saver telemetry, operator stores, connection
sub-routes and the OAuth refusal.

Two design decisions worth knowing:

- The dashboard is served same-origin behind a small proxy (`tools/dashboard/serve.mjs`) that attaches
  the per-launch token. The gateway's allowlist now includes its own origin, because the proxy
  rewrites `Origin` so the CSRF guard keeps its meaning.
- A keyless provider (Ollama, vLLM) stores no credential in v5, but v4 wrote `{ type: 'none' }` and
  counted it as an account. The projection reports `hasCredential: true, credentialType: 'none'` so
  the ported detail page lists the account; it does not claim a secret exists.

Provider actions are real, not placeholders: saving an API key probes the provider and stores the
catalog it returns; **Update models** re-reads that catalog (and says so when the provider refuses);
**Test account** performs a probe now; a model's **Test** sends one real turn and shows the provider's
own reason when it fails; and **Copy** copies the `nv/<model>` id, which the router resolves. The
router is rebuilt in place after every connection change, so a new key routes without a restart.

Provider traffic shares one keep-alive HTTP/2 pool (`packages/providers/src/http.ts`). Measured
against NVIDIA: a cold TLS+request is ~585 ms, the same request on a reused connection ~190 ms, so
probes after the first are ~330–470 ms instead of ~740 ms, and opening a provider page inside the
30-second check window does no provider call at all (~2 ms).

## OAuth providers

Two providers sign in with a device code; the browser opens the provider's approval page and the
dialog polls the gateway until the token is stored.

- **Kilo Code** — `POST /v1/oauth/kilocode/start` returns a code; the gateway polls
  `api.kilo.ai/api/device-auth/codes/<code>` (202 pending, 403 denied, 410 expired, 200 approved),
  reads `/api/gateway/models`, and stores the token plus the organisation header. Chat then uses
  Kilo's OpenAI-compatible `/api/openrouter/chat/completions`.
- **Kiro** — `POST /v1/oauth/kiro/start` registers an AWS OIDC client and starts IAM Identity Center's
  device grant; the poll reads `/token`, resolves the account's `profileArn` through
  `ListAvailableProfiles`, and fetches the live `ListAvailableModels` catalog. Chat runs through
  CodeWhisperer's AWS EventStream: the request builder produces `conversationState` with alternating
  turns and one-to-one tool pairing, the response mapper turns frames into OpenAI chunks (thinking
  tags, tool fragments, stop reasons, usage), and tokens refresh once on 401. Kiro gates on the client
  version carried in `KiroIDE-<version>`; it is read from Kiro's update feed (cached six hours, with
  `OMNIHILBRAS_KIRO_IDE_VERSION` as an override) rather than pinned in code. `q.*` is tried first,
  then `codewhisperer.*`, then the deprecated `runtime.*`; a 400 is terminal. Pasting a refresh token
  (`/v1/oauth/kiro/import-token`) and an API key (`/v1/oauth/kiro/api-key`, validated against Amazon Q)
  use the same save path. Live verification still needs a real account; the adapter is exercised
  against a fake EventStream upstream in the gateway tests.

Tokens are sealed per connection with the vault and never return to the browser.

## API keys and roles

The dashboard token (printed by the launcher, written to `dashboard-token` in the data directory)
is always an owner. API keys created in **Keys** have one of three roles:

| Role | What it may do |
|---|---|
| `owner` | Everything: keys, connections, settings, backups, MCP servers, operator stores, OAuth sign-in, and inference |
| `operator` | Inference only: `POST /v1/chat/completions`, `/v1/messages`, `/v1/responses`, `POST /v1/messages/count_tokens`, `GET /v1/models`, `GET /v1/providers*`, `GET /v1/translators`, and the read-only inbound MCP endpoint (`POST /v1/mcp`) |
| `viewer` | Read-only observation (`usage`, `spend`, `logs`, `system`, `token-saver/stats`, redacted MCP list) plus `count_tokens` |

`POST /v1/keys` with no `role` defaults to `operator` — the client key the dashboard hands to coding
agents. Every route the gateway serves is classified in `ROUTE_POLICY` (`apps/gateway/src/auth.ts`);
an unclassified route is owner-only, and a test fails when a new route is added without a policy
entry. Per-key limits (`expiresAt`, `rpm`, `tpm`, `allowedModels`, `allowedProviders`,
`allowedRoutes`, dollar `budget` with a `day`/`week`/`month`/`total` period) are enforced on the
request path.

## Gateway configuration

```bash
OMNIHILBRAS_DATA_DIR=~/.config/omnihilbras   # state.db, kek, dashboard-token, bootstrap-key
OMNIHILBRAS_PORT=20138
OMNIHILBRAS_PROVIDER_URL=https://api.example.com/v1
OMNIHILBRAS_PROVIDER_KEY=...
OMNIHILBRAS_MODEL=oh/example                 # public model id; omit to route "*"
OMNIHILBRAS_UPSTREAM_MODEL=example-model     # optional upstream id
OMNIHILBRAS_PROVIDER_WIRE=anthropic-messages # optional: anthropic-messages | gemini | responses
OMNIHILBRAS_PROVIDER_HTTP2=0            # optional: force HTTP/1.1 for a provider that mishandles h2
```

## Desktop package

```bash
pnpm --dir apps/desktop dist      # unpacked app under apps/desktop/release
pnpm --dir apps/desktop package   # installers for the current platform
```

## Migrations

```bash
node tools/migrate/v4.mjs --source ~/.config/omnihilbras --target ~/.config/omnihilbras-v5 --dry-run
node tools/migrate/9router.mjs --db ~/.9router/db/data.sqlite --target ~/.config/omnihilbras-v5 --dry-run
```

v4 credentials are decrypted (scrypt + AES-256-GCM, AAD `omnihilbras-credentials-v1`) and re-sealed
with the v5 KEK. 9router credentials are sealed on import; plaintext is never written.

## Layout

```
apps/       gateway, dashboard, cli, desktop, site, docs (Starlight, merged into the site)
packages/   contract, design, state, crypto, core, providers, token-saver
tools/      oracle, visual, migrate, dashboard (server, smoke, flows), release (SBOM, size gate, Lighthouse)
docs/       provider matrix and reports
```

## Not done yet

- **Kiro live verification.** Done: a real `POST /v1/chat/completions` against a Google-signed-in
  Kiro account returned `pong`, then a request with a `lookup` tool returned a real `tool_calls`
  (`{"q":"x"}`, `finish_reason:"tool_calls"`), and replaying that call plus a `value-42` tool result
  answered `value-42`. The CodeWhisperer EventStream adapter, live catalog, profile ARN, refresh, the
  client-version gate and the six sign-in methods are in place.
- The remaining OAuth/web cards still answer a named `NOT_SUPPORTED` from `/v1/oauth/*`; Kilo Code
  and Kiro have executors. Kiro supports Builder ID, IAM Identity Center, Google/GitHub through
  Kiro's own device grant, refresh-token import and API keys. CLIProxyAPI external-IdP import is not
  exposed yet.
- **Token saver is implemented** (2026-12-11): tool-output shortener + RTK + reversible JSON/log/prose,
  history trim, caveman/ponytail/custom prompts, cache-safe conversation sessions, optional Headroom,
  live stats/analyse/retrieval. See [docs/token-saver.md](./docs/token-saver.md). Skills, MITM,
  proxy pools and tunnels are real settings-backed stores; proxy pools and tunnels are sealed and
  their credentials are never returned. HTTP(S) proxy pools are applied to provider egress
  (SOCKS entries are stored but refused clearly); see [docs/operators](/docs/operators/).
- 9router-only provider families (OAuth/web-session/native protocols); new providers stay manifest-only
  unless their wire differs.
- Desktop signing/notarization (needs certificates). Packaging, fuses and the updater are wired;
  hardened-runtime entitlements and `apps/desktop/SIGNING.md` record the release environment.
- ZCode sign-in: the live start and poll were recorded against `zcode.z.ai`; completing a sign-in
  needs an account. The remaining OAuth/web cards answer a named `NOT_SUPPORTED` from `/v1/oauth/*`.
- Lighthouse CI is configured (`lighthouserc.json`, `pnpm site:lighthouse`) and runs where Chrome is
  installed; `pnpm site:budget` is the Chrome-free size gate in `pnpm verify`. `pnpm release:sbom`
  writes a CycloneDX SBOM, and the Starlight docs build is part of `pnpm site:build`.
- Snap release: `pnpm release:snap <snap>` uploads a revision to `stable` **and** refreshes the
  Snap Store listing metadata (`snapcraft upload-metadata --force`) — the listing icon is a
  separate store record from the package's `meta/gui/icon.png`, so both steps are required.
- Provider parity: see `docs/reports/provider-parity-2026-12-22.md` for the 9router gap list
  (Tier 1 manifest-only providers first).
- Live provider verification: `pnpm verify:providers` (local only; needs real accounts) sends one
  tiny completion per saved connection, pinned with the provider and connection headers, and writes
  redacted fixtures plus a summary under `docs/reports/providers-verified/<date>/`. That is the
  evidence a provider needs before `docs/provider-matrix.md` marks it **live verified**.
