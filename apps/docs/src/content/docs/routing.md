---
title: Routing and failover
description: How model ids resolve to provider accounts, how accounts are ordered, and when the gateway retries, cools down or fails over.
---

A request names a model; the router turns that id into an ordered list of provider accounts and the
rotating adapter tries them until one answers. Routing is rebuilt in place after every connection
change, so new credentials route without a restart.

## Model resolution order

`MapModelRouter.resolve()` applies these steps in order:

1. **Alias.** A public alias — a route alias, a catalog alias or a custom model id — resolves to
   its canonical route id first. A disabled model id resolves to nothing at this point.
2. **Exact model id.** Routes registered under the exact requested id (for example
   `gpt-4o-mini` or `provider/model`).
3. **Provider-qualified route.** When a provider or connection is pinned (provider page test,
   virtual-model target), the account's own `provider/model` route is tried, then that provider's
   `provider/*` wildcard.
4. **Prefix wildcard.** A requested `prefix/...` id falls through to `prefix/*` when a pass-through
   provider claims arbitrary model ids.
5. **Global fallback.** The `*` route from environment-configured providers, if present.

If nothing matches, the request fails with `NOT_FOUND` ("no route for model") rather than guessing.

## Choosing an account

Every account that serves a route is ranked before an attempt:

1. **Quota tier:** paid before cheap before free.
2. **Priority:** lower saved priority number first.
3. **Strategy inside equal-tier, equal-priority bands:**
   - `priority` (default) keeps saved order.
   - `round-robin` rotates across the band per request.
   - `fastest` orders by measured request round trip (EWMA of `0.75 * previous + 0.25 * latest`);
     accounts with no samples sort last.

A **pinned account** (explicit connection selection) is promoted to the front rather than fencing
routing: if it refuses, sibling accounts still take over. A **cooldown** skips an account while
siblings are available and still uses it as a last resort when every sibling is cooling; a pinned
account is tried once even while cooling.

## Failover and retries

The rotating adapter fails over before any streamed output:

- **Account rotation** moves to the next account for network failures, timeouts, 401/408/425, 429,
  and spent-allowance responses (`quota` wording). A plain request-level 400/422 does not rotate
  because every account would refuse it.
- **Account restriction** wording stops rotation for that request.
- **Cooldown:** with more than one account, a failed account cools for 60s on 429, 300s on
  401/403 and 30s otherwise. A single-account route never cools down because there is nowhere to
  fail over to; it gets one short retry for transient 5xx regardless.
- **429 retries:** a rate-limited attempt that produced no output is retried twice with 500ms and
  1500ms backoffs. An explicit `Retry-After` of at most 2s is honoured once; a longer explicit wait
  is surfaced to the client instead of holding the request open. Only accounts that answered 429
  are retried. The wait is abort-aware: a client disconnect ends the retry.
- **First-chunk commit:** a stream can fail over only until its first chunk. Once bytes reached the
  client, switching accounts would corrupt the turn.

## Stream failure semantics

The three streaming lanes pull the provider's first event inside a 10-second grace budget
(`STREAM_HEADER_GRACE_MS`):

- **Before the first event**, a provider refusal still returns the provider's real HTTP status
  (429, 402, 401, …) with the standard JSON error envelope, so clients retry the same way they
  would against the provider directly. Transport failures and internal throws become 502; an aborted
  client becomes 499.
- **After the first event**, failures stay SSE error frames because the response has already
  started. Chat requests send an immediate `: keep-alive` SSE comment so proxies do not time out
  while slow providers think.

Every attempt is recorded on the usage row as `attempts`/`path` with per-account outcome and
latency, so failover is visible in the Requests view rather than looking like a slower success.

## Virtual models

Two built-in virtual models sit above the map router:

- `oh/auto` chooses a specialist role with one small brain call — see
  [Auto router](/docs/auto-router/).
- `oh/plan-exec` picks a plan or execute target deterministically — see
  [Plan and execute](/docs/plan-execute/).

Both are registered as adapters in the map router, so aliases, capability filters, tool loops and
usage attribution behave like any other route. A third strategy, **smart combo** (`strategy:
"smart"`), is a user-created virtual model whose members are chosen by a classifier with sticky
sessions — see [Virtual models](/docs/virtual-models/).

## Model catalog

The operator catalog (`v4.model-catalog`, read and replaced with `GET`/`PUT /v1/models/catalog`)
holds three lists:

- **aliases** — a public id backed by an existing model id (`{ alias, target, name? }`). The alias
  is listed in `/v1/models` and resolves like any other id; its descriptor carries `alias_of`.
- **custom** — a public id with its own display name and advertised facts (`capabilities`,
  `contextLength`, `inputModalities`) merged over the target's descriptor; listed with `custom: true`.
- **disabled** — model ids hidden from `/v1/models` and never resolved: exact ids, qualified ids and
  the unqualified suffix of a `provider/model` id are all refused, even through `provider/*` wildcards.

`GET /v1/models/info` returns each visible model's `/v1/models` descriptor plus the serving
`provider`, `connection` and live `availability` (`{ cooling, reason?, until? }`);
`GET /v1/models/info/<model id>` returns one entry (ids may contain `/`).
