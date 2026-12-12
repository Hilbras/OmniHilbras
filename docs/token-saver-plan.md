# Token Saver — full build plan (v5)

Status: **implemented through P6** on 2026-12-11. Operational guide: `docs/token-saver.md`.
- P0 `packages/token-saver` (v4 port + shortener), tests green.
- P1 wrapper on all three lanes + MCP rounds, header bypass, logs, defaults.
- P2 migration 8, usage telemetry, real stats/analyze/retrieval routes; gateway tests green.
- P3 validated settings + Configuration card + retrieval lookup.
- P4 generic savers, history trim, prompt injectors (off by default), per-provider overrides.
- P5 cache-safe conversation sessions (prefix replay), retrieval route; disk CCR deferred (in-memory only).
- P6 optional Headroom external saver (loopback, health, fail-open, phantom check).
- P7 metrics counters done; **PXPIPE deferred deliberately** (Claude-format-only, hidden experimental in the reference; needs a provider-specific hook).
Reference study: [[Token saver study (9router + Headroom)]] — 9router is a behaviour reference only
(no code copied); Headroom is an optional third-party service (Apache-2.0); v4
`Kernel/TokenSaver` is our own source and may be ported.

## 1. Objective

Ship a token saver that is **better than either reference**: the deterministic, dependency-free
compression of v4/RTK, the runtime controls and per-request opt-out of 9router, and — as an optional
layer — Headroom's stronger model-based compression and reversible retrieval.

It must be safe by default: fail-open, never grow or empty a payload, never drop errors, never break
tool-call pairing, and never silently rewrite a cached prefix.

Non-goals for the first release: hosted/remote compression services, bundling Python or ML models in
the desktop app, re-implementing Headroom's SmartCrusher/ML models in TypeScript.

## 2. Where the pieces stand

| Piece | State |
|---|---|
| v5 dashboard page `TokenSaverPage.tsx` | Lifted from v4; stats cards + analyse + By saver / By provider. Reads an API that returns zeroes. |
| v5 `/v1/token-saver/stats` and `/analyze` | Stubs in `apps/gateway/src/routes/compat.ts` returning zeroes. |
| v5 request path | No compression at all. All three client lanes normalise to an OpenAI `ChatCompletionRequest` before the adapter. |
| v5 usage store | One row per request; `meta` JSON available; migration 7 is the latest. |
| v4 `Kernel/TokenSaver` | Full engine: RTK filters (12), JSON/log/prose/code compressors, history trim, memory CCR with markers, caveman/ponytail injectors. Tests exist. |
| v4 `preparedMessages()` | Pipeline + per-saver telemetry: tool shortener → tokenSaver → headroom → pxpipe → caveman → ponytail → history-trim. |
| v4 API | Real `/v1/token-saver/stats`, `/analyze`, retrieval `GET /v1/token-saver/:id`. |
| 9router RTK | Per-request `x-9router-token-saver: off`, RTK default on, 12 filters, errors preserved, fail-open. |
| Headroom | External `/v1/compress` service, marker-free mode used by 9router; CacheAligner, live-zone, CCR, Kompress; heavy Python install. |

## 3. Architecture

```
client (OpenAI / Anthropic / Responses)
        │  x-omnihilbras-token-saver: off  → bypass
        ▼
gateway route  chat.ts | messages.ts | responses.ts
        │  canonical OpenAI ChatCompletionRequest (+ MCP tools)
        ▼
withTokenSaver(adapter)                         ← one wrapper, every wire
   1. always-on tool-output shortener            (conservative, no config)
   2. RTK tool-output filters                    (default on)
   3. generic JSON / log / prose / code          (configurable, reversible)
   4. optional Headroom /v1/compress             (external, fail-open)
   5. caveman / ponytail / custom system prompt  (configurable, off by default)
   6. history trim                               (configurable, off by default)
        │
        ▼
provider adapter (openai-compatible | anthropic | gemini | responses | kiro | codex)
        │
        ▼
usage row: prompt/completion/cache + saved_tokens/saved_bytes/compression JSON
        │
        ▼
TokenSaver page: live stats, analyse, retrieval lookup, configuration
```

The wrapper sits **outside** every adapter and inside the MCP loops, so:
- all six wires and all three client lanes are covered by one implementation;
- MCP-generated tool results in follow-up rounds are compressed on each round;
- a provider retry inside an adapter does not re-run compression (wrapper runs once per attempt).

## 4. Feature set and proposed defaults

| Feature | Default | Notes |
|---|---|---|
| Master switch | **on** | Off via settings or the per-request header. |
| Always-on tool shortener | **on, not configurable** | v4 behaviour: only `role:"tool"` text, >250 lines, keeps head/tail, errors untouched. |
| RTK filters | **on** | 500 B–10 MiB, ordered autodetect, errors preserved, never grows. |
| Generic JSON/log/prose | **on, reversible** | v4 algorithms; JSON keeps structure, logs keep FATAL/context, prose is relevance-selected. |
| Code compression | **off** | Changes semantics; opt-in only. |
| History trim | **off** | Threshold + keep-recent; CCR marker for dropped turns. |
| CCR (reversible retrieval) | **on, 500 entries, memory** | Markers + `GET /v1/token-saver/:id`; lost on restart unless P5 adds a disk store. |
| Caveman / Ponytail | **off** | System-prompt injectors; change model behaviour, so opt-in. |
| Custom prompt | **off** | Independent toggle. |
| Headroom external | **off** | Requires a running `headroom proxy`; fail-open, 3 s default timeout. |
| PXPIPE images | **off, experimental** | Claude-format only; deferred to P7. |
| Per-request header | on | `x-omnihilbras-token-saver: off` bypasses every saver. |
| Protect recent | 4 messages | Code protected by default; tool/JSON/log not shielded. |
| Target ratio | 0.5 | Only generic prose/log/JSON; RTK uses its own caps. |

## 5. Configuration

### 5.1 Settings key (stored, hot-reloadable)

`settings.tokenSaver` (settings table, JSON). Resolved as **defaults ← environment ← stored**; stored
wins. Read per request (cheap, memoised 2 s) so no restart is needed.

```ts
type TokenSaverConfig = {
  enabled: boolean;
  rtk: boolean;
  generic: boolean;            // json/log/prose
  code: boolean;
  reversible: boolean;
  ccrLimit: number;            // 1..10_000
  protectRecent: number;       // 0..100
  targetRatio: number;         // 0.05..0.95
  compressUsers: boolean;
  compressSystem: boolean;
  minChars: number;            // default 600
  maxStringChars: number;      // default 1_000
  maxArrayItems: number;       // default 12
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  caveman?: { enabled: boolean; level: 'lite' | 'full' | 'ultra' };
  ponytail?: { enabled: boolean; level: 'lite' | 'full' | 'ultra' };
  customPrompt?: { enabled: boolean; text: string };
  headroom?: {
    enabled: boolean;
    url: string;               // loopback only unless explicitly allowed
    timeoutMs: number;         // default 3000
    compressUserMessages: boolean;
  };
  pxpipe?: { enabled: boolean; minChars: number; timeoutMs: number }; // P7 only
  session?: { cacheSafe: boolean; ttlMinutes: number };                 // P5 only
};
```

Environment defaults (prefix `OMNIHILBRAS_TOKEN_SAVER_`): `DISABLED`, `RTK`, `GENERIC`, `CODE`,
`RATIO`, `PROTECT_RECENT`, `USERS`, `SYSTEM`, `REVERSIBLE`, `CCR_LIMIT`, `HEADROOM_URL`,
`HEADROOM_TIMEOUT_MS`, `CAVEMAN`, `PONYTAIL`, `HISTORY_MAX_TOKENS`, `HISTORY_KEEP`.

Add the typed object to `packages/contract/src/settings.ts` (settings schema is `catchall`, so this is
validation, not a dependency).

### 5.2 Settings API

- `GET /v1/settings` already merges stored + v4 projection. Extend `v4Settings()` to emit the live
  `compression`, `caveman`, `ponytail`, `headroom` and `historyTrim` blocks the v4 Settings page reads.
- `PUT /v1/settings` accepts `tokenSaver` through the typed schema; validation errors are 400, never
  silently stored. No secrets are involved (custom prompt is text; the UI warns not to store keys).

### 5.3 Per-request control

`x-omnihilbras-token-saver: off` disables every saver for that request, including Headroom. Any other
value leaves the configured state. Parsed once in the route and passed to the wrapper.

## 6. Request-path design (v5)

### 6.1 One wrapper

New `apps/gateway/src/token-saver.ts`:

```ts
wrap(adapter, {
  enabled, requestId, providerId, connectionId, endpoint, model,
  config, store, telemetry,
}): ProviderAdapter
```

- `chat`/`streamChat` call `prepare(request, ...)` first, then delegate.
- `prepare` returns `{ request, telemetry }`; the wrapper holds the telemetry in a mutable
  accumulator the route reads when writing usage.
- Synchronous built-in passes; external Headroom awaited with timeout. Streaming is unaffected:
  compression happens before the provider stream starts, never between chunks.
- A no-op wrapper is used when disabled; that path must not change request bytes.

### 6.2 Route wiring

In `chat.ts`, `messages.ts`, `responses.ts` after `target` resolution:

```ts
const saverRequest = tokenSaver.prepareOptions({ header: c.req.header('x-omnihilbras-token-saver'), ... });
const executor = saverRequest.enabled ? tokenSaver.wrap(target.adapter, saverRequest) : target.adapter;
```

- `completeWithMcp`/`streamWithMcp` receive the wrapper, so each MCP round is compressed.
- `record()` includes `savedTokens`, `savedBytes`, `compression` from the accumulator.
- Log one line: `[token-saver] <requestId> saved ~N tokens (RTK:2 · json:1 · history-trim)`.

### 6.3 Message-shape handling

All lanes arrive as OpenAI `ChatCompletionRequest`, so the wrapper sees one shape:
- `role:"tool"` string/array → tool shortener + RTK + generic.
- `tool_calls` are never rewritten; pairing is validated after compression.
- `role:"system"`/`"user"`/`"assistant"` text is compressed only under the configured options.
- Media parts (`image_url`, `file`, `input_audio`, `video_url`) are never rewritten; if Headroom is
  enabled and the request carries media, the Headroom call is skipped with a recorded reason (P6 can
  add a text-leaf projection instead).
- Errors (`isError`, or tool content whose parsed JSON has an error/status ≥400) and tool results that
  arrived with an error finish reason are never compressed.

### 6.4 Cache safety

Compression must not turn a cached prompt prefix into a full-price rewrite:
- deterministic compressors: same input → same bytes, so unchanged history stays unchanged;
- `protectRecent` still moves as the conversation grows, which can rewrite a message the provider had
  cached. P5 adds cache-safe sessions:
  - optional `x-omnihilbras-conversation-id` (or a hash of the first user message);
  - keep the last forwarded message list per conversation (TTL, bounded);
  - replay that prefix byte-for-byte and compress only the new suffix;
  - expose cache read/write tokens next to saved tokens so the trade is visible.
- Without a conversation id, the saver reports "cache-safe: no" and the page explains the trade-off.

## 7. Telemetry, storage and stats

### 7.1 Migration 8

```sql
ALTER TABLE usage ADD COLUMN saved_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage ADD COLUMN saved_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage ADD COLUMN compression TEXT;   -- JSON per-saver detail
```

- `recordUsage()` gains optional `savedTokens`, `savedBytes`, `compression`.
- `listUsage()` and the v4 usage projection expose them.
- Retention removes rows as before; no separate table to orphan.

### 7.2 Telemetry shape

```ts
type CompressionTelemetry = {
  totalTokensSaved: number;   // estimated bytes/4, labelled
  totalBytesSaved: number;
  savers: Record<string, {
    kind: string;             // tool | json | log | text | code | prompt | history
    state: 'ran' | 'skipped';
    tokensSaved: number;
    bytesBefore: number;
    bytesAfter: number;
    detail?: string;          // reason for skip (too-small, media-present, timeout…)
  }>;
};
```

Only savers that ran or were explicitly skipped are recorded; the analysis endpoint uses the same
shape so the page and stored telemetry cannot disagree.

### 7.3 Real endpoints

| Route | Behaviour |
|---|---|
| `GET /v1/token-saver/stats?period=today\|7d\|30d\|all` | SQL sums `saved_tokens`/`saved_bytes`, counts rows with telemetry/savings, per-saver aggregation from `compression`, per-provider savings, cache read/write. No invented zeros: absent data is `0` only where the column is truly zero. |
| `POST /v1/token-saver/analyze` | Runs the configured built-in savers in memory over `messages[]` or `text`; no store write, no provider call; returns before/after bytes, tokens and per-saver rows (including skip reasons). |
| `GET /v1/token-saver/:id` | Returns the original behind a `<<token-saver:id>>` marker; validates 12-hex; 404 when expired. Content is sensitive prompt data. |
| `GET /v1/token-saver/retrieval/stats` | Optional: entries, bytes, oldest/newest. |

The existing page's response shape is kept: `period, since, requests, requestsWithTelemetry,
requestsWithSavings, totalTokensSaved, totalBytesSaved, cache, savers[], byProvider[]`.
`compression` is not exposed on the public usage feed unless `?view=rows` already opts in; treat the
stored detail as management data.

## 8. Dashboard

Keep the lifted v4 page composition; add one **Configuration** card above the savings cards (this is
the feature's own home and the only new composition, using existing v4 controls):

- master toggle; RTK; generic; code; reversible; protect recent; target ratio; history trim;
  caveman/ponytail levels; custom prompt textarea; Headroom URL/timeout/status; save button.
- a line showing the per-request bypass header and a “Copy” action.
- retrieval lookup: paste an id → show content / 404, with a warning that it is unredacted prompt data.
- existing stats/analyse/By saver/By provider sections become real.
- SettingsPage's "Context saver / Prompt style / Headroom" rows reflect the live config.
- empty states keep the distinction: "no telemetry yet" vs "savers disabled" vs "no savings".

## 9. Phases

### P0 — Port the engine (no behaviour change)
- New `packages/token-saver/` from v4 `Kernel/TokenSaver/src`: types, detect, rtk, filters, json, logs,
  text, code, history, ccr, prompt, analyze.
- Add to `pnpm-workspace.yaml`, root scripts, tsconfig references.
- Port v4 tests plus invariant tests: never grow/empty, valid JSON, errors preserved, base64 untouched,
  tool pairing preserved, deterministic output.
- Acceptance: package typechecks, tests pass, nothing in the gateway imports it yet.

### P1 — Core request path
- `apps/gateway/src/token-saver.ts`: config resolution, CCR store, telemetry accumulator, wrapper.
- Wire `chat.ts`, `messages.ts`, `responses.ts`, MCP loops, and `record()` usage.
- Always-on shortener + RTK; generic also on (reversible); code off.
- Header bypass; `[token-saver]` log line; v4Settings compression block.
- Acceptance: mock-upstream tests show a large `role:"tool"` payload compressed before dispatch on
  all three lanes and inside a second MCP round; bypass sends identical bytes; no growth.

### P2 — Telemetry + API
- Migration 8, `recordUsage`/`listUsage`, stats/analyze/retrieval routes replacing the stubs.
- Per-saver reasons; real page data.
- Acceptance: gateway test seeds usage rows and asserts exact stats; analyze returns actual saver rows;
  retrieval round-trips a marker; browser shows real savings after a live request.

### P3 — Configuration + UI
- Typed `tokenSaver` settings, validation, hot reload; SettingsPage projection.
- TokenSaverConfiguration card, retrieval lookup, header copy.
- Acceptance: toggling RTK/generic changes the next request's body; settings survive restart; invalid
  values are 400; browser flow verified.

### P4 — Generic savers, history trim, prompt injectors
- Enable generic JSON/log/prose/code with the documented guards; history trim with CCR markers;
  caveman/ponytail/custom injection (format already canonical OpenAI, idempotent).
- Acceptance: a JSON search result and a build log shrink with errors intact; trim never breaks
  tool-call pairing; prompt injection appears once and survives retries; all reversible rows resolve.

### P5 — Cache-safe sessions + retrieval depth
- Optional conversation-id sessions: replay prefix byte-identically, compress only the suffix; TTL and
  bounded map; report cache read/write vs saved.
- Optional encrypted on-disk CCR with TTL (off by default), or an MCP `token_saver_retrieve` built-in
  tool declared only when a marker exists.
- Acceptance: two turns with the same conversation id keep the first-turn prefix byte-identical while
  the second-turn tool output compresses; retrieval survives a gateway restart only when disk CCR is on.

### P6 — Optional Headroom external saver
- Loopback-only client (`GET /health`, `POST /v1/compress`, marker-free mode, 3 s default timeout).
- Same-length/role/tool-call-id validation; apply only text leaves; skip when media is present;
  phantom-savings check (reported savings but body shrank <5% → skipped/flagged).
- Config + status card; no process management initially. Optional P7: start/stop a locally installed
  `headroom` binary if the operator supplies its path.
- Acceptance: with Headroom running, a large JSON/log payload shrinks and telemetry records
  `headroom`; with it stopped, the request succeeds untouched and records `headroom: skipped`.

### P7 — Advanced / hardening
- PXPIPE experimental (Claude-format hook or deferred), per-provider overrides, Prometheus counters
  (`tokens_saver_saved_total{saver}`), retention/eviction caps, docs and release notes.
- Optional managed Headroom process (spawn/stop, health) only if the user chooses to install Python.

## 10. Safety invariants (must be tests)

1. Never return content longer than the input, or empty when the input was not.
2. Never compress an error result, a security warning, or a tool call/result pair in a way that breaks
   ordering or ids.
3. JSON output is always valid JSON; base64/binary is replaced by a size marker, never mangled.
4. The tool shortener only touches `role:"tool"` text over 250 lines.
5. A panic/filter error passes the original through and records `skipped`.
6. All external calls are bounded by timeout and fail open; no provider request is delayed by more than
   the configured timeout before dispatch.
7. Retrieval ids are unguessable enough for a local tool (12-hex content hash) and the route returns
   404 on expiry; content is treated as sensitive.
8. Settings validation rejects out-of-range values; unknown keys are ignored, never crash the gateway.
9. Telemetry counts each byte once; a conversation delta belongs to the pass, not each saver route.
10. Bypass request bytes are byte-identical to the pre-feature request.

## 11. Test and verification plan

- **Unit** (`packages/token-saver/test`): filters, autodetect, JSON/log/text/code, trim, CCR, prompt
  idempotency, invariants, fuzz with random text/JSON.
- **Gateway** (`apps/gateway/test/token-saver.test.ts`): mock upstream captures the outgoing body;
  assert compression, bypass, all three lanes, MCP second round, telemetry row, stats SQL, analyze,
  retrieval, disabled no-op.
- **Dashboard**: build, page smoke, settings save/reload, analyze output, stats rendering.
- **Live**: one real provider request with a generated 500-line `git diff` tool result; record
  `usage.prompt_tokens` with/without the saver and the `/v1/token-saver/stats` row. No “live verified”
  claim without the recorded request.
- **Gate**: `pnpm format:write` then `pnpm verify` (typecheck, dashboard build, tests, migrate, lint,
  site/SEO, contract surface, design hash, no-9router guard). Browser route sweep after the UI phase.

## 12. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Compression degrades answer quality | Reversible markers; code off by default; analyse preview; per-request bypass; errors untouched. |
| Cache-bust wipes out savings | Deterministic output; protectRecent; P5 cache-safe sessions; report cache read/write next to saved. |
| Wrong tool pairing in trimmed history | Validate pairing before/after; only trim whole turns; tests. |
| Headroom unavailable/too slow | Fail-open, timeout, health status, skipped telemetry; never block dispatch beyond timeout. |
| Python supply chain / packaging | Headroom optional and external; never bundled; loopback only; no auto-install by default. |
| Prompt injection changes model behaviour | Caveman/Ponytail/custom off by default; explicit labels on the page; levels previewed. |
| Retrieval leaks prompt data | Local-only route, clear warning, bounded store, TTL, optional disk encryption; do not expose via remote origins. |
| SSRF via Headroom URL | Loopback-only by default, explicit allowlist to override; probe URL guard. |
| Performance on huge payloads | 10 MiB cap, 500 B floor, recursion limits, worker timeout; skip when no candidate. |

## 13. File map (expected)

```
packages/token-saver/src/{index,types,detect,rtk,json,logs,text,code,history,ccr,prompt,analyze,external}.ts
packages/token-saver/src/filters/*.ts
packages/token-saver/test/*.test.ts
packages/contract/src/settings.ts            tokenSaver schema
packages/state/src/migrations.ts             migration 8
packages/core/src/usage.ts                   saved columns + compression
apps/gateway/src/token-saver.ts              runtime, config, wrapper, stats
apps/gateway/src/routes/{chat,messages,responses}.ts   wrap + record
apps/gateway/src/routes/token-saver.ts       real stats/analyze/retrieve (replaces compat stubs)
apps/gateway/src/routes/management.ts        settings passthrough
apps/gateway/src/v4.ts                       v4Settings live blocks
apps/gateway/src/config.ts                   env defaults
apps/dashboard/src/pages/TokenSaverPage.tsx  configuration card + real data
apps/dashboard/src/lib/gatewayClient.ts      token saver types
apps/dashboard/src/pages/SettingsPage.tsx    live status (already reads compression)
docs/token-saver.md                          operator docs
```

## 14. Open decisions for the next order

1. **Defaults**: RTK on by default (9router posture) and generic on/reversible, or keep the whole thing
   opt-in like v4? Recommendation: RTK + shortener on, generic on/reversible, code/prompts/external off.
2. **UI**: add the Configuration card to the TokenSaver page (recommended) or keep configuration
   env/settings-only and the page read-only?
3. **Headroom**: omit, optional external saver (recommended), or managed process in a later phase?
4. **CCR durability**: memory only (recommended first) or encrypted disk store from the start?
5. **Cache-safe sessions**: implement in P5 (recommended) or accept cache risk in v1?
6. **PXPIPE**: skip entirely for now (recommended) or add as experimental after P6?
