# OmniHilbras 5 — Full Advanced Rebuild Plan

**Status:** Draft v1 — 2026-12-08
**Target workspace:** `/mnt/sda3/work/Hilbras/OmniHilbras` (empty, no git)
**Inputs (read-only):**
- `/mnt/sda3/work/Hilbras/OmniHilbras.old` — v4.14.5, MIT, 1,567 tracked files, ~164k authored LOC
- `/mnt/sda3/work/projects.old/9router` — v0.5.119, MIT, 1,986 tracked files, ~182k source LOC

**Product:** one unified local AI gateway — 9router's provider breadth and routing ideas, OmniHilbras's operational depth, and OmniHilbras's frontend design.

---

## 0. Non-negotiables

1. **Same frontend design, layouts and colors.** The v4 visual identity is frozen: verbatim tokens, Geist/Geist Mono, 252/76 px sidebar, 72 px opaque header, card/button/input shapes, page information architecture, gold-only accent, honesty rules (`—` never invented data). Modernization happens *under* the skin (tokens architecture, variants, accessibility, container queries, density). Default mode must remain pixel-identical; a ≤0.1 % screenshot gate applies.
2. **No imports from 9router. Ever.** 9router is a behavioral reference, not a code source: no code, tests, fixtures, assets, translations, styles or packages are copied, vendored or depended on. Every capability is learned, specified, then rebuilt. See §6.
3. **Wire and data compatibility.** v4 HTTP behavior and on-disk formats are honored; 9router's client surface is supported through compatibility aliases. One-time migration for both products.
4. **Stack is frozen.** No re-litigation of the choices in §2; alternatives are listed only as non-goals.
5. **Single operator by default.** API keys, budgets and scopes; no multi-tenant RBAC in v1.
6. **Honest data.** No placeholder metrics, no "active" configuration no code reads, no invented model facts. Empty states say why they are empty.

If any of these is wrong, stop before Phase 0.

---

## 1. Product shape

One app, five surfaces:

| Surface | Job |
|---|---|
| **Gateway** | OpenAI/Anthropic/Responses/Gemini-compatible local proxy; routing, accounts, usage, spend, guardrails, MCP, backups |
| **Dashboard** | The v4 design system, extended to the merged feature set; local, `noindex`, authenticated by per-launch token |
| **CLI** | Zero-dependency launcher/manager for headless and server use |
| **Desktop** | Electron shell: bundled gateway + dashboard, tray, autostart, updates |
| **Site/docs** | Astro static marketing + Starlight docs; the only SEO surface |

Default ports: gateway **20138**; compatibility listener **20128** (9router clients); desktop pair **20198/20197**; test-only ports per §9.

---

## 2. Reference stack (committed)

### 2.1 Core

| Layer | Choice | Version | Role |
|---|---|---|---|
| Runtime | Node.js | 24 LTS | Gateway, CLI, build, tests |
| Language | TypeScript, strict, ESM | 5.9 | All new code |
| Package manager | pnpm workspaces, `pnpm -r` | 12.5 | No Turborepo |
| HTTP server | Hono + `@hono/zod-openapi` | 4.x | Routes, middleware, SSE; raw streaming lane for inference |
| Contract | Zod 4 → OpenAPI 3.1 → `openapi-typescript` + `openapi-fetch` | 4.x | One schema for validation, docs, typed client |
| Database | `node:sqlite`, WAL | Node 24 built-in | State, usage, spend, audit |
| Crypto | `node:crypto` AES-256-GCM; `@node-rs/argon2` | — | Vault, backups, passwords |
| Upstream HTTP | `undici` pool + HTTP/2; `socks-proxy-agent` | — | Fast, pooled provider connections |
| Observability | Hand-written OTLP/HTTP + Prometheus text | — | `gen_ai.*` spans, `/metrics` |

### 2.2 Frontend

| Layer | Choice | Version | Role |
|---|---|---|---|
| UI | React | 19.3 | Dashboard |
| Build | Vite | 8.3 | Dashboard, dev, chunks |
| Styling | Tailwind CSS, CSS-first `@theme` | 4.3 | Tokens → utilities |
| Router | React Router | 7.x | `basename="/dashboard"`, lazy chunks |
| Data | TanStack Query | 5.x | Cache, polling, optimistic updates |
| Primitives | Radix + `tailwind-variants` | — | Accessible overlays/controls; typed variants |
| Lists | `@tanstack/react-virtual` | — | 10k-row tables, 149 providers |
| Charts | uPlot (target); v4 Recharts for first parity cut | — | Tokenized chart wrappers |
| Icons | `lucide-react` | 1.x | Same as v4 |
| Motion | `motion` | 13.x | Landing only; dashboard uses CSS motion tokens |
| Topology | `@xyflow/react` | 12.x | Usage topology |
| Forms | `react-hook-form` + `@hookform/resolvers` | — | New provider/connection forms |
| DnD | `@dnd-kit` | — | Combo reordering only |

### 2.3 Shells and site

| Layer | Choice | Version | Role |
|---|---|---|---|
| Desktop | Electron + electron-vite + electron-builder + electron-updater + `@electron/fuses` | 45 / 26 / 6 | Hardened shell, tray, updates |
| CLI | Node built-ins, esbuild bundle | — | Zero runtime dependencies |
| Site/docs | Astro + Starlight + `@astrojs/sitemap` + `sharp` | 5 | Static SEO surface |
| Quality | Biome, Playwright, `@axe-core/playwright`, `node:test` | — | Lint/format, e2e, a11y, unit |
| Benchmarks | autocannon, k6, Lighthouse CI | — | Gateway, soak, site |

**Non-choices (do not re-open):** Rust/Tauri, Next.js dashboard, Postgres/Redis, Prisma/Drizzle, Redux/Zustand for server state, CSS-in-JS, shadcn/MUI/AntD, Socket.io, axios, i18next/runtime-DOM translation, SQLCipher, 9router code imports.

---

## 3. Repository architecture

```
OmniHilbras/
  apps/
    gateway/            Hono server, auth, routes, SSE, lifecycle
    dashboard/          React 19 + Vite; v4 pages lifted; design system
    cli/                zero-dep launcher + bundled gateway/dashboard
    desktop/            Electron main/preload/renderer shell
    site/               Astro 5 + Starlight (marketing + docs)
  packages/
    contract/           Zod schemas, OpenAPI 3.1 snapshot, 150-path inventory
    client/             generated typed client (openapi-fetch) + query keys
    core/               SQLite repos, routing, usage, spend, budgets, guardrails, MCP, backups, prompts
    crypto/             Argon2id KDF, DEK envelope, AES-256-GCM, key rotation
    design/             tokens.css (three tiers), layers, ThemeProvider
    ui/                 primitives + patterns (variants, slots, Radix underlays)
    providers/          registry, adapter contract, executors, capability matrix
    translators/        OpenAI pivot + direct request/response translators
    state/              SQLite bootstrap, migrations, pragmas, retention
    observability/      logs, metrics, OTLP
    config/             schema, defaults, path resolver
  tools/
    oracle/             v4 surface extractor, fixtures, differential runner
    visual/             capture/compare/serve, screenshot gate
    migrate/            v4 → v5 and 9router → v5 importers
    bench/              autocannon/k6 scripts, budgets
    seo/                seo-check.mjs, Lighthouse CI
  docs/
    provider-matrix.md  coverage, evidence, status
    decisions/          ADRs for deltas from the frozen design or contract
  .github/workflows/    verify, e2e, desktop, release, audit
```

**Dependency rules**

- `contract` depends on nothing runtime-local; it is the shared source of truth.
- `core` depends on `contract`, `state`, `crypto`, `providers`, `translators`.
- `providers` depends on `contract` only (no gateway imports).
- `translators` depends on `contract` only.
- `apps/gateway` composes packages; it does not contain business logic that belongs in `core`.
- `apps/dashboard` imports `ui`, `design`, `client`; never `core` or Node built-ins.
- `apps/desktop` never exposes Node APIs to the renderer; only the versioned preload bridge.
- No package imports from `/mnt/sda3/work/projects.old/9router`; CI enforces this (§6.5).

---

## 4. Runtime architecture

### 4.1 Request pipeline

```
client → Hono gates (Host, Origin, body, auth, rate, budget, guardrails)
       → request parser (OpenAI / Anthropic / Responses / Gemini)
       → route plan (model alias → provider candidates → account)
       → translator (direct route when formats match; OpenAI pivot otherwise)
       → provider adapter/executor (pooled undici; SSE or JSON)
       → stream transformer (events, tool calls, reasoning, usage)
       → usage row + spend settlement + audit
       → response (SSE or JSON; compatibility headers)
```

- One row per request in `usage`; spend is an append-only journal with reservation → settlement.
- Budget refusal **before** dispatch (`402 BUDGET_EXCEEDED`); guardrail refusal (`403 POLICY_DENIED`); dry-run sets headers.
- Never buffer a stream; honor backpressure; first-token overhead is a gate.

### 4.2 Provider platform (ours)

- Declarative registry: one manifest per provider (id, aliases, auth mode, base URLs, capabilities, model catalog, media kinds, health/quota probes, docs links).
- Adapter contract derived from v4's `ProviderAdapter` (chat, streamChat, embed, image, audio, validateCredential, health/quota), owned by `packages/providers`.
- Executors for non-standard wires; translators for format conversion.
- Capability matrix drives the dashboard (what a provider can do) and routing eligibility.
- Health sweeps staggered; circuit breakers; retries with jitter; hedging only where measured beneficial.

**Coverage tiers**

- **T1 (build first):** OpenAI-compatible, Anthropic Messages, OpenAI Responses, Gemini. Covers the majority of providers.
- **T2 (our own breadth):** v4's 57 adapters + 14 OAuth/browser drivers, ported from our code.
- **T3 (9router-only, spec-rebuilt):** grouped by wire family — OpenAI-compatible variants, OAuth/web-session executors, native protocols (Cursor protobuf, Kiro eventstream, etc.) only on demand.

### 4.3 State model (SQLite)

Key tables: `connections`, `api_keys`, `usage`, `spend_entries`, `budgets`, `guardrails`, `prompts`/`prompt_versions`, `mcp_servers`, `webhooks`, `batches`, `cache_entries`, `audit`, `settings`, `provider_nodes`, `combos`, `combo_models`, `model_aliases`, `media_models`, `jobs`, `schema_migrations`.

- WAL, `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON`, prepared statements.
- One writer; `BEGIN IMMEDIATE` for multi-row mutations; migrations transactional with `PRAGMA user_version`.
- Retention: usage 50k rows default (configurable); spend 400 days; audit append-only; details JSONL.

### 4.4 Crypto

- KEK: Argon2id (64 MiB, t=3, p=1) or OS keychain (`safeStorage`) in desktop; 0600 keyfile fallback for the zero-dependency CLI.
- Per record: random 32-byte DEK wrapped by the KEK (AES-256-GCM, AAD = record id); record encrypted with the DEK (AES-256-GCM, random IV, AAD = record id + version).
- API keys: 32-byte random values; store SHA-256 hash for O(1) lookup + constant-time compare. Argon2id only for human passwords.
- Backups: Argon2id-derived key + AES-256-GCM, versioned sections, KDF parameters in the header.
- KEK rotation re-wraps DEKs without re-encrypting records.
- Honest limit: process memory cannot be guaranteed zeroized in Node; do not claim it.

### 4.5 Security gates

- Host-header DNS-rebinding guard; exact CORS allowlist; per-launch dashboard token; CSRF-safe mutations.
- SSRF: per-provider URL allowlists, private-IP blocking (except declared local providers), redirect re-validation, IPv4/IPv6 families, DNS pinning.
- Body/header limits, strict JSON, prototype-pollution guards, rate limits, request timeouts.
- Webhooks: HMAC-SHA256, timestamp replay window, HTTPS-only, private-destination block.
- CSP with no inline scripts; dashboard `noindex`.
- Electron: `contextIsolation`, `sandbox`, `nodeIntegration:false`, navigation guards, `setWindowOpenHandler` deny, fuses, `safeStorage`.
- Supply chain: frozen lockfile, allowlisted build scripts, OSV/`pnpm audit`, secret scan, SBOM (CycloneDX), npm provenance, SHA-pinned Actions.

---

## 5. Design system v2 — same skin, modern system

### 5.1 Frozen

Tokens values, Geist/Geist Mono, gold-only accent, light/dark, sidebar/header geometry, page IA, card/button/input look, honesty rules, 72 px opaque header for scroll performance.

### 5.2 Modernized under the skin

- **Three token tiers:** primitive (raw values) → semantic (`surface-1`, `text-primary`, `border-subtle`, `accent`, status tones) → component (`button-primary-bg`, `row-height`, `control-height`). Raw hex/px banned in components (lint).
- **CSS layers:** `@layer reset, tokens, base, components, patterns, utilities`.
- **Typed variants:** `tailwind-variants` with slots; `data-state` attributes; no ad-hoc class strings.
- **Radix underlays** for Dialog, DropdownMenu, Tabs, Tooltip, Popover, Switch, Select — same pixels, correct focus/keyboard behavior.
- **Layout primitives:** `AppShell`, `PageHeader`, `PageBody`, `Toolbar`, `Section`, templates (`List`, `Detail`, `Settings`, `Dashboard`, `Split`); width modes `standard` (v4 1440 px), `wide`, `prose`.
- **Container queries** so cards/tables adapt to their container, not the viewport — required for the merged dense pages.
- **Density:** `data-density="comfortable|compact"`; comfortable is pixel-identical to v4; compact is opt-in for data-heavy screens.
- **Logical properties** (`padding-inline`, `margin-block`) so future RTL is cheap.
- **Data layer:** TanStack Query; skeletons shaped like pages; virtualization; hover prefetch.
- **A11y:** WCAG 2.2 AA, axe gate, focus-visible rings, 200 % zoom, reduced motion, `prefers-contrast`, target size ≥ 24 px.
- **Motion:** existing tokens; View Transitions progressive in Chromium/Electron; no motion when reduced.

### 5.3 Governance

- `apps/dashboard/src/dev/kitchen-sink.tsx` (dev-only, `noindex`) renders every component, variant, theme, density.
- Screenshot gate: 19 dashboard routes × 1440/1024/768/390 px × light/dark; default mode ≤ 0.1 % AA difference.
- Token hash gate; class-string guard; any intentional visual delta goes into `docs/decisions/` with before/after and explicit approval.
- The 9router UI (coral, traffic lights, Material Symbols, runtime i18n) is not imported; its *information architecture* is re-expressed in this system.

---

## 6. The 9router learning loop (no imports)

### 6.1 Rule

9router is a **black-box behavioral reference**. Reading it to understand behavior is allowed. Copying expression is not: no source files, tests, fixtures, icons, locale files, styles, comments or package dependencies.

### 6.2 Loop, per capability or provider

1. **Observe** — public docs/README, live app against mock upstreams, captured HTTP/SSE/headers/errors/aliases.
2. **Spec** — our own notes and fixtures under `tools/oracle/specs/9router/` and `tools/oracle/fixtures/9router/`.
3. **Rebuild** — TypeScript in `packages/providers`, `packages/translators`, `apps/gateway`.
4. **Verify** — our `node:test` suite replays the fixtures; differential run against the observed behavior.
5. **Record** — `docs/provider-matrix.md` row: supported / verified / evidence / limits.

### 6.3 What 9router may inform

- Which providers and features exist (a checklist).
- Endpoint/auth/header/SSE quirks, model aliases, error classification, cooldown rules.
- Routing ideas: combos, priority/round-robin/fill-first, capacity adapter, smart/fusion.
- UX information architecture: combos, quota, media providers, CLI tools, token savers.

### 6.4 What is forbidden

- `import`/`require` from the 9router tree or any of its packages; vendoring; submodules.
- Copy/paste of code, tests, fixtures, comments, provider icons (use v4's 312 logos), 34 locale files, theme, Material Symbols.
- Making 9router a build or runtime dependency.

### 6.5 CI guard

`tools/oracle/guard-no-9router-imports.mjs` fails `verify` if:
- any package references `projects.old/9router`, `open-sse`, or its package names;
- a file hash matches a 9router source file;
- the lockfile gains a 9router dependency.

---

## 7. Budgets and gates

| Dimension | Budget / gate |
|---|---|
| Gateway routed overhead | p95 ≤ 2 ms |
| `/v1/usage` | p95 ≤ 250 ms at 50k rows |
| Idle dashboard poll | ≤ 10 KB |
| SSE first-token overhead | < 50 ms |
| Dashboard initial JS | ≤ 200 KB gzip; route chunk ≤ 150 KB |
| Core Web Vitals (site) | LCP < 2.5 s, INP < 200 ms, CLS < 0.1 |
| Lighthouse (site) | ≥ 95 performance, 100 a11y, 100 SEO |
| Desktop | installer ≤ 120 MB; cold start < 2 s |
| Visual parity | default mode ≤ 0.1 % AA, 19 routes × 4 widths × 2 themes |
| A11y | axe: no serious/critical on every route |
| Security | no high/critical advisories; secret scan clean; SBOM published |
| Provider conformance | every "supported" row replays its fixtures |

Tooling: autocannon/k6 (gateway), Lighthouse CI (site), Playwright performance marks (dashboard), `tools/visual` (parity).

---

## 8. Phases

Phases are ordered by dependency, not dates. The long pole is P2 (provider breadth).

### P0 — Foundation

**Deliverables**
- pnpm workspace, TS strict, Biome, CI skeleton.
- `packages/contract`: Zod schemas for chat/SSE/errors/models/connections/keys/usage/settings; 150-path inventory extracted by `tools/oracle/extract-surface.mjs`; OpenAPI 3.1 snapshot test.
- `packages/design`: tokens.css verbatim + three-tier layer; token hash script.
- `packages/state`: SQLite bootstrap, migrations 1–4, pragmas.
- `apps/gateway`: Hono skeleton, health/metrics, auth middleware, error envelope, Host/Origin gates.
- `tools/oracle`, `tools/visual` skeletons.

**Exit:** `pnpm verify` green in CI; contract snapshot stable; design hash pinned; migrations apply/rollback; gateway health on loopback.

### P1 — Core request path

**Deliverables**
- Vault (Argon2id → DEK → AES-256-GCM), keyfile fallback; connections CRUD + probe.
- API keys: SHA-256 hashes, scopes, budgets, allowlists.
- T1 adapters: OpenAI-compatible, Anthropic, Responses, Gemini; SSE streaming; tool-schema normalization; TokenSaver core (ported from v4).
- Routing: priority/round-robin/fastest, health, retries, circuit breaker.
- Usage row per request; spend reservation/settlement; budget enforcement.
- Contract endpoints: `/v1/chat/completions`, `/v1/messages`, `/v1/messages/count_tokens`, `/v1/responses`, `/v1/models`.

**Exit:** end-to-end chat through a mock and a real provider; usage/spend rows correct; `402`/`403` paths tested; oracle fixtures for the five endpoints green.

### P2 — Provider platform

**Deliverables**
- Our registry schema + capability matrix; model catalog.
- Port v4's 57 adapters + 14 OAuth/browser drivers into `packages/providers`.
- 9router T3 spec-rebuild, family by family; media lanes (embeddings, images, TTS/STT, video, search/fetch).
- Health/quota probes, model discovery, aliases, disabled models.
- `docs/provider-matrix.md` populated with evidence.

**Exit:** every supported provider passes conformance + fixtures; capability matrix drives routing and UI; no-9router-import guard green; media lanes smoke-tested.

### P3 — Dashboard and design system

**Deliverables**
- Lift v4 `src/` verbatim; swap client to `openapi-fetch` + TanStack Query; route chunks.
- Extract primitives into `packages/ui`; Radix underlays; typed variants; container queries; density.
- All 19 routes; command palette; skeletons; virtualization.
- Visual + a11y gates wired.

**Exit:** default-mode parity ≤ 0.1 % on the full matrix; axe clean; bundle budget met; no page renders invented data.

### P4 — Merged feature surfaces

**Deliverables**
- 9router IA in the v4 design: combos (fallback/smart/fusion), quota, media providers, token-saver modes, CLI tools, proxy pools (stored), MITM/tunnels (read-only/deferred), translator debug (later).
- v4 depth: prompts/evals, MCP in+out, webhooks, cache/batches, guardrails UI, backups.
- Honest labels for stored-only surfaces.

**Exit:** feature matrix signed off; no dead controls; end-to-end flows for combos/quota/token saver/MCP.

### P5 — Desktop and CLI

**Deliverables**
- Desktop rebuild: `electron-vite`, `protocol.handle`, `utilityProcess` supervisor, lease/health/recovery, tray, autostart, close-to-tray, notifications, `safeStorage`, fuses, updater channels + consent, size gate.
- CLI: v4 commands + `connect`/`show`; bundled gateway/dashboard; smoke tests.

**Exit:** Playwright `_electron` under Xvfb; CLI smoke (start/proxy/ps/stop/backup); installer ≤ 120 MB; fuses verified in the packaged artifact.

### P6 — Site and SEO

**Deliverables**
- Astro 5 static site + Starlight docs; content collections; sitemap, canonical, JSON-LD, OG images, `llms.txt`, `robots.txt`; dashboard `noindex`.
- `seo-check.mjs` + Lighthouse CI.

**Exit:** Lighthouse ≥ 95/100/100; seo-check green; no public page `noindex`; no analytics in the app.

### P7 — Migration and cutover

**Deliverables**
- `omnihilbras migrate`: v4 connections/secrets/settings/keys/usage/spend/prompts/MCP/guardrails → v5 SQLite + vault.
- 9router import: its SQLite tables (connections, keys, combos, settings, usage, aliases, proxy pools) → v5 schema.
- Compatibility listener on 20128; model alias mapping; dual-run differential proxy.
- Cutover/rollback docs.

**Exit:** migration tests (dry-run + merge); differential match on the corpus; cutover rehearsal documented.

### P8 — Hardening and release

**Deliverables**
- Security audit (SSRF/CSP/fuses/supply chain), benchmarks/soak, a11y/visual gates in CI.
- Signing (Windows/macOS), SBOM, provenance, release workflows, Docker image, npm publish (CLI), site deploy.

**Exit:** all §7 gates green; release audit clean; artifacts signed/published; progress log complete.

---

## 9. Testing and quality

| Suite | Tool | Scope |
|---|---|---|
| Unit/integration | `node:test` | contract, core, crypto, providers, translators |
| Provider conformance | `node:test` + fixtures | every supported provider |
| Oracle differential | `tools/oracle` | v4 surface + 9router behavior |
| Visual | Playwright + `tools/visual` | 19 routes × 4 widths × 2 themes |
| A11y | `@axe-core/playwright` | every route, no serious/critical |
| E2E | Playwright | chat, connect, combos, usage, settings, backup |
| Desktop | Playwright `_electron` + Xvfb | shell, gateway lifecycle, updates, fuses |
| Performance | autocannon/k6, Lighthouse CI, Playwright marks | §7 budgets |
| Security | OSV/audit, secret scan, CSP tests, SSRF tests | §4.5 |

`pnpm verify` = typecheck → unit/integration → provider conformance → migration → site build + SEO gate → CLI bundle + smoke → OpenAPI snapshot → design hash → no-9router-import guard.

Test ports: v4 oracle 20238/20237; v5 gateway 20239; static 20247; mock provider 20250. All stopped at the end of a run.

---

## 10. Compatibility and migration

- **Wire:** v4 routes and semantics are canonical; 9router aliases (`/v1/v1/*`, `/codex/*`, `/responses`, `/v1beta/*`) are served through a compatibility listener.
- **Models:** v4 `oh/` virtual models plus 9router `provider/model`, aliases and combos; one resolver, one capability matrix.
- **Disk:** one SQLite schema; `omnihilbras migrate` imports v4 and 9router data; no dual writes after cutover.
- **Ports:** 20138 default; 20128 compatibility; desktop pair 20198/20197.
- **Rollback:** keep the source data dir untouched; migration is additive; dual-run proxy compares responses before cutover.

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Provider wire quirks are lost in a rewrite | Tiering; fixtures per provider; conformance gate; T2 ports our own v4 adapters first |
| 9router long tail is slower without imports | Spec-driven families; ship T1+T2 first; T3 on demand; matrix tracks coverage |
| Design drifts while "modernizing" | Frozen tokens; parity gate in CI; delta list with approval |
| Desktop bloat/security regressions | `utilityProcess`, fuses, lean packaging, size gate, security assertions |
| SQLite contention under load | WAL, one writer, prepared statements, retention, p95 gate |
| Migration data loss | Dry-run + merge, additive migrations, backup before cutover |
| Release complexity | One verify command; release audit workflow; signing/SBOM as gates |
| Scope creep from 9router features | Core-first; MITM/tunnels/proxy last; explicit non-goals |

---

## 12. Non-goals (v1)

Rust/Tauri; Next.js dashboard; Postgres/Redis; Prisma/Drizzle; multi-tenant RBAC; cloud sync; drag-and-drop dashboard builder; i18n/RTL in the dashboard; default-on semantic cache; MITM/proxy runtime in core-first phases; Google Analytics in the app; any 9router code import.

---

## 13. Definition of done

- `pnpm verify` green from a clean checkout; CI workflows green.
- All §7 gates met and recorded.
- v4 design parity at default mode; 9router features present where scoped.
- Migration verified for both source products; cutover documented.
- Security audit, SBOM, signing, release artifacts complete.
- `docs/provider-matrix.md` and the progress log below are current.

---

## 14. Decisions log

| Date | Decision | Status |
|---|---|---|
| 2026-12-05 | Rebuild v4.14.5; frozen design; stack approved | Accepted |
| 2026-12-07 | Scope widened to 9router under the v4 design; target workspace empty | Accepted |
| 2026-12-07 | Unified product (A), core-first scope, OH stack, exact OH shell | Default (no explicit answer) |
| 2026-12-08 | "Same style/UI/layout, more modern and flexible" = modernize system, not skin | Accepted |
| 2026-12-08 | No 9router imports/copies; learn → rebuild; open-sse lift withdrawn | **Hard rule** |
| 2026-12-08 | Consolidated reference stack + budgets committed | Accepted |
| 2026-12-08 | Single operator by default; 9router JWT/SAML/OIDC not ported | Default |
| 2026-12-08 | MITM/proxy/tunnels last phase; not launch blockers | Default |

---

## 15. Progress log

Append one entry per phase/PR: date, phase, what changed, gate results, open items.

- 2026-12-08 — Plan created; workspace empty; no code yet.
- 2026-12-08 — **P0 complete.** Workspace (pnpm 12, TS 5.9, Biome, CI), `packages/contract` (Zod 4 schemas + committed 107 concrete + 43 prefix surface snapshot), `packages/design` (verbatim v4 tokens + frozen hash `f5af8f27…`), `packages/state` (SQLite WAL + migrations 1–4, `node:test`), `apps/gateway` (Hono/OpenAPI, health, metrics, Host + Origin guards, 0600 dashboard-token publication, graceful SIGTERM), oracle/visual/guard tools. `pnpm verify` green; live smoke on 20241: health 200, evil Host 403, token 0600, clean stop. Next: P1 (crypto envelope → core repos → auth/routes → T1 adapter + chat path).
- 2026-12-08 — **P1 complete.** Crypto envelope (Argon2id with scrypt fallback, per-record DEK, AES-256-GCM, AAD binding, KEK rotation, 0600 keyfile); core repositories (API keys with SHA-256 hashes, connections, usage, spend, budgets, credential vault); gateway auth (bearer + dashboard token, viewer read-only), `/v1/keys`, `/v1/connections`, `/v1/usage`; providers package (OpenAI-compatible adapter, SSE parser, MapModelRouter); `/v1/chat/completions` JSON + SSE and `/v1/models`; budget refusal before dispatch; one usage row per request. `pnpm verify` green (52 tests) and an e2e mock-upstream smoke returned JSON, SSE, models and usage. Next: P2 provider registry + health; P3 dashboard shell.
- 2026-12-08 — **P2 registry slice + P3 shell.** Provider manifest schema/registry with 8 starter manifests (OpenAI, Anthropic, Gemini, Groq, DeepSeek, OpenRouter, Mistral, Ollama) and `/v1/providers` list/detail routes; dashboard app (React 19, Vite 8, Tailwind 4, React Router 7) with the v4 stylesheet copied verbatim, 252/76 px sidebar, 72 px opaque header, dark/light tokens, and Servers/Providers/API keys/Usage/Settings/About pages wired to the gateway. Production build: 90.4 KB gzip JS, 7.9 KB gzip CSS. Real Playwright screenshots (dark + light) captured under `docs/reports/dashboard-scaffold-2026-12-08/`. Next: full v4 page lift + visual gate; CLI launcher.
- 2026-12-08 — **P5 CLI complete.** Zero-dependency launcher (`apps/cli`) with `start/stop/restart/status/logs/token/version/help`, PID + health handling, 0600 token/PID files, and a bundled 0.98 MB gateway (`apps/cli/server/gateway.mjs`) built by esbuild; `pnpm verify` builds the bundle before tests so the lifecycle test runs the installed-package path. pnpm `allowBuilds` permits esbuild. Next: desktop shell, MCP/prompts depth, site.
- 2026-12-08 — **P5 desktop shell (scaffold).** Electron 45 main process with `app://omnihilbras` protocol (CSP, SPA fallback, static CORS), `utilityProcess` gateway supervisor with restart backoff and stable per-launch token, sandboxed preload bridge (token + gateway URL), tray menu, autostart toggle, clipboard/restart IPC, navigation guards. Xvfb smoke renders the full v4 shell against the embedded gateway (`DESKTOP_SMOKE_OK`, nav + gateway badge + connect card). Remaining for P5: electron-builder packaging, fuses, signing, updater wiring.
- 2026-12-08 — **P4 resource slice.** Prompts (versioned by name, one active), MCP server registry (stdio/http configs) and guardrail policies: Zod contracts, SQLite repositories, `/v1/prompts`, `/v1/mcp/servers`, `/v1/guardrails` routes with auth and tests. `pnpm verify` green (63 tests).
- 2026-12-08 — **P6 site + SEO.** Astro 5 static site (9 pages: home, about, docs, download, pricing, security, privacy, changelog, 404) using the frozen gold/cream tokens, canonical URLs, OG/Twitter, one JSON-LD graph, `robots.txt`, `llms.txt`, sitemap, and a `seo-check.mjs` gate wired into `verify` (canonical/H1/title/description/JSON-LD/noindex/sitemap). Lighthouse CI and Starlight docs remain.
- 2026-12-08 — **P7 v4 import.** `tools/migrate/v4.mjs` reads v4 `connections.json`, `secrets.key`, `secrets.enc` (scrypt + AES-256-GCM, AAD `omnihilbras-credentials-v1`), `api-keys.json` and `settings.json`, decrypts credentials and re-seals them with the v5 vault KEK, imports SHA-256 key hashes (budgets converted to micro-USD) and the enforcement flag. Dry-run supported; 3 tests.
- 2026-12-08 — **P7 9router import.** `tools/migrate/9router.mjs` reads `providerConnections`, `apiKeys`, `settings` and counts `combos`/`usageHistory`; plaintext 9router credentials are sealed with the v5 KEK, keys are stored as SHA-256 hashes with allowlists, settings land under `9router.settings`. Dry-run supported; 2 tests. Combos/usage import remain (no v5 tables yet).
- 2026-12-08 — **Status snapshot.** `pnpm verify` green: 77 tests (contract 10, state 1, crypto 8, core 9, providers 6, gateway 34, CLI 4, migrations 5), 9-page site + SEO gate, frozen design hash, no-9router guard. Implemented: foundation, encrypted core, chat/SSE/budgets/usage, provider registry, dashboard shell/pages, prompts/MCP/guardrails, CLI + bundle, Electron shell + Xvfb smoke, Astro site, v4 + 9router importers. Remaining: full v4 page lift/parity gate, native translators + 9router provider families, webhooks/batches/cache, desktop packaging/fuses/signing/updater, Starlight/Lighthouse, dual-run cutover.
- 2026-12-08 — **P4 pipeline slice.** Migration 5 adds webhooks, batches and cache entries. Webhook secrets are sealed with the vault KEK; batch input/output are JSON; cache entries support TTL and pruning. Zod contracts, repositories, `/v1/webhooks`, `/v1/batches`, `/v1/cache` routes and tests. `pnpm verify` green: 84 tests, 9-page site + SEO, frozen design hash, no-9router guard.
- 2026-12-08 — **Provider architecture decided and implemented.** No per-provider npm packages. `packages/providers` holds one manifest file per provider (`src/manifests/<id>.ts`), wire-family adapters (`src/adapters/`), and will hold dedicated executors one-per-family only when a wire cannot be expressed by the family adapter. A test enforces one manifest file per provider; `docs/provider-matrix.md` documents the rule. `pnpm verify` green: 87 tests.
- 2026-12-08 — **Anthropic Messages lane.** `POST /v1/messages` accepts the Anthropic request shape, translates system/tool_use/tool_result/tools/tool_choice to the internal OpenAI form, returns an Anthropic message (text + tool_use blocks, mapped stop_reason/usage) and streams `message_start` → `content_block_delta` → `message_delta` → `message_stop`. Usage is recorded on the same one-row-per-request path. `pnpm verify` green: 92 tests.
- 2026-12-08 — **Native Anthropic adapter.** OpenAI-shaped requests are translated to `/v1/messages` (system, tool_use/tool_result, tools/tool_choice, max_tokens default 4096), responses map back to content/tool_calls/usage, and the Messages SSE stream is parsed into OpenAI chunks (text deltas + streamed tool calls + final usage). Manifests carry a `wire` field and `createAdapterFor()` picks the family; the gateway selects it with `OMNIHILBRAS_PROVIDER_WIRE=anthropic-messages`. `pnpm verify` green: 95 tests.
- 2026-12-08 — **P5 desktop packaging.** `electron-builder.yml` (AppImage/deb, NSIS, dmg/zip), `executableName: omnihilbras`, dashboard/gateway/assets as extraResources, `afterPack` fuses (RunAsNode off, NodeOptions/inspect off, OnlyLoadAppFromAsar on; ASAR integrity on macOS/Windows), `electron-updater` check IPC. `electron-builder --dir` produced `release/linux-unpacked` and the packaged app passed the Xvfb smoke against its embedded gateway. Signing/notarization still needs certificates.
- 2026-12-08 — **P7 dual-run.** `tools/oracle/dual-run.mjs` starts the real v4 bundled gateway and the v5 bundle side by side and compares health, index, 404 envelope, `/v1/models`, foreign-Host rejection and CORS preflight. 11/11 matched after aligning the host rejection with v4 (`421 MISDIRECTED_REQUEST`, added to the contract as a 19th code). `pnpm oracle:dual`.
- 2026-12-08 — **P8 benchmark slice.** `tools/bench/gateway.mjs` (mock upstream + bundled gateway + autocannon): GET /health 7.9k req/s (p95 7 ms), POST /v1/chat/completions 925 req/s (p95 58 ms) on this host; the chat number includes the mock upstream and SQLite usage write, so it is not the routed-overhead budget.
- 2026-12-08 — **Real-data validation.** v4 dry-run against `~/.config/omnihilbras`: 48 connections, 47 credentials, 2 keys after fixing the vault filename (`secrets.enc.json`, not `secrets.enc`). 9router: 1 connection, 1 credential, 1 key, 15 usage rows. Both imported into throwaway copies; no live data written.
- 2026-12-08 — **Scoped dashboard completed.** `/v1/settings` (GET/PUT with restart flag), `/v1/routing` (connections + providers/models) and `/v1/logs` (usage-derived). Dashboard adds Models, Routing, Logs pages and a live Settings toggle; baselines for all 9 shipped routes in `docs/reports/dashboard-baselines-2026-12-08/`.
- 2026-12-08 — **Gemini native adapter + Responses lane.** Gemini `generateContent`/`streamGenerateContent?alt=sse` translation with tools, tool config, images, usage and function calls. `POST /v1/responses` translates Responses input/instructions/tools to chat and emits `response.created` → `output_text.delta` → `response.completed` events (text lane; tool streaming deferred). `docs/cutover-runbook.md` added.
- 2026-12-08 — **Upstream Responses wire.** `adapters/responses.ts` translates chat requests to `/responses` (instructions, input items, function calls/output, tools, max_output_tokens) and back; parses `response.output_text.delta`, `response.output_item.done` and `response.completed`. Selected with `OMNIHILBRAS_PROVIDER_WIRE=responses`. Provider suite now 20 tests.
- 2026-12-08 — **Provider breadth (manifest tier).** 23 manifests now, still one file per provider: added xAI, Moonshot, Zhipu AI, Together AI, Fireworks AI, Cerebras, Perplexity, LM Studio, vLLM, NVIDIA NIM, SambaNova, Hyperbolic, Nebius, Novita and DeepInfra as data-only OpenAI-compatible entries. `manifests/index.ts` lists all 17; no new packages, no new executors. `docs/provider-matrix.md` rewritten with the wire column and the data-only rule. Providers suite 20 tests green.
- 2026-12-08 — **Route lift (5 of the remaining 10).** `/v1/translators` now serves the implemented pair inventory (contract-tested). Dashboard adds provider detail (`/providers/:id`), Prompts, MCP, Translators and CLI tools; provider cards link to detail, nested routes keep the parent nav item active, and the header titles nested paths. Still unbuilt: MITM, proxy pools, tunnels, skills and token saver, which have no v5 backend yet. `pnpm verify` green: 110 tests (gateway 48).
- 2026-12-08 — **About page reads its own build.** Version, uptime, manifest count and wire families come from `/health` and `/v1/providers`; the page lists the five v4 surfaces (MITM, proxy pools, tunnels, skills, token saver) that v5 has no backend for, instead of linking to fake pages.
- 2026-12-08 — **Providers page lifted from v4.** The page now uses v4's composition: eyebrow header, four summary cards, search with model results, status filter chips, simple/advanced card modes, grouped sections with v4 labels, the v4 `ProviderCard`/`ProviderMark`/`Switch`/`Toast`/`Dialog` components, logos copied from `public/providers`, and the connect dialog. Card statuses come from saved connections plus manifest support; providers v5 cannot execute render `planned` with the reason. Added `buildRouterFromConnections` so a saved connection routes `<provider>/<model>`, the bare id and `*` (3 tests). Lesson recorded: freezing tokens and the shell is not enough — page compositions must be lifted, not rewritten.
- 2026-12-08 — **Providers parity pass (second round).** After a side-by-side capture against the v4 build, fixed the real differences: Simple card mode is the default again; planned cards are compact (reason moved to the accessible label, not a paragraph); the sidebar has the v4 search button + ⌘K palette and the full nav order with `soon` chips for the five unbacked pages; 27 further v4 API-key providers became manifest files (50 total) so "Connect" exists wherever v4 offered it. Captured with headless Chromium over CDP (no Playwright dependency) against both builds. The only remaining card difference is the 15 OAuth/web providers, which read "Not built yet" because v5 has no such executor.
- 2026-12-08 — **Provider detail for every provider.** `/providers/:id` now uses the v4 composition for all 78 catalog cards: back link, mark, name + API-keys link + status pill, description, free-tier line, risk notice, Overview/Usage tabs (real sub-route), Accounts card with per-account switch/delete and Add connection, Available models with search, Routing policy, Endpoint details. Unsupported providers render the same hero and state the missing executor instead of offering a dead button. Side-by-side captures saved in `docs/reports/providers-parity-2026-12-08/`.
- 2026-12-08 — **NVIDIA: the first real provider system.** Live-checked `https://integrate.api.nvidia.com/v1/models` (32 models, public). Discovered the seed model had been retired (`410 Gone` on `meta/llama-3.3-70b-instruct`) and that `/models` answers 200 without auth, so a models-only key check would report a bad key as healthy. Added `probe` to the manifest schema (`models` | `completion`) and NVIDIA now probes with a one-token completion. New `probeProvider` (timeout, https-or-loopback-only, verbatim errors) and `POST /v1/connections/:id/test`, which stores `verifiedAt`/`models` on the connection. Detail page grew a **Check key** action and shows "checked … · N models". Live proof: invalid key → `403 Authorization failed` from NVIDIA in 832 ms; tests 121 total (providers 24, gateway 55).
- 2026-12-08 — **Detail parity against the v4 build.** Captured `/dashboard/providers/nvidia` from the v4 dist and diffed: the shell title now names the provider ("NVIDIA / Provider connection details"), the hero has v4's three actions (Update models, Test account, Add account) on the right, a four-card summary strip (Accounts, Models, Latency, Credential check), the Accounts empty state is v4's dashed box with an action, Available models has v4's bordered search toolbar and description, and Routing policy shows Endpoint / Priority / Catalog / Credentials with the gold note. Both captures in `docs/reports/providers-parity-2026-12-08/`.
- 2026-12-08 — **Frontend ↔ server wiring.** New `GET /v1/system` (version, startedAt, uptime, pid, node/platform/arch, RSS/heap, listen host:port and counts from the same database). Desktop shell now reports lifecycle over the preload bridge — `serverStatus`, `startGateway`, `stopGateway`, `restartGateway` — with state/restart-count/lastError tracked in main and an intentional stop that no longer triggers the crash-restart loop. The Servers page was rebuilt against it: live state badge, real port, Start/Stop/Restart (desktop only, honestly disabled in a browser), memory/connections/providers/keys strip, the real client endpoint from the server, and runtime details. Screenshot in `docs/reports/servers-2026-12-08.png`.
- 2026-12-08 — **Browser sweep of all 15 routes.** Headless run captured `/`, `/providers`, `/providers/:id`, `/providers/:id/usage`, `/models`, `/routing`, `/keys`, `/usage`, `/logs`, `/settings`, `/about`, `/prompts`, `/mcp`, `/translators`, `/cli-tools`: zero console errors or exceptions; Servers page shows live state, port, memory, 50 providers, 1 key. Found one real defect the sweep exposed: the 27 pass-through manifests each carried a placeholder `auto` model, so Models listed 80 rows with duplicate ids. Manifests now declare `acceptsAnyModel` and carry no model rows; Models shows 53 real models across 50 providers (31 tool-capable), and cards/detail read `—`/`pass-through` instead of "1 models".
- 2026-12-08 — **Provider pages checked in the browser.** Swept `/providers`, `/providers/nvidia`, `/providers/vengetic`, `/providers/claude` and `/providers/nvidia/usage`: zero console errors, layout matches the v4 composition. Found that Nous Research, OpenCode Zen and OpenCode Go were still `planned` because their v4 auth label is "OAuth or API key" and the generator only matched exact "API key" — three manifests added (53 total). Pass-through providers now read `pass-through` instead of "0 models" in the summary and models header.
- 2026-12-09 — **Full v4 frontend lifted into v5.** `apps/dashboard` is now the v4 source, not a reimplementation: 19 pages, 26 components, the v4 stylesheet, router, provider catalogue (78 cards / 312 logos) and page chunks. `vite.config.ts` aliases `@omnihilbras/kernel-api/public` to a local `src/lib/kernel-public` (the v4 presentation helpers + provider manifest table), proxies `/v1`/`/health`/`/metrics` with the published dashboard token, and rewrites `/dashboard*` to `dashboard.html`. The client keeps every v4 function name and now handles 204 deletes and the v5 `{ key, secret }` creation envelope.
- 2026-12-09 — **Gateway compatibility layer.** `apps/gateway/src/v4.ts` projects SQLite rows into v4's `GatewayUsage` (totals, breakdown, cost, reliability, retention, by-key), `GatewayConnection`, `GatewayRoutingState`, `GatewayApiKey` and `GatewaySettings`. `apps/gateway/src/routes/compat.ts` adds the routes v4 had: `/v1/events`, `/v1/system/update|shutdown`, `/v1/health/:providerId`, virtual models, token-saver stats/analyze, the four operator stores, backup export/verify/import (scrypt + AES-256-GCM), `/v1/settings/require-api-key`, `/v1/spend`, OpenCode runtime, connection models/enabled/responsibility/resilience/check, provider strategy, guard/limits, and a named `NOT_SUPPORTED` for `/v1/oauth/*`. Migration 6 adds `api_keys.enabled|limits|updated_at`; `PATCH/DELETE /v1/keys/:id` and the v4 `{ keys, requireApiKey }` envelope land here. `/v1/usage` now answers both envelopes and `view=rows`.
- 2026-12-09 — **Proxy and projection fixes found by the sweep.** The E2E add-account flow answered `403 FORBIDDEN — The request Origin is not allowlisted`: the dashboard proxy rewrites `Origin` to the gateway's own origin, but the allowlist named only fixed ports. `defaultConfig` now always includes `http://127.0.0.1:<port>` / `http://localhost:<port>` plus 20337. A keyless provider (Ollama) stores no credential in v5, so the v4 detail page counted 0 accounts; `v4Connection(..., { keyless })` reports `hasCredential: true, credentialType: 'none'`, matching v4's `{ type: 'none' }` record without inventing a secret.
- 2026-12-09 — **Dashboard deployment + verification tools.** `tools/dashboard/serve.mjs` serves the built SPA on 20337 and proxies `/v1` with the token and a rewritten Origin; `tools/dashboard/smoke.mjs` sweeps all 19 routes over raw CDP (no Playwright dependency) and fails on page exceptions, console errors or `/v1` ≥400; `tools/dashboard/flows.mjs` drives add-account and create-key through the real UI. `pnpm dashboard:build|serve|smoke|flows`; `verify` now builds the dashboard. Results on the live stack: 19/19 routes clean, all flow checks pass, `pnpm verify` green (gateway 66 tests incl. 8 compat tests).
- 2026-12-09 — **Provider actions made real (NVIDIA end to end).** The router was built once at startup, so a key saved from the dashboard had no route and every model test answered `No provider is configured` until a restart; `MapModelRouter` now has `alias()`/`replaceWith()` and `createApp` rebuilds it in place after every connection mutation (save, probe, enabled, delete, model add/remove/refresh, backup import). v4-published ids are registered as hidden aliases (`nv/<model>` → `nvidia/<model>`), so the id the page copies resolves for a client. `GET /v1/health/:providerId` now performs a real probe with the first enabled account's credential (a successful check stores the catalog and rebuilds the router; a refusal returns `degraded` with the provider's words), which is what the page's Test account button calls. `POST /v1/connections/:id/models/refresh` reports a provider refusal as `PROVIDER_ERROR` instead of returning the old list under an "Updated" toast, and provider errors now carry the upstream body as `providerMessage` so a failed model test says why. `copyText` falls back to a selection copy when the async Clipboard API is refused. Three new gateway tests cover save→route→slug, live health pass/refuse, and refresh success/refusal; `pnpm verify` green, gateway 69 tests.
- 2026-12-09 — **Provider connections made fast.** Node's global fetch drops an idle socket after 4 s, so every dashboard probe paid a fresh TLS handshake. Added `packages/providers/src/http.ts`: one undici `Agent` (HTTP/2 where negotiated, `keepAliveTimeout` 65 s, 32 connections, 5 s connect timeout) used by the probe and every adapter, plus `OMNIHILBRAS_PROVIDER_HTTP2=0` as an escape hatch. The completion probe now fetches the catalog in parallel instead of after it. `GET /v1/health/:providerId` returns a check younger than 30 s without a provider call; the page's Test button passes `force=1`. Measured against NVIDIA on the live gateway: cold ~585 ms, warm forced probe ~330–470 ms (was ~740 ms every time), cached page-load check ~2 ms. New provider test proves two requests 5 s apart share one TCP connection. Fixed the CLI's zero-dependency esbuild bundle: undici's CJS `require('node:assert')` needed a real `require` in the ESM banner. `pnpm verify` green (providers 25 tests, gateway 69, CLI 4).
- 2026-12-09 — **OAuth providers: Kilo Code and Kiro sign-in.** The OAuth surface is no longer a blanket `501`. `packages/providers/src/auth/kilocode.ts` ports the custom device flow (the poll key is `code`, not `device_code`; 202/403/410/200), the profile organisation header and `/api/gateway/models`. `packages/providers/src/auth/kiro.ts` ports AWS IAM Identity Center's OIDC device grant (on-demand client registration, `device_authorization`, `token` pending/approved, refresh-token exchange). `apps/gateway/src/oauth-sessions.ts` holds short-lived sessions with a single-flight poll; `routes/oauth.ts` serves start/session for both plus Kiro import-token and api-key. Credentials are stored as `{type:'oauth', accessToken, ...}` sealed per connection — `credentialBearer`/`openConnectionCredential` make the router, probe and health use the access token, and Kilo's organisation header travels on the route. Manifests: 55 total, `kilocode` (modelsUrl + OpenAI wire) and `kiro` (`wire:'kiro'`, static catalog, `probe:'credential'`). `ProviderManifest` gains `modelsUrl` and the `credential` probe mode; `v4Connection` now reports the real `credentialExpiresAt`/`credentialType` instead of using the probe time as an expiry. Live proof: real Kilo grant `2D6X-R2W4` and Kiro grant `WXPJ-CCFR` displayed in the v4 dialogs, both polls returning pending. Kiro chat is the remaining gap (CodeWhisperer eventstream + refresh); the adapter answers a named 501. Tests: 6 auth primitives + probe `modelsUrl`/`credential` cases; `pnpm verify` green.
- 2026-12-09 — **Kiro inference: CodeWhisperer EventStream, live catalog, identity.** The named 501 is gone. `packages/providers/src/kiro/` now holds the whole wire: `eventstream.ts` (CRC32, incremental frames, bounds), `conversation.ts` (alternating turns, placeholders, tool-spec sanitization, one-to-one tool pairing, flatten-and-revalidate repairs), `request.ts` (model-id folding, `conversationState`, system folding, profile-ARN policy, `inferenceConfig`), `thinking.ts` (legacy prompt tags vs native Claude/GPT effort paths), `response.ts` (thinking-tag stripping, tool-fragment assembly, stop dispositions/merge, usage), `session.ts` (msg0 replay), and `executor.ts` (`q` → `codewhisperer` → `runtime`, auth-aware headers, 400-terminal fallback, refresh-once, bounded integrity retry). Identity is corrected: the OIDC issuer now matches the reference, sign-in resolves `profileArn` through `ListAvailableProfiles`, and the catalog is the live `ListAvailableModels` (per-credential 5-minute cache, 401 refresh) instead of the 11 static ids. `ProviderTarget` carries the OAuth credential and a gateway-supplied refresh callback that re-seals the new pair and rebuilds routing; `credential`/`authMethod`/`region` also appear on the v4 row. API-key sign-in validates against Amazon Q before saving, imported tokens use social refresh unless client credentials are supplied, and model refresh/test/health all ask the real catalog. Verification: 67 provider tests (codec, normalization, conversation repair, payload/thinking, response mapping, catalog 401, executor refresh/terminal 400, version feed) and 78 gateway tests, including a fake EventStream upstream proving non-stream, stream, the Anthropic Messages and Responses lanes, social sign-in, catalog refresh and provider-message surfacing; 19/19 dashboard routes and both UI flows still pass. Google/GitHub social sign-in uses Kiro's own device grant (`/oauth/device/authorization` + `/oauth/device/poll`, public client `kiro-cli`): the dialog shows a code, opens Kiro's approval page, and the same session poll that finishes Builder ID completes the connection — no `kiro://` redirect and no paste step. The dialog exposes all six methods. Browser verification against a fake upstream: the Kiro page listed 8 fetched models; the Add-account dialog showed Builder ID, Organization, Google, GitHub, Import Token and API Key; a Google sign-in completed from the displayed device code ("Signed in to Kiro with 8 models", 2 accounts); and a model Test produced a recorded successful Kiro request (usage row, 47 ms). Kiro's client-version gate is handled: the old `kiro-ide/1.0.0` User-Agent made inference answer "This version of Kiro is no longer supported." The client now reads `currentRelease` from `https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json` (6-hour cache, `OMNIHILBRAS_KIRO_IDE_VERSION` override, pin 1.7.2 offline) and sends `aws-sdk-js/3.0.0 KiroIDE-<version>` on both catalog and inference. Live check: the feed resolves 1.7.2, the connected Kiro Google account lists 30 models, and a real `POST /v1/chat/completions` (`claude-sonnet-4.5`, max_tokens 16) answered `pong` (`prompt_tokens` 4134, `completion_tokens` 1, finish `stop`). That is the first recorded live Kiro turn. `pnpm verify` green.
- 2026-12-10 — **Agent tool support audit.** All five wire families translate tool definitions, tool results and `tool_choice`: OpenAI-compatible passes them through, Anthropic maps `tools`/`tool_choice`/`tool_use`/`tool_result`, Gemini maps `functionDeclarations`/`functionCallingConfig`/`functionResponse`, Responses maps `tools`/`function_call`/`function_call_output`, and Kiro builds `toolSpecification` with the canonicalizer. Two real gaps were fixed in the gateway lanes: `POST /v1/messages` with `stream: true` emitted only text and always `end_turn` (now emits thinking blocks, `tool_use` blocks with `input_json_delta`, multiple tools by index, and `stop_reason: tool_use`/`max_tokens`), and `POST /v1/responses` with `stream: true` dropped function calls (now emits `response.output_item.added`/`function_call_arguments.delta`/`done`/`output_item.done` and includes `function_call` items in `response.completed`). Kiro's manifest now advertises `tools`. 50 of 55 manifests declare `tools`; `hyperbolic`, `lmstudio`, `ollama`, `perplexity` and `vllm` do not (model-dependent for the local runtimes, no function calling on Perplexity), and tool requests are not pre-blocked by that flag — the upstream answer is the authority. Outbound MCP tools are still not injected into chat; only the server registry/test routes exist. New fake-EventStream gateway tests prove a Kiro tool call becomes an Anthropic `tool_use` block and a Responses `function_call` item over SSE. Live proof against the connected Kiro Google account: a chat with a `lookup` tool returned `tool_calls: [{name:"lookup", arguments:"{\"q\":\"x\"}"}]`, `finish_reason:"tool_calls"`; replaying that call with a `tool` result `value-42` and asking for it returned `value-42` (`finish_reason:"stop"`). `pnpm verify` green (providers 67, gateway 78).
- 2026-12-10 — **Outbound MCP tools and Kiro `tool_choice`.** `apps/gateway/src/mcp.ts` is a real MCP client now, not just a registry. It speaks newline-delimited JSON-RPC to stdio children (absolute command, `shell:false`, isolated env, timeout, stderr diagnostics) and Streamable HTTP (POST + SSE `data:` frames, `mcp-session-id` capture), runs `initialize` → `notifications/initialized` → paginated `tools/list` → `tools/call` (protocol `2025-06-18`), enforces the `tools.allow`/`tools.deny` policy, qualifies names as `mcp__<server>__<tool>` (≤64 chars, hash suffix on collision), bounds results to 64 KiB and caps agent loops at four rounds. Enabled servers' tools are injected into every chat request unless `tool_choice:'none'`; the model's calls are executed and appended as assistant + `tool` messages before the next round. `completeWithMcp` covers JSON, `streamWithMcp` buffers intermediate tool rounds and streams only the final answer (falling back to a non-stream completion after the round cap). The same wrappers are wired into `POST /v1/chat/completions`, `/v1/messages` and `/v1/responses`, so Anthropic and Responses clients get MCP tools too; `/v1/mcp/servers/:id/test` now performs a real handshake and persists `connected`/`toolCount`/`lastError`, so the page badge survives a reload. Kiro has no wire `tool_choice` field, so `packages/providers/src/kiro/request.ts` implements the three guarantees as a policy line on the current turn: `none` withholds the specs and forbids calls, `required` demands at least one call, and a named function is resolved through the sanitized-name map. `lmstudio`, `ollama` and `vllm` now declare `tools` (model-dependent pass-through); only `hyperbolic` and `perplexity` remain non-tool manifests. New stdio MCP fixture and four gateway tests cover discovery, execution, both loops and the error path; `pnpm verify` green (providers 70, gateway 82).
- 2026-12-10 — **All file types on every wire; OpenRouter checked.** The chat contract now carries `image_url`, `file` (filename + `file_data` data URL / HTTP URL / `file_id`), `input_audio` (base64 + format) and `video_url` (URL or data URL, optional Gemini `processing`), and Responses input items accept `input_image`/`input_file`/`input_audio`/`input_video`. OpenAI-compatible providers receive the parts unchanged, which is exactly OpenRouter's documented shape: PDFs as `file` data URLs, audio as `input_audio`, video as `video_url`, images as `image_url`. The Anthropic translator maps documents to `document` blocks (base64, text/plain and URL sources), images to `image`, and replaces audio/video with a visible text note because Messages does not carry them; Gemini maps data URLs to `inlineData`, audio/video URLs to `fileData`, and PDFs to `inlineData`; the Responses wire emits `input_image`/`input_file`/`input_audio`/`input_video`, and its inbound lane preserves the same items. Kiro keeps images (base64) and names other media in text. OpenRouter was checked live: `GET https://openrouter.ai/api/v1/models` returns 475 models — 349 image, 199 file, 118 video, 54 audio — and the manifest now declares `vision`/`files`/`audio`/`video`. Its `/models` is public, so the manifest switched to a one-token completion probe (`openai/gpt-4o-mini`) so a bad key cannot look healthy. Tests: PDF document inbound, PDF/audio/video outbound on Anthropic and Gemini, all five parts through `/v1/responses` in both directions, and a gateway test proving the OpenAI-compatible lane forwards the array untouched. `pnpm verify` green (providers 74, gateway 83).
- 2026-12-10 — **OpenAI Codex provider; AgentRouter and apmix repaired.** Codex is now a sixth wire. A ChatGPT-subscription OAuth (PKCE, public Codex CLI client `app_EMoamEEZ73f0CkXaXp7hrann`, fixed `http://localhost:1455/auth/callback`, `%20`-encoded scope) starts a short-lived loopback listener in the gateway, validates `state`, exchanges the code as a form, and reads `chatgpt_account_id`/plan/email from the id token; refresh is JSON, rotates the refresh token, and is persisted through the router callback. The adapter talks to `https://chatgpt.com/backend-api/codex/responses` with `originator: codex_cli_rs`, `codex_cli_rs/<version>`, `session_id` and `ChatGPT-Account-ID`, forces `stream:true`/`store:false`, injects default instructions, maps reasoning effort/summary and `reasoning.encrypted_content`, strips `\p{...}` tool patterns Codex cannot parse, and moves tools/instructions into the `additional_tools` prefix for Lite models. The manifest carries the CLI's 20 published model ids (variants map upstream; extended-context/review ids resolve). The existing v4 Codex dialog is wired by `POST /v1/oauth/codex/start` + `GET /v1/oauth/codex/session/:id`; a live smoke bound 1455, rejected a fake code against the real token endpoint, surfaced OpenAI's error in the session and closed the port. `OMNIHILBRAS_CODEX_CLIENT_ID` overrides the default public client. **AgentRouter** was misconfigured as OpenAI-compatible `/chat/completions`: it is a coding-client gateway that rejects clients not claiming to be the Claude CLI, and its models accept only the OpenAI Responses lane (it answers `/chat/completions` with "use /v1/responses"). It now uses `wire: 'responses'` plus the full Claude CLI fingerprint headers; the gate passes, the catalog lists two models, and a live turn reaches the provider (the free account then answers its own 429 token-rate-limit, not a gateway error). **apmix** publishes an empty `/v1/models` (its real shape is `{"object":"list","data":[]}`) and was unreachable by name because pass-through providers only had the global `*`; `provider/*` wildcards now route `apmix/<model>`, and a live turn reaches the provider (the key is Free-plan, so Pro models answer `model_not_in_plan`). Tests: Codex request/Lite-prefix/auth/refresh/adapter (6), provider registry exception, router wildcard filtering. `pnpm verify` green (providers 80, gateway 83).
- 2026-12-10 — **Provider feedback round: apmix catalog, OpenRouter save, Codex live models, Kiro renewal, Nous sign-in.** apmix publishes no API rows (`/v1/models` is an empty list), so its manifest now carries the 58 documented model ids and a models probe falls back to them when the provider returns none; the connection refresh reports all 58. OpenRouter's Add-key button was posting the v4 `PUT /v1/connections/:providerId` without `endpoint`, which the compat schema rejected with "expected string"; `endpoint` is now optional (defaulting to the manifest base URL) and the key flow stores `proxyPool`/`modelPolicy` and an `api-key` auth type. Browser-verified: Check reports OpenRouter's own invalid-key message and Save closes the dialog and persists the account. Codex now reads its **per-account** catalog from `/backend-api/codex/models?client_version=…` on sign-in and on Update models, persists only the accessible ids and their `use_responses_lite` flags in `modelMeta`, and the adapter shapes the request from that flag. The connected free account lists 5 models (all Lite); testing `gpt-6.1-sol` before the change returned "model is not supported when using Codex with a ChatGPT account", while `codex/gpt-6-luna` and `gpt-5.6-luna` now reach the provider (the account's own `usage_limit_reached` 429 is the remaining limit). Kiro access tokens are renewed five minutes before expiry on chat and catalog reads, the new pair is persisted, and `kiroTokenExpiry` derives an expiry from the JWT when `expires_in` is absent; the live connection renewed from an expired state and now reports 30 models with a stored expiry. **Nous Research** gains its Portal OAuth device flow (`hermes-cli`, `inference:invoke inference:mint_agent_key`): start/session routes, agent-key minting, refresh-token renewal and API-key co-existence (`authModes: ['oauth','api-key']`). The OpenAI-compatible adapter now renews a 401/expiring OAuth credential through the router callback and retries once, which the live Nous connection used: `nous/upstage/solar-mini-4-5:free` returned `pong`, and the connection moved from expired to valid with a stored expiry. New tests: Codex account catalog + Lite, Nous device start/pending/connected/refresh. `pnpm verify` green (providers 84, gateway 83).
- 2026-12-10 — **Multi-account routing, Codex Test, and the coding-tool OAuth cards.** `MapModelRouter` now stores a list of routes per model: a second connection of the same provider joins the route, requests start round-robin, and the adapter wrapper fails over to the next account on 401/402/403/404/408/425/429/5xx with a per-connection cooldown (a stream may only fail over before its first chunk). Codex `/v1/health/:providerId` now uses the catalog reader, so Test account reports the account's **5 accessible models** instead of the 20-model static list. A custom-endpoint manifest (`openai-compatible`) completes the API-key group, and routing now uses the connection's saved `endpoint` over the manifest placeholder. The OAuth group loses the generic `claude` card (only Claude Code remains). Eight cards became real providers through one descriptor engine: **Cline**/**ClinePass** (authorization code, base64 token blob or HTTP exchange, loopback callback), **CodeBuddy China/Global** (POST state → approval URL, poll `GET token?state`, pending code 11217), **MiniMax Code China/Global** (device code + PKCE, user-code polling fallback), **Kimi Code** (device code with `X-Msh-*` headers) and **Claude Code** (claude.ai PKCE → Anthropic OAuth bearer with the Claude CLI fingerprint). The generic gateway routes implement device/poll sessions and ephemeral loopback callbacks that exchange, seal and save the connection; refresh uses each provider's endpoint through the router callback. Live starts: MiniMax code `64TY-9VGF`, Kimi code `4T9H-YEZ`, CodeBuddy CN/global login URLs, Cline and Claude Code callback URLs on ephemeral ports. Tests: 89 provider (rotation failover + descriptor starts/polls/exchanges), 83 gateway. `pnpm verify` green.
- 2026-12-10 — **Provider error system, Kimi (Global) and real Cline catalogs.** The flat `PROVIDER_ERROR` envelope gained a normalized classification: `packages/providers/src/errors.ts` maps status + body + `Retry-After` into `auth`, `permission`, `rate_limit`, `quota`, `model_not_found`, `not_found`, `context_length`, `content_filter`, `bad_request`, `overloaded`, `timeout`, `network`, `server` or `unknown`, with a hint and `retryAfterMs`. The envelope now carries `providerCode`, `providerDetail` (the provider's own code, e.g. `invalid_api_key`), `hint`, `retryAfterMs` and a clean `providerMessage` instead of raw JSON; `/v1/chat/completions`, `/v1/messages`, `/v1/responses` (JSON and SSE error events), connection Check/Test, `/v1/health/:providerId` and the dashboard's error class all use it. Recorded live: an OpenRouter Check with a bogus key returned `providerCode:"auth"`, `providerMessage:"User not found."` and the re-sign-in hint. Added **Kimi (Global)** (`kimi-global`, `https://api.moonshot.ai/v1`) as the global counterpart to China's `kimi-code`, with its dashboard card (66 manifests). Cline and ClinePass now read their live catalog on sign-in and Update models: Cline merges `/api/v1/models` with the recommended feed's `free[]`, ClinePass merges `cline-pass/*` with the feed's `clinePass[]`, both send the WorkOS `workos:` JWT prefix (never to `clp_` API keys) and the full client fingerprint on inference, and an empty live read keeps the saved/static list instead of zeroing the card. Recorded live against the saved accounts: Cline **245 models**, ClinePass **8** (previously 0). `pnpm verify` green.
- 2026-12-10 — **"The provider stream failed." diagnosed and fixed.** Three defects behind the generic sentence: (1) coding agents render only `error.message`, so the enriched `providerCode`/`hint`/`providerMessage` fields were invisible — the message itself now leads with the cause, e.g. `The provider stream failed. (402 quota): insufficient balance (1008) (insufficient_balance_error)`, and both JSON and SSE lanes (chat, messages, responses) compose it the same way; unexpected internal stream errors now include the thrown message. (2) Cline wraps every non-stream completion in `{"data": {choices…}}`, which the OpenAI-compatible adapter read as "provider returned no choices" — it now unwraps `data` for JSON and SSE chunks (recorded live: `cline/cline-free/nemotron-3.5-super-vl` non-stream returns `OK`; streaming with tools was already working). (3) Providers can report a failure inside an HTTP 200 — JSON `{error}` or an SSE `data: {"error":…}` event (OpenRouter/Cline style) — which yielded empty chunks instead of an error; the adapter now throws `ProviderRequestError` with the provider's status/code, so failover and the error envelope see it, and the stream reader is cancelled on error/early DONE. Live findings in the saved accounts: MiniMax Code (Global) is out of balance (402), ClinePass has no `cline-pass/*` entitlement (403 `ENTITLEMENT_ERROR`), and both now say so. `pnpm verify` green.
- 2026-12-10 — **Kimi Code (Global) OAuth, measured usage page, streaming audit.** The `kimi-global` API-key card was a duplicate of `kimi` (`api.moonshot.ai`) and has been removed; the request was the **global Kimi Code subscription**. New descriptor `kimi-code-global` uses the same device flow and client id against `auth.kimi.ai`, serves `https://api.kimi.ai/coding/v1` with the Anthropic wire, and renders as an OAuth card beside `kimi-code` (now labelled China). Recorded live: start returns `https://www.kimi.ai/code/authorize_device?user_code=…`; registry is 66 providers. The Usage page was exercised in a real headless browser across all four tabs (Overview, Providers & models, Reliability, Requests): every figure reads from a SQLite record, and the review found one real defect — a network failure recorded status `0`, which `outcomeOf` rendered as **success**; `0` is now a failure and a client disconnect records status `499`/`cancelled`. Failed requests now persist `{errorCode, errorMessage, providerDetail, status}` in `usage.meta` and the Requests table shows the provider's sentence under the outcome (live: quota → "insufficient balance (1008)"). Streaming audit across 29 saved providers: the shared adapter now wraps fetch/read failures in `ProviderRequestError` with the underlying cause (connect timeout, socket reset), retries status `0` across accounts, maps `410 Gone` to `model_not_found` (NVIDIA retirement), and the connect budget rose 5 s→15 s (Groq failed at 5 s, answers in ~1.2 s at 15 s). Remaining audit refusals are account/model states, now named: ClinePass entitlement 403, MiniMax balance 402, Kimi Code (China) stale 401, TokenRouter quota 403, TokenHarbor revoked key, Vengetic plan, Nous balance, Tiarina Cloudflare HTML, apmix host unreachable from this machine, plus two slow models. `pnpm verify` green.
- 2026-12-10 — **Kimi Code (Global) Add account enabled; usage cache/cost modelled.** The card was in the OAuth group but the dashboard keeps explicit sign-in allowlists (`oauthProvidersWithFlow`, the connect dialog's device-flow set); `kimi-code-global` was missing from both, so Add account stayed disabled. Added there, to the provider-slug map (`kcg`) and the logo map; headless browser check now shows both Add account buttons enabled on `/dashboard/providers/kimi-code-global`. Usage now models cache and cost the way the reference does: `usageSchema` carries `cache_creation_tokens`, migration 7 adds `usage.cache_write_tokens`, and the adapters canonicalize the three provider conventions (OpenAI `prompt_tokens_details.cached_tokens`/Responses `input_tokens_details`, DeepSeek `prompt_cache_hit_tokens`, Anthropic's separate `cache_read_input_tokens`/`cache_creation_input_tokens` folded back into a cache-inclusive prompt; Gemini `cachedContentTokenCount`; Kiro metrics). `packages/providers/src/pricing.ts` prices list rates in $/1M for Claude/GPT/Gemini/DeepSeek/Kimi/GLM/Qwen/MiniMax/Grok/Mistral, with free namespaces/suffixes at $0 and unknown models unpriced; the gateway records `cost_micro_usd` at request time using the cache-aware formula (full-rate input = prompt − cache read − cache write; reasoning charged once) and a startup backfill prices rows written before it existed. Recorded live: a second identical OpenRouter request reported `cached_tokens: 884` and the Usage page shows **884 read / 0 write · billed at cache rates**; a Mistral request cost 15 µUSD; after backfill, 145 priced / 50 unknown-model rows and Est. cost $0.1436. The expensive one: requests with no token usage are no longer counted as "unpriced". `pnpm verify` green (providers 118, gateway 83).
- 2026-12-10 — **HTTP/2 `GOAWAY` stream failures fixed at the pool.** Some providers answered `The provider stream failed. (0 network): fetch failed: HTTP/2: "GOAWAY" frame received with code 0` — undici does not retry a request when a provider edge closes its HTTP/2 session (common on Cloudflare-style edges and when an idle h2 session outlives the server's limit), so a request the provider never saw was reported as a network failure. `packages/providers/src/http.ts` now keeps a second HTTP/1.1 pool: when a request fails **before a response exists** with GOAWAY/REFUSED_STREAM (message or cause chain), it pins that origin to HTTP/1.1 for a 5-minute cooldown (`OMNIHILBRAS_PROVIDER_HTTP1_COOLDOWN_MS`) and retries the request once over HTTP/1.1; later requests go straight to the pinned pool, so only the first retry pays a handshake. Unrelated network errors are not retried, and an error after headers remains a stream error (retrying there could bill or generate twice). Env `OMNIHILBRAS_PROVIDER_HTTP2=0` still forces HTTP/1.1 globally. New tests stub fetch and prove the retry, the dispatcher switch, the pin, and that ECONNRESET is not retried; live streams after the change through Groq, OpenRouter, Mistral, Cline and Kilo Code all returned 200. `pnpm verify` green (providers 121, gateway 83).
- 2026-12-10 — **OpenCode Console implemented.** Console is an OAuth device provider (`console.opencode.ai`, `client_id: opencode-cli`, `supports_org_scope: true`), not a key: an API key is refused by every lane. The sign-in asks for a device code, shows `https://opencode.ai/console/device?user_code=…`, polls the same host (pending is HTTP 400 `authorization_pending`/`slow_down`), then reads `/api/user` and `/api/orgs` and scopes the session to the first workspace alphabetically — the one the OpenCode client picks. `packages/providers/src/opencode-console/console.ts` owns the host, org header (`x-opencode-org-id`; the config read uses `x-org-id`), `/api/config` lane map and the `/api/v2/config` entitlement view (a `disabled` model is not offered). `adapters/opencode-console.ts` switches per request: paid OpenAI lane → the OpenAI-compatible adapter, paid Anthropic lane → the Anthropic adapter, Google GenAI lane → an explicit 501, and `-free` models → the Zen free lane with its measured request contract (streamed body, non-empty tool declaration, `ses_` session header, `opencode/1.18.31` UA, `tool_choice: auto`); non-stream calls aggregate that stream and keep tool calls. Catalog reads happen on sign-in and Update models; token refresh uses the same device-token path with `grant_type: refresh_token`, preserving the org. Added to the adapter factory by provider id, the router credential/org-header mapping and the refresh branch. Recorded live: provider count **67**, start returns `https://opencode.ai/console/device?user_code=RMQP-MTLH&client_id=opencode-cli`, the session polls `pending`, and the dashboard shows both Add account buttons enabled. A full sign-in still needs a Console account. `pnpm verify` green.
- 2026-12-10 — **Provider connection and testing speed.** Test all was reading `/health`, which carried no probes, so it reported "0 of 0" without testing anything. New `POST /v1/connections/probe-all` probes every enabled connection **in parallel (10 at a time, 20 s bound per probe)** and returns one result per account; the dashboard's Test all consumes it, merges per-provider health and names refused providers. `/health` now answers from stored probes instead of probing live (**14 ms with 32 providers**, previously a page-load probe per provider), and a passive `/v1/health/:providerId` check stays fresh for five minutes instead of 30 s (the Test buttons still pass `force=1`). The shared provider pools keep idle sockets for two minutes instead of 65 s, so a test → page → test sequence reuses TLS; a server that closes sooner is handled by the HTTP/1.1 GOAWAY fallback. Measured live: 36 saved connections probed in **10.8 s** with 32 accepted and 6 catalog checks served from the five-minute cache while refreshing in the background (previously sequential and unbounded; the slowest single probe is an 8 s unreachable host). Catalog providers are scheduled first so their multi-second reads overlap the key probes. New gateway test covers two accounts in one bulk call. `pnpm verify` green (providers 125, gateway 84).
- 2026-12-10 — **PDF attachments now reach models that accept them.** The client was extracting the PDF locally because `/v1/models` returned only `{id, capabilities:['chat','streaming']}` — no `architecture`, so OpenRouter-style clients (Cline, Roo) treated every model as text-only. The gateway now keeps the per-model facts a catalog publishes: `probe.ts` parses `architecture.input_modalities`/`output_modalities`, context/output limits, pricing and `supported_parameters`, and every probe save path persists them into the connection's `modelMeta` (`persistModelMeta`); OpenCode Console's `/api/config` modalities are stored too. `/v1/models` emits OpenRouter-shaped metadata (`architecture`, `modality`, `context_length`, `top_provider`, `pricing`, `supported_parameters`), using the catalog when present and otherwise the provider's wire — Claude/Claude Code `text+image+file`, Gemini adds audio/video, OpenAI/Codex `text+image+file`, Kiro/miniMax/Kimi Code `text+image`, OpenRouter from its live metadata (169 file-capable models). Recorded live: the metadata advertises `openrouter/meta/muse-ember-1.1:free` as `text+image+file`, and a real generated PDF sent through the gateway reached OpenRouter, which answered `402 … requires at least $0.50 in balance for files` — the file was delivered; the refusal is the account's balance, not a dropped attachment. `pnpm verify` green (providers 125, gateway 84).
- 2026-12-10 — **Provider quota tracker, real Test account, sidebar groups, MiMo card.** `GET /v1/connections/:id/quota` is implemented (was 501). It reads the provider's own meter for Codex (`backend-api/wham/usage`: session/weekly percentages, plan, reset), Kiro (`getUsageLimits`: breakdown used/limit), Cline/ClinePass (`users/me/plan/usage-limits`: five-hour/weekly/monthly) and Kimi Code (`/coding/v1/usages`), and otherwise reports the gateway's own **measured** 24-hour use for that connection — requests, tokens, list-price cost, and quota refusals — clearly labelled `source: gateway`, never as a provider figure. The provider Usage tab now opens on the first account so its allowance is visible, and the quota panel renders measured-use rows without a bar when no limit exists. **Test account** was answering from the stored sign-in: credential-mode OAuth providers returned healthy without a request. A forced test now probes the model catalog with the credential (Bearer for OAuth, `x-api-key` otherwise), so it makes a real request; a stale Kimi token now reports 401, Cline reports 362 models, and MiniMax's unrouted catalog is reported instead of a fake pass. Sidebar reorganized into **Workspace / Insights / Tools / Network / System** (Servers, Providers, Models, Routing, API keys · Usage, Logs, Token Saver · Prompts, MCP, Translators, CLI tools · MITM, Proxy pools, Tunnels, Skills · Settings, About). MiMo's card is titled **MiMo Code** and carries its committed `mimo-free.png` logo. `pnpm verify` green (providers 125, gateway 85).
- 2026-12-10 — **Paged long lists, real skills store, MCP re-check.** Long pages no longer require one long scroll: Providers cards paginate 24 at a time (grouped pages, `1–24 of 71`), a provider's model list paginates 24 (`1–24 of 30` on Kiro; cline/kilocode catalogs were already bounded and are now paged too), Prompts 10, operator record pages (Skills/MITM/Proxy pools/Tunnels) 25, and MCP servers 8; Logs already had its own pagination and the Usage Requests table keeps 10. A shared `usePagedList` + `PaginationBar` keeps the counter and buttons identical everywhere, and a shrinking filter pulls the page back into range. **Skills** is no longer an empty placeholder: `/v1/skills` now stores the v4 record shape in the settings store with GET list/detail, POST, PUT/PATCH and DELETE (validated ids, 409 on duplicate), so the page lists real records and backup/restore has a source. **MCP** re-checked end to end with the real stdio fixture: create `echo-smoke` → test returns `{ok:true, latencyMs:80, tools:[{name:"echo"}]}` → the server list persists `tools:["echo"]` → the dashboard renders it. Smoke records were removed after the check. `pnpm verify` green (providers 125, gateway 85).
- 2026-12-23 — **Account routing between a provider's accounts fixed (5.7.0).** `MapModelRouter` ignored the saved per-account `priority` (rotating round-robin over every account of a route) and nothing read the strategy setting `PUT /v1/providers/:id/strategy` wrote (`v4.strategy.<providerId>`), so "Follow priority", "Take turns (round-robin)" and "Fastest measured account" behaved the same. Priority now leads (lowest number first, rest are ordered fallbacks; v4 `quotaTier` paid/cheap/free still sorts ahead when present); the saved strategy decides only how equal-priority accounts share the leading band (round-robin takes turns, fastest orders by measured request latency with unmeasured last); the router loads the strategy at build time and the strategy route triggers `onChanged`; successful requests record an EWMA round trip per connection exposed as `latency` in `/v1/routing`; failover now updates the outer target to the account that actually answered (usage row `connection_id`, response `connection`, cost) and records `meta.attempts` + `meta.path`; mid-stream failures keep the serving account with an error entry; v4's rotation rules apply (account-restricted wording stops rotation, quota wording on 400/422 rotates, plain 400/422 does not, 401 still rotates to a sibling with its own credential); `/v1/models` resolves with `preview: true` so listing does not advance rotation; dashboard strategy copy/toast corrected. Tests: 204 provider, 173 gateway; `pnpm verify` green.
- 2026-12-24 — **Pinned-account failover + unique account names (5.7.1).** The provider page's model Test pins the row it belongs to via `x-omnihilbras-connection`; `MapModelRouter.resolve` narrowed to that single account, so when account 10 of a provider refused the error surfaced while account 11 sat idle — v4's routing engine had fixed this ("a pinned account is a preference, not a fence") and the v5 port lost it. The pin now ranks the named account first and keeps its siblings behind it; a pin that names no account of the provider still answers no route. Also: account names are unique per provider (case/whitespace-insensitive) — `PUT /v1/connections/:providerId` and `POST /v1/connections` answer 409 CONFLICT when an existing account already carries the name, a rename onto a sibling is refused, an unnamed save gets `Provider (2)`, and OAuth sign-in labels auto-uniquify (`uniqueConnectionName` in `packages/core/src/connections.ts`). Rebuilt `apps/cli/server/gateway.mjs` so the bundled `VERSION` is 5.7.1 (5.7.0's bundles embedded 5.6.0). Tests: providers 206, gateway 177, core 13; `pnpm verify` green.
- 2026-12-24 — **Security remediation 5.8.0 (audit 2026-12-24).** The self-audit of 5.7.1 found that `operator` (the default role for a dashboard-created key) was owner-equivalent on every control-plane route, that per-key limits were stored but never enforced, and that dollar budgets were checked against a `spend_entries` ledger nothing wrote. Fixed as one release: `ROUTE_POLICY` in `apps/gateway/src/auth.ts` classifies every authenticated route (owner / operator / viewer, unclassified = owner-only, enforced by `route-policy-coverage.test.ts`), handler-level `requireOwner` across backup, settings, shutdown, connections, OAuth, skills, virtual-models, operator stores, prompts/guardrails/webhooks/batches/cache and existing keys/MCP; credentials sealed with an endpoint binding hash (`credentialEndpointHash` in `packages/core/src/vault.ts`) and `PUT /v1/connections/:providerId` refuses an endpoint change without a new key; `PUT /v1/settings/token-saver` dedicated route + unknown settings keys rejected + Headroom loopback/https-only with metadata hosts refused; key limits enforced (`expiresAt` 403, `rpm`/`tpm` 429 rolling windows, `allowedModels`/`allowedProviders`/`allowedRoutes` 403 `POLICY_DENIED`); `recordUsage` settles priced rows into `spend_entries` (idempotent), migration 12 backfills history and adds `api_keys.budget_period`, `evaluateBudget`/`/v1/spend` share the day/week/month/total window (key's stored period wins); backup carries `budget_period`; README role table, backup docs, quickstart, CHANGELOG 5.8.0. Tests: gateway 191, core 16, state 2, providers 206, token-saver 48, desktop 22, contract 13, crypto 8, cli 4 (0 fail); `pnpm verify` green; live PoC rerun on an isolated 5.8.0 bundle: operator 403 on backup/settings/connections/shutdown, owner endpoint change without key 400, expired key 403, `allowedModels` 403, `rpm:2` 429, priced gpt-4o budget 200→402 with usage=spend_entries=35 µUSD, metadata Headroom health refused. Breaking: operator keys lose admin; partner audit artifacts at `artifacts/security-audit-2026-12-24/`.
