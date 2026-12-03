import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUsageStore, maxJsonUsageRecords } from '../dist/src/core/usage-store-sqlite.js';

/**
 * The JSON fallback's bound is independent of the SQLite bound.
 *
 * `OMNIHILBRAS_USAGE_MAX_RECORDS=50000` is reasonable for SQLite's row-per-request store. Handing the
 * same number to the whole-file JSON store — the fallback when `node:sqlite` is unavailable — makes a
 * ~40 MiB document rewritten on every 250 ms flush. The factory now clamps the fallback, and this is
 * the test that says so.
 */
test('the JSON usage fallback keeps its own lower cap', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'omni-usage-json-cap-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = createUsageStore({ directory, backend: 'json', maxRecords: 50_000 });
  const stats = await store.stats();
  assert.equal(stats.backend, 'json');
  assert.equal(stats.maxRecords, maxJsonUsageRecords);
  assert.ok(maxJsonUsageRecords <= 5_000, 'the JSON cap grew past the measured file ceiling');
  store.close?.();
});
