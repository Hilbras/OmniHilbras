# Security and bug audit — 2026-11-29

Five read-only audits ran against `88b73be` (4.10.2) and the working tree: trust boundaries and
authentication, filesystem and persistence, outbound networking/SSRF, the dashboard and protocol
translation, and state/concurrency/supply chain. `pnpm audit` reported no known vulnerable dependency, and
the secret scan (`tests/no-secrets.test.js`) was extended during the audit. Every finding below was traced in
code; the ones marked **reproduced** were also demonstrated locally without touching a live account.

This release fixes the findings that are both reachable and small enough to fix safely. The rest are listed
with the decision they need; none is silently dropped.

## Fixed in 4.11.0

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| 1 | **A committed browser capture carried live token-shaped data** — 5 raw `x-settings-token` JWEs and 22 encrypted login/MFA request bodies | `docs/reports/deepseek-web-captures/*.json`; the 3-segment JWT pattern cannot see a 5-segment JWE | all headers matching token/auth/cookie/session/device/secret and every `postData` replaced with `<redacted>`; a 5-segment JWE pattern added to the scanner; `tests/no-secrets.test.js` now fails if a capture keeps a sensitive header value or an unredacted body |
| 2 | **Thinking was dropped for every provider on the shared OpenAI lane** — the adapter read role/content/tool_calls/usage and nothing else | TokenRouter direct: 25 `reasoning_content` deltas; through the gateway: 0, while the usage record counted 54–1050 reasoning tokens | `reasoningFrom()` reads `reasoning_content` and `reasoning`, streaming and non-streaming; the gateway's existing `reasoning_content`/`thinking` mapping now has something to map; applied to Kilo Code, CodeBuddy, Kimi Code and OpenCode Zen, which parse chunks themselves |
| 3 | **Streamed turns never accumulated answer text** — `typeof chunk.delta === 'string'` was dead code | `inference.ts`; the estimate test only passed because its fixture used string deltas | `chunk.delta.content` is accumulated; the fixture now uses the real object shape, so the old code fails the test |
| 4 | **Non-streaming `/v1/messages` lost truncation and fabricated `{}` tool input** | `chatToMessagesBody` had no finish reason and swallowed a parse failure | `finishReason` decides `max_tokens`/`refusal`; a truncated, unparseable tool call is dropped instead of emitted as a valid call |
| 5 | **The CLI dashboard could be framed** — a framed dashboard's clicks carry the admin token | `cli/server-src/static.mjs` sent no framing policy; the desktop shell already refused framing | `frame-ancestors 'none'` and `X-Frame-Options: DENY` on HTML from the shipped server, and the same headers on the Vite dev and preview servers |
| 6 | **Reverse tabnabbing** — a provider sign-in tab kept `window.opener` | `window.open('about:blank')` then navigate, in four places | the opener is severed before navigation; assertions cover the shipped shell |
| 7 | **OAuth callback accepted a message from any window** | the only gate was the session id | the message source must be the sign-in window this dialog opened |
| 8 | **A read could delete credentials** — `load()` pruned orphans and persisted the pruned map from unlocked read paths; reproduced as a two-gateway loss | `connections.ts` load/prune | pruning is in-memory only; a read never writes the vault. `Kernel/API/test/vault-prune-safety.test.js` reproduces the byte comparison |
| 9 | **The master key was created non-atomically and unfsynced** — a crash or `ENOSPC` could leave a vault that refuses to open forever | `writeFile(..., wx)` before the envelope existed | `atomicCreateExclusive`: temp file, `fsync`, `link` (only one winner), directory sync, `0600`; verified whole and single-owner under two concurrent creators |
| 10 | **A backup could re-create the linked-credential defect** — a record with its own credential plus `credentialConnectionId` authenticated with the linked account's token | `parseRecord`; `asStoredRecord` | the invariant is enforced on read and import: only a credential-less record may carry the link |
| 11 | **Stale-lock breaking was a check-then-unlink race** — two waiters could both believe they held the vault lock | `secure-store.ts` | the lock name is created with durable content and broken by an atomic rename, which one caller wins |
| 12 | **The rate limiter bucketed on the raw header** — `Bearer KEY`, `bearer KEY` and `Bearer   KEY` were separate buckets for one key | `rateLimitCaller`; reproduced by a test | the canonical `extractApiKey` value is hashed; missing/unrecognised credentials share one bucket |
| 13 | **The static server followed symlinks out of the dashboard root** — reproduced: `logo.png -> /tmp/outside/secret.txt` served the outside file | `resolveFile` | containment is decided on `realpath`; a test plants the link |
| 14 | **A route-restricted owner key was a full administrator** — it could mint an unrestricted key and export the vault | `allowedRoutes` was enforced only in `reserveBudget` | the management gate enforces the allowlist for every path; tests pin 403 on `/v1/keys` and `/v1/backup/export` |
| 15 | **A viewer key could spend and read raw prompts** — the viewer check ran only on management paths, and `/v1/token-saver` was on its read list | inference/video/MCP bypassed the role; retrieval returns the original prompt | viewers are refused on every paid route except `GET /v1/models`; `/v1/token-saver` left the viewer read set; `/v1/mcp` is management-gated |
| 16 | **Webhook delivery was an SSRF primitive** — textual check only, redirects followed, caller-controlled `allowLocal` | `webhooks.ts` | the hostname is judged by `assertPublicDestination` at delivery, redirects are refused by the provider connector, and `allowLocal` is operator-only |
| 17 | **IPv6 special-purpose families read as public** — NAT64, 6to4, site-local, multicast, IPv4-translated; the SDK copy also missed several IPv4 ranges | both `url.ts` copies | one parsed classifier in both, plus `tests/private-address-parity.test.js`: a table both copies must agree with |
| 18 | **An adapter fetched caller image URLs with no DNS judgement** | `deepseek-web` used global `fetch`; the route checked text only | the gateway resolves every remote image through the destination check before any adapter fetches it |
| 19 | **`/v1/search` followed redirects and read an unbounded body with no timeout** | `media.ts` | routed through the provider connector with `redirect: 'error'`, a 10 s timeout and a 2 MiB cap |
| 20 | **Guardrail regexes were compiled per request without validation; inherited properties were accepted as redaction kinds** | invalid pattern made every request throw; `toString` passed the filter | patterns are validated on load and dropped when invalid, the subject is bounded to 8 KiB, rule text is capped, and `Object.hasOwn` gates the kinds |
| 21 | **Provider usage numbers were accepted verbatim** — negatives and floats reached `/v1/usage` | `normalizeUsage`, `usage-canonical.ts` | non-negative safe integers only; other values are omitted |
| 22 | **`max_tokens`/`max_output_tokens` and image `n` had no upper bound** | `1e300` passed `Number.isInteger` and entered the budget hold | `max_tokens ≤ 1,000,000`, `n ≤ 10` |
| 23 | **The audio multipart body could be injected through a text field** | hand-built body; CR/LF in model/prompt | CR, LF and NUL are refused in audio text fields |
| 24 | **Backup KDF work could stall the event loop for ~1.4 s per request** | `p` was uncapped; salt/iv/tag lengths were unbounded | total `128*N*r*p` bounded, `p ≤ 4`, fixed 16/12/16-byte parameters |
| 25 | **SQLite state fell back silently on a fresh install and created `state.db` with the umask mode** | directory was not created first; no chmod | directory is created `0700` first; database, `-wal` and `-shm` are `0600` |
| 26 | **Dashboard SSE readers had no frame cap** | three fetch readers appended without a maximum | 4 MiB cap with a visible stream error |
| 27 | **Electron accepted an `app://` prefix and answered `gateway:port` without a sender check** | `startsWith(APP_ORIGIN)`; `serveApp` ignored the host | exact origin comparison, host check, sender check, `decodeURIComponent` guarded |
| 28 | **`npm publish` built whatever was on disk** | no gate; `--ignore-scripts` ships a stale server | `prepublishOnly` runs the version check, refuses a dirty tree and requires `HEAD` tagged `v<version>` |

## Deferred, with the decision each needs

These are real and ranked by what they would cost if exploited. They are deferred because each changes a
product boundary rather than fixing a defect, and a rushed change would break working behavior.

1. **Owner keys are administrators.** Any owner key can `PATCH` its own rpm/budget/route limits, mint another
   owner key, export the vault and turn key enforcement off. The route-allowlist fix above covers keys that
   carry one; a key with no allowlist is still an admin by design. **Decision:** introduce an `admin`
   capability (or require dashboard trust for key CRUD, `/v1/settings` and `/v1/backup`), or state in
   `SECURITY.md` and the key dialog that per-key limits are spend controls, not containment.
2. **The shipped proxy trusts a header, not the client.** `Sec-Fetch-Site: same-origin` makes the proxy present
   the dashboard token, so another local OS user — who cannot read the 0600 token file — can use the proxy to
   call management routes. A real fix needs OS identity (Unix socket + peer credentials) or a dashboard-only
   native channel. **Decision:** is a multi-user host a supported deployment?
3. **Workspaces do not isolate connections.** A workspace-scoped key can name another workspace's connection,
   and the OAuth/web-cookie save paths do not stamp the workspace. **Decision:** is multi-workspace
   multi-tenancy supported? If yes this is high priority; if it is a listing filter, remove the claim in
   `MIGRATION-4.0.md`.
4. **Only the connection vault has an interprocess lock.** Two gateways on one state directory can restore a
   revoked key from a stale map, split usage/spend, or overwrite a guardrail policy. The connections store's
   pattern is the fix; it is per-store work.
5. **Internal provider calls are not accounted.** Smart-router classification, fusion panel members and batch
   items spend provider money without usage records, so budgets are not charged.
6. **Budget/allowlist gates are missing on paid routes** outside the inference handlers: `/v1/audio/*`,
   `/v1/videos/*`, `/v1/systemone`, `/v1/fetch`, `/v1/search`.
7. **Backups restore authentication state** (`requireApiKey`, key hashes), and import is not atomic across
   stores. A backup from a permissive machine can open a hardened one; the spend ledger and guardrails are not
   carried. **Decision:** is a backup a trusted same-machine artifact? If yes, document it; if not, stop
   carrying enforcement and show it in the confirm dialog.
8. **Loopback provider endpoints are unrestricted.** A saved connection can point at any `127.0.0.1` port,
   including the gateway's own dashboard proxy (self-recursion). Restricting the exemption to known local
   providers and refusing the gateway's own origins is the fix.
9. **Destination judgement is not bound to the dial under `TTL=0`/pool-off**, and the verdict cache is
   unbounded. The default configuration is safe.
10. **OpenCode install extracts an archive tree** with the system `tar`/`unzip` and executes the result;
    single-member extraction with a byte cap is the fix.
11. **Webhook, tunnel and proxy secrets are stored unencrypted** (`0600` in a `0700` directory) unlike
    provider credentials. Moving them into the vault is the fix.
12. **Ten stores read their whole document with no byte cap**, and `settings.json` is read whole at boot.
13. **Backup passphrase floor is 8 characters and the KDF is at the 2020 cost.** A stolen backup is
    offline-guessable when the passphrase is weak.
14. **Desktop builds are unsigned** and the updater knowingly reports `signed: false`; the Docker base image
    uses a moving tag.

## Action required outside this repository

The capture in finding 1 was committed on 2026-11-13. Redacting the working tree does not remove it from git
history, and a token that reached a commit must be treated as compromised:

- sign out of the DeepSeek web account (invalidating its sessions), then sign in again if it is still used;
- if the repository was ever shared or pushed to somewhere you do not control, rewrite history for those four
  files (or treat the account as exposed);
- the `x-settings-token` values are session-scoped headers, not the account password — rotating the session is
  the complete remedy for them.

## Verification

```
pnpm verify
pnpm test:e2e
node --test tests/no-secrets.test.js tests/private-address-parity.test.js tests/publish-gate.test.js
```

New regression tests: `vault-prune-safety`, `private-address-parity`, `publish-gate`, the reasoning tests in
`openai-compatible`/`kimi-code`/`reasoning-forwarding`, the viewer and restricted-key cases in
`api-key-limits`, the webhook DNS case, the guardrail invalid-pattern cases, and the static symlink case in
`cli-dashboard-proxy`.
