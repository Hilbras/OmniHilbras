# Changelog

## 5.13.0 — 2027-01-02

Smart routing & combos (plan WS-B): a smart combo strategy with sticky sessions, capability-aware
member ordering, tool-history flattening, a model catalog store with aliases and custom models,
rich `/v1/models/info`, and the `xai` alias for the existing Grok manifest.

- **Smart combo (`strategy: 'smart'`).** A user-created virtual model lists member models in
  `targets` and a small classifier in `brain`; the classifier picks the member for the turn and a
  sticky session (keyed by the conversation id or opening hash, 2 h TTL, 5000 entries) keeps the
  choice for prompt-cache warmth. `smartPolicy` is `smart` (switch at `confidenceThreshold`,
  default 0.8), `strict` (choose once, then lock without calling the classifier), `per-turn`
  (re-evaluate every turn, no stickiness) or `smart-switch-N` (switch only at N% confidence).
  Unknown choices, classifier failures and low first-turn confidence fall back to priority order
  with `routerFallback` metadata; a tool-loop continuation reuses the sticky member; a failed
  chosen member clears its sticky session. New `apps/gateway/src/smart-router.ts`.
- **Capability-aware member ordering.** Hard modalities (vision, PDF, audio, video — read from the
  current user turn only) and the soft `search` capability float capable members ahead in a stable
  sort; no member is ever dropped. New `apps/gateway/src/combo-order.ts`.
- **Tool-history flattening.** A member whose catalog explicitly states no tool support receives
  the request with `tools`/`tool_choice` stripped and tool turns rewritten as prose
  (`[Called tools: …]`, `[Tool result: …]`). New `apps/gateway/src/tool-history.ts`.
- **Model catalog.** `GET`/`PUT /v1/models/catalog` (owner) stores model aliases, custom model
  descriptors (name, capabilities, context length, input modalities) and disabled ids. Disabled ids
  are hidden from `/v1/models` and refused by routing (including qualified ids and `provider/*`
  wildcards); aliases and custom ids resolve like routes and are listed with their overlay. New
  `apps/gateway/src/model-catalog.ts` and `routes/compat/model-catalog.ts`.
- **`/v1/models/info`.** `GET /v1/models/info` and `GET /v1/models/info/<model id>` return the
  descriptor plus serving provider, connection and live availability (`{ cooling, reason?, until? }`).
- **Provider id parity.** The `grok` manifest now answers to `xai` (9router's id; v4 connections
  were already migrated to `grok`).
- **Refactor.** Shared virtual-model helpers extracted to `virtual-shared.ts`,
  `virtual-dispatch.ts` and `virtual-decision.ts` so `auto-router.ts` keeps shrinking instead of
  growing.
- Tests: gateway 239, providers 224 — all green; typecheck, lint, sizes, contract, design hash,
  guard green.

## 5.12.0 — 2027-01-01

Reliability pack (plan WS-A): empty-stream failover, bare-id ownership for every provider prefix,
a model-availability endpoint, an adaptive model-test timeout, and capability fidelity in
`/v1/models`.

- **Empty-stream failover.** A provider that answers 200 and ends without ever emitting a visible
  delta (Gemini `MALFORMED_FUNCTION_CALL`, an aborted generation, a relay dropping the turn) used
  to look like a successful turn. The rotating adapter now peeks for content (bounded, fail-open
  on a slow stream) and retries the next account; the last candidate's empty finish is passed
  through, and a `content_filter` finish is never retried. New `packages/providers/src/empty-stream.ts`.
- **Bare-id ownership for every provider prefix.** `nvidia/…` was fixed in 5.11.0; the same rule
  now covers any connected provider (`qwen/…` goes to the qwen connection instead of a relay that
  listed it first). Test added.
- **`GET /v1/models/availability`** lists models cooling down (degraded cluster or account
  cooldown) with the reason and expiry; the dashboard model row shows a `Cooling` badge.
- **Adaptive model-test timeout.** The dashboard model test was fixed at 30 s and aborted slow
  reasoning models (qwen on NVIDIA ~55 s); it now uses `max(60 s, 2 × last latency)`.
- **`/v1/models` capability fidelity.** `capabilities` was hardcoded `['chat','streaming']`; it now
  adds `tools` / `vision` / `reasoning` when the (overridden) catalog states them.
- Tests: providers 224, gateway 214.

## 5.11.1 — 2027-01-01

Fix for NVIDIA `qwen/qwen4-35b-a3b` failing through the gateway while answering directly.

- **Per-model `reasoning_effort`.** NIM validates the value against a per-model enum: qwen answers
  `400 Invalid request` for `minimal`, `medium` and `max` (it accepts `none`/`low`/`high`/`xhigh`/
  `ultra`), while the nemotron rows accept the full enum. 5.11.0 mapped a client's `enabled` picker
  value to `medium`, which qwen rejects — every ZCode agent turn on qwen came back
  `400 Invalid request`. The quirk now maps onto the nearest variant the model accepts (`enabled` →
  `high` for qwen, `medium` for nemotron) and collapses nested `reasoning`/`thinking` objects into
  the one top-level field (NIM rejects the nested objects on qwen with 422).
- Tests: quirks (per-model mapping); providers 216, gateway 211 green.

## 5.11.0 — 2026-12-31

NVIDIA NIM works as an agent, not only as chat: the request quirks, per-model capabilities, the
degraded-model cooldown and bare-id routing that 9router had for NVIDIA are now in the gateway.

- **NVIDIA `reasoning_effort` normalization.** NIM validates the field strictly and answered
  `400 unknown variant 'enabled'` for the value ZCode's reasoning picker sends, losing the turn.
  `adaptProviderRequestBody` now maps the value onto NIM's accepted set (`none`/`minimal`/`low`/
  `medium`/`high`/`xhigh`/`max`; `enabled`/`on`/`auto` → `medium`, `disabled`/`off` → `none`),
  drops an unmappable value, and normalizes the nested `reasoning.effort` the same way.
- **Per-model NVIDIA capabilities.** NIM publishes no facts for most models, so `/v1/models`
  advertised `tools` and a 1M context for the chat-only nemotron rows; clients then picked them
  for agent loops and got plain chat at 200k+ tokens. A new `model-overrides.ts` marks the
  nemotron chat-only rows (`tools` absent, 128k context) and pins the guard/translation/aggregator
  rows, while tool-capable models (qwen, llama, laguna, deepseek) keep their catalog facts. Applied
  in the probe, the gateway connection projection, the router and `/v1/models`.
- **Degraded-model cooldown.** `400 ... DEGRADED function cannot be invoked` (NVIDIA's cluster
  wording) now rotates to a sibling account and cools only that model on the reporting account for
  15 minutes — the account stays healthy for every other model.
- **Bare-id ownership by provider prefix.** Relays (anyrouter, kilocode, …) publish the same
  `nvidia/…` upstream ids and were read first, so the bare `nvidia/nemotron-…` route went to the
  relay (a 401) while the NVIDIA connection sat idle. A bare id whose prefix names a connected
  provider now belongs to that provider; the relay keeps its own qualified route.
- Tests: quirks (reasoning normalization), `model-overrides.test.ts`, errors (degraded rule),
  provider router (degraded cooldown), gateway router (bare-id ownership); providers 215, gateway
  211 green.

## 5.10.0 — 2026-12-26

The portable backup becomes selective, previewable, checked and scheduled: you can choose which
sections travel, see exactly what an import would change before it writes, catch a damaged file
before decrypting, and let the gateway write encrypted backups to a local folder on a schedule.

- **Selective export and import.** `POST /v1/backup/export` accepts `sections` (the 13 names in
  `backup/sections.ts`: connections, apiKeys, settings, operatorRecords, prompts, mcpServers, usage,
  spend_entries, budgets, guardrails, webhooks, batches, cache_entries). Unknown names are refused
  with 400 rather than dropped; an absent list keeps the whole-workspace behaviour. The payload
  records `includedSections` so "not selected" is distinct from "selected but empty", and
  `POST /v1/backup/import` accepts `sections` to apply only a subset of what the file carries. The
  Backup page's Export and Import panels each have a section checklist with *Everything*, *Without
  history* and *Clear* presets; **Import selected sections** appears when the choice is partial.
- **Pre-import conflict diff.** `POST /v1/backup/preview` (and `diff: true` on `/v1/backup/verify`)
  runs the real merge inside a transaction that is always rolled back, returning per-section
  `added` / `skipped` / `updated` counts and up to 25 sample records each (identity, name, outcome;
  capped at 400 per response, with `truncated`), plus `isNoop`. The merge modules now take an
  `observer` so every record outcome is reported from the same code the import runs.
  **Preview changes** on the Import panel shows the result; nothing is written.
- **Integrity and recovery.** New envelopes carry a `checksum` (SHA-256 of the ciphertext, checked
  before the expensive key derivation) and payload version 3. Every export is decrypted again with
  the same derived key before it is returned (`integrity.verified`), so a corrupt export is caught
  at export time. The payload carries a `manifest` (exportedAt, gatewayVersion, includedSections,
  counts, totalRecords); the preview compares it with the actual rows and reports a mismatch. The
  preview adds `integrity` (`ok` / `missing` for pre-checksum files / `mismatch` refused) and a
  `warnings` list: connections without a credential, API keys with an invalid hash or unknown role,
  owner/operator roles that will be downgraded to viewer, revoked keys, MCP servers that arrive
  disabled, empty sections, and manifest mismatches. `WarningsPanel` shows them under the preview.
- **Scheduled local backups.** `GET/PUT /v1/backup/schedule` and `POST /v1/backup/schedule/run`
  store `{enabled, intervalHours (1–720), folder (absolute), retention (1–100)}` and a passphrase
  sealed with the credential vault under `v5.backupSchedule` (excluded from exported settings).
  `BackupScheduler` wakes every minute in `index.ts`, runs when `nextRunAt` is due (serialised,
  async scrypt so it does not stall requests), writes `omnihilbras-backup-<ISO>.json` owner-only
  into the folder, keeps the newest `retention` files and removes older ones it wrote, and records
  `lastRunAt`, `lastStatus`, `lastError`, `lastFile`, `lastBytes`. A new **Scheduled local backups**
  card shows the folder, interval, retention, next and last run, with **Back up now** and **Forget
  passphrase**.
- **Routes and policy:** `/v1/backup/preview`, `/v1/backup/schedule` (GET/PUT) and
  `/v1/backup/schedule/run` are owner-only in `ROUTE_POLICY`; `role-policy.test.ts` covers them via
  the policy table and `route-policy-coverage.test.ts` passes.
- **Modules:** `backup/envelope.ts` (envelope, KDF clamp, read-back, async seal), `backup/sections.ts`,
  `backup/manifest.ts`, `backup/payload.ts`, `backup/diff.ts`, `backup/schedule.ts`,
  `backup/scheduler.ts`, `routes/compat/backup-view.ts`; `routes/compat/backup.ts` is now 222 lines
  (was 387).
- **Docs:** `apps/docs/src/content/docs/backup.md` covers selective export/import, preview/diff,
  integrity and warnings, and the schedule. **Tests:** `apps/gateway/test/backup-advanced.test.ts`
  (8 tests: selective round trip, unknown section 400, dry-run diff rolled back, checksum mismatch,
  schedule passphrase never exported, schedule store/run/prune, validation/forget, scheduler tick)
  and `apps/dashboard/test/backup-sections.test.ts`. `pnpm verify` green.

- **Provider 429 retries and real stream error statuses.** A rate-limited request (HTTP 429) that
  produced no output is now retried: up to two short backoffs (500 ms, 1.5 s) when the provider sent
  no `Retry-After`, or one retry honouring an explicit `Retry-After` up to 2 s (a longer reset is
  surfaced). Only the accounts that answered 429 are retried, a retry cannot outlive a cancelled
  request, and a success clears that account's cooldown. On `/v1/chat/completions`, `/v1/messages`
  and `/v1/responses` a streaming request now waits up to 10 s for the provider's first event
  before committing to SSE headers: a refusal inside that window (429, quota, bad request) answers
  with the provider's real HTTP status and the normal error envelope, which clients retry like a
  direct call; a failure after the first event or after the budget stays an SSE error frame. The
  bounded wait keeps `: keep-alive` comments for slow or buffered (Kiro) turns. Rotation moved to
  `packages/providers/src/rotation.ts` (router.ts 569→333 lines); the stream opener is
  `apps/gateway/src/stream-open.ts`.

## 5.9.0 — 2026-12-25

The backup page is rebuilt so export and import are self-service: each flow has its own passphrase
field, errors appear next to the action that caused them, and imported API keys no longer silently
lose their roles.

- **Export and import are separate panels.** They used to share one passphrase pair and one status
  line, so a passphrase typed for an export could sit in the import form and an import failure was
  easy to miss below the fold. Export now has its own Passphrase + Confirm passphrase fields
  (12-character minimum); Import has a single passphrase field that accepts any non-empty value
  (older backups may use a shorter one). Both have a show/hide toggle, and every error is rendered
  directly under the button that produced it.
- **Wrong passphrase is explained.** A failed decrypt or check says "The backup could not be opened
  with that passphrase." with a hint about Caps Lock, the keyboard layout and stray spaces.
  Envelopes that are not this format, use another KDF, or come from a newer payload version keep
  their own explanation: a backup whose `version` is above 2 answers "This backup was written by a
  newer version of OmniHilbras (format N). Update OmniHilbras and import it again." instead of
  blaming the passphrase.
- **Import is a file drop zone with visible options.** Choose or drop the `.json` file; *Check
  backup* decrypts it and shows the date, source workspace and section counts without writing.
  Two opt-in checkboxes map to the gateway's existing trust flags: *Restore API key roles from the
  backup* (`trustKeys`) and *Enable imported MCP servers* (`trustMcp`). Both default off, so
  imported keys stay read-only viewers and MCP servers stay disabled; an unrecognised role in a
  trusted file is stored as `viewer`.
- **The merge report stays on screen.** A successful import lists the records added per section,
  rows already present, and any API keys saved as viewers, with *View providers* and *Import
  another file* actions. It no longer shows the summary for 1.2 seconds and then forces a reload.
  Disabled actions say what is missing ("Choose a backup file first" / "Enter the backup passphrase
  first").
- **Keys page can change a role.** `GET /v1/keys` includes each key's `role`, and
  `PATCH /v1/keys/:id` accepts `role: "owner" | "operator" | "viewer"` (owner-only; invalid values
  are refused with 400). Each key row has a role selector with an explanation of what each role
  may do, so a key imported as a viewer can be restored without touching SQLite.
- **Docs:** `apps/docs/src/content/docs/backup.md` covers checking before importing, the two trust
  options, role changes, and the current scrypt parameters (N=131072; the old 32768 figure was
  stale).
- **Tests:** `backup-merge.test.ts` (viewer/MCP defaults, trusted import restoring roles and
  enabled flags, unknown role fails closed to viewer), `compat.test.ts` (role exposed and
  PATCH-able, invalid role 400), and a new `apps/dashboard/test/backup-helpers.test.ts` (envelope
  parsing, section ordering, added-count extraction, passphrase hint). `pnpm verify` green.
- **Smaller modules and a size gate.** The largest pages were split structurally (same JSX/copy/
  classes): `ProviderDetailPage` 2002→246 + `pages/provider-detail/*` (4 hooks, sections),
  `ModelsPage` 1262→261 + `pages/models/*` (10), `UsagePage` 1205→394 + `pages/usage/*` (10),
  `ProvidersPage` 911→542 + `pages/providers-page/*` (8), `ApiKeysPage` 956→421 +
  `components/keys/*` (13), and `backup-merge.ts` 783→63 + `backup-merge/{types,connections,
  records,tables}.ts`. New `pnpm quality:sizes` (`tools/quality/check-file-sizes.mjs`) reads
  `tools/quality/file-size-baseline.json`: a new tracked source file over 600 lines fails and a
  baselined file cannot grow past its recorded count (17 remain on the baseline; shrinking is
  allowed and `--write` refreshes it). Wired into `pnpm verify`.

## 5.8.1 — 2026-12-25

The desktop app's backup export and import now work. In 5.8.0 the dashboard exposed `backup.save`,
`diagnostics.export` and `appInfo` on the preload bridge, but `main.mjs` registered no
`ipcMain.handle` for `desktop:backup-save`, `desktop:diagnostics-export` or `desktop:app-info`. A
click on **Export encrypted backup** in the desktop app reached the stubbed adapter and answered
`{ saved: false }`, which the page reports as "Export cancelled." — the file was never written.
Import was unaffected on the gateway side, but a backup exported in the desktop app could not be
produced in the first place; the same missing handlers left **About → diagnostics** and the
version card empty.

- **Wired the three desktop handlers (`apps/desktop/src/ipc.mjs`, `updater.mjs`, `file-save.mjs`).**
  `desktop:backup-save` writes the JSON through the native save dialog (or `OMNIHILBRAS_EXPORT_DIR`
  when set, used by the smoke and end-to-end runs), owner-only (`0o600`), with the filename reduced to
  a safe base name and a free name picked instead of clobbering an earlier export.
  `desktop:diagnostics-export` writes the report (app/electron/node, server snapshot, settings,
  updater state, data dir, gateway log tail) the same way. `desktop:app-info` returns the real
  version, platform, arch and Electron/Chrome/Node versions.
- **Renderer blob downloads get a path.** `session.defaultSession.on('will-download')` saves
  renderer-initiated downloads (Request log Export) into the Downloads folder with a free name —
  Electron's default save dialog could stay hidden behind the app on Wayland.
- **The bridge adapter no longer stubs a missing capability silently.**
  `apps/dashboard/src/lib/electronBridge.ts` calls the real preload methods when they exist and
  keeps the old truthful fallback only for an older shell.
- **Regression test: `apps/desktop/test/preload-parity.test.mjs`.** Every channel the preload calls
  must have an `ipcMain` handler (and the main process must not handle a channel the preload never
  exposes), plus a named check for the backup/diagnostics/app-info trio. It would have failed on
  5.8.0's shipped snap and fails now if any of the three is dropped.
- **Verified end-to-end in the real Electron app** (working tree, Xvfb + CDP): export wrote
  `omnihilbras-backup-2026-12-25.json` (2,144 B) to the export dir; importing the live 46.8 MB
  workspace backup through the same UI verified (56 connections, 4 keys, 31,674 usage rows,
  29,741 spend entries) and merged it into a throwaway workspace with matching row counts.
- **Also in this release (2026-12-25 housekeeping):** the 5.8.0 tree was split structurally so no
  working file is a monolith (compat/oauth/mcp/token-saver/descriptor/kiro-conversation modules,
  desktop `ipc.mjs` + `updater.mjs`, dashboard `lib/gateway/*` and `provider-detail/*`); all gates
  green (`pnpm verify`), behaviour unchanged. `.tmp/` is git-ignored; plans live there; `AGENTS.md`
  points at `.tmp/memory/` as the project memory. Version **5.8.1**.

## 5.8.0 — 2026-12-24

Security remediation for the 2026-12-24 audit (`artifacts/security-audit-2026-12-24/`). The audit
found that `operator` — the default role for a key created in the dashboard — was treated as owner
on every control-plane route except `/v1/keys` and `/v1/mcp/servers`, that stored key limits were
never enforced, and that dollar budgets were checked against a spend ledger nothing wrote.

- **The role model is enforced everywhere (findings 001, 002, 003, 006).** `ROUTE_POLICY` in
  `apps/gateway/src/auth.ts` classifies every authenticated route: `owner` controls the workspace,
  `operator` is the inference client key (chat/messages/responses, `count_tokens`, models, provider
  metadata, read-only inbound `/v1/mcp`), `viewer` is read-only observation. An unclassified route
  is owner-only by default, and `route-policy-coverage.test.ts` fails when a registered route is
  missing from the table. Handler-level `requireOwner` is also on backup export/verify/import,
  settings, shutdown, every connection mutation and model sub-route, OAuth sign-in, skills,
  virtual-models, operator stores, prompts, guardrails, webhooks, batches and cache.
  *Breaking:* operator keys created before this release can no longer edit connections, settings or
  backups; mint an owner key for admin scripts. Inference is unchanged.
- **Backup import cannot mint an owner or run a command from an operator key (finding 001).**
  Export and import are owner-only. The import still downgrades keys to viewer and disables MCP
  servers unless the owner passes `trustKeys` / `trustMcp`.
- **Credentials are bound to their endpoint (finding 002).** A sealed credential carries the hash of
  the endpoint it was saved for; opening checks it, and `PUT /v1/connections/:providerId` refuses an
  endpoint change without a new key (`Re-enter the API key…`). Re-pointing an account no longer
  carries its stored secret to the new host.
- **Settings and Headroom (findings 003, 006).** `GET/PUT /v1/settings` and
  `PUT /v1/settings/require-api-key` are owner-only; a dedicated `PUT /v1/settings/token-saver`
  accepts only the validated token-saver config (the dashboard uses it), and the generic settings
  route rejects unknown keys. A Headroom URL must be loopback unless `allowRemote` is set, remote
  URLs must be https, and cloud metadata hosts are refused even with `allowRemote`.
- **Per-key limits are enforced (finding 004).** `expiresAt` (403), `rpm` (429 + `Retry-After`),
  `tpm` (429, rolling window on recorded usage), and `allowedModels` / `allowedProviders` /
  `allowedRoutes` (403 `POLICY_DENIED`, glob patterns) apply on the request path. Invalid `expiresAt`
  is rejected at PATCH time.
- **Budgets are enforced against a settled ledger (finding 005).** `recordUsage` inserts a
  `spend_entries` row for every priced request (idempotent on the request id), migration 12
  backfills priced usage history and adds `api_keys.budget_period`; `evaluateBudget` and
  `/v1/spend` now use the same period window (`day`/`week`/`month`/`total`), and the key's stored
  period wins.
- **Tests:** `role-policy.test.ts`, `route-policy-coverage.test.ts`, `key-limits.test.ts`, plus
  additions to `core.test.ts`, `chat.test.ts`, `token-saver.test.ts`, `provider-actions.test.ts`,
  `migrations.test.ts`. Full `pnpm verify` green.
- **Also:** the credential-to-endpoint binding is stored as `credentialEndpointHash` next to the
  sealed credential; legacy rows without it keep opening and gain the binding on their next save.

## 5.7.1 — 2026-12-24

Two account-routing defects from the 5.7.0 release, plus account names are now unique per provider.

- **A pinned account is a preference, not a fence.** The provider page's model Test names the
  account row it belongs to (`x-omnihilbras-connection`), and until now that pin confined routing
  to **only** that account: when account 10 of a multi-account provider refused, the error surfaced
  even though the provider's other accounts (account 11 among them) would have answered. The pinned
  account is now tried first and the siblings follow in their normal order when it refuses; a pin
  that names no account of the provider still answers "no route". The 5.7.0 pin behaviour had
  regressed v4's routing engine, which had already learned that lesson.
- **Duplicate account names are refused.** Accounts of one provider are told apart by their name,
  so a second account with the same name (case- and whitespace-insensitive) is refused with a 409
  `CONFLICT` naming the existing account — on the v4 save route (`PUT /v1/connections/:providerId`)
  and on `POST /v1/connections`. Renaming an account onto a sibling's name is refused too; saving
  an account with its own name is not a clash. An unnamed save gets a free name (`OpenAI (2)`)
  instead of repeating the provider name. OAuth sign-ins derive their label (email or provider
  name), so those auto-uniquify (`Kiro` → `Kiro (2)`) rather than failing the sign-in.
- **Built bundles reported an old version.** The 5.7.0 CLI/desktop/snap bundles embedded
  `VERSION = "5.6.0"` because `apps/cli/server/gateway.mjs` had been built from the 5.6.0 source
  before the release bump; rebuilt for 5.7.1 so `/health` reports the real version.
- **Tests:** `packages/providers/test/router.test.ts` (pinned account leads, siblings answer when
  it refuses; a pin naming no account has no route), `apps/gateway/test/chat.test.ts` (pinned
  `x-omnihilbras-connection` header fails over to the sibling and the usage trail shows both),
  `apps/gateway/test/routes.test.ts` (duplicate name refused on PUT and POST, case-insensitive,
  rename onto a sibling refused, unnamed save gets a distinct name),
  `packages/core/test/core.test.ts` (`connectionNameTaken` / `uniqueConnectionName`).

## 5.7.0 — 2026-12-23

Account routing between the accounts (connections) of one provider now does what the provider page
says it does. The priority order, the saved traffic strategy, measured latency and failover
attribution were stored or displayed before but not carried into the routing decision.

- **Priority is honored between accounts of one provider.** Requests now start on the lowest
  priority number; the rest are ordered fallbacks. Before, `MapModelRouter` ignored the per-account
  priority and always rotated round-robin over every account of a route (ten tokenharbor accounts
  were hit in arbitrary rotation even though they all sat at priority 1). A v4 `quotaTier`
  (`paid`/`cheap`/`free`) still sorts ahead of priority when present.
- **The saved strategy is read by the router.** `PUT /v1/providers/:id/strategy` wrote
  `v4.strategy.<providerId>` and nothing read it, so "Follow priority", "Take turns (round-robin)"
  and "Fastest measured account" all behaved the same. The router now loads the setting when it is
  built (and the strategy route rebuilds it via `onChanged`):
  - `priority` — lowest number leads, the rest are fallbacks;
  - `round-robin` — accounts sharing a priority take turns as the first choice (a lower priority
    number still leads, and a failed attempt moves on to the next account);
  - `fastest` — accounts sharing a priority are ordered by measured request round trip, unmeasured
    last (never treated as fast).
- **Failover names the account that answered.** When account 1 of a provider failed over to account
  2, the response's `connection` and the usage row's `connection_id` still named account 1. The
  outer target now follows the account that actually served the turn, so usage, cost and the
  `connection` field are attributed to the account whose quota was spent. Each usage row also keeps
  the failover trail: `meta.attempts` and `meta.path` (the accounts tried, outcome, error code,
  latency).
- **Rotation rules from v4's audit.** A refusal whose wording says the account is restricted
  (`request illegal`, `account has been restricted`, …) stops the rotation — the next account would
  carry the same client fingerprint. A spent allowance reported as a 400/422 with quota wording
  (`insufficient_quota`, `free_tier_limit_reached`, …) rotates to the next account, as do 402/403/
  404/429 and 5xx. A plain 400/422 does not rotate.
- **Measured latency per account.** Successful requests record an EWMA round trip per connection
  (`MapModelRouter.recordLatency`), exposed as `latency` in `/v1/routing` so the accounts panel and
  the `fastest` strategy read the same number; the probe latency is a fallback when no request has
  been measured.
- **`/v1/models` no longer advances the rotation.** The model listing resolves metadata through the
  router; it now passes `preview: true` so listing models does not consume a round-robin turn
  between real requests.
- **Dashboard copy** for the strategy select and its confirmation toast now matches the corrected
  semantics (equal-priority accounts take turns; a lower priority still leads).
- **Tests:** provider `router` tests cover priority ordering, the opt-in round-robin strategy,
  `fastest` latency ordering with unmeasured-last, failover attribution (target + `attempts` +
  `attemptPath`), and the account-restricted stop; gateway tests cover the saved strategy being
  read (priority default, round-robin turns, priority still winning), and an end-to-end chat test
  asserts the usage row records the serving account and the attempt trail.

## 5.6.0 — 2026-12-22

ZCode coding-plan API keys now sign their requests the way the ZCode 4.x client does, so they can
be used on the ZCode card next to the Start Plan sign-in.

- **ZCode client-signing v4 implemented.** The installed ZCode 4.2.1 app (`/opt/ZCode/resources/glm/zcode.cjs`)
  was decoded and the protocol written down in `docs/zcode-4-protocol.md`: a handshake at
  `<credential origin>/api/paas/c1f3a7e2/v2/client/get_sign_key` (HMAC-SHA256 over `get_sign_key`,
  the apiKeyId, ts and nonce; the response carries an AES-256-GCM-encrypted Ed25519 private key
  derived with HKDF), then a per-request Ed25519 signature over `apiKeyId, ts, clientVersion,
  sessionId, nonce` plus a small PoW (`X-Client-Ts/-Version/-Sig/-Nonce/-Pow`, `X-Session-Id`,
  `X-App-Id`). The handshake lives on the API-key origin (`api.z.ai` / `open.bigmodel.cn`), not on
  `zcode.z.ai`.
- **What signs and what does not.** A coding-plan API key (`<apiKeyId>.<secret>`) signs; the Start
  Plan account JWT does not (the app's own code skips signing for `start-plan` mode), and the
  Start Plan endpoint was never blocked by the protocol — its `{"code":1005,"msg":"Insufficient
  Start Plan balance…"}` is account state, now surfaced as a clear provider error rather than a
  500.
- **TCP wire-in:** `packages/providers/src/zcode/signing.ts` (credential parsing, handshake,
  key decrypt, PoW, signed headers), used per request by the Anthropic-wire adapter. The gateway
  routes an API-key ZCode connection to `https://api.z.ai/api/anthropic/v1` when its saved endpoint
  is still the Start Plan one; a connection naming another endpoint (for example
  `open.bigmodel.cn`) is respected. The card now declares `authModes: ['oauth', 'api-key']` and
  accepts a pasted key alongside the OAuth sign-in.
- **Tests:** `packages/providers/test/zcode-signing.test.ts` runs the handshake against a local
  mock (verifies the HMAC, decrypts the key) and checks the Ed25519 signature over the documented
  tuple; credential parsing covers the API-key shape, a JWT, and the Start Plan (unsigned) case.

## 5.5.0 — 2026-12-22

Provider evidence and provider breadth: a harness that proves a provider actually answers, and the
first parity batch from the 9router audit (26 new providers, 69 → 95).

- **Live provider verification (`pnpm verify:providers`).** New `tools/verify/providers-live.mjs`
  asks the running gateway one tiny completion per saved connection, pinned with
  `x-omnihilbras-provider` + `x-omnihilbras-connection`, and records a redacted fixture per provider
  under `docs/reports/providers-verified/<date>/` plus a summary table. The evidence
  `docs/provider-matrix.md` has always required before calling a provider "live verified" now
  exists, and the matrix says so. Runs locally only — it needs real accounts and spends tokens.
  - A successful completion is the verification: a failed catalog read no longer overturns a turn
    that answered (a provider publishing no catalog answers 200 with no rows).
  - The manifest's own `probe.model` is tried first, then chat-shaped catalog ids, then the rest —
    a catalog is not a promise (NVIDIA lists ids its chat endpoint 404s).
  - A model-not-found refusal tries the next candidate; a credential or quota refusal stops and
    records the provider's own class.
- **First recorded sweep:** 14 of 43 connections verified (groq, openrouter, nvidia, mistral,
  beatapi ×2, coarena, kiraai, nara-router, zro, agentrouter, deepseek, agnes-ai, kilocode, kimi).
  Every failure names the provider's real state — `auth`, `quota`, `permission` — not a gateway
  guess, which is what `tokenrouter` ("Insufficient balance"), `codex` and `cline` (usage limits)
  and the Kimi/MiniMax Code lanes (`auth`) recorded.
- **Tier 1 parity batch (26 providers).** Manifest-only OpenAI-compatible chat lanes:
  `agnes`, `api-airforce`, `baidu`, `bazaarlink`, `byteplus`, `chutes`, `cohere`, `featherless`,
  `kilo-gateway`, `kimchi`, `llm7`, `minimax`, `minimax-cn`, `morph`, `opencode-zen`, `poolside`,
  `sensenova`, `sensenova-intl`, `synthetic`, `tencent`, `v1m`, `venice`, `vercel-ai-gateway`,
  `volcengine-ark`, `xiaomi-mimo`, `xiaomi-tokenplan`. Each takes a key, fetches its catalog on save
  and routes by model id; `minimax`/`minimax-cn`, `minimax` vs `minimax-code`, `kilocode` vs
  `kilo-gateway` and `opencode`/`opencode-go`/`opencode-zen` are deliberately separate cards.
- `docs/reports/provider-parity-2026-12-22.md` records what remains (Tier 2 native wires, Tier 3
  OAuth/web-session lanes, and non-chat tools that are out of scope).
- **A throw that is not a provider error keeps its cause.** The sweep found ZCode answering a bare
  `INTERNAL_ERROR` "The provider request failed." while its endpoint was actually returning
  `{"code":1005,"msg":"Insufficient Start Plan balance…"}` — the adapter's 401 → credential-refresh
  path threw, and the route's non-provider branch replaced the reason with a generic sentence. The
  route now returns `PROVIDER_ERROR` with the provider id and the redacted cause (no stack, no
  credential), so "re-sign-in" is distinguishable from "the gateway is broken". Regression covered
  in `apps/gateway/test/chat.test.ts`.

## 5.4.1 — 2026-12-22

Follow-through on the provider sign-in blockers and the release tooling from the next-upgrade plan.

- **Nous Portal and Kilo Code sign-in are live again.** Both OAuth flows were blocked upstream on
  2026-11-29 (Nous: Vercel Security Checkpoint; Kilo: device grant). Re-probed 2026-12-22: the
  device-code starts answer 200, the polls answer pending, and `POST /v1/oauth/{nous,kilocode}/start`
  through the gateway returns a session — no code change was needed. Recorded in
  `docs/provider-matrix.md`.
- **macOS builds cover Intel as well as Apple silicon.** The release matrix ran `--mac dmg zip`
  on `macos-latest` (arm64 only), so Intel Macs had no download and no update entry; the matrix
  now builds `--arm64 --x64` in one run and `mac` sets an explicit `artifactName` so both files
  are predictable (`OmniHilbras-<ver>-arm64.dmg`, `OmniHilbras-<ver>-x64.dmg`). The site download
  page offers both.
- **Snap release script includes the listing metadata.** `pnpm release:snap <snap>` runs
  `snapcraft upload --release=stable` and `snapcraft upload-metadata --force` together, so the
  store listing icon cannot regress (the package always carried it; the listing did not).
- **9router provider parity audit.** `docs/reports/provider-parity-2026-12-22.md` lists the 111
  registry ids absent from OmniHilbras's 69, tiered: Tier 1 manifest-only OpenAI-compatible chat
  providers (first batch to add), Tier 2 native wires (Azure/Vertex/Bedrock), Tier 3 OAuth and
  web-session lanes (behind the live-verification harness), plus out-of-scope non-chat tools.

## 5.4.0 — 2026-12-22

A Responses-wire agent can now run a multi-turn tool loop through `/v1/responses`, and a rate-limit
delay recorded on a failed request is shown in the usage view.

- **`/v1/responses` accepts function calls and their results.** The input array was validated as
  `{ role, content }` messages only, so the second turn of a tool loop (the tool result) was
  rejected and a Responses-wire client could never continue after a tool call. The contract now
  accepts `function_call` and `function_call_output` items (string or structured output) next to
  message items; the translator maps consecutive calls into one assistant `tool_calls` message and
  each output into a `tool` message, attaching calls to an assistant text message from the same
  turn. Streamed function-call events (`output_item.added` → `function_call_arguments.delta`/`.done`
  → `output_item.done` → `response.completed`) already existed and are now covered by tests, along
  with the non-stream `function_call` output and the follow-up round-trip. The stale "tool streaming
  deferred" note in `docs/provider-matrix.md` is corrected.
- **Usage rows expose the provider's retry delay.** 5.3.5 records `retryAfterMs` in the failure
  metadata, but the v4 usage mapper dropped it; the record now carries it and the Usage page shows
  `retry in Ns` beside the error code on a failed row (same on a provider's Usage tab).
- Tests: contract schema (message / function_call / function_call_output), translator mapping
  (parallel calls, structured output, call after assistant text), gateway lane (non-stream tool
  call, stream event order, follow-up tool messages), usage route `retryAfterMs`.

## 5.3.6 — 2026-12-21

Model tests in the desktop app work again, and the Snap Store listing carries the app icon.

- **CORS preflight now allows the provider selection headers.** 5.3.4 made the desktop bridge send
  `x-omnihilbras-provider` and `x-omnihilbras-connection` (so a test spends the provider the page
  names). The gateway's `access-control-allow-headers` still listed only the dashboard token, so
  Chromium blocked every cross-origin request from `app://omnihilbras` at preflight: in the app,
  every model Test failed and the Playground could not send a turn, while the web dashboard (which
  proxies same-origin) kept working. The allow-list now includes the provider, connection, phase,
  conversation-id and token-saver headers. Regression: `apps/gateway/test/cors.test.ts`.
- **The desktop bridge honours the caller's AbortSignal.** The model Test aborts after 30 s; the
  bridge's request path dropped the signal, so a slow provider left the row on "testing" and every
  other Test button disabled. The signal now reaches fetch and an abort is rethrown so the test can
  report its timeout.
- **Snap Store listing icon.** The snap package always contained `meta/gui/icon.png`, but the store
  listing metadata never had it uploaded and the page served the "missing icon" placeholder. Uploaded
  the listing metadata from the 5.3.5 snap; the store page now shows the real icon.
- Tests: gateway suite 164 passing, including a new preflight test for the selection headers.

## 5.3.5 — 2026-12-21

A TokenRouter 429 now carries the provider's retry timing end to end, and repeated caller trace IDs no
longer overwrite one another's usage rows.

- **Honor `Retry-After` HTTP-dates as well as seconds.** The shared classifier now handles the
  standard HTTP-date syntax and exposes whether the delay came from the provider or from a local
  fallback. The adapter retains the header/body retry delay on `ProviderRequestError`, and all three
  gateway error envelopes and usage metadata preserve it.
- **Retry only when safe and explicitly requested.** A single-account request can retry a 429 once
  only before output, and only for an upstream-supplied wait of at most 2 seconds. A missing delay,
  fallback hint, or long quota reset is returned immediately. Streams never retry after a visible
  chunk; multi-account requests keep their existing account failover.
- **Separate correlation from ledger identity.** The caller's `x-request-id` is still echoed to the
  response and error envelope, but every accepted chat, Messages, and Responses request uses a fresh
  internal UUID for usage persistence and adapter attribution. Reusing an external TraceID can no
  longer make SQLite's first-row-wins usage insert hide a later turn; the caller correlation is kept
  in usage metadata for search.
- Regression tests cover HTTP-date parsing, explicit bounded 429 retry, no retry after streamed output,
  retry timing in JSON/SSE errors, and two turns reusing one correlation ID.

## 5.3.4 — 2026-12-20

The desktop/snap app now sends the provider selection with a request, so testing a model on one
provider's page no longer spends a different provider's account.

- **The desktop bridge forwarded the body and token but dropped every caller header.** The web
  dashboard sends `x-omnihilbras-provider` (and `x-omnihilbras-connection` for an account row) so
  the gateway routes to the provider the page names. In the Electron app the bridge's
  `gateway.request`/`gateway.streamChat` carried only `{ method, body }`, so the gateway fell back
  to the bare model id — routed to whichever provider claimed it first. Testing `qwen/qwen4-35b-a3b`
  on NVIDIA's page therefore ran against Kilo Code's account and surfaced Kilo Code's `402 Add
  credits to continue…` while the web version worked. The bridge now forwards the gateway's own
  `x-omnihilbras-*` request headers (never auth: the dashboard token is re-applied from the
  preload), and the stream path sends the provider header too.
- **Verified live on 5.3.3:** the same model with `x-omnihilbras-provider: nvidia` answers 200 from
  NVIDIA; without the header it answers Kilo Code's 402. That is the exact difference between the
  web and snap app.
- Regression covered by the dashboard build; no gateway change.

## 5.3.3 — 2026-12-20

Provider request quirks that were reported as cryptic `400 bad_request` errors are now sent as the
provider expects, and a provider sweep across every saved connection turned up two more code faults.

- **OpenCode Go / Zen send `x-opencode-session`.** Both lanes answer `400 MissingSessionID — Request
  is missing x-opencode-session and cannot be routed efficiently` without it. A fresh session id
  is now attached per request (Go `ses_<32 hex>`; Zen the official timestamp-encoded
  `ses_<12 hex><14 base62>` shape the free-tier gate decodes). A request now reaches the real
  subscription/balance check instead of failing the routing gate.
- **CodeBuddy (China + Global) send the channel-verification headers.** Upstream answered
  `400 {"code":11128,"msg":"request illegal"}` ("failed channel verification, possibly because it
  was not sent from an official client"). Requests now carry the plugin's `X-Request-ID` /
  `X-Conversation-ID` / `X-Conversation-Request-ID` / `X-Conversation-Message-ID` pair, a leading
  system prompt (default `You are CodeBuddy Code.`), user text as typed content blocks, and
  third-party agent-identity strings in the system prompt are neutralised the way the provider's WAF
  expects. Non-streaming asks go straight to the streaming turn and are assembled back, because the
  lane refuses `stream: false` (11101).
- **ZCode's empty business envelope is a clear provider error, not an internal crash.** Its old
  endpoint answers `200 {"code":0,"msg":"","logid":…}` with no message; the Anthropic-wire adapter
  dereferenced `content.filter` and the gateway returned a 500. It now returns
  `502 provider returned an empty envelope (code 0)` on both the single-body and stream paths.
  (ZCode's 4.0 signed protocol is still the open item; the app or a Z.ai key via `glm` works.)
- **A pass-through provider resolves its own models again.** Asking for `deepseek` by name (or
  `deepseek-v4-pro` in the provider's Test) answered "no route for model" when another provider had
  claimed the bare id first, because a pass-through provider publishes only a `deepseek/*` wildcard.
  The router now checks the titled provider's own wildcard before giving up.
- **The invented `paid tier` label is gone.** Every connection without a stored tier was rendered as
  `· paid tier`; the field is now omitted unless the record actually states one (all 47 were showing
  it, including NVIDIA's free developer NIM).
- **A probe that returns OK with an empty catalogue no longer wipes the saved model list.**
  NVIDIA's `/models` can answer an empty body while chat still works; writing `models: []` made every
  saved model unreachable until the next read.
- **Error classification follows the provider's own words:** a 403 saying `Authorization failed` /
  `invalid access key` is an auth failure (not "credential valid but not allowed"), and a 404 saying
  `Function '…': Not found for account` or `model not supported` is an unknown model (not "check the
  base URL").
- **Playground copy** now says a real request "may count" against a provider's usage allowance
  rather than "Providers that meter credits will spend them".
- **Long reasoning streams are no longer cut at 300 s.** Undici's default body/headers timeout
  ended four deepseek reasoning turns mid-stream (`stream failed: terminated: Body Timeout Error`
  at 351–595 s). The provider pools (HTTP/2, HTTP/1.1 and proxy) now allow 10 minutes of idle
  read before giving up. A mid-stream edge close after the first token — `stream failed:
  terminated: other side closed` — is still surfaced to the client as an error; replaying after
  bytes were emitted could bill or duplicate the same generation.
- Regression coverage: quirks (OpenCode session ids, CodeBuddy headers/body), the empty Anthropic
  envelope, the provider-wildcard resolution, and the auth/model-not-found classification.

## 5.3.2 — 2026-12-19

A provider edge that stops answering no longer fails the turn while the other addresses behind the
same hostname are healthy.

- **DNS answers rotate per connection attempt.** `api.tokenrouter.com` publishes three A records;
  one of them currently blackholes (`Connect Timeout Error … 54.209.113.133:443, timeout: 15000ms`)
  while another answers in ~160 ms and a third stalls only on the HTTP/2 handshake. The OS resolver
  returns them in a stable order, so every fresh socket — including the transient retry — started
  from the same dead edge. The provider dispatchers now use a lookup that starts each new socket on
  the next address; Happy Eyeballs still walks the rest of the list.
- **Connect timeouts get a third attempt and switch to HTTP/1.1.** A connect timeout moves that
  request to the HTTP/1.1 pool and pins the origin there for the five-minute cooldown, which also
  avoids an edge that stalls on the H2 handshake. `autoSelectFamilyAttemptTimeout` drops from 500 ms
  to 250 ms so a blackholed address is abandoned sooner.
- **Measured on this host while 54.209.113.133 was unreachable:** six consecutive requests through
  `providerFetch` all succeeded (401 from the unauthenticated `/models`, which is a completed
  connection): the first recovered in 4.7 s via a retry, the rest answered in 155–200 ms.
- Direct clients did not show the failure because their stack picked a working address first; the
  gateway had cached nothing, but the resolver order made the dead edge win every retry.

## 5.3.1 — 2026-12-18

A provider stream that the edge closes before its first chunk no longer ends the agent turn with
`The provider stream failed. (0 network): terminated: other side closed`.

- **Retry before the first chunk.** A reused HTTP/2 session can accept a streamed request and then
  answer `GOAWAY` (or reset the stream) before any event arrives. The pre-header retry cannot see
  that — headers already arrived — so the adapter surfaced status `0` and the turn failed. The
  streaming path now replays the request once over the HTTP/1.1 pool when nothing has been emitted
  to the client yet. Once a chunk has been sent the error envelope is still the only honest answer.
- **Pin the origin after a mid-stream close.** Any transport failure while reading a stream now
  pins that origin to HTTP/1.1 for the five-minute cooldown, so the next agent turn does not reuse
  the session that just died. This is the same pin the pre-header `GOAWAY` path already used.
- **Both lanes:** the shared OpenAI-compatible executor serves `/v1/chat/completions` and the
  translated `/v1/messages` lane, so an Anthropic-wire client gets the same retry. A JSON body read
  that fails mid-response is classified as a transport failure too.
- Regression test reproduces the exact close (status line sent, socket destroyed, no event) and
  asserts one replay and a delivered completion.

## 5.3.0 — 2026-12-18

Custom endpoints are providers of their own, and the local control surfaces were hardened end to
end after a red-team pass over the gateway, dashboard, desktop shell, updater and backups.

- **One custom endpoint is one provider.** Every custom endpoint used to be stored under the
  generic `openai-compatible` id, so two endpoints appeared as one "Custom endpoint" provider with
  two accounts — one endpoint and one model list standing in for both. The provider id is now
  derived from the endpoint URL (`custom-<host>[-port]-<hash>`), stable across trailing slashes and
  case. Different endpoints become different provider cards; a second key for the same endpoint is
  still a second account of that provider. Routing, probes, quota, health and `/v1/providers`
  resolve the derived id through a manifest cloned from the generic wire.
- **Existing rows are split on boot.** Connections saved under `openai-compatible` are rewritten by
  endpoint at startup and after a backup import; the migration is idempotent, and a derived id
  imported from another workspace gets its manifest registered. A row with no endpoint is left as
  the generic default.
- **The dashboard renders a card and a detail page per derived provider.** Without a synthesized
  card the custom accounts would be invisible on the Providers page; the detail route keeps the id
  from the path, so one endpoint's page lists only that endpoint's accounts.
- **The dashboard proxy is same-origin only.** `dashboard:serve`, the Vite dev proxy and the legacy
  UI proxy attached the per-launch owner token to every `/v1` request and rewrote `Origin`, so any
  web page the user visited could export the workspace (decrypted provider credentials and OAuth
  tokens under a passphrase of the attacker's choosing), mint an owner key, stop the gateway, or
  run a command through an MCP stdio server. The proxies now refuse a non-loopback Host and a
  foreign `Origin`/`Referer`/`Sec-Fetch-Site`, attach the token only to the proxied routes, and no
  longer rewrite `Origin` for a foreign caller. JSON routes require `application/json`, and the
  gateway refuses browser cross-site requests that carry no Origin.
- **The role model is enforced.** `owner` is required to issue or revoke API keys and to configure
  MCP servers (a server config is a command line). A viewer can no longer force a live provider
  check, read a live quota, or read MCP `args`, endpoint userinfo, webhook URLs and provider error
  bodies; those are redacted. `requireApiKey` is evaluated per request and `/v1/keys` reports the
  effective value instead of a stored flag that nothing read.
- **The desktop owner token left renderer argv.** It is delivered over sender-validated
  synchronous IPC to the preload, not passed as `--omnihilbras-token=` (readable by any local user
  through `/proc/<pid>/cmdline`). The `app://` CSP pins `connect-src` to the gateway port and the
  blanket `access-control-allow-origin: *` is gone.
- **The updater asks in the main process.** An unsigned artifact needs a native confirmation
  dialog; the renderer-supplied `allowUnsigned` is ignored. A feed may only name an artifact on the
  feed's own origin, the Linux package downloads into a private `mkdtemp` directory with an
  exclusive 0600 create, and it is re-hashed immediately before the system installer opens it.
- **Backups restore data, not trust.** Imported API keys arrive as `viewer` and imported MCP
  servers arrive disabled unless the caller explicitly passes `trustKeys`/`trustMcp`; the response
  reports both decisions. Export uses scrypt `N=2^17`; import accepts only the recorded range of
  KDF parameters, so a crafted envelope cannot ask for an unbounded allocation.
- **MCP `env` and `headers` are sealed** with the credential vault (a random per-record AAD, names
  still readable); backups carry them as plaintext under the backup passphrase and the destination
  re-seals them with its own KEK. The v4 `secrets.key`/`secrets.enc.json` files are removed after a
  successful migration.
- **Provider egress handles redirects itself.** At most three hops, only GET/HEAD without a body,
  never https→http, never a cloud metadata host; credential headers are stripped on any origin
  change, and probe bodies are redacted before they are returned or stored. The MCP HTTP client uses
  the same path.
- **A crashing stdio MCP server no longer kills the gateway.** A process that exits during the
  handshake used to raise an uncaught `EPIPE` on its stdin pipe and terminate the gateway — with
  the server still enabled, every chat restarted the crash. Pipe errors now fail the session, and
  the row records the provider's error.
- **Dashboard hardening:** CSP, `X-Frame-Options: DENY` and `nosniff` on the shell; a malformed
  percent-escape answers 400 instead of terminating the server; static containment uses
  `path.relative`.
- New regression coverage: same-origin proxy rules, JSON-only bodies, role enforcement, viewer
  redaction, sealed MCP secrets, backup import downgrades, the EPIPE crash, and custom endpoints as
  separate providers.

## 5.2.4 — 2026-12-17

A provider with several accounts now resolves a model test or a routed target against the account
that was named, even when another provider publishes the same bare model id.

- **Account-targeted routing:** the dashboard sends the account (`x-omnihilbras-connection`) and the
  bare catalog model id. If another provider had already claimed that bare id, filtering the bare
  route list by connection returned nothing, and the gateway answered `404 The provider "…" has no
  route for model …`. The router now falls back to that account's own `provider/model` route, so a
  second account is testable and a virtual-model target that names it resolves.
- Applies to **Test** on a provider's model row, to `oh/auto` specialist targets and to combo
  targets that name a specific account. Routing across several accounts of one provider was already
  round-robin; the target simply could not find its route when the bare id belonged to another
  provider.
- Regression tests cover a named account, a named provider with two accounts, and an account whose
  own provider owns the bare id.

## 5.2.3 — 2026-12-17

One portable backup now moves a workspace between the web dashboard, the Windows app, the .deb and
the snap — and import merges instead of wiping the destination.

- **Merge import:** the importer no longer runs `DELETE` on connections, API keys, settings,
  prompts, MCP servers or history tables. Every destination row survives. Rows the file carries are
  added only when this workspace does not already have them, identified by provider + account (or
  endpoint + credential), key hash, setting key, prompt name + version, MCP server name, operator
  record id, usage request id and each history table's own natural key. Importing the same file
  twice is a no-op the second time.
- **Missing detail is filled, not overwritten:** a matching account with no credential receives the
  file's credential, sealed under the destination's own master key; its local endpoint, label,
  enabled flag and other fields stay as they are.
- **API-key allowlists now travel.** The export previously omitted `allowlist` and `updated_at`;
  both are carried and merged with the key.
- **One file, four builds:** the backup page states that the same `.json` works in the browser,
  Windows, Debian and snap. The result line reports how many rows were added, kept and refreshed per
  section instead of claiming sections were replaced.
- **Operator stores merge by id:** proxy pools, tunnels and MITM profiles no longer replace the
  destination's collections. The column is documented at
  [docs/backup](https://omnihilbras.hilbras.com/docs/backup).

## 5.2.2 — 2026-12-17

A coding-agent connection kept between turns no longer dies with `write EPIPE`.

- **Inbound keep-alive:** the gateway server used Node's five-second default, so an idle client
  socket was closed while the agent still considered it reusable; its next hydration or turn write
  failed with `write EPIPE`. The server now keeps idle connections for **five minutes**, with
  headers allowed 305 seconds and requests 600 seconds. The previous 65-second intent was never
  applied in this code path.
- Applies to the dashboard, CLI clients, ZCode and every OpenAI-compatible client using the local
  gateway; it does not change the outbound provider pool (already 120 seconds).

## 5.2.1 — 2026-12-17

A provider request no longer dies when a Cloudflare-style edge resets the TLS handshake.

- **TLS handshake retry:** a `Client network socket disconnected before secure TLS connection was
  established` failure is now classified as a transient transport failure. Direct and proxied
  provider requests get two fresh attempts (200 ms then 700 ms) before the gateway reports
  `(0 network)`, so a TokenRouter edge reset does not end the turn.
- The retry happens while `fetch` is still waiting for response headers, before the provider can
  answer; it cannot duplicate a completion or a charge. Existing EPIPE, connect-timeout and DNS
  retries keep their single attempt.

## 5.2.0 — 2026-12-15

One notice, three honest actions: a browser is told what npm publishes and given the command; the
desktop downloads on click and asks before installing; a Snap is pointed at App Center.

- **Web dashboard:** the gateway's `/v1/system/update` now reads the npm registry (cached, 4 s
  timeout) instead of answering "unavailable". A browser sees `New version: vX` with the copyable
  command `npm i -g @hilbras/omnihilbras@latest && omnihilbras restart`.
- **`.deb` / `.exe`:** clicking **Update now** starts the download immediately — no second
  "download?" question. When the bytes are verified, the prompt asks **Install now** or **Later**.
  `.deb` opens the setup app with the verified local file and it asks for the sudo password; the
  NSIS build installs and restarts.
- **Snap:** the app now checks the Snap Store's stable revision for the machine architecture. The
  same notice appears; **Open App Center** opens `snap://omnihilbras` (with a `snap-store --snap`
  fallback), where snapd performs the update. No false self-update offer.

## 5.1.0 — 2026-12-14

Two built-in routed models — a brain/specialist router and a deterministic plan/execute pair — plus
viewport-centered popup forms.

A built-in virtual model whose strong, user-chosen brain routes each turn to a user-chosen
specialist, so the expensive model writes one JSON label instead of the answer. A second strategy
switches between a plan model and an execute model from an explicit phase, with no router call.

### Auto router

- `oh/auto` is seeded on first boot, disabled until configured. It is editable on the Models page
  and reserved: the router refuses an `oh/`-less id for the strategy.
- Brain: ordered target list (account + model) and a hard answer cap (32–1024 tokens, default 256).
  It receives a compact digest — system prompt, first request, last answer, current request — never
  the tool transcript, and answers with one role id.
- Specialists: user-defined roles (`main`, `planner`, `coder`, `researcher`, …), each with a
  description, ordered target list and enabled flag. One specialist answers a turn; the role's
  targets fall back in order and the brain is not in the tool loop.
- Capability filter: a role is not offered when the catalog says its model cannot take the declared
  tools, does not accept image/file input, or has too small a context window. Unknown metadata is
  allowed, not refused.
- A tool-loop continuation reuses the pinned role instead of billing the brain again; the cheap
  digest and the cap are what make the strategy save tokens. `main` is the fallback when the brain
  fails, the decision is invalid, or no specialist qualifies.
- Usage records the brain call separately (`meta.slot: "brain"`) and attributes the specialist row
  to the real provider/connection with `meta.virtualModel` and `meta.role`. Non-stream chat
  responses report `provider`, `connection`, `role`, `virtual_model` and `upstream_model`.
- `oh/auto` appears in `/v1/models` once enabled with a brain and at least one specialist, and works
  on the chat, Messages and Responses lanes. The map router now carries request metadata to the
  inner account target, which is what lets the adapter attribute its internal calls.

### Console / API

- `POST`/`PUT /v1/virtual-models` normalize router config: role ids (lowercase slug, unique), role
  targets, brain token cap, digest cap and default role; invalid roles are dropped instead of stored.
- Saving, editing or deleting a virtual model rebuilds the router immediately.

### Plan / execute switch

- New `strategy: 'phase'` and a seeded `oh/plan-exec`: a plan target and an execute target, selected
  by the explicit model suffix (`oh/plan-exec:plan`, `:execute`) or the `x-omnihilbras-phase`
  header. No classifier call and no router tokens — the `opusplan`-style alternative to `oh/auto`.
- `/v1/models` advertises the two suffixes as aliases; the base id uses `defaultPhase`.
- A tool-loop continuation reuses the phase it started in even if the request carries a different
  suffix, so tool-call pairing and prompt cache are preserved.
- A phase with no eligible target falls back to the other phase (`routerFallback:
  "phase-unavailable"`); capability filtering and per-phase target fallbacks match `oh/auto`.
- Usage records `meta.phase`; non-stream chat returns `phase` alongside `virtual_model`.

### Dashboard

- Popup forms are now centered in the **viewport**, not the page. The Models dialog was top-aligned
  and not portaled; it now opens through a body portal, centers vertically, caps its height and
  scrolls internally. The API-keys dialog also portals to the body. This matters because page/card
  entry animations leave a `transform` on their ancestor, which makes a non-portaled `fixed` overlay
  position relative to that ancestor instead of the screen.
- Both dialogs lock body scroll while open and restore it on close.

## 5.0.0 — 2026-12-13

Provider model tests work for accounts migrated from 4.x, AnyRouter publishes its whole catalog,
and a provider failure reads as a sentence instead of an HTML page.

### Imported 4.x endpoints

- The 4.x JSON import stored each provider's **site origin** in `connections.endpoint`
  (`https://api.kilo.ai`, `https://zcode.z.ai`, `https://www.codebuddy.ai`). A v5 adapter appends
  only the wire path (`/chat/completions`, `/messages`), so a model test reached a route the host
  does not serve: APISIX answered `{"error_msg":"404 Route Not Found"}` and Vercel answered an HTML
  404 page. Seven accounts on the migrated store were affected (Cline ×2, Kilo Code, ZCode ×2,
  MiniMax Code, Kimi Code, CodeBuddy after its re-sign).
- `effectiveBaseUrl` repairs only a same-origin endpoint that lacks the manifest's API prefix. A
  custom proxy, a local model server, or a same-origin path the operator chose is kept. It is used
  by the router, the credential probe, model refresh, connection save, and the import itself; a
  boot pass rewrites stored rows once so the provider page's Endpoint field shows what requests
  actually use.
- A model test now honours the `x-omnihilbras-provider` and `x-omnihilbras-connection` headers the
  dashboard already sent. Without them a test could spend whichever account had claimed the same
  bare model id first.

### AnyRouter and large catalogs

- The catalog probe truncated response bodies at 1 MB. AnyRouter publishes a **3.47 MB / 532-model**
  list, so the body was cut mid-JSON, `JSON.parse` failed, and the account showed "no models" while
  the provider was answering 200. The cap is now 8 MB; the gateway's refresh route stored all 532
  models in 3.1 s.

### Provider errors

- Error bodies are no longer echoed raw. `error_msg` (APISIX), `msg` (CodeBuddy), a bare string
  `error` (Cline) and JSON-string bodies surface the provider's sentence; an HTML page becomes
  `The endpoint answered with a web page ("404: This page could not be found.") instead of an API
  response.` instead of a wall of Next.js markup. Plain text is collapsed to one sentence.
- CodeBuddy's subscription lane refuses `stream: false` ("Non-stream chat request is currently not
  supported"). A non-stream request now retries once as a stream and assembles the completion, so
  the model Test button works on that lane. The assembler is shared with OpenCode Console's free
  lane.

### Verification

- Providers 171 tests, gateway 125, all workspaces green; `pnpm verify` passed.
- AnyRouter live catalog read: 532 models. The model-refresh route was exercised end to end against
  a copy of the migrated store (7 endpoints repaired on boot); the real install was not touched.

## 5.0.0-rc.4 — 2026-12-12

Backup previews name provider credentials, and the desktop paints before the gateway.

### Backup

- Export/verify/import report `credentials` beside `connections`. On the migrated store the file now
  says `connections: 48, credentials: 47, apiKeys: 2, usage: 1000` instead of leaving the 47 provider
  keys and tokens implied by the connection rows. Import into a fresh store restored the same counts
  (`applied: 50`).
- One sealed credential that no longer opens no longer fails the entire export. The account row still
  travels with a null credential, and the export response counts it in `credentialsUnreadable`
  (covered by a test with one good and one broken envelope).
- The backup page text says API keys travel as hashes and that `credentials` counts rows carrying an
  API key or sign-in.

### Desktop startup

- The window, tray and IPC are created before the gateway starts, so first paint no longer waits for
  `/health`. Smoke mode still starts the gateway first for a deterministic capture.
- Gateway boot was building the connection router and repricing the ledger **twice**: `index.ts`
  built a router, then `createApp` rebuilt it from the same connections and repriced again. The
  second build was removed; the explicit `OMNIHILBRAS_PROVIDER_URL` path still builds and reprices
  once. Measured cold start on the migrated 48-connection store: **1984 ms → 942 ms**.
- `OMNIHILBRAS_STARTUP_TRACE=1` prints `BOOT <step> <ms>` in the gateway and
  `DESKTOP_WINDOW_READY`/`DESKTOP_GATEWAY_READY` in the shell. A warm desktop launch now paints the
  window and reaches gateway-ready at about 1.6 s, instead of adding the gateway's start in front of
  the window.

## 5.0.0-rc.3 — 2026-12-12

Desktop updater proven end to end, and a release path for its artifacts.

### Updater

- `OMNIHILBRAS_UPDATE_FEED_URL` selects a generic `latest*.yml` feed instead of GitHub Releases.
  `https` is accepted anywhere; `http` only for loopback. The URL is validated by
  `apps/desktop/src/update-feed.mjs` and unit-tested.
- `tools/desktop/update-feed.mjs` serves a packaged release directory as that feed (GET/HEAD, ranges,
  no path traversal), so an installed build can be updated without publishing a release.
- The `.deb` download now resolves the feed's relative URL against the **active** feed. It previously
  read metadata from a custom feed but downloaded the package from the GitHub latest URL.
- Settings → Updates shows whether the check used GitHub or a custom feed.

### Release evidence

- rc.2 AppImage → rc.3 through a local feed: check found `5.0.0-rc.3`, download completed, the
  installed AppImage's SHA-256 became exactly the rc.3 artifact, and the relaunched app's embedded
  gateway reported `5.0.0-rc.3`.
- `.deb` path: metadata and the 102,062,144-byte package downloaded from the custom feed, its
  SHA-512 matched `latest-linux.yml`, and the install step handed that file to `xdg-open`.
- Both packages contain `resources/app-update.yml`; `latest-linux.yml` lists the AppImage and the
  `.deb` with matching sizes and SHA-512.
- Packaged Xvfb smoke passed on rc.2 and the final rc.3 build.

### Upgrading from 4.x

- A 4.x `state.db` (the old SQLite state engine, no `PRAGMA user_version`) is moved aside at startup
  as `state.db.v4-<timestamp>` instead of crashing v5's migration with `table settings already exists`.
  The JSON stores that were the 4.x source of truth are then imported in one transaction: connections
  with their endpoints/model lists/resilience, sealed credentials re-keyed under the v5 vault, API
  keys, `requireApiKey`, settings and the last 1,000 usage rows. A marker makes the import idempotent;
  a failure leaves the JSON untouched and the gateway running rather than stuck at “the gateway process
  exited”.
- The renderer's adapted desktop bridge is cached. `desktopBridge()` built a new object per call, so
  every hook that listed it in an effect dependency re-ran its IPC subscription forever — measured
  ~72 % renderer CPU and growing memory on an idle hidden window. Cached once now; the same window
  idles at ~0.1 % CPU.

### Desktop design parity

- The window is again the v4 window: frameless on Linux/Windows, `hiddenInset` traffic lights on
  macOS, 1320×860 with a 960×640 minimum. The dashboard header is the title bar and its drag regions
  are the same classes as v4.
- The header's minimize/maximize/close buttons now reach the main process. They were rendered
  against bridge stubs, so the desktop window showed controls that did nothing and had a native title
  bar above them at the same time.
- Close-to-tray, start-gateway-on-launch and update-check-on-launch are persisted in `config.json`
  (0600) and applied by the main process. Previously the Settings toggles wrote to a renderer-memory
  object and changed nothing. Turning off autostart opens with the gateway stopped and a working
  Start button.
- The `.deb` declares `Replaces`/`Conflicts: omnihilbras-site`, so `apt install` removes the old
  3.90.6 package and replaces `/opt/OmniHilbras` instead of failing with “trying to overwrite
  /usr/share/applications/omnihilbras.desktop”.
- The desktop gateway runs on the fixed port **20198**; the editable port field is gone. At launch a
  listener that answers `/health` as `omnihilbras-gateway` is stopped (SIGTERM, then SIGKILL after
  5 s) and replaced, with a pid file in the shared data directory. A different application on 20198
  is reported with its state and **never killed** — reusing a port is not authorization to terminate
  someone else's process.
- The app lives in the tray again: closing the window hides it, a second launch restores it, and quit
  stops the gateway before exiting instead of killing the child.
- The desktop gateway now uses `$XDG_CONFIG_HOME/omnihilbras` — the CLI's vault — instead of Electron
  `userData`. A v5 desktop store left in `userData` (`state.db`, `kek`, cache) is copied once when
  the shared store is empty. The desktop pair default is back to gateway **20198**, not the
  development **20138**.

### Backup import

- A backup exported by 5.0.0-rc.3 now carries the outer `format: omnihilbras-backup` tag again. The v5
  writer had dropped it, so the dashboard's file picker rejected the app's own export with "not an
  OmniHilbras backup envelope"; the picker also accepts the untagged v5 shape for files already
  exported. Export → verify round-trip confirmed through the gateway with all 13 sections.

### Release workflow and docs

- `.github/workflows/desktop-release.yml`: tag preflight, Linux/Windows/macOS build matrix with
  `--publish never`, and a protected publish job that creates the release with its `latest*.yml`.
- `docs/desktop-updater.md` and `docs/desktop-updater-plan.md` document feed selection, local proof,
  version/channel strategy and signing limits; `apps/desktop/SIGNING.md` records that updates are
  checksum-verified but not signature-verified.

## 5.0.0-rc.1 — 2026-12-11

First release candidate of the v5 rebuild. The v4.14.5 frontend is carried over verbatim under the
frozen design tokens; the gateway, providers and state engine are new TypeScript.

### Gateway and state

- Hono/OpenAPI gateway with the complete v4 route surface (107 concrete routes plus 43 prefixes),
  host/origin guards, dashboard token, SSRF and webhook protections.
- SQLite WAL state with numbered migrations, encrypted vault envelopes, API keys, connections,
  spend/budgets, prompts, evals, MCP, batches, webhooks, rerank and cache surfaces.
- Usage accounting v2 with per-request SQLite rows, honest cache reads, and token-saver telemetry.
- Full-workspace encrypted backup: connections/credentials, API keys, settings, prompts, MCP servers,
  operator stores, usage and spend history, budgets, guardrails, webhooks, batches and cache rows;
  AES-256-GCM with scrypt N=32768 and a 12-character minimum passphrase.
- Inbound MCP server at `/v1/mcp` (Streamable HTTP): built-in `skills_list`/`skills_get` plus
  `gateway_models`, `gateway_connections` and `gateway_usage` tools, authenticated with the normal
  API key. Six built-in skills ship read-only beside operator skills.
- Real per-request pricing: a connection's own catalog quote is billed first, the public models.dev
  list fills provider gaps, and the hand-maintained table is the last fallback. Every usage row
  records which rate was used (`catalog`, `models.dev`, `list-price`, `free`). Historical rows are
  repriced when catalogs refresh or the gateway starts, so the ledger is not a mix of old estimates
  and new quotes. The Usage page reads token and cost totals in k/M/B/T, through billions.

### Providers

- One manifest per provider, six wire families (OpenAI-compatible, Anthropic Messages, Gemini,
  Responses, Kiro, Codex) and shared executors.
- Connection pool with HTTP/2, keep-alive, Happy Eyeballs, GOAWAY fallback and transient transport
  retries; multi-account rotation and model-id indirection.
- Real HTTP(S) egress proxy pools: per-connection round-robin, credentials kept inside the vault,
  SOCKS entries stored but refused with a clear error, missing/disabled pools refuse dispatch.
  Proven live through a local CONNECT proxy.
- Twelve OAuth sign-ins (including ZCode start/poll recording) and live model-catalog fetches.
- Qoder as an API-key provider: a Personal Access Token is exchanged for a short-lived job token and
  the private COSY-signed chat protocol is spoken by a dedicated adapter. No public Qoder inference
  API exists; this is the Qoder CLI protocol, not a compatibility shim.
- Provider marks get true light/dark variants: monochrome marks are inverted to the opposite theme
  and lose the sticker tile, while coloured brand marks keep their contrast tile.

### Token saver

- v4 engine ported to `packages/token-saver`: RTK filters, tool shortener, generic text/JSON/code
  compression, reversible CCR store, history trim, cache-safe sessions and honest accounting v2.
- Assistant turns are kept byte-identical: only tool/system output is rewritten, so a retrieval
  marker can no longer be echoed into a coding agent's next answer. Verified through the gateway with
  an old 20 KB assistant turn and a 28 KB tool result: assistant byte-equal, no marker in the prompt.
- Optional external Headroom integration. Verified live through the gateway on a real provider turn:
  an 83,272-byte prompt was compressed to 23,085 bytes (15,047 tokens recorded saved; Headroom
  reported 12,497) with a 200 response. Fail-open verified twice: a 2.5 MB prompt that timed out and
  a stopped Headroom process both left the turn successful with the saver marked skipped.

### Dashboard, CLI, desktop and docs

- Dashboard lifted from v4 with About and Settings rebuilt, lite `/v1/connections`, light `/health`,
  self-hosted fonts, lazy provider manifests and resized logos. Usage breakdown tables are paged and
  charts truncate long provider/model labels without hiding the full name in tooltips.
- Encrypted backup now has its own page under System, with export, verify and import removed from
  About. The page renders the same shared panel, so both surfaces cannot drift.
- Theme switching uses one compositor View Transition cross-fade; the universal 350 ms per-node
  transition was removed, so a large Usage page no longer restyles thousands of elements to switch.
- Skeleton loading across the dashboard: records, cards, metrics and charts use the page's own shape
  with a compositor-driven shimmer instead of centred "Reading…" text; reduced-motion turns the
  sweep off. Route chunks keep a shaped placeholder too, so the header does not jump.
- Editing a saved account no longer fails with `UNIQUE constraint failed: connections.id`: `PUT
  /v1/connections/:providerId` is an upsert, so the Edit dialog rewrites its own row and preserves
  the account's catalog, health and other opaque data while replacing the endpoint and credential.
- Desktop updater rebuilt as an explicit state machine: background check shortly after launch and
  every six hours, manual tray/Settings check, `.deb` download verified against the feed SHA-512 and
  handed to the system installer, and a required consent step before installing an unverified
  update. `electron-builder.yml` now declares the GitHub publish provider so `app-update.yml` and
  `latest*.yml` are actually generated; without it every check failed with "Cannot find latest yml".
- Zero-dependency CLI with a bundled gateway; Electron 45 shell packaged with electron-builder
  (fuses, protocol handler, safeStorage KEK) and an unpacked-size gate.
- Astro site + Starlight docs, Lighthouse budgets, SBOM (`artifacts/sbom.cdx.json`), signing
  instructions and the cutover runbook.

### Not part of this candidate

- Code signing/notarization: certificates are not available yet (`apps/desktop/SIGNING.md`). Update
  trust is therefore still unsigned: the installer requires explicit consent and the `.deb` checksum
  is verified, but nothing proves the release was authored by this project.
- npm and GitHub publication: the workspace is not a git repository, and publish requires a clean
  tagged tree.
- Production website deploy: handled separately by the operator (Vercel/Cloudflare login).
