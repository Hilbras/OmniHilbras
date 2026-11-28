# Migrating to 4.10.0

4.10 redesigns the usage page into four sections and adds a **reliability reading** — latency percentiles,
failovers, unfinished streams and failure codes — computed by the gateway over every record the window matched.
No existing route or field changed shape; the response only gained fields, so anything reading `/v1/usage`
keeps working.

## The page

The page was one vertical stack: eight cards, three charts, a provider canvas, a table and a caveat. Every
section was correct and the surface still read as a wall — reaching the request that failed meant scrolling
past the volume chart. It is now one tab strip with four sections, in the order an operator asks:

- **Overview** — outcome and token/cost cards, the volume chart with the bucket window named by the gateway,
  and spend per key.
- **Providers & models** — the by-provider and top-models charts, a ranked table per provider and per model,
  and the provider canvas. Each provider row opens that provider's own usage tab; each model row **drills
  into it** — the model filter narrows every figure, opens the Requests section, and stays visible as a named
  chip in the toolbar until it is cleared.
- **Reliability** — success rate, median/P90/P99/slowest latency, retried requests, unfinished streams, and
  the provider's own failure codes with their share of failures.
- **Requests** — the outcome filter and the paginated rows, unchanged in content.

A provider page's Usage tab keeps the same surface, except that its second section is **Models**: the
by-provider chart, the provider table and the provider canvas are dropped (one provider is one bar), while the
top-models chart and the model table stay — which models this provider served is the question its page asks.

## What is measured, and what is deliberately absent

The reliability figures come from `breakdown.reliability`, built from **every** matched record — not from the
ten rows the table lists. Percentiles are nearest-rank, so a P90 names a latency a request actually had; an
interpolated one would name a latency no request had.

- `latency.measured: 0` **omits** `p50`/`p90`/`p99`/`max`. The page renders a dash and says "no latency
  reading" — never `0 ms`, which would claim every request was instant.
- `failoverRequests` counts requests whose attempt count exceeded one: a route failed and another answered.
- `incomplete` counts successes whose stream ended without a terminal finish. They stay counted as successes,
  because nothing threw, and are listed separately because the turn may not have completed.
- `errors` lists provider error codes on **failures only**, most frequent first. A cancellation is not a
  provider fault and never enters the table; `uncodedFailures` counts failures that carried no code.

`byKey` now also carries each group's `tokensMeasured`, so a key whose records reported no token counts shows
a dash rather than `0` tokens.

## Two filters that had never reached the route

The page has always offered a key filter, and the client function had never declared `apiKeyId` — selecting a
key re-read the same unfiltered figures while the status line said "one key". `model` had the same gap waiting
for the new drill-down. Both are now declared, sent and validated by the route, which already supported them.

## No action needed

- An older gateway answers without `breakdown.reliability`; the Reliability section states that no reading was
  sent instead of substituting zeros, and every other section works unchanged.
- A newer dashboard against an older gateway is the same case.
- Nothing in the usage record gained a field capable of holding a prompt, a response or a header.

## Verifying it

```bash
curl -s http://127.0.0.1:20138/v1/usage?period=24h | jq '.breakdown.reliability'
```

or open `/dashboard/usage` and switch to **Reliability**. The percentiles should move when new requests are
sent, `Retried` should stay zero unless a request needed a second connection, and `Unfinished` should stay
zero unless a stream ended without a terminal finish.
