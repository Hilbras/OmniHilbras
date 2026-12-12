# Token saver

The gateway compresses the prompt it sends upstream — old tool output, large JSON/logs and, when
enabled, old history — and records what it saved. It never blocks a request: every saver is fail-open,
never returns a larger or empty payload, and never touches an error result.

## What runs

Every client lane (`/v1/chat/completions`, `/v1/messages`, `/v1/responses`) is normalised to the same
OpenAI message shape before an adapter is called, so one wrapper covers every wire and every MCP
follow-up round:

1. **Tool shortener** — always on (when the master switch is on). A plain-text tool result over 250
   lines keeps its first 120 and last 60 lines; the middle is counted, never silently dropped. Error
   results are untouched.
2. **RTK filters** — git diff/log/status, grep, find, ls, tree, build output, Cursor search lists,
   line-numbered reads, duplicate-heavy logs and smart truncation. Detection peeks the first 1 KB;
   payloads under 500 B or over 10 MiB pass through. Filters keep error lines, hunk headers, changed
   lines and summary lines.
3. **Generic compression** — JSON (structure preserved, arrays deduplicated and bounded, error rows
   kept), logs (FATAL/ERROR with surrounding context, duplicates collapsed) and prose (whole blocks
   selected by query overlap and edge position). Code compression is off by default.
4. **History trim** — optional. Old whole turns become a retrieval marker; system/user messages, error
   results, the last N messages and short messages are kept.
5. **Prompt style** — optional caveman / ponytail / custom system-prompt injection. Idempotent.
6. **Headroom** — optional external `/v1/compress` proxy. Loopback only by default, 3 s timeout,
   marker-free request, text leaves only (tool calls, ids and media parts stay in the original objects),
   and a reported saving is discarded when the body shrank less than 5%.

Reversible savers write `<<token-saver:<12-hex-id> ...>>`; the original can be read from
`GET /v1/token-saver/:id` while it is in the bounded in-memory store (lost on restart).

## Per-request bypass

```
x-omnihilbras-token-saver: off
```

Any other value leaves the configured state. The bypass is checked before any saver runs, including
Headroom.

## Cache safety

The same input always compresses to the same bytes. When a client sends

```
x-omnihilbras-conversation-id: <stable conversation id>
```

the gateway keeps the last forwarded message list per conversation for 15 minutes and, when the next
request starts with the same original prefix, replays the previous forwarded prefix byte-for-byte and
compresses only the new suffix. A provider cache anchored on that prefix keeps reading.

Coding agents usually do not send the header; they just resend history. For those, the gateway derives
the same session key from the first two messages (system prompt and first user turn), so a tool loop
gets the prefix replay and the provider cache hit without changing the client. The key is stable
across the turn because it never includes the growing suffix; two conversations that share both
opening messages are treated as one. Set `session.cacheSafe` to `false` to disable both forms. Without
any session state the trade-off is reported by the stats (cache read/write next to saved tokens).

## Configuration

Stored in the settings table under `tokenSaver`, validated and hot-reloaded on every request; env
values are defaults. The Token Saver page edits it. Environment names:

| Variable | Default |
|---|---|
| `OMNIHILBRAS_TOKEN_SAVER` | on |
| `OMNIHILBRAS_TOKEN_SAVER_RTK` | on |
| `OMNIHILBRAS_TOKEN_SAVER_GENERIC` | on |
| `OMNIHILBRAS_TOKEN_SAVER_CODE` | off |
| `OMNIHILBRAS_TOKEN_SAVER_REVERSIBLE` | on |
| `OMNIHILBRAS_TOKEN_SAVER_CCR_LIMIT` | 500 |
| `OMNIHILBRAS_TOKEN_SAVER_PROTECT_RECENT` | 4 |
| `OMNIHILBRAS_TOKEN_SAVER_RATIO` | 0.5 |
| `OMNIHILBRAS_TOKEN_SAVER_USERS` | off |
| `OMNIHILBRAS_TOKEN_SAVER_SYSTEM` | off |
| `OMNIHILBRAS_TOKEN_SAVER_HEADROOM` | off |
| `OMNIHILBRAS_TOKEN_SAVER_HEADROOM_URL` | — |
| `OMNIHILBRAS_TOKEN_SAVER_HEADROOM_TIMEOUT_MS` | 3000 |
| `OMNIHILBRAS_TOKEN_SAVER_HISTORY_MAX_TOKENS` | — (off) |
| `OMNIHILBRAS_TOKEN_SAVER_HISTORY_KEEP` | 10 |
| `OMNIHILBRAS_TOKEN_SAVER_CAVEMAN` / `_PONYTAIL` | off |

Per-provider overrides can be stored under `tokenSaver.overrides.<providerId>` and are validated over
the global config.

## API

- `GET /v1/token-saver/stats?period=today|7d|30d|all` — sums from stored usage rows, per-saver and
  per-provider breakdowns, cache read/write.
- `POST /v1/token-saver/analyze` — `{messages}` or `{text}`; runs the configured savers in memory,
  stores nothing, calls no provider. Returns before/after bytes and one row per saver, including skip
  reasons.
- `GET /v1/token-saver/:id` — the original behind a retrieval marker. This is unredacted prompt data;
  the route is local-management only.
- `GET /v1/token-saver/retrieval/stats` — entries currently held in memory.
- `GET /v1/token-saver/headroom/health` — whether the configured local Headroom answers.

## Storage

Migration 8 adds `usage.saved_tokens`, `usage.saved_bytes` and `usage.compression` (compact JSON:
total figures plus one entry per saver with kind, state, tokens, bytes and detail). Each saver records
only the bytes it actually rewrote — never the untouched rest of the conversation — and the figures
carry `"accounting":2`. A turn the provider refused records no savings at all. Migration 9 clears the
pre-release accounting-v1 rows, whose tool-shortener figure counted untouched prompt bytes as saved;
these are analytics, not billing, and the old numbers cannot be corrected per row. The usage
retention rule removes these rows with the request row; there is no separate orphan table.

## Security and limits

- Prompt text can contain source, credentials or personal data: retrieval is a local management route,
  the store is bounded, and entries expire on restart. The page warns before showing a retrieval.
- The Headroom URL must be loopback unless `headroom.allowRemote` is explicitly set. No process is
  spawned by the gateway; run `headroom proxy --port 8787` yourself.
- A saver that throws, times out or returns a larger payload passes the original through. No request
  fails because of the token saver.

## Deliberate deferrals

- **PXPIPE image compression** is not wired: it needs a Claude-format body and a local npm transform,
  and it is off by default in the reference. The external contract remains available to a future
  provider-specific hook.
- **On-disk CCR** is not implemented; the store is in memory. Encrypting prompt originals at rest needs
  its own storage design.
- **Per-saver Prometheus counters** are exposed (`omnihilbras_token_saver_*`); they are process
  counters, while the page reads persisted per-request rows.
