---
title: Architecture
description: How OmniHilbras is split across apps and packages, how one request travels through the gateway, and what each verification gate protects.
---

OmniHilbras is a pnpm workspace on Node 24+. One gateway process owns the SQLite database, the
encrypted vault and every provider connection; the dashboard, desktop shell, CLI and docs site are
separate apps that talk to it.

## Monorepo layout

| Path | Responsibility |
|---|---|
| `apps/gateway` | Hono HTTP server: auth, ROUTE_POLICY, inference lanes, operator routes, backup, MCP, streaming |
| `apps/dashboard` | React 19 / Vite 8 / Tailwind 4 operator UI, served same-origin behind a token proxy |
| `apps/desktop` | Electron 45 shell: bundles the gateway, tray, preload IPC, updater, packaging |
| `apps/cli` | Zero-dependency `omnihilbras` launcher and bundled gateway build |
| `apps/site` | Public Astro 5 marketing site; docs are merged into `dist/docs` |
| `apps/docs` | Starlight documentation site built with `base: '/docs'` |
| `packages/contract` | Zod request/response schemas, error envelope, provider error codes |
| `packages/providers` | Provider manifests, wire adapters (7 families), router, rotation, HTTP pool |
| `packages/core` | Domain logic: keys, budgets, connections, backup, prompts, guardrails, virtual models |
| `packages/state` | SQLite schema and migrations (WAL mode, `node:sqlite`) |
| `packages/crypto` | Vault envelope: scrypt/argon2id KDF and AES-256-GCM sealing |
| `packages/token-saver` | Prompt compression pipeline, reversible stores, cache-safe sessions |
| `packages/design` | Frozen v4 design tokens consumed by dashboard and site |
| `tools/` | Oracle contracts, migration tools, dashboard smoke/flows, release gates |

## Request lifecycle

```mermaid
flowchart LR
  C[Client] -->|POST /v1/chat/completions| G[Gateway]
  G --> A[Auth and ROUTE_POLICY]
  A --> L[Key limits: RPM, TPM, budget, allowlists]
  L --> R[Model router]
  R -->|resolve model id| P[Provider rotation]
  P -->|wire adapter| U[Upstream provider]
  U -->|chunks| T[Token accounting and usage row]
  T --> C
  G --- DB[(SQLite state.db)]
  G --- V[Vault: KEK sealed credentials]
```

1. **Auth and policy.** A request carries either an API key or the dashboard token. `ROUTE_POLICY`
   in `apps/gateway/src/auth.ts` classifies every route for `owner`, `operator` and `viewer`; an
   unclassified route is owner-only and a test enforces that every registered route has an entry.
2. **Limits.** Key RPM/TPM, expiry, provider/model/route allowlists and dollar budgets are checked
   before any provider call.
3. **Routing.** `MapModelRouter` resolves the requested model id to a target and orders candidate
   accounts (see [Routing and failover](/docs/routing/)).
4. **Translation.** The provider's wire adapter maps the client shape to the upstream protocol and
   streams chunks back. Usage, cache reads, latency and cost are written to SQLite, including
   brain/specialist attribution for virtual models.
5. **Response.** Non-stream requests return JSON; streaming lanes return SSE. Failures before the
   first streamed event return a real HTTP status and provider error envelope.

## State and secrets

- **SQLite (`state.db`)** uses WAL mode and versioned migrations. Usage, spend and cache are the
  high-volume tables; backup sections let you export everything except those.
- **Vault.** Credentials are sealed with AES-256-GCM under a local key-encryption key. Passphrase
  backups derive a key with scrypt (or argon2id where available) and record the algorithm in the
  envelope. Tokens never return to the browser.
- **Provider pool.** Provider traffic shares keep-alive HTTP/2 connections, with HTTP/1.1 fallback
  and cooldown controls for providers that mishandle HTTP/2.

## Trust boundaries

The gateway binds loopback by default. Non-loopback requires an explicit host setting and changes
the threat model; see [Security model](/docs/security/). The dashboard is a separate app served
behind a small proxy that attaches the dashboard token, so browser code never holds the secret.

## Verification gates

`pnpm verify` runs the same gates locally and in CI:

- TypeScript typecheck across all workspaces, dashboard build, CLI server bundle.
- Package tests (provider router/manifests, gateway routes, dashboard helpers, desktop IPC parity)
  and migration tests.
- Biome lint.
- Site build (including Starlight docs sync + merge), SEO check across all pages, static size
  budgets for JS/CSS.
- Public contract surface check, design-token hash check, no-9router import guard, and the 600-line
  file-size gate.
