import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeDatabase, openDatabase } from '../src/db.ts';
import { currentVersion, LATEST_VERSION, migrate } from '../src/migrations.ts';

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
    } finally {
      closeDatabase(db);
    }
  });
});
