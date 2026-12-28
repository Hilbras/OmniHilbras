---
title: Troubleshooting
description: Diagnose authentication errors, provider 429s and credential refusals, port conflicts, routing misses and backup import failures.
---

Start with the evidence the gateway records: `/health`, the dashboard **Requests** and **Logs**
views, `GET /v1/usage`, and `omnihilbras logs`.

## The gateway will not start

- **Port in use.** Check `omnihilbras status --json` and `ss -ltnp | grep 20138`. A stale PID file is
  removed by `stop`; a foreign listener on the port is never killed.
- **Missing build.** For a checkout, run `pnpm build:cli` before `node apps/cli/bin/omnihilbras.mjs
  start`, or let the launcher fall back to the TypeScript entry with Node 24.
- **Log tail.** `omnihilbras logs --lines 100` prints the gateway log; `OMNIHILBRAS_STARTUP_TRACE=1`
  adds startup diagnostics.
- **Desktop port.** The packaged app owns `127.0.0.1:20198`; a CLI gateway on `20138` does not
  conflict, but two copy-state desktop instances can.

## 401 / 403 responses

- `UNAUTHORIZED`: missing/unknown API key, expired `expiresAt`, or a disabled key. `omnihilbras
  token` prints the owner token; the dashboard proxy attaches it automatically.
- `FORBIDDEN`: the key's role cannot access that route (an `operator` key cannot manage keys or
  connections; a `viewer` key cannot infer).
- `POLICY_DENIED`: check the key's `allowedProviders`, `allowedModels` and `allowedRoutes`, and the
  request's `Origin` against `OMNIHILBRAS_ALLOWED_ORIGINS`.

## A provider refuses with 429

`providerCode: "rate_limit"` with HTTP 429 means the upstream refused this account. The gateway:

1. Tries sibling accounts for the same model before giving up.
2. Retries a rate-limited attempt twice (500ms, 1500ms) when no output has been produced.
3. Honours an explicit `Retry-After` up to 2 seconds once; longer waits are returned to the client
   (`retryAfterMs`).
4. Cools a failing account for 60s (more than one account on the route) and records the attempt
   path on the usage row.

Free relays often return 429 inside an otherwise healthy stream under concurrent load (for example
TokenRouter's free models). If the client sees `The provider stream failed. (429 rate_limit)` with a
JSON body, it can retry with its own backoff; check the usage ledger to distinguish a burst of
concurrent large prompts from a persistent quota problem. Adding a second account of the same
provider gives the router somewhere to fail over.

A 429 that arrives **after** the first streamed chunk cannot change the HTTP status; it appears as
an SSE error frame.

## Bad credentials and provider probes

`providerCode: "auth"` / `"permission"` or `quota` means the provider rejected the credential or
account allowance. Saved keys are probed when stored and the returned catalog is saved; use **Test
account** or `POST /v1/connections/:id/probe` to re-check, and **Update models** to refresh the
catalog. OAuth connections refresh tokens once on 401 where the provider supports it. For Kiro and
ZCode, live sign-in requirements and current blockers are tracked in the
[provider matrix](/docs/providers/).

## Model not found / no route

- Check the exact id with `GET /v1/models`; ids are case-sensitive.
- Provider-qualified ids (`provider/model`) force the provider; a bare model may belong to several
  providers and resolve by route precedence.
- A wildcard provider accepts arbitrary models (`provider/*`), but `acceptsAnyModel` providers do
  not publish a model list. Verify the connection is enabled and credentialed.
- See [Routing and failover](/docs/routing/) for the full resolution order.

## Backup import says the file could not be opened

The backup page reports why decryption failed: wrong passphrase, damaged/newer envelope, or a file
that is not an OmniHilbras backup. The backup format carries a version and a SHA-256 checksum over
the ciphertext, so a corrupted file is reported before key derivation. A backup exported by a newer
version than the target gateway is refused rather than partially imported. Run **Check backup** or
**Preview changes** to validate and inspect the merge before importing. See
[Portable backup](/docs/backup/).

## Streaming looks stuck

Chat streaming sends an immediate `: keep-alive` SSE comment while waiting for the provider's first
event (up to 10 seconds of grace before the gateway reports a provider failure with its real HTTP
status). If a proxy sits between client and gateway, ensure it does not buffer SSE or strip
comments. After the first event, failures arrive as SSE error frames.

## Dashboard build or verification failure

Run `pnpm verify`. Common gates:

- `site:seo` / `site:budget`: page titles, descriptions, canonical URLs, sitemap entries and static
  JS/CSS budgets. The docs build step syncs content from `docs/` into Starlight before building.
- `quality:sizes`: files over 600 lines fail unless the file is on the baseline and does not grow.
- `design:hash` / `guard:no-9router` / `contract:check`: frozen design tokens, no copied 9router
  imports, and public contract surface.

## Getting more detail

`OMNIHILBRAS_STARTUP_TRACE=1` for startup tracing, `GET /v1/events` for recent operational events,
`GET /v1/routing` for account ordering and cooldowns, and `POST /v1/connections/probe-all` to test
every saved account. Provider failures keep `providerCode`, `providerDetail`, `providerMessage` and
`hint` both on the error envelope and in the usage row metadata.
