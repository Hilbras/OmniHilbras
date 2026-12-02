# Plan: usage history that is real (4.13.0)

**Status:** complete — SQLite backend, retention metadata, cache measurement counts and live refresh are in the
tree; `pnpm verify` is the gate.

## The complaint, and what was actually wrong

The Usage page rendered, but its window selector did nothing and some figures were absent numbers presented as
zero. Measured on this installation before the fix:

- 1,000 records retained, spanning **15 hours**. `Today`, `24h`, `7D`, `30D`, `60D` and `All` all returned the
  same 1,000 rows, so "7 days" was really "whatever fits in the cap".
- The SQLite backend that was supposed to help rewrote every row in one transaction per flush and kept the same
  1,000-record bound in memory — a durability swap, not a scale fix.
- `CACHED INPUT` printed `0 read / 0 write` even when no record carried a cache field. A measured zero and
  silence were the same rendering.
- The page only refreshed on open or Refresh, so a working session looked stale.

## What changed

| Area | Change |
| --- | --- |
| `Kernel/API/src/core/usage-store-sqlite.ts` | One row per request (WAL, `synchronous=NORMAL`), sequence trim, SQL window prefilter, **50,000-record** default |
| Schema upgrade | Pre-4.13 `usage.db` (`seq, id, json`) gains `at`/`at_ms` in place, backfilled from each payload |
| `Kernel/API/src/core/usage-store.ts` | `stats()` on every backend; `cacheMeasured`/`reasoningMeasured` in totals; `close?()` |
| `Kernel/API/src/core/config.ts` | `OMNIHILBRAS_USAGE_STORE=auto|sqlite|json` (default `auto`), `OMNIHILBRAS_USAGE_MAX_RECORDS` |
| `Kernel/API/src/routes/usage.ts` | `retained: { backend, maxRecords, records, oldestAt, atCapacity }` |
| `src/pages/UsagePage.tsx` | Names retention and the oldest record; warns when the store is at capacity; cache card says "not reported" when nothing measured it; silent 10 s refresh while visible |

## Decisions

- **`auto` in the gateway, `json` in the factory.** `createUsageStore` keeps JSON when the caller omits a backend,
  so tests/embeds do not gain a database by accident; `createGatewayService` passes the config default `auto`.
- **A count bound, not days.** A gateway cannot predict its traffic, and a bound the operator can read is better
  than a calendar rule that silently keeps more or less than it says. 50,000 records measured at ~785 bytes each
  is a ~40 MiB database, close to a month of one busy agent.
- **Older windows stay honest even at capacity.** The page does not invent aggregates for dropped rows; it says
  which instant the retained history starts at. A rollup layer is a later option, not a silent approximation now.
- **The JSON store is unchanged.** One bounded file with a 4 MiB read cap; 1,000 records remains its default and
  is reported as such.

## Verification

- `Kernel/API/test/usage-store-contract.test.js` — one contract, both backends, still identical.
- `Kernel/API/test/usage-store-sqlite-scale.test.js` — durability without flush, reopen, SQL windows, capacity,
  `usage.json` migration once, pre-4.13 schema migration, factory selection, retention default, measurement counts.
- `Kernel/API/test/usage-route.test.js` — `retained` in the response, measured-zero vs silence for cache.
- `Kernel/API/test/usage-store.test.js`, `usage-breakdown.test.js`, `usage-reliability.test.js` — unchanged
  semantics.
