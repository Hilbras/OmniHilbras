---
title: Configuration
description: Environment variables for the gateway, the CLI launcher, provider overrides, token saver and HTTP transport behaviour.
---

Most configuration lives in the dashboard and the SQLite store (providers, keys, settings, virtual
models, token saver). Environment variables cover process wiring, CLI launcher behaviour, provider
fallbacks for headless setups and transport tuning.

## Core gateway and CLI

| Variable | Default | Meaning |
|---|---|---|
| `OMNIHILBRAS_PORT` | `20138` | Listener port (packaged desktop uses its fixed `20198`) |
| `OMNIHILBRAS_HOST` | loopback | Bind address; changing it widens exposure |
| `OMNIHILBRAS_ALLOW_ANY_HOST` | off | Accept non-loopback Host headers (for reverse proxies with auth enforced) |
| `OMNIHILBRAS_ALLOWED_ORIGINS` | dashboard origin | Extra allowed browser origins for CORS/CSRF checks |
| `OMNIHILBRAS_REQUIRE_API_KEY` | workspace setting | Force API-key enforcement on or off |
| `OMNIHILBRAS_DASHBOARD_TOKEN` | generated file | Override the owner dashboard token |
| `OMNIHILBRAS_DATA_DIR` | `~/.config/omnihilbras` | SQLite, vault, tokens, logs, PID |
| `OMNIHILBRAS_GATEWAY_ENTRY` | bundled server | Gateway entry the CLI spawns |
| `OMNIHILBRAS_STARTUP_TRACE` | off | Startup diagnostics in the log |

## Headless provider fallback

Useful for containers, CI or a first request before opening the dashboard. The gateway registers
one environment provider:

| Variable | Meaning |
|---|---|
| `OMNIHILBRAS_PROVIDER_URL` | Upstream base URL (OpenAI-compatible by default) |
| `OMNIHILBRAS_PROVIDER_KEY` | Upstream API key |
| `OMNIHILBRAS_MODEL` | Public model id to expose; omit to handle `*` |
| `OMNIHILBRAS_UPSTREAM_MODEL` | Optional upstream model id when it differs |
| `OMNIHILBRAS_PROVIDER_WIRE` | `openai-compatible`, `anthropic-messages`, `gemini` or `responses` |
| `OMNIHILBRAS_PROVIDER_ID` | Provider id used for routing attribution |

## Provider transport

| Variable | Meaning |
|---|---|
| `OMNIHILBRAS_PROVIDER_HTTP2=0` | Force HTTP/1.1 for a provider that mishandles HTTP/2 |
| `OMNIHILBRAS_PROVIDER_HTTP1_COOLDOWN_MS` | How long to stay on HTTP/1.1 after a protocol failure |

## Token saver

Token saver has dashboard settings and env overrides for the compression pipeline:

`OMNIHILBRAS_TOKEN_SAVER` (enable), `_RATIO`, `_REVERSIBLE`, `_RTK`, `_CODE`, `_GENERIC`,
`_HISTORY_KEEP`, `_HISTORY_MAX_TOKENS`, `_PROTECT_RECENT`, `_CCR_LIMIT`, `_SYSTEM`, `_CAVEMAN`,
`_PONYTAIL`, `_USERS`, and the optional Headroom client `_HEADROOM`, `_HEADROOM_URL`,
`_HEADROOM_USERS`, `_HEADROOM_TIMEOUT_MS`. See [Token saver](/docs/token-saver/) for what each
stage does.

## Provider-specific overrides

- **Kiro:** `OMNIHILBRAS_KIRO_IDE_VERSION` pins the `KiroIDE-<version>` client gate normally read
  from Kiro's update feed; `OMNIHILBRAS_KIRO_CATALOG_URL`, `OMNIHILBRAS_KIRO_ENDPOINTS`,
  `OMNIHILBRAS_KIRO_SOCIAL_BASE` override catalog/endpoint discovery for testing.
- **OpenAI Codex:** `OMNIHILBRAS_CODEX_CLIENT_ID` overrides the OAuth client id.

## Desktop preferences

`apps/desktop` reads `config.json` beside its user data for `closeToTray`, `autoStartGateway` and
`checkUpdatesOnLaunch`; see [Desktop app](/docs/desktop/).

## Provenance of secrets

Provider keys, OAuth tokens, proxy credentials, MCP env/headers and webhook secrets are sealed in
the vault, not kept in environment variables. Environment provider variables are read at boot and
live in the process environment only; do not put them in shell history or world-readable unit files.
