# Migrating to 4.11.0

4.11.0 makes a thinking model's reasoning visible through the gateway, and ships the first round of fixes from
a five-part security audit. The reasoning change is user-visible; the security fixes are not.

## Thinking models now show their thinking

The shared OpenAI-compatible adapter read a stream's role, content, tool calls, finish reason and usage — and
nothing else. Every thinking model on that lane sent its reasoning beside the content, and it was discarded
before the gateway could map it to the field a client reads.

Measured against TokenRouter, same prompt and model:

| path | reasoning deltas | answer |
| --- | --- | --- |
| provider, direct | **25 × `reasoning_content`** | 7 content deltas |
| gateway, before 4.11.0 | **0** | 7 content deltas |
| gateway's own usage record | `reasoningTokens: 54–1050` | recorded |

The usage record is the proof: the gateway counted the reasoning tokens while forwarding none of the text.

Both spellings are now read — `reasoning_content` (DeepSeek, GLM/Z.ai, Kimi, TokenRouter) and `reasoning`
(OpenRouter and some proxies) — for streams and non-streaming answers. Four adapters that parse OpenAI chunks
themselves use the same extractor: **Kilo Code, CodeBuddy, Kimi Code, OpenCode Zen**. Anthropic-lane
**non-streaming** responses also carry a `thinking` block now; streaming already did. A reasoning-only stream
is no longer rejected as an empty completion.

## Security fixes in this release

The full report is `docs/reports/security-audit-2026-11-29.md`. The fixes a user can notice:

- **A committed browser capture carried token-shaped data** (5 raw `x-settings-token` JWEs and 22 encrypted
  login/MFA bodies). The working tree is redacted and the secret scanner now understands a 5-segment JWE. The
  capture was committed on 2026-11-13, so **rotate that DeepSeek session** — redaction does not reach git
  history.
- **The CLI dashboard could be framed** by another origin, and a framed dashboard's clicks carry the admin
  token. It now refuses framing; the dev and preview servers send the same headers.
- **A backup could resurrect a linked credential**, silently authenticating one card's requests with another
  account's token. The store enforces the invariant on read and import now.
- **A read of the vault could delete a credential** another process had just saved. Reads no longer write.
- **The vault master key** is created durably in one atomic step; a crash can no longer leave an unwrappable
  vault.
- **A route-restricted API key is no longer a full administrator**, and a **read-only key can no longer spend**
  or read original prompts through the token-saver.
- **Webhook delivery and image URLs are destination-checked**, redirects are refused, and the IPv6 address
  classifier now recognises NAT64, 6to4, site-local, multicast and IPv4-translated ranges.
- Smaller: guardrail patterns are validated and bounded, provider usage numbers are validated, `max_tokens`
  and image `n` have ceilings, audio multipart fields cannot inject parts, backup KDF work is bounded, SQLite
  state files are `0600`, dashboard SSE frames are capped, and `npm publish` refuses a dirty or untagged tree.

No route, response field or stored record changed shape. A running gateway picks the behavior up on restart;
the framing and proxy fixes live in the published CLI, so `npm i -g @hilbras/omnihilbras@4.11.0` then a
restart is the action.

## What was found and deliberately deferred

Owner keys remain administrators by design, workspaces do not isolate connections, only the vault has an
interprocess lock, internal router/fusion/batch calls are not accounted, and the shipped proxy still trusts a
browser header rather than the local client. Each is written up with the decision it needs in the report
rather than patched under a release deadline.

## Verifying it

```bash
pnpm verify
pnpm test:e2e
node --test tests/no-secrets.test.js tests/private-address-parity.test.js tests/publish-gate.test.js
```

For the thinking fix, ask a thinking model a problem that needs steps. The client should show a thinking
section, and a non-streaming request should carry `reasoning_content` on the message (or a `thinking` block on
the Anthropic lane).
