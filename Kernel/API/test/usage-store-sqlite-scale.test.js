import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalUsageStore, summarizeUsage } from '../dist/src/core/usage-store.js';
import { SqliteUsageStore, createUsageStore, defaultSqliteMaxUsageRecords } from '../dist/src/core/usage-store-sqlite.js';

/**
 * The scale half of the usage store.
 *
 * The earlier SQLite backend rewrote its whole bounded set on every flush, so it could not hold more than the
 * JSON store's 1,000 records without paying a full rewrite per request. The Usage page asks for windows, and a
 * 1,000-record cap covered 15 hours on a measured installation — every window above that returned the same rows.
 * These tests pin the properties the fix is for: durable per-record writes, real window queries, a bound that
 * is actually enforced, migration from the JSON file, and retention the page can state.
 */

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = undefined;
}

const entry = (overrides = {}) => ({
  at: '2026-12-01T10:00:00.000Z',
  model: 'm',
  providerId: 'p',
  outcome: 'success',
  attempts: 1,
  latencyMs: 10,
  inputTokens: 100,
  outputTokens: 20,
  ...overrides,
});

function sandbox() {
  return mkdtempSync(join(tmpdir(), 'oh-usage-scale-'));
}

test('the SQLite store keeps its bound, and stats says so', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const store = new SqliteUsageStore(DatabaseSync, { directory: dir, maxRecords: 5 });
    for (let index = 0; index < 12; index += 1) await store.record(entry({ model: `m${index}` }));
    assert.equal(await store.size(), 5);
    const stats = await store.stats();
    assert.equal(stats.backend, 'sqlite');
    assert.equal(stats.maxRecords, 5);
    assert.equal(stats.records, 5);
    assert.equal(stats.atCapacity, true);
    assert.ok(stats.oldestAt, 'the oldest retained timestamp was not reported');
    const listed = await store.list();
    assert.deepEqual(listed.map((record) => record.model), ['m11', 'm10', 'm9', 'm8', 'm7'], 'the newest records are kept, newest first');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a record is durable without an explicit flush, and survives a reopen', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const first = new SqliteUsageStore(DatabaseSync, { directory: dir });
    await first.record(entry({ model: 'before-restart' }));
    first.close();

    const second = new SqliteUsageStore(DatabaseSync, { directory: dir });
    const records = await second.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].model, 'before-restart');
    // Ids continue past the restart instead of colliding with the first run.
    const next = await second.record(entry({ model: 'after-restart' }));
    assert.equal(next.id, 'req_2');
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the SQL window selects only the requested range', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const store = new SqliteUsageStore(DatabaseSync, { directory: dir });
    await store.record(entry({ at: '2026-11-01T10:00:00.000Z', model: 'old' }));
    await store.record(entry({ at: '2026-11-15T10:00:00.000Z', model: 'middle' }));
    await store.record(entry({ at: '2026-12-01T10:00:00.000Z', model: 'new' }));

    const recent = await store.list({ since: '2026-11-20T00:00:00.000Z' });
    assert.deepEqual(recent.map((record) => record.model), ['new']);
    const earlier = await store.list({ until: '2026-11-10T00:00:00.000Z' });
    assert.deepEqual(earlier.map((record) => record.model), ['old']);
    const summary = await store.summary({ since: '2026-11-10T00:00:00.000Z' });
    assert.equal(summary.totals.requests, 2);
    assert.equal(summary.totals.inputTokens, 200);
    assert.deepEqual(summary.byKey?.map((group) => group.apiKeyId), ['unattributed'], 'summary must carry the key groups the route reads');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing usage.json is imported once, oldest-first, and the JSON file is left alone', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    writeFileSync(join(dir, 'usage.json'), JSON.stringify({
      version: 1,
      records: [
        { ...entry({ model: 'newest' }), id: 'req_2', at: '2026-12-01T10:00:00.000Z' },
        { ...entry({ model: 'oldest' }), id: 'req_1', at: '2026-11-30T10:00:00.000Z' },
      ],
    }));
    const store = createUsageStore({ directory: dir, backend: 'sqlite' });
    assert.ok(store instanceof SqliteUsageStore, 'the factory did not select SQLite');
    const records = await store.list();
    assert.deepEqual(records.map((record) => record.model), ['newest', 'oldest'], 'the migrated order is not chronological');
    assert.equal((await store.stats()).records, 2);
    store.close();

    // Reopening does not duplicate the migration.
    const again = createUsageStore({ directory: dir, backend: 'sqlite' });
    assert.equal((await again.stats()).records, 2);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auto uses SQLite when the runtime has it, and explicit json stays JSON', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const auto = createUsageStore({ directory: dir, backend: 'auto' });
    assert.ok(auto instanceof SqliteUsageStore, 'auto did not select the runtime SQLite driver');
    auto.close?.();

    const json = createUsageStore({ directory: dir, backend: 'json' });
    assert.ok(json instanceof LocalUsageStore, 'an explicit json request produced a SQLite store');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database from the earlier (seq, id, json) schema is migrated in place', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const path = join(dir, 'usage.db');
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE records (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, json TEXT NOT NULL)');
    legacy.prepare('INSERT INTO records (seq, id, json) VALUES (?, ?, ?)').run(
      1,
      'req_1',
      JSON.stringify({ ...entry({ model: 'from-4.12' }), id: 'req_1', at: '2026-11-30T09:00:00.000Z' }),
    );
    legacy.close();

    const store = new SqliteUsageStore(DatabaseSync, { directory: dir });
    const records = await store.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].model, 'from-4.12');
    assert.equal(records[0].at, '2026-11-30T09:00:00.000Z', 'the old row was not backfilled with its timestamp');
    // The window query can now see it, and a new insert does not fail on the added columns.
    assert.equal((await store.summary({ since: '2026-11-29T00:00:00.000Z' })).totals.requests, 1);
    await store.record(entry({ model: 'after-upgrade' }));
    assert.equal(await store.size(), 2);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the JSON default for direct callers is unchanged', async () => {
  const dir = sandbox();
  try {
    const store = createUsageStore({ directory: dir });
    assert.ok(store instanceof LocalUsageStore, 'an omitted backend changed what a direct caller gets');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the SQLite retention default is the large one, so a window has history to cover', () => {
  assert.equal(defaultSqliteMaxUsageRecords, 50_000);
  assert.ok(defaultSqliteMaxUsageRecords > 1_000);
});

test('cache and reasoning report how many records measured them, not a zero for silence', () => {
  const measured = summarizeUsage([
    entry({ cacheReadTokens: 0, cacheWriteTokens: 0 }),
    entry({ cacheReadTokens: 400, cacheWriteTokens: 100, reasoningTokens: 30 }),
  ]);
  assert.equal(measured.cacheReadTokens, 400);
  assert.equal(measured.cacheWriteTokens, 100);
  assert.equal(measured.cacheMeasured, 2, 'a measured zero and a measured 400 must both count');
  assert.equal(measured.reasoningMeasured, 1);

  const silent = summarizeUsage([entry()]);
  assert.equal(silent.cacheMeasured, 0, 'no record reported cache, so the zero is an absence');
  assert.equal(silent.reasoningMeasured, 0);
});

test('a summary covers every retained record, not the newest 10,000', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const store = new SqliteUsageStore(DatabaseSync, { directory: dir, maxRecords: 12_000 });
    for (let index = 0; index < 10_500; index += 1) {
      await store.record(entry({ at: new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString(), model: 'm' }));
    }
    const summary = await store.summary();
    assert.equal(summary.totals.requests, 10_500, 'the totals stopped at the 10,000-row page clamp');
    assert.equal(summary.totals.inputTokens, 1_050_000);
    // A page is still bounded; the clamp belongs to a list, not to a total.
    assert.equal((await store.list({ limit: 10 })).length, 10);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a filtered page is filtered and limited in SQL, not after parsing the window', { skip: !DatabaseSync }, async () => {
  const dir = sandbox();
  try {
    const store = new SqliteUsageStore(DatabaseSync, { directory: dir, maxRecords: 100 });
    for (let index = 0; index < 12; index += 1) {
      await store.record(entry({ providerId: index % 2 === 0 ? 'even' : 'odd', model: `m${index}`, outcome: index % 3 === 0 ? 'failure' : 'success' }));
    }
    const even = await store.list({ providerId: 'even', limit: 2 });
    assert.equal(even.length, 2);
    assert.ok(even.every((record) => record.providerId === 'even'), 'a provider filter was applied after the limit');
    const failures = await store.list({ outcome: 'failure', providerId: 'odd', limit: 10 });
    assert.ok(failures.length > 0);
    assert.ok(failures.every((record) => record.outcome === 'failure' && record.providerId === 'odd'));
    assert.equal((await store.list({ limit: 0 })).length, 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
