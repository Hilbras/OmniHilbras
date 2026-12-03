# Repair plan — bugs, speed and unworked sections

**Baseline:** 4.13.0 (2026-12-03). **Scope:** repair only. No new providers, routes, pages or capabilities.
Every item below is an existing advertised behaviour that is broken, slow, or stored without effect.

This plan was built from three read-only audits of the tree plus measurements on this machine (Node 26.14,
Linux). Where a number is measured it says so; estimates are labelled. The audits were: (1) unworked/stubbed
surfaces, (2) performance hotspots, (3) defects the repository itself admits are still open.

---

## 0. Already repaired in 4.13.0 (do not re-open)

| Fix | Evidence before | After |
| --- | --- | --- |
| Real usage history: SQLite backend writes one row per request, 50,000-record default, `auto` selection, in-place schema migration from the old opt-in `usage.db` | 1,000 records covered 15 hours; every window returned the same rows | `retained` reports `{backend, records, oldestAt, atCapacity}`; 7D/30D/All have history to cover |
| `buildUsageBreakdown` formats a date label once per bucket, not once per record | **Measured 2,350–2,900 ms at 10k records**, synchronous on the event loop | **Measured ~135–207 ms at 10k** (12–14× faster) |
| Summary no longer inherits the 10,000-row page clamp | 50k retained, totals described the newest 10k while `retained` said 50k | `matchUsageRecords` has no limit; a page still clamps |
| Cache and reasoning report measured counts | `0 read / 0 write` for silence | `cacheMeasured` / `reasoningMeasured`; the card shows `—` when nothing was reported |
| Usage page live refresh, one request on the default view | Only refreshed on open/Refresh; two full aggregations each time | Silent 10 s poll while visible; one aggregation on page 0 / no outcome filter |
| MCP timeout test measured the handshake with a 250 ms budget | Flaked under load while `initialize` started a child | Measured against an HTTP peer that hangs `tools/call`; deterministic |

### Phase 1 shipped in 4.14.0

- **U-03/U-02:** SQLite page queries push every filter and `LIMIT` into SQL (the page no longer parses the whole
  window); `view=rows` answers the table without pricing or a breakdown; the default page view makes one request.
- **C-01/C-02:** connection lookups by id use `getRecord` instead of cloning the whole vault; `planRoute` keeps the
  one list it needs; the counter flush window moved from 250 ms to 5 s (2.93 MB rewrite measured at 20×500).
- **D-05:** `reserveBudget` now runs on audio, video create, system-one, fetch and search; the video surface
  honours a key's `allowedRoutes`.
- **H-01:** guardrail prompt serialisation is skipped when no guardrail store is configured.
- **X-01…X-04:** skills, tunnels, MITM and proxy pools say "stored only" and what that means.
- **X-10:** the audit trail travels in the encrypted backup; About/README enumerate the sections that do not.
- **X-11:** audio is documented as a route with no bundled capability and a behaviour test pins the 501.
- **X-06/S1:** the defect-register generator reads the manifest (the old parser found zero cards); the register is
  regenerated and an offline test requires every card to have a row.
- **F12 (first batch):** audio and video-gate behaviour tests.

### Phase 2 shipped in 4.14.1

- **H-02:** `/v1/models` caches its projection against the connection revision and answers a matching
  `If-None-Match` with a 304 from a weak tag; a virtual-model write invalidates it explicitly.
- **H-03:** a health sweep probes at most three adapters at once (order preserved), and the startup sweep
  is delayed 2 s so the first requests are not competing with a dozen credential probes. `stop()` cancels
  the delayed kickoff.
- **D-01 (dashboard liveness):** the 4 s poll asks the gateway's `/` index — a few hundred bytes with the
  build version — instead of downloading and parsing `/v1/connections` (2.93 MB at 20×500). The desktop
  path guard allows `/` for the same reason.
- **D-02 (state fingerprint):** `stateFingerprint` is now two counters, not a rebuilt and stringified
  connection list: `ConnectionManager` bumps a revision on every write, `HealthRegistry` bumps a displayed-
  state revision on failures/error changes, and routine successes are excluded.
- **X-12:** `DELETE /v1/cache` clears the semantic cache too and reports `{exact, semantic}` counts.
- **X-13:** `setup --yes` runs the gap fixes without a TTY, then re-inspects so its exit code describes
  what is still missing.
- **X-14:** `providers --all` is removed from the declared flags and the docs; it was parsed and ignored.
- **X-15:** `/v1/settings` computes `localOnly` from the bind host and reports `container` from the loaded
  config, so a container on `0.0.0.0` no longer claims to be loopback-only.
- **X-16:** `/v1/pxpipe` reports `configured`/`not_configured` with `probed: false`; it never claimed a
  health verdict it had not measured.
- **X-17:** a missing spend/cache/token figure renders as `—`, not `0`; zero remains zero.
- **X-18:** the unused English/Arabic catalogue, RTL provider and catalogue-only test are deleted; the
  migration/design docs say the dashboard is English-only.
- **X-19:** OpenCode Go errors name OpenCode Go, not OpenCode Zen, with an adapter test.
- **X-20:** the unused media stub, the unreachable "Soon" branch, `UsageStore.clear`, and the never-called
  `CredentialProvisioner.describe/revoke` are removed.
- **P-03/P-04/P-05:** tool-result compression returns the original array when nothing is long; prompt-token
  estimation sums lengths instead of joining the conversation; fixed SQLite statements are prepared once.
- **D-04 (bundle):** the single-field port schema no longer bundles zod; the dependency is removed.
- **F12 (second batch):** behaviour tests for prompts, webhooks (and `/v1/webhooks/test`), workspaces,
  provider nodes and `/v1/pxpipe`.

### Phase 3 shipped in 4.14.2

- **D-18:** every core store reads its state document with an explicit byte cap (the ten that read without
  one: audit, MITM, provider nodes, jobs, proxy pools, virtual models, skills, tunnels, workspaces,
  request details); the boot-time settings file is refused above 1 MiB before it is read. A source guard
  fails on a future `document.read()` with no bound.
- **D-16:** a TTL of zero still binds the address the check just judged to the connection (one-second
  binding, not a reused verdict), and both verdict and binding maps are pruned and bounded.
- **D-15 (partial):** a connection addressed to the gateway's own listening port is refused by port, so
  every other loopback endpoint keeps the local-inference exemption.
- **D-27:** both web-session drivers hold one profile lock for the whole turn and release it when the page
  closes, so two turns on one account cannot race the same browser profile.
- **S-05:** the opt-in file rate-limit store appends a line per window instead of read-parse-rewrite on the
  request path, with an mtime/size check and a 1 MiB compaction bound.
- **D-06 (partial):** batch items now write a usage record and settle the spend they reserved.
- **D-04 (partial):** every JSON state-document write takes the same interprocess lock the vault uses, so
  two writers cannot interleave a replacement.
- **S-02 (partial):** the request-detail document is written compactly instead of pretty-printed.
- **E2E:** the liveness probe's `/` index is stubbed like the other gateway calls, so the visual baselines
  and the route-chunk test measure the page rather than a refused probe (4.14.1's e2e failure).

**Deliberately not done, with the reason:**
- **D-07** (deny `external_directory` by default) contradicts a measured result recorded in `AGENTS.md`:
  denying it refused every file the caller's agent asked about while the turn still looked successful.
  The default stays `auto`, `project` is the confined mode, and `all` remains opt-in.
- **D-17** (tunnel/webhook/proxy secrets in the vault) needs a store-level secret-reference redesign and a
  backup migration; moving one field without the other would leave a restore that silently drops it.
- **S-03/S-04** (streaming backup, bucket-instead-of-whole-file spend ledger) are storage redesigns, not
  repairs of a wrong answer; the current paths are bounded and measured.
- **D-04's lost-update half** needs a read-modify-write API per store. The write lock removes interleaved
  replacement; it cannot merge a store that loaded before another process wrote.
- **Fusion/smart-router inner turns** still contribute only the outer usage record; recording each panel
  member needs a per-member attribution decision (which key? which request id?) that is a product choice.

### Phase 4 shipped in 4.14.2

- **S2:** all three visual baselines are enabled (`keys`, `providers`, `settings`, dark and light). The
  measured 1,845 / 541-pixel instability was the shell's liveness probe, which this spec did not stub;
  the probe now targets `/` and is stubbed like every other gateway call. Two consecutive runs of the
  full suite pass against the committed baselines.
- **D-25:** the adapter doubles already meet through one import seam
  (`Kernel/SDK/tests/harness/index.js`), which re-exports the transport, fetch and driver doubles and
  states why three interfaces cannot be one. No second seam was added.
- **D-26:** every adapter without a capture already states a reason in `fixture-coverage.test.js`, and
  the guard fails on a new adapter that has neither. No capture was manufactured for this pass; the
  entries that need a credential still say so.
- **D-24 (not done):** `CredentialProvisioner.create` cannot be added honestly: the adapter contract
  has no sign-in-start method, and the remaining blocks are provider-specific browser/device flows.
  Specifying `create` would be a new abstraction, not a fixture, and the unused `describe`/`revoke`
  half was removed in 4.14.1 so the seam states only what it does.

### Follow-ups shipped in 4.14.3

- **Startup token window:** the gateway publishes its dashboard token only after a successful bind (so a
  process that lost the port race cannot clobber the winner's token). The shipped proxy now waits up to
  250 ms for that file before forwarding a same-origin call, instead of forwarding without the token and
  producing the 401 that the CI smoke test hit once. Pinned by a test that removes and re-publishes the
  token mid-request.
- **S-01:** the JSON usage fallback keeps its own 5,000-record cap; `OMNIHILBRAS_USAGE_MAX_RECORDS=50000`
  no longer makes a whole-file store rewrite tens of megabytes when `node:sqlite` is absent.
- **P-02:** `/metrics` renders at most once per 10 s per gateway process, so a scrape at 50k records is
  not a 418–518 ms full-store walk; a second collector or a retry shares the pass. The body is still
  sent with `no-store` and the gateway states the bounded staleness.
- **D-03:** `/v1/system` caches its 120 ms two-sample host measurement for 5 s.
- **D-06:** batch items, fusion panel members, the fusion judge, and the smart router now each write a
  usage record and settle their spend — the internal turns a client route never sees are no longer
  invisible.

### Follow-ups shipped in 4.14.4

- **U-02:** the priced `/v1/usage` summary is cached for at most 15 s per gateway. The key is the store's
  record revision plus the model-catalog tag, so a new request or a price/connection edit invalidates it
  immediately; the TTL only stops an idle page from re-pricing every matched record on every 10 s poll.
  Paged/filtered views and `view=rows` are unchanged. Usage stores expose `revision()`, asserted for both
  SQLite and JSON by the contract suite.

### Follow-ups shipped in 4.14.5

- **D-17:** a tunnel `token`, a webhook signing secret and every proxy-pool entry (which may carry
  `user:pass@`) are encrypted at rest with the installation master key (`secrets.key`, shared with the
  connection vault) under a distinct HKDF label. A legacy plaintext record still loads and is sealed on
  its next save; API responses stay decrypted to a trusted caller. `secret-stores.test.js` proves the raw
  files do not contain the secret, a restart reads it back, and a wrong key cannot open it.
- **S-02:** `request-details.json` is one record per line. A record is one small fsynced append, not a
  rewrite of the bounded history; the journal is compacted at twice the record bound, and a legacy
  single-object file is migrated on its next record.
- **S-04:** the spend ledger is an append-only journal (one event per settled request, hold or release)
  instead of a whole-document rewrite every 250 ms. Events are coalesced by the existing 250 ms flush,
  compacted to a snapshot past 20k lines, and a legacy object document is migrated on the first flush.
- **S-03 (partial):** export checks the envelope's structural size bound before returning instead of
  decrypting its own fresh result, removing a second scrypt pass; the payload is still built in memory,
  so true streaming remains deferred.
- **Still deferred:** D-04's lost-update half (needs a per-store read-modify-write API), D-24 (would be a
  new adapter abstraction), S-03 streaming, and D-07 (the measured AGENTS.md result stands).

---

## Priority model

- **P0** — data loss, wrong numbers presented as measured, or a synchronous block on the gateway's event loop.
- **P1** — a security containment gap, spend outside a cap, or a user-facing surface that cannot do what it
  appears to claim.
- **P2** — measurable waste, durability risk under concurrency, or a guard that is skipped.

---

## Workstream A — Usage truth and speed

| ID | Pri | Problem | Evidence | Repair | Acceptance |
| --- | --- | --- | --- | --- | --- |
| U-01 | P0 | Date label per record in timeline bucketing | measured 2.9 s/10k; `usage-breakdown.ts:150` (old) | **Done in 4.13.0**: key is cheap, label once per bucket | ≤250 ms at 10k (measured 200) |
| U-04 | P0 | Totals silently capped at the newest 10k of 50k retained | `usage-store.ts:305` clamp used by `summary` | **Done in 4.13.0**: `matchUsageRecords` for totals, `selectUsageRecords` for pages | 10,500 records → totals 10,500, page 10 |
| U-03 | P1 | SQLite `rows()` parses every matched JSON row before the page limit; aggregation runs in JS | **Measured `list({limit:10})` 418 ms at 50k; `summary` 439 ms** | Push `LIMIT` into SQL for row pages; aggregate `COUNT/SUM` in SQL for totals/byKey; keep full-row shields for breakdown only | page 0 rows ≤50 ms at 50k; summary ≤150 ms |
| U-02 | P1 | Both page loads aggregate everything; aggregation is recomputed on every poll | **Measured ~2×2.7 s at 10k before U-01; ~2×0.3 s after** | Already: one request on default view. Remaining: cache the computed summary by `(query, store sequence)` for ~10 s, or add `view=rows` so the rows request skips pricing/breakdown | one aggregation per 10 s poll; p95 page load ≤400 ms at 50k |
| S-01 | P1 | Raising `OMNIHILBRAS_USAGE_MAX_RECORDS` also raises the JSON store's cap, which rewrites the whole file every 250 ms | `usage-store.ts:545-580`; factory passes one `maxRecords` to both | Keep the JSON cap independent (hard 5,000 or lower) or move it to append-only JSONL; refuse a 50k JSON store | JSON store never serializes >4 MiB per flush |
| S-03 | P1 | Backup materialises all usage rows, encrypts, then decrypts the whole envelope to verify | measured 50k export 1.69 s + 77 ms stringify → 15.25 MB; scrypt twice | Stream rows into the backup; enforce the size bound before encrypting; verify with a MAC/hash | backup of 50k completes <2 s, memory bounded |
| P-02 | P2 | `/metrics` parses and loops all retained records on each scrape | same 418–518 ms path at 50k | Maintain counters at write time or cache the exposition for 10–30 s | scrape ≤50 ms at 50k |

---

## Workstream B — Request-path speed

| ID | Pri | Problem | Measured | Repair | Acceptance |
| --- | --- | --- | --- | --- | --- |
| C-01 | P1 | Five full `connections.list()` calls per routed request; each deep-clones `modelMeta` | **Measured per list: 5.2 / 15.1 / 87 ms at 10×200 / 20×500 / 30×1000 models**; ~26 / 75 / 435 ms per request | Load the connection once per request scope; add a lightweight routing projection without `modelMeta`; use `getRecord(id)` where an id is already known | connection work ≤2 ms on a 20×500 install; one load per request |
| C-02 | P1 | Usage-counter flush rewrites and fsyncs the whole `connections.json` every 250 ms, blocking `list()` behind the mutation queue | payload 2.93 MB at 20×500; stringify 38 ms; 4 Hz | Move `requestCount`/`lastUsed` counters to their own small document; flush on a longer interval/shutdown; never serialize catalog metadata for a counter | counter writes <20 KB and no hot-path `list()` waits |
| H-01 | P1 | Full conversation `JSON.stringify` twice per chat request — guardrails serialize before checking the store is disabled; token-saver builds a signature | **Measured 5.99 ms per 1 MB per call → ~12 ms/MB** | Make guardrails accept messages/lazy text; skip when no policy is configured; hash/stream the signature | no stringify when guardrails are off; ≤1 pass for token-saver |
| H-02 | P2 | `/v1/models` rebuilds and serializes the whole catalog each request | **Measured 162 ms build + 20 ms stringify, 1.77 MB at 10k models** | Cache the projection by connection-store revision; ETag/If-None-Match | p95 ≤20 ms cached, response unchanged |
| H-03 | P2 | Health sweep hits every adapter at startup and every 60 s, competing with traffic | code note: 8.45 s for 13 providers | Stagger/backoff probes; keep startup sweep out of the first-request window | first request not blocked by sweep |
| P-03 | P2 | Tool-result preprocessing splits/encodes every tool message per request | `compressToolResults`, `toolResultBytes` | Return the same array when nothing exceeds the threshold; reuse one `TextEncoder`; schema bytes once | no allocations for a 1-tool conversation |
| P-04 | P2 | `estimatePromptTokens` joins the whole conversation when usage is unreported | one full copy per request | Sum per-message lengths without concatenating; only when a field needs it | no join for ordinary requests |
| P-05 | P2 | SQLite `record()` prepares the insert per request and is synchronous on completion | **Measured 47–87 µs per insert** | Cache prepared statements; batch/queue off the response path | ≤20 µs amortized |
| P-01 | P2 | Launcher runs `tsc` on every start; typecheck 23.8 s / 460 MB | measured | `incremental` + `tsBuildInfoFile`; launcher runs built `dist` and rebuilds only when sources are newer | warm start ≤2 s on unchanged sources |
| D-01 | P2 | Dashboard liveness poll downloads the full connections list every 4 s to read a version | **Measured 2.93 MB / 38 ms stringify / 65 ms parse at 20×500** | Use `/health` or a tiny `/v1/ping`; never parse the list for a version | idle poll ≤10 KB, ≤50 ms client work |
| D-02 | P2 | `stateFingerprint` rebuilds and stringifies the connection list once per second per SSE client; per-request health counters are in the fingerprint | measured 6 / 17.5 / 91 ms per second per client | Maintain a revision counter bumped only on mutations; exclude `successes/lastCheckedAt` | fingerprint O(1) |
| D-03 | P2 | `/v1/system` sleeps 120 ms per sample; AppHome polls every 2 s | code | Cache the last sample for 5 s; poll every 5–10 s | sample served from cache |
| D-04 | P2 | Usage page bundles recharts (361 KB/101 KB gzip) and the provider page pulls zod (115 KB/28 KB gzip) | `pnpm analyze` | Replace the usage timeline with hand-rolled SVG or split it behind another interaction; lazy-load zod only for the schema tab | usage page chunk ≤150 KB raw |

---

## Workstream C — Unworked sections (stored, listed, never applied)

These are the places where the product shows a saved configuration but no code reads it for its stated purpose.
The repair is **honesty first**: either the section says "stored only, not applied" and stops implying effect, or
the capability is promoted out of this plan as a feature. Wiring them is not a repair-sized change.

| ID | Pri | Surface | What exists | What actually happens | Repair |
| --- | --- | --- | --- | --- | --- |
| X-01 | P1 | **Skills** (`/dashboard/skills`, `/v1/skills`) | Create/update/enable records with content | Only the CRUD route and `/v1/observability` read the store; no inference path injects a skill into a prompt | Either inject enabled skills into the system message (feature; out of scope) or label the page "Stored only — not applied to requests" |
| X-02 | P1 | **Tunnels** (`/dashboard/tunnels`, `/v1/tunnels`) | Saved tunnel URL/token records | No tunnel process is started or managed anywhere; only the store/list and observability read them | Label "Stored only — this build starts no tunnel", or remove the page until a runtime exists (feature) |
| X-03 | P1 | **MITM** (`/dashboard/mitm`, `/v1/mitm`) | Saved interception profiles | No proxy/interception listener reads them; the page and store are the whole feature | Same: label as stored configuration, not an active interception surface |
| X-04 | P1 | **Proxy pools** (`/dashboard/proxy-pools`, `/v1/proxy-pools`) | Saved pools and credentials | A non-`none` pool is refused with `CONFIGURATION_ERROR` at dispatch; no transport applies it | Either enforce egress selection (feature) or state clearly that pools are not applied and remove the selector from connection forms |
| X-05 | P1 | **Qwen Web card** | `status: available`, three models listed, check route | Every turn is refused by Alibaba's `RGV587_ERROR` bot gate; no connect route exists | Set the card to unavailable/unsupported and keep the reason visible; do not list models as usable |
| X-06 | P2 | **Provider defect register** (`docs/architecture/provider-defects.md`) | Generated table of 70 cards | `node scripts/build-provider-defects.mjs --check` exits 1 (71 cards now); the guard is skipped without the 9router tree | Regenerate; make the check self-contained in CI (compare cards/registry, not an external tree) |
| X-07 | P2 | **Android companion** | Debug Capacitor shell | No release signing, no physical-device verification, no QR pairing | State it as a developer preview; do not call it a supported distribution surface |
| X-08 | P2 | **Desktop update authenticity** | App updates from a feed with user consent | `trustedUpdate()` returns `signed: false`; verification is unimplemented | Keep the consent gate explicit and say "unsigned" in the UI; signing is a feature |
| X-09 | P2 | **Prompts** | Versioned content with a render route | No automatic application to a request; it is a content library with an explicit render endpoint | Page already reads as a registry; verify no text implies automatic use |
| X-10 | P1 | **Backup “every store” claim** | About page and README say the encrypted backup exports every store | `backupSections()` omits `audit` (which already implements export/import), `webhooks`, `guardrails`, spend ledger, jobs, batches and `settings.json`; restore silently leaves them behind. `backup-sections.test.js` checks a hard-coded 11-item list, so it cannot catch an omission. Evidence: `service.ts:3599-3622`; `AboutPage.tsx:110,119-122`; `README.md:552-553`; `audit.ts:27-28,86-96` | Carry the omitted stores, or state exactly which sections travel and which do not; make the test enumerate the gateway's stores rather than a list |
| X-11 | P1 | **Audio API advertised, unreachable** | SPEC says `POST /v1/audio/speech` and `/v1/audio/transcriptions` are “implemented”; README lists speech/transcription | No bundled adapter declares `capabilities.audio` (`grep "audio: true"` returns nothing), so every request ends `501 NOT_SUPPORTED` before a provider; the route has only a membership test. Evidence: `SPEC-SDK.md:609`; `README.md:85,457`; `service.ts:4644-4658`; `openai/adapter/index.ts:32` | Either declare and implement audio on the OpenAI adapter (promote as feature), or mark the routes “route exists; no bundled provider serves it” in SPEC/README and add a behaviour test for the 501 |
| X-12 | P2 | **`DELETE /v1/cache` leaves the semantic cache** | Migration note says the endpoint empties the opt-in semantic cache | `clearResponseCache()` clears only `ResponseCache`; `SemanticCache` has no `clear`, and the route still answers `{cleared:true}`. Evidence: `MIGRATION-4.3.md:36`; `routes/cache.ts:6`; `service.ts:5801-5804`; `semantic-cache.ts` | Add `SemanticCache.clear()`, call it from `clearResponseCache`, and answer with both counts |
| X-13 | P2 | **`omnihilbras setup --yes` is a no-op for fixes without a TTY** | CLI docs say `--yes` performs the fixes | The non-TTY branch installs only the shortcut and prints every detected gap; only the interactive branch runs `gap.fix`. Evidence: `docs/CLI.md:77`; `cli/commands/setup.mjs:118-146,172-187` | Run `gap.fix` in the non-TTY branch when `--yes` is set; test with a fake non-TTY |
| X-14 | P2 | **`omnihilbras providers --all` is accepted and ignored** | Usage text documents the flag | `run()` destructures `{client,out,args}` and never reads `flags.all`; output is identical with and without it. Evidence: `cli/commands/providers.mjs:13-15`; `docs/CLI.md:85` | Read the flag and change the query/output, or remove it from the usage text and the declared flags |
| X-15 | P2 | **`GET /v1/settings` reports `localOnly: true` in a container** | The route says loopback is enforced twice | `OMNIHILBRAS_CONTAINER=1` allows `OMNIHILBRAS_HOST=0.0.0.0`, and the shipped Dockerfile sets both; the response still says local-only. Evidence: `routes/settings.ts:105-106`; `config.ts:226-229`; `Dockerfile:27-28` | Report the actual bind host/interface policy, and state container mode explicitly |
| X-16 | P2 | **`GET /v1/pxpipe` is a constant** | Documented as a pipe health check | Always returns `{pxpipe:'ok'}` with a timestamp; never reads `config.pxpipe`, calls the configured URL, or reports “not configured”. Evidence: `routes/pxpipe.ts:8-10`; `SPEC-SDK.md:548`; `config.ts:237,277-283` | Return `not_configured` when unset, and a real probe (bounded, fail-open) when configured — or rename the route to a status read |
| X-17 | P2 | **Dashboard surfaces render unmeasured values as zero** | The repo's own rule is “missing is missing” | ApiKeys spend falls back to `'0.00'` on a failed read; TokenSaver cards use `?? 0` for totals/cache, so a partial response shows `0 tokens`, `0 / 0` requests and `0 / 0` cache. Evidence: `ApiKeysPage.tsx:180,465`; `TokenSaverPage.tsx:62-64,86-89` | Render `—` when the read failed/partial; add a test that asserts no fallback to `0` on error |
| X-18 | P2 | **i18n catalogue and RTL are dead code** | The subsystem claims two languages ship and RTL is proven | `I18nProvider` wraps only the marketing `App`; no component calls `useI18n()`/`translate()`, and `dashboard.tsx` mounts without the provider; `tests/i18n.test.js` only checks catalogue text. Evidence: `src/i18n/index.tsx:4-8,65-81`; `src/main.tsx:5,20-27`; `src/dashboard.tsx` | Wire the provider and at least the dashboard shell, or delete the subsystem and the tests that imply it is shipped |
| X-19 | P2 | **OpenCode Go errors name OpenCode Zen** | A provider subscriber needs the right name | The adapter identifies as “OpenCode Go” but its model-list, auth, rejection, streaming and free-tier errors all say “OpenCode Zen”. Evidence: `Kernel/SDK/opencode-go/adapter/index.ts:406,477,505-507,590-592,608-610,640,820` | Replace the copied labels; add a test asserting the error names the adapter's own provider |
| X-20 | P2 | **Dead stub code remains** | Code that no route reaches hides missing capabilities | Unused `notImplemented()` (`routes/media.ts:9`), an unreachable `pending` “Soon” branch (`DashboardShell.tsx:55,116-128`; no `pending: true`), `UsageStore.clear()/size()` implemented and tested but never routed, `CredentialProvisioner.describe()/revoke()` only `refresh()` called. Evidence above | Delete what is unreachable; if a clear/revoke capability is intended, add the route/test (not in this plan) |

---

## Workstream D — Security and spend containment

| ID | Pri | Defect | Evidence | Repair |
| --- | --- | --- | --- | --- |
| D-01 | P1 | Owner keys are full administrators; per-key rpm/budget/route limits are not containment | `api-keys.ts:6-7`; `api-keys.ts:36-45`; `server.ts:553-565` | Require dashboard trust for key CRUD, `/v1/settings` and `/v1/backup/export`; or add an explicit admin capability. State in the key dialog that limits are not containment |
| D-02 | P1 | Workspace scope is a listing filter, not authorization | `service.ts:3358-3360` vs `:4882`; OAuth saves carry no workspace | Filter/refuse at dispatch; stamp sign-in saves with the key's workspace; or remove the workspace-scope claim |
| D-03 | P1 | CLI/Vite proxy trusts a browser-set `sec-fetch-site` header to attach the dashboard token | `cli/server-src/static.mjs:163-167`; `vite.config.ts:253-262` | Bind the token to a native channel/OS identity; keep the dev proxy explicitly local-only; document the trust boundary |
| D-04 | P1 | Only the connection vault has an interprocess lock | `connections.ts:1327`; `state-document.ts:53,164` | Reuse the vault lock for every mutating store, or take one state-directory lock in the gateway |
| D-05 | P1 | Budget gates missing on paid non-inference routes; `/v1/videos` also bypasses the route allowlist | `media.ts:16-33`; `video.ts:59-69`; `systemone.ts:31-54`; `fetch.ts:45-52`; `server.ts:495-498` | Call `reserveBudget` in those handlers; enforce `allowedRoutes` in the public LLM gate or add video to management paths |
| D-06 | P2 | Smart-router/fusion/batch turns spend without usage records; batch reservations not settled | `service.ts:5009-5063,5143-5235,5835-5875` | Record and settle one usage entry per internal turn |
| D-07 | P1 | OpenCode service default allows `external_directory`, so a gateway key reads the user's home | `opencode-service.ts:311-326` | Default to deny; make the wide scope an explicit opt-in with a warning |
| D-08 | P1 | Live DeepSeek Web tokens remain in git history (`834e5dad`, `f5beab92`) | `docs/reports/security-audit-2026-11-29.md:89-98` | **User action:** sign out/in the account; rewrite history if the repo was shared |
| D-09 | P2 | Unsigned desktop updates; Docker base image uses a moving tag | `desktop/main.mjs:229-241`; `Dockerfile:2` | Pin the Docker digest; keep the update consent gate explicit |
| D-15 | P2 | Loopback provider endpoints unrestricted, including the gateway's own proxy | `transport.ts:165-169`; SDK `url.ts:18` | Allowlist known local provider ports; refuse the gateway's own origin |
| D-16 | P2 | DNS verdict not bound to the dial when cache TTL=0/pool off; verdict map unbounded | `destination-check.ts:158-167`; `provider-http.ts:118,255` | Bind the judged address for TTL=0; prune expired verdicts |
| D-17 | P2 | Webhook/tunnel/proxy secrets stored in plain JSON | `tunnels.ts:55-56`; `webhooks.ts:115`; `proxy-pools.ts:31-40` | Move them into the encrypted vault |
| D-18 | P2 | Ten stores read state with no byte cap; settings read whole at boot | `state-document.ts:53,164`; `settings.ts:72` | Pass byte caps to every read |
| D-19 | P2 | Backup carries auth state but not spend/guardrails/audit/jobs; 8-char passphrase floor | `service.ts:3607-3624`; `backup.ts:13-15` | Decide policy; carry or explicitly exclude; raise passphrase strength |
| D-20 | P2 | OpenCode runtime extracts an archive with system `tar`/`unzip`, then executes the result | `opencode-runtime.ts:976-989` | Extract one known member with a byte cap; no system tar |
| D-21 | P2 | DuckDuckGo challenge JavaScript runs in `node:vm` | `duckduckgoChallenge.ts:130-133` | Move out of process; `vm` is not a sandbox |
| D-23 | P2 | Per-connection limits/retry budgets are process-local | `routing.ts:158-160` | Share the window store or document single-process |

---

## Workstream E — Durability and data

| ID | Pri | Problem | Evidence | Repair |
| --- | --- | --- | --- | --- |
| S-02 | P2 | Request-detail store writes a pretty-printed whole file with two fsyncs per request | `request-details.ts:184-204,113-118` | Append one JSONL line; flush on a timer |
| S-04 | P2 | Spend ledger and connection counters both whole-file rewrite every 250 ms; snapshot scans all buckets | `spend-ledger.ts:196-218,160-181`; `connections.ts:1279-1289` | Append-only/SQLite buckets; indexed snapshot |
| S-05 | P2 | Opt-in file rate-limit store does synchronous whole-file read+write per request | `rate-limit.ts:75-102` | Keep memory default; use SQLite/append for shared |
| D-18 | P2 | Store load without a byte cap | see D-18 | Cap reads |
| D-27 | P2 | Two turns on one web-session account share a profile directory without serialization | `chatgptWeb.ts:172,196`; `geminiWeb.ts:321` | Serialize turns per account/profile in the driver |

---

## Workstream F — Guards that hide defects

| ID | Pri | Guard | Problem | Repair |
| --- | --- | --- | --- | --- |
| S1 | P1 | 9router catalog tests | Six tests skip without an external tree; with it, the defect-register test **fails** (X-06) | Make the card/registry comparison self-contained; drop the external-tree requirement for the register check |
| S2 | P2 | Visual e2e | `providers` and `settings` baselines are `test.fixme` (1,845 / 541 varying pixels) | Stabilise the pages (fonts/animations/clock) and enable baselines |
| D-22 | P1 | Provider defect register | Stale by one card; `--check` fails | Regenerate in the same commit that adds a card; run the check in `pnpm verify` (offline form) |
| D-24 | P2 | `CredentialProvisioner` seam | No `create`; service still owns provider-specific sign-in blocks | Add `create` and move the remaining blocks |
| D-25 | P2 | Adapter harness | Three doubles (transport/fetch/driver) can drift | One seam or a documented split with a contract test |
| D-26 | P2 | Wire fixtures | 6 captures across provider packages; auth/error/rate-limit/timeout missing for nearly all | Capture when credentials exist; keep explicit "no capture" reasons |
| S3 | P2 | SQLite tests skip without `node:sqlite` | On Electron/Node 20 the backend is untested | Keep the skip explicit; run the backend in CI on a Node with `node:sqlite` (CI uses 24) |
| F12 | P1 | **28 advertised concrete routes have no behaviour test** | An advertised route can return `NOT_SUPPORTED` for every provider and the suite stays green — X-11 is exactly that | Route scan: `/v1/pxpipe`, `/v1/prompts`, `/v1/workspaces`, `/v1/provider-nodes`, `/v1/webhooks`, `/v1/webhooks/test` and others appear only in a membership list or store-level test. `route-policy.test.js:8-9` is not a behaviour test | One dispatch test per advertised route: a real request, a real response shape, and the documented failure mode. Start with the routes above and the paid media routes |

---

## Sequencing

**Phase 0 — done in 4.13.0.** U-01, U-04, cache measurement, retention metadata, live refresh, default-view
single request, MCP timeout determinism.

**Phase 1 — correctness and containment (P0/P1).**
1. U-03 SQL page limit + aggregate path, U-02 summary cache.
2. C-01 one connection load per request, C-02 counters out of `connections.json`.
3. D-03 proxy token trust, D-05 budget/allowlist gaps, D-01 owner-key surface, D-02 workspace dispatch.
4. X-01…X-05 honest labels (skills, tunnels, MITM, proxy pools, Qwen Web); X-10 backup scope stated and
   carried where it already has export/import; X-11 audio routes stop claiming a working surface.
5. S1/X-06 defect register regenerated and guarded offline; first batch of F12 route behaviour tests.

**Phase 2 — request path and dashboard.**
H-01 lazy guardrails/stringify, H-02 models cache, H-03 health staggering, D-01/D-02 liveness and fingerprint,
P-03/P-04 allocation cuts, D-04 chart/zod weight, X-12 cache clear, X-13/X-14 CLI flags, X-15 container fact,
X-16 pxpipe health, X-17 zero-vs-absent in ApiKeys/TokenSaver, X-18 i18n decision, X-19 provider labels,
X-20 dead-code cleanup, remaining F12 routes.

**Phase 3 — durability and security depth.**
D-04 store locks, D-06 internal usage, D-07 OpenCode default, D-15/D-16 destination binding, D-17 encrypted
secrets, D-18 caps, S-02…S-05 write paths.

**Phase 4 — test and fixture coverage.**
S2 visual baselines, D-25 harness, D-26 fixtures, D-24 provisioner `create`.

---

## Acceptance targets

- `/v1/usage` p95 ≤ **250 ms** at 50,000 retained records; one aggregation per page refresh; no synchronous
  call in the route >100 ms.
- Routed request overhead from connection state ≤ **2 ms** on a 20×500 install; no full-file write on the
  request path.
- Idle dashboard liveness ≤ **10 KB per poll**; `stateFingerprint` O(1).
- No page lists a configuration as active when no code reads it for that purpose.
- `pnpm verify` green, plus the specific tests named per workstream.
- Every P1 has a regression test that fails before the fix.

---

## Explicit non-goals (features, not repairs)

- New providers, model catalogs, routes or dashboard pages.
- Building a tunnel runtime, an MITM proxy, skill injection, or proxy-pool egress as new capability — these are
  labelled honestly in Phase 1 and can be promoted by the operator as feature work.
- RBAC roles beyond closing the owner-key containment gap; workspace isolation is repaired as authorization,
  not expanded into a tenancy product.
- 9router feature parity, Android release signing, desktop code signing (tracked, not in this plan).
