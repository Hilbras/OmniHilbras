import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { CredentialVault, listConnections } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { importLegacyJson, quarantineLegacyState } from '../src/legacy-import.ts';

describe('v4 state import', () => {
  const dirs: string[] = [];

  after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('moves the 4.x database aside and imports the JSON stores once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-legacy-'));
    dirs.push(dir);
    const legacy = new DatabaseSync(join(dir, 'state.db'));
    legacy.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2026-12-05T10:19:21.979Z');
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings VALUES ('port', '20198');
    `);
    legacy.close();

    writeFileSync(
      join(dir, 'connections.json'),
      JSON.stringify({
        version: 1,
        connections: [
          {
            id: 'legacy-openai',
            providerId: 'openai',
            name: 'Legacy OpenAI',
            endpoint: 'https://api.example.test/v1',
            priority: 3,
            enabled: true,
            modelIds: ['gpt-test'],
            modelMeta: { 'gpt-test': { c: 200000 } },
            credentialType: 'api-key',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      }),
    );
    writeFileSync(
      join(dir, 'api-keys.json'),
      JSON.stringify({
        version: 1,
        requireApiKey: true,
        keys: [
          {
            id: 'key_legacy',
            name: 'legacy',
            prefix: 'ohk_legacy',
            keyHash: 'a'.repeat(64),
            enabled: true,
            role: 'owner',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const backup = quarantineLegacyState(dir);
    assert.ok(backup);
    assert.equal(backup.includes('state.db.v4-'), true);

    const db = openDatabase(join(dir, 'state.db'));
    migrate(db);
    try {
      const vault = new CredentialVault(Buffer.alloc(32, 1), 'test');
      const first = importLegacyJson({ db, dir, vault, force: true });
      assert.equal(first.connections, 1);
      assert.equal(first.keys, 1);

      const connection = listConnections(db).find((item) => item.id === 'legacy-openai');
      assert.ok(connection);
      assert.equal(connection.providerId, 'openai');
      assert.equal(connection.priority, 3);
      assert.equal((connection as unknown as { endpoint: string }).endpoint, 'https://api.example.test/v1');
      assert.deepEqual((connection as unknown as { modelIds: string[] }).modelIds, ['gpt-test']);

      const second = importLegacyJson({ db, dir, vault, force: true });
      assert.equal(second.skipped, 'already imported');
      const keys = db.prepare('SELECT COUNT(*) AS count FROM api_keys').get() as { count: number };
      assert.equal(keys.count, 1);
      const marker = db.prepare("SELECT value FROM settings WHERE key = 'legacy.v4ImportedAt'").get();
      assert.ok(marker);
    } finally {
      closeDatabase(db);
    }
  });
});
