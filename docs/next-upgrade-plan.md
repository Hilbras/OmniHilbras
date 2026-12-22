# Next upgrade plan — v5.4 → v5.6

Status: **W1 done in 5.4.0**, **W2 + 4B + 4C done in 5.4.1**, **W3 + Tier 1 parity done in 5.5.0**;
remaining: ZCode 4.0 signed protocol (time-boxed) and Tier 2/3 providers.
Related: `docs/provider-matrix.md`, `docs/reports/provider-parity-2026-12-22.md`,
`docs/reports/providers-verified/`, `apps/desktop/SIGNING.md`, `PLAN.md` §6 (no 9router imports).

## Why these four

5.3.x closed the provider-quirk, retry, desktop-CORS and site-download issues. What remains is
capability depth rather than breakage:

1. `/v1/responses` can emit tool calls but cannot accept a tool result on the next turn, so a
   Responses-wire agent cannot run a multi-turn tool loop through the gateway.
2. A few providers are blocked on protocol/sign-in work (ZCode 4.0 signed client, two upstream
   OAuth blockers) and macOS ships arm64 only and unsigned.
3. `docs/provider-matrix.md` marks nothing as **live verified** — there is no scripted proof a real
   provider call passed, so regressions (like the CodeBuddy/OpenCode session headers) are found by
   users.
4. Operator polish: retry timing is not shown in the usage UI, the Snap Store listing icon is not
   part of the release script, and there is no recorded parity view against the 9router registry.

---

## Workstream 1 — `/v1/responses` tool loop (target: **5.4.0**)

### Verified current state

- **Output already works**: `apps/gateway/src/routes/responses.ts` emits
  `response.output_item.added` (`function_call`), `response.function_call_arguments.delta`,
  `.done`, `response.output_item.done`, and includes `function_call` items in `response.completed`
  (`startTool`, the delta loop, and the `status === 200` block). Non-stream `fromChatResponse`
  (`packages/providers/src/translators/responses.ts:105`) also emits `function_call` output items.
  `docs/provider-matrix.md:118` ("tool streaming deferred") is stale.
- **Input is the real gap**: `responsesRequestSchema` (`packages/contract/src/responses.ts`)
  accepts only `{ role, content }` input items; `function_call` and `function_call_output` are
  rejected by validation (verified with `safeParse`). `toChatRequest`
  (`packages/providers/src/translators/responses.ts:61`) maps only `item.role` / `item.content`,
  so the second turn of an agent loop (the tool result) cannot be represented.
- No tool cases exist in `apps/gateway/test/responses.test.ts`.

### Tasks

- **R1.1 Contract** — `packages/contract/src/responses.ts`: make the input item a discriminated
  union of `message` (`role`, `content`), `function_call` (`call_id`, `name`, `arguments`, optional
  `id`), `function_call_output` (`call_id`, `output` string or JSON value), plus pass-through
  handling for `reasoning` items (ignored or preserved). Keep string `input` working.
  Add schema tests.
- **R1.2 Translator** — `toChatRequest`: group consecutive `function_call` items into an assistant
  message with `tool_calls`; map `function_call_output` to `{ role: 'tool', tool_call_id,
  content }`; preserve ordering and interleaved assistant text; keep `instructions` as the system
  message; keep `tools` / `tool_choice` mapping.
- **R1.3 Gateway route** — ensure a tool-result-only `input` is not rejected by the
  `chat.messages.length === 0` check; confirm `streamWithMcp` / `completeWithMcp` rounds work on
  the converted request; usage recording unchanged.
- **R1.4 Tests** — `apps/gateway/test/responses.test.ts` and contract/provider translator tests:
  - non-stream response with a tool call → `output` has `function_call`;
  - stream event sequence: `output_item.added` → `function_call_arguments.delta` → `.done` →
    `output_item.done` → `response.completed` with the call;
  - follow-up request carrying `function_call` + `function_call_output` reaches the adapter as
    assistant `tool_calls` + `tool` message;
  - multiple parallel calls and mixed text + call ordering;
  - MCP tool round on `/v1/responses`.
- **R1.5 Docs** — fix `docs/provider-matrix.md:118`; add a lane note in README; changelog.

### Acceptance

An OpenAI Responses client (Codex) can complete a multi-turn tool loop through `/v1/responses` on
any tool-capable provider. `pnpm verify` green.

Estimate: 1–2 days. **Shipped in 5.4.0** — contract accepts `function_call`/`function_call_output`,
translator maps them to `tool_calls`/`tool` messages, lane tests cover the stream event order and the
follow-up turn.

---

## Workstream 2 — provider sign-in / protocol gaps (target: **5.4.1**, ZCode in **5.5.0**)

### 2A — ZCode 4.0 signed client protocol (research-gated, time-boxed)

Current: `packages/providers/src/manifests/zcode.ts` targets the old endpoint
(`/api/v1/zcode-plan/anthropic/v1`); `packages/providers/src/zcode/oauth.ts` is the CLI device
flow; 5.3.3 turns the empty business envelope into a clear 502.

Known from the 2026-11-27 audit: the 4.0 app calls `GET /api/v1/agent/configs`
(`codingPlanSignature.enable=true`; maps `api.z.ai/api/anthropic` →
`/api/v1/ultra-zai/anthropic/v1/messages` and `open.bigmodel.cn/...` →
`/api/v1/ultra/anthropic/v1/messages`), sends `X-Zcode-Authorization`, and signs requests
(ed25519/HKDF, proof-of-work). The old JWT is rejected (401) on the new endpoints.

Tasks:
- Capture fresh 4.0 client traffic (installed app / user device) and write the wire specification
  in `docs/zcode-4-protocol.md` (config discovery, headers, signature derivation, PoW if needed).
- Implement `packages/providers/src/zcode/signed-transport.ts` (config read + cache, signature,
  headers) and switch the manifest/endpoint selection to it.
- Update the sign-in flow if the 4.0 app issues different tokens; tests against recorded fixtures;
  live verification with a fixture before claiming success.
- Keep `glm` (Z.ai API key) as the documented working fallback.
- Time-box the research; if signing cannot be reproduced, document the blocker and stop.

### 2B — Re-probe upstream OAuth blockers (5.4.1)

- Nous OAuth (Vercel Security Checkpoint) and the Kilo Code grant were blocked upstream on
  2026-11-29. Re-probe both; if clear, enable the descriptors in
  `packages/providers/src/auth/descriptors.ts`; if still blocked, record date + evidence in
  `docs/provider-matrix.md` and keep the API-key paths.
- Acceptance: sign-in works live with a recorded fixture, or a dated blocker note.

### 2C — macOS Intel build + signing (5.4.1)

- `.github/workflows/desktop-release.yml` builds `--mac dmg zip` on `macos-latest` (arm64 only).
  Add an x64 (or universal) entry so both `OmniHilbras-<ver>-arm64.dmg` and an Intel build ship;
  update `latest-mac.yml` expectations and the macOS card in `apps/site/src/pages/download.astro`
  (offer Apple silicon + Intel).
- Signing: document `CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_ID` /
  `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` in `apps/desktop/SIGNING.md`; keep the unsigned
  path working when secrets are empty (as the Windows step already does).
- Acceptance: release carries arm64 + x64 macOS assets; signed/notarized when secrets exist.

---

## Workstream 3 — live provider verification (target: **5.5.0**)

Goal: turn "implemented" into "verified with a recorded fixture".

- Add `tools/verify/providers-live.mjs` + `pnpm verify:providers` (manual/local; uses a saved
  workspace with real accounts; never runs in CI).
- For each connection: catalog read (model count) → one tiny completion (`max_tokens` small);
  optionally one tool-call check for tool-capable providers. Record a **redacted** fixture JSON per
  provider under `docs/reports/providers-verified/<date>/<provider>.json` (no keys, no tokens, no
  account identifiers) plus a summary table.
- Update `docs/provider-matrix.md`: add a **Live verified** column/date, filled only where a
  fixture exists (the status vocabulary already says not to claim it without one).
- The harness should assert provider quirks (session headers for OpenCode Go/Zen, CodeBuddy
  channel headers, Responses tool round-trip) so regressions surface before users.
- CI stays offline: `pnpm verify` unchanged; an optional scheduled job can be added later.

Acceptance: matrix rows marked live-verified for the providers the user has accounts for; a
failure names the exact provider/model and error class.

---

## Workstream 4 — operator polish (target: **5.4.1 / 5.4.2**)

### 4A — Retry timing in the usage UI

- `apps/gateway/src/v4.ts` `record()` maps `meta` fields (`errorCode`, `errorMessage`,
  `providerDetail`, `status`, `attempts`, …) but not `retryAfterMs`, even though 5.3.5 writes it
  via `providerFailureMeta`. Add `retryAfterMs` to `record()` and to `GatewayUsageRecord`
  (`apps/dashboard/src/lib/gatewayClient.ts`).
- `apps/dashboard/src/pages/UsagePage.tsx` failure row: show "retry in Ns" when `retryAfterMs` is
  present (relative to the row time); same on the provider Usage tab.

### 4B — Snap upload script with listing metadata

- Add `tools/release/snap-upload.mjs` (or `.sh`): `snapcraft upload --release=stable <snap>` then
  `snapcraft upload-metadata <snap> --force`, so the store listing icon can never regress (the
  package always carried `meta/gui/icon.png`; the listing did not).
- Document it in the README release section; keep CI optional/guarded by a store credential.

### 4C — 9router provider parity audit

- Script compares registry ids: OmniHilbras registers **69** providers; 9router's registry has
  **148**, with **111 ids** absent from OmniHilbras. Categorise before building:
  - **Tier 1 — OpenAI-compatible API-key chat (manifest-only, cheap):** e.g. `minimax`,
    `minimax-cn`, `xai`, `cohere`, `cloudflare-ai`, `venice`, `chutes`, `featherless`, `llm7`,
    `morph`, `nace`, `synthetic`, `tencent`, `baidu`, `volcengine-ark`, `sensenova`, `iflow`,
    `qoder-cn`, `xiaomi-mimo`, `xiaomi-tokenplan`, `opencode-zen`, `kilo-gateway`,
    `vercel-ai-gateway`.
  - **Tier 2 — native wires:** `azure`, `vertex`, `vertex-partner`, `bedrock`, `bedrock-xai`,
    `cohere` (if not Tier 1), `gemini-cli`.
  - **Tier 3 — OAuth/web-session executors (behavioural rebuild per `PLAN.md` §6):**
    `cursor`, `windsurf`, `zed`, `github`, `gitlab`, `grok-cli`, `devin-cli`, `trae`, `qoder-cn`,
    `antigravity`, `commandcode`, `blackbox`, `chatgpt-web`, `deepseek-web`, `gemini-web`,
    `grok-web`, `perplexity-web`, `muse-web`, `uc-web`, `veoaifree-web`.
  - **Out of scope this wave — non-chat (audio/image/search/embeddings):** `assemblyai`,
    `aws-polly`, `cartesia`, `coqui`, `deepgram`, `edge-tts`, `elevenlabs`, `fish-audio`,
    `google-tts`, `inworld`, `playht`, `topaz`, `tortoise`, `brave-search`, `exa`, `firecrawl`,
    `google-pse`, `jina-ai`, `jina-reader`, `linkup`, `ollama-search`, `searchapi`, `searxng`,
    `serper`, `tavily`, `youcom`, `fal-ai`, `recraft`, `runwayml`, `stability-ai`, `nanobanana`,
    `black-forest-labs`, `comfyui`, `sdwebui`, `voyage-ai`, `selfhosted-embedding/stt/tts`, …
- Produce `docs/reports/provider-parity-2026-12-22.md` with the tiered list and effort notes.
- Build Tier 1 first (manifest + tests + matrix row), then Tier 2; Tier 3 only with a fixture and
  a time-box. The no-9router guard stays green (behaviour reference only, no code imports).

---

## Sequencing and milestones

| Version | Contents |
|---|---|
| **5.4.0** ✅ | W1 Responses tool loop (R1.1–R1.5) + 4A retry UI (small) |
| **5.4.1** ✅ | W2B OAuth re-probe, W2C macOS x64, 4B snap upload script, 4C parity report |
| **5.5.0** ✅ | W3 live verification harness + fixtures + matrix update; Tier 1 parity batch (26 providers) |
| **5.5.x / 5.6.0** | ZCode 4.0 signed protocol (time-boxed), Tier 2/3 providers |

## Verification gates (every milestone)

- `pnpm verify` — typecheck, dashboard build, CLI bundle, all tests, lint, site build/SEO/budget,
  contract check, design hash, no-9router guard.
- Targeted: `pnpm --filter @omnihilbras/gateway test`, `pnpm --filter @omnihilbras/providers test`,
  `pnpm verify:providers` (manual live).
- Release ceremony per milestone: bump, changelog, tag, push, npm publish, desktop build, snap
  repack + upload + `upload-metadata`, CI watch, Vercel deploy when the site changes.

## Risks and decisions

- **ZCode 4.0 signing** is the highest-risk item (undocumented, may change). Time-box it; keep the
  `glm` fallback; never claim verified without a fixture.
- **Provider parity** has 111 missing ids, many non-chat; tiering avoids chasing audio/image/search.
- **Live verification** needs real accounts; fixtures are redacted and never contain secrets.
- **macOS signing** secrets may not exist yet; unsigned builds must remain the default path.
