# Migrating to 4.11.3

Two fixes, both found by evidence rather than by reading: a CI-only `load.test.js` failure and a field report
of a `<<token-saver:…>>` marker inside an AI agent. No route, stored record or response field changed shape.

## A paused connection is a refusal, not a 500

The circuit breaker skips a connection without dispatching a request. The routing walk recorded the
`CIRCUIT_OPEN` attempt but kept no error for it, so a request whose only candidate was paused reached
`attachAttempts(undefined)`, which threw while reading `.details`. The client saw `INTERNAL_ERROR` (HTTP 500)
for a connection the gateway had deliberately skipped — a crash-shaped answer for a normal refusal.

The walk now records a `PROVIDER_REQUEST_FAILED` error carrying
`"The connection is paused after repeated failures. Try again shortly."`, and `attachAttempts` treats an absent
thrown value as an empty details object rather than throwing.

`Kernel/API/test/load.test.js` pins the sequence: four consecutive failures open the breaker, and the fifth
request is refused before a dispatch. The regression test asserts the fifth response is a provider refusal,
not an internal error, and that the provider saw exactly four calls.

## History trimming keeps small messages and every user message

The history saver replaced every unprotected old message with a marker, including a 413-character turn. The
marker is about seventy characters, so that saved roughly eighty tokens while replacing content with an id
an agent may not be able to resolve — and after eviction or a gateway restart, the id returns 404.

History trimming now:

- leaves **every** message under 600 characters alone;
- never stubs a message with `role: 'user'`, not only the first one;
- still stubs large old assistant and tool turns above the configured token threshold;
- counts only the messages it actually stubbed in `trimmed`.

The original behind a marker is still kept in a bounded in-memory store. Eviction or a gateway restart expires
it; `GET /v1/token-saver/:id` returns 404, and the marker is a best-effort pointer rather than a durable
archive. If the marker itself is unwanted, disable the saver (`OMNIHILBRAS_TOKEN_SAVER`) or raise
`historyTrim.maxInputTokens`.

## Verifying it

```bash
pnpm verify
node --test Kernel/TokenSaver/test/history.test.js Kernel/API/test/load.test.js
```

The first command is the release gate; the second runs the two new regression suites directly.
