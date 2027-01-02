<p align="center">
  <a href="https://omnihilbras.hilbras.com">
    <img src="apps/site/public/og-image.png" alt="OmniHilbras — one local gateway for every AI provider" width="760">
  </a>
</p>

<h3 align="center">One local gateway for every AI provider.</h3>

<p align="center">
  Route OpenAI Chat Completions, Anthropic Messages and OpenAI Responses through one loopback
  endpoint — with health-aware failover, token saving, scoped keys, encrypted backups and a full
  operator dashboard. Runs on your machine; credentials stay sealed in a local vault.
</p>

<p align="center">
  <a href="https://github.com/Hilbras/OmniHilbras/releases"><img src="https://img.shields.io/github/v/release/Hilbras/OmniHilbras?style=flat-square&color=e2bd52&label=release" alt="Latest release"></a>
  <a href="https://github.com/Hilbras/OmniHilbras/actions/workflows/verify.yml"><img src="https://img.shields.io/github/actions/workflow/status/Hilbras/OmniHilbras/verify.yml?branch=main&style=flat-square&label=verify" alt="Verify workflow"></a>
  <a href="https://omnihilbras.hilbras.com/docs/"><img src="https://img.shields.io/badge/docs-omnihilbras.hilbras.com%2Fdocs-e2bd52?style=flat-square" alt="Documentation"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-e2bd52?style=flat-square" alt="MIT license"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-%E2%89%A524-e2bd52?style=flat-square" alt="Node 24 or newer"></a>
  <a href="https://snapcraft.io/omnihilbras"><img src="https://img.shields.io/badge/snap-latest%2Fstable-e2bd52?style=flat-square&logo=snapcraft" alt="Snap Store"></a>
</p>

<p align="center">
  <a href="https://omnihilbras.hilbras.com/docs/quickstart/">Quick start</a> ·
  <a href="https://omnihilbras.hilbras.com/docs/providers/">Provider matrix</a> ·
  <a href="https://omnihilbras.hilbras.com/docs/api-reference/">API reference</a> ·
  <a href="https://omnihilbras.hilbras.com/docs/troubleshooting/">Troubleshooting</a> ·
  <a href="https://github.com/Hilbras/OmniHilbras/releases">Releases</a>
</p>

---

## Why OmniHilbras

- **One endpoint, three client shapes.** Keep the SDK or coding agent you already use — OpenAI
  Chat Completions, Anthropic Messages and OpenAI Responses all route to the same saved providers.
- **95 provider manifests, 7 wire families.** API-key, OAuth and keyless providers, from hosted
  APIs to local Ollama, with native wires for Anthropic, Gemini, Responses, Codex, Kiro and Qoder.
- **Failover that tells the truth.** Multiple accounts per model are ranked by quota tier,
  priority and strategy; 429s get bounded pre-output retries, and stream failures before the first
  event return the provider's real HTTP status instead of a misleading 200 SSE stream.
- **Token saving on the request path.** Tool-output compression, reversible retrieval, history
  trimming and cache-safe conversation sessions, with a per-request bypass.
- **Operator controls that actually enforce.** Owner/operator/viewer roles, per-key RPM/TPM,
  budgets, expiry and provider/model/route allowlists are checked before any provider call.
- **Backup you can trust.** One passphrase-encrypted file with 13 selectable sections, a SHA-256
  ciphertext checksum, dry-run merge preview, optional scheduled local backups and trust opt-ins.
- **Local-first security.** Loopback bind, origin checks, AES-256-GCM vault for credentials, and
  redacted provider errors. Nothing phones home.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    SDK[OpenAI / Anthropic SDKs]
    Agent[Coding agents]
  end

  SDK --> GW
  Agent --> GW

  subgraph GW[OmniHilbras gateway]
    Auth[Auth, ROUTE_POLICY, key limits] --> Router[Model router]
    Router --> Virtual[Virtual models: oh/auto · oh/plan-exec]
    Router --> Rotation[Account rotation & failover]
    Rotation --> Saver[Token saver] --> Usage[Usage & spend ledger]
  end

  Rotation --> Wires[7 wire families]
  Wires --> Providers[95 provider manifests]

  subgraph Surfaces
    Dash[Dashboard]
    Desk[Desktop app]
    CLI[omnihilbras CLI]
  end

  Surfaces --> GW
  GW --- DB[(SQLite state.db + vault)]
```

The gateway is one Node 24 process (Hono + `node:sqlite` WAL). The dashboard, desktop shell and
CLI are separate surfaces over the same API. See [Architecture](https://omnihilbras.hilbras.com/docs/architecture/)
for the package layout and request lifecycle.

## Quick start

### CLI

```bash
npm install -g @hilbras/omnihilbras
omnihilbras start
omnihilbras status
omnihilbras token          # dashboard / owner token
```

The gateway listens on `http://127.0.0.1:20138`; open `http://127.0.0.1:20138/dashboard`. Connect a
provider on **Providers**, mint an operator key on **Keys**, then call it from any client:

```bash
curl http://127.0.0.1:20138/v1/chat/completions \
  -H "Authorization: Bearer $OMNIHILBRAS_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "messages": [{ "role": "user", "content": "Hello" }]
  }'
```

The same key works for `POST /v1/messages`, `POST /v1/responses`, `GET /v1/models` and
`POST /v1/messages/count_tokens`.

### Desktop app

Download the installer for your platform from the [releases page](https://github.com/Hilbras/OmniHilbras/releases)
or [omnihilbras.hilbras.com/download](https://omnihilbras.hilbras.com/download/):

| Platform | Artifacts |
|---|---|
| Windows | NSIS installer (`.exe`), Windows Store AppX (x64 / arm64) |
| macOS | `.dmg` and `.zip` for Apple silicon and Intel |
| Linux | AppImage, Debian package (`.deb`), [Snap Store](https://snapcraft.io/omnihilbras) |

The packaged app owns the gateway on `127.0.0.1:20198`, lives in the system tray and updates from
GitHub releases. See [Desktop app](https://omnihilbras.hilbras.com/docs/desktop/).

### From source

```bash
pnpm install
pnpm build:cli
node apps/cli/bin/omnihilbras.mjs start
pnpm verify     # full gate: typecheck, builds, tests, lint, docs/site SEO & budgets, guards
```

Requires Node 24+ and pnpm 12.

## What's inside

### Providers and wire families

Providers are declarative manifests in [`packages/providers/src/manifests/`](packages/providers/src/manifests/).
Every manifest supports the OpenAI-compatible wire; dedicated adapters exist where a protocol
differs:

| Wire family | Providers |
|---|---|
| `openai-compatible` | 83 |
| `anthropic-messages` | 7 |
| `responses` | 1 |
| `codex` | 1 |
| `gemini` | 1 |
| `kiro` | 1 |
| `qoder` | 1 |

Saving an API key probes the provider and stores the catalog it returns — OmniHilbras does not ship
seeded model lists. A second account of the same provider becomes another route for the same model
ids. OAuth device flows include Kilo Code and Kiro; sign-in availability, model catalogs, tool
support and live verification status for every provider are tracked in the
[provider matrix](docs/provider-matrix.md).

### Routing, failover and error fidelity

- **Resolution:** alias → exact id → pinned provider route/wildcard → `prefix/*` → `*`.
- **Account order:** quota tier (paid → cheap → free), then saved priority, then the provider
  strategy (`priority`, `round-robin`, `fastest` by measured latency).
- **Failover:** rotates before the first streamed chunk across accounts on network failures,
  timeouts, auth refusals, 429s and spent allowances. Accounts cool down after account-level
  failures (60s for 429, 300s for 401/403, 30s otherwise).
- **429 handling:** up to two short pre-output retries (500ms, 1500ms), or one retry honouring an
  explicit `Retry-After` ≤2s; longer waits are surfaced to the client.
- **Real HTTP errors:** if a provider fails before its first event (10s grace), the gateway returns
  the provider's HTTP status and a structured error envelope; errors after output begins stay SSE
  error frames.
- **Virtual models:** `oh/auto` spends one capped brain call to pick a specialist role;
  `oh/plan-exec` switches deterministically between plan and execute targets.

Read [Routing and failover](https://omnihilbras.hilbras.com/docs/routing/),
[Auto router](docs/oh-auto.md) and [Plan/execute](docs/plan-execute.md).

### Token saver

The token saver compresses what is sent upstream: tool-output shortening, RTK and reversible
JSON/log/prose compression, history trimming, caveman/ponytail/custom system prompts, optional
Headroom, and cache-safe conversation sessions. Replaced content stays retrievable so the model can
ask for the original. Bypass one request with `x-omnihilbras-token-saver: off`. See the
[token saver guide](https://omnihilbras.hilbras.com/docs/token-saver/).

### Keys, roles, limits and budgets

| Role | Capability |
|---|---|
| `owner` | Everything, including keys, connections, settings, backups, MCP servers, operator stores and OAuth |
| `operator` | Inference lanes, model/provider listing, translators and read-only inbound MCP |
| `viewer` | Read-only usage, spend, logs, system, token-saver stats and token counting |

Every route is classified in `ROUTE_POLICY`; an unclassified route is owner-only and a test guards
it. Per-key limits cover `rpm`, `tpm`, `expiresAt`, `allowedProviders`, `allowedModels`,
`allowedRoutes` and dollar `budget` with `day`/`week`/`month`/`total` periods. New keys default to
`operator`. Details: [API keys, roles and limits](https://omnihilbras.hilbras.com/docs/api-keys/).

### Backup, recovery and schedules

**System → Backup** exports one passphrase-encrypted `.json` file that moves between the dashboard,
desktop app, `.deb` and snap without the master key:

- choose from 13 sections or use **Everything** / **Without history** presets;
- preview the exact merge result with a rolled-back dry run before importing;
- verify the SHA-256 ciphertext checksum and manifest warnings before decryption;
- opt in to trusting key roles and enabling imported MCP servers;
- schedule local backups with retention, keeping the passphrase vault-sealed.

See [Portable backup and merge](https://omnihilbras.hilbras.com/docs/backup/).

### MCP, resources and operator surfaces

- **Outbound MCP:** connect stdio or Streamable HTTP servers at `/v1/mcp/servers`; tools appear to
  the model as `mcp__<server>__<tool>`, scoped by `tools.allow`/`tools.deny`, results capped at
  64 KiB, and server `env`/`headers` sealed in the vault.
- **Inbound MCP:** `POST /v1/mcp` serves a read-only Streamable HTTP MCP endpoint with five tools —
  `skills_list`, `skills_get`, `gateway_models`, `gateway_connections` and `gateway_usage`.
- **Resources:** versioned prompts with render, built-in and operator skills, guardrail records,
  HTTPS webhook destinations with sealed secrets, batch records and a TTL cache.
- **Operator surfaces:** proxy pools applied to provider egress (HTTP/HTTPS CONNECT), plus stored
  tunnel and MITM profiles. SOCKS entries are stored but refused until a dispatcher exists.

See [MCP](https://omnihilbras.hilbras.com/docs/mcp/) and
[Operator surfaces](https://omnihilbras.hilbras.com/docs/operators/).

### Security

- Loopback bind and Host-header allowlist, with origin/CSRF checks and JSON-only write routes.
- Credentials sealed with AES-256-GCM; backup passphrases use scrypt or argon2id; scheduled backup
  passphrases stay vault-sealed and are excluded from exports.
- Provider error normalization and redaction keeps credentials out of error bodies.
- Optional `OMNIHILBRAS_REQUIRE_API_KEY` forces key enforcement.

Full threat model and assumptions: [Security model](https://omnihilbras.hilbras.com/docs/security/).

## Documentation

| Start | Operate | Reference |
|---|---|---|
| [Quick start](https://omnihilbras.hilbras.com/docs/quickstart/) | [Routing and failover](https://omnihilbras.hilbras.com/docs/routing/) | [API reference](https://omnihilbras.hilbras.com/docs/api-reference/) |
| [CLI reference](https://omnihilbras.hilbras.com/docs/cli/) | [Token saver](https://omnihilbras.hilbras.com/docs/token-saver/) | [Configuration](https://omnihilbras.hilbras.com/docs/configuration/) |
| [Desktop app](https://omnihilbras.hilbras.com/docs/desktop/) | [Portable backup](https://omnihilbras.hilbras.com/docs/backup/) | [Provider matrix](https://omnihilbras.hilbras.com/docs/providers/) |
| [Architecture](https://omnihilbras.hilbras.com/docs/architecture/) | [Troubleshooting](https://omnihilbras.hilbras.com/docs/troubleshooting/) | [ZCode signing protocol](https://omnihilbras.hilbras.com/docs/zcode-protocol/) |

Canonical Markdown sources also live in [`docs/`](docs/): the
[provider matrix](docs/provider-matrix.md), [token saver](docs/token-saver.md),
[auto router](docs/oh-auto.md), [plan/execute](docs/plan-execute.md),
[cutover runbook](docs/cutover-runbook.md), [desktop updater](docs/desktop-updater.md),
[Microsoft Store notes](docs/microsoft-store.md) and [ZCode protocol](docs/zcode-4-protocol.md).

### Common environment variables

```bash
OMNIHILBRAS_DATA_DIR=~/.config/omnihilbras   # state.db, vault, dashboard token, logs
OMNIHILBRAS_PORT=20138                       # CLI/gateway listener
OMNIHILBRAS_REQUIRE_API_KEY=1                # force API-key enforcement
OMNIHILBRAS_PROVIDER_URL=https://api.example.com/v1
OMNIHILBRAS_PROVIDER_KEY=...
OMNIHILBRAS_MODEL=oh/example                 # public model id; omit to route "*"
OMNIHILBRAS_PROVIDER_WIRE=anthropic-messages # openai-compatible | anthropic-messages | gemini | responses
OMNIHILBRAS_PROVIDER_HTTP2=0                 # force HTTP/1.1 for providers that mishandle h2
```

All variables, token-saver overrides and provider-specific settings are listed in
[Configuration](https://omnihilbras.hilbras.com/docs/configuration/).

## Development

```bash
pnpm install
pnpm verify                 # full gate (see below)
pnpm dashboard:dev          # Vite dashboard on 20337, proxies /v1 to the dev gateway on 20238
pnpm dashboard:serve        # built dashboard on http://127.0.0.1:20337/dashboard
pnpm site:build             # Astro site + Starlight docs merged under /docs
pnpm --dir apps/desktop dist
```

`pnpm verify` runs, in order: workspace typecheck, dashboard build, CLI server bundle, all package
tests, migration tests, Biome lint, site + docs build, SEO check, static size budgets, public
contract check, design-token hash, no-9router import guard and the 600-line file-size gate.

Handy development entry points:

| Area | Path |
|---|---|
| Gateway routes | [`apps/gateway/src/routes/`](apps/gateway/src/routes/) |
| Provider manifests & adapters | [`packages/providers/src/`](packages/providers/src/) |
| Router & rotation | [`packages/providers/src/router.ts`](packages/providers/src/router.ts), [`rotation.ts`](packages/providers/src/rotation.ts) |
| SQLite schema | [`packages/state/src/`](packages/state/src/) |
| Docs site | [`apps/docs/`](apps/docs/) |
| Public site | [`apps/site/`](apps/site/) |
| Migrations (v4 / 9router) | [`tools/migrate/`](tools/migrate/) |

## Project status

- **Latest release:** `5.13.0` — GitHub Releases carry Windows, macOS (arm64 + x64) and Linux
  (AppImage + `.deb`) builds; Snap Store has `5.12.0` on `latest/stable`.
- **Distribution notes:** the npm registry currently serves `5.8.1` while the npm account hold is
  resolved; Microsoft Store AppX packages are built by CI and submitted manually through Partner
  Center; Windows and macOS desktop builds are unsigned.
- **Known limits:** live verification for OAuth providers that need real accounts (Kiro, ZCode,
  etc.) depends on those accounts; SOCKS proxy pools are stored but not dispatched; guardrails,
  webhooks and batches are stored operator records in this version (behaviour noted in
  [Resources](https://omnihilbras.hilbras.com/docs/resources/)). See [CHANGELOG.md](CHANGELOG.md)
  for what changed in each release.

## License

[MIT](LICENSE) © 2026 Hilbras

<p align="center">
  <a href="https://omnihilbras.hilbras.com">Website</a> ·
  <a href="https://omnihilbras.hilbras.com/docs/">Documentation</a> ·
  <a href="https://github.com/Hilbras/OmniHilbras/issues">Issues</a> ·
  <a href="https://github.com/Hilbras/OmniHilbras/releases">Releases</a>
</p>
