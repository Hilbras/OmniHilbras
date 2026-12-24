import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeDatabase, openDatabase } from '../src/db.ts';
import { currentVersion, LATEST_VERSION, MIGRATIONS as MIGRATIONS_SOURCE, migrate } from '../src/migrations.ts';

describe('state migrations', () => {
  let dir = '';
  let path = '';

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'omnihilbras-state-'));
    path = join(dir, 'state.db');
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('applies migrations 1-4 and is idempotent', () => {
    const db = openDatabase(path);
    try {
      assert.equal(currentVersion(db), 0);
      assert.equal(migrate(db), LATEST_VERSION);
      assert.equal(currentVersion(db), LATEST_VERSION);
      assert.equal(migrate(db), LATEST_VERSION);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name);
      for (const table of [
        'api_keys',
        'batches',
        'budgets',
        'cache_entries',
        'connections',
        'guardrails',
        'mcp_servers',
        'prompts',
        'settings',
        'spend_entries',
        'usage',
        'webhooks',
      ]) {
        assert.ok(tables.includes(table), `missing table ${table}`);
      }

      const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      assert.equal(journal.journal_mode, 'wal');
      const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
      assert.equal(foreignKeys.foreign_keys, 1);

      const columns = db
        .prepare('PRAGMA table_info(api_keys)')
        .all()
        .map((row) => (row as { name: string }).name);
      assert.ok(columns.includes('budget_micro_usd'));
      assert.ok(columns.includes('budget_period'));
    } finally {
      closeDatabase(db);
    }
  });

  it('backfills spend_entries from priced usage history once', () => {
    const db = openDatabase(':memory:');
    try {
      // Bring a fresh database to version 11 (the state before migration 12), write priced usage,
      // then migrate to LATEST and check the ledger was backfilled without duplicates.
      const migrationsModule = MIGRATIONS_SOURCE;
      for (const migration of migrationsModule) {
        if (migration.version > 11) break;
        db.exec(migration.sql);
        db.exec(`PRAGMA user_version = ${migration.version}`);
      }
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO usage (request_id, at, provider_id, model, api_key_id, endpoint, status,
           prompt_tokens, completion_tokens, cost_micro_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('usage-priced', now, 'openai', 'gpt-4o', 'key-1', '/v1/chat/completions', 200, 10, 5, 250);
      db.prepare(
        `INSERT INTO usage (request_id, at, provider_id, model, api_key_id, endpoint, status,
           prompt_tokens, completion_tokens, cost_micro_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('usage-unpriced', now, 'openai', 'gpt-4o', 'key-1', '/v1/chat/completions', 200, 10, 5, null);

      assert.equal(migrate(db), LATEST_VERSION);
      const rows = db.prepare('SELECT ref, kind, amount_micro_usd FROM spend_entries').all() as unknown as Array<{
        ref: string;
        kind: string;
        amount_micro_usd: number;
      }>;
      assert.equal(rows.length, 1, 'only priced usage is settled');
      assert.deepEqual({ ...rows[0] }, { ref: 'usage-priced', kind: 'usage', amount_micro_usd: 250 });

      // Re-running migrations is a no-op: no second row.
      migrate(db);
      const count = db.prepare('SELECT COUNT(*) AS n FROM spend_entries').get() as { n: number };
      assert.equal(count.n, 1);
    } finally {
      closeDatabase(db);
    }
  });
});
