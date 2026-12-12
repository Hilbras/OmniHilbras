import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { loadOrCreateKeyfile, open as openSealed } from '../../../packages/crypto/src/index.ts';
import { openDatabase } from '../../../packages/state/src/index.ts';
import { import9Router } from '../9router.mjs';

let root;
let sourceDb;
let targetDir;

function write9Router() {
  const db = new DatabaseSync(sourceDb);
  db.exec(`
    CREATE TABLE providerConnections (id TEXT PRIMARY KEY, provider TEXT NOT NULL, authType TEXT NOT NULL, name TEXT, email TEXT, priority INTEGER, isActive INTEGER, data TEXT NOT NULL, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT, isActive INTEGER, createdAt TEXT, accessRestricted INTEGER DEFAULT 0, accessAllow TEXT);
    CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE, kind TEXT, models TEXT, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT, provider TEXT);
  `);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO providerConnections (id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('c9', 'groq', 'apikey', 'main', 'nine@example.com', 1, 1, JSON.stringify({ apiKey: 'gsk-nine' }), now, now);
  db.prepare(
    'INSERT INTO apiKeys (id, key, name, isActive, createdAt, accessRestricted, accessAllow) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('k9', 'sk-nine-test', 'nine-key', 1, now, 1, '["groq"]');
  db.prepare('INSERT INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify({ strategy: 'fill-first' }));
  db.prepare('INSERT INTO combos (id, name, kind, models, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(
    'combo1',
    'fast',
    'chat',
    '[]',
    now,
    now,
  );
  db.prepare('INSERT INTO usageHistory (timestamp, provider) VALUES (?, ?)').run(now, 'groq');
  db.close();
}

describe('9router migration', () => {
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'oh-9router-migrate-'));
    sourceDb = join(root, 'data.sqlite');
    targetDir = join(root, 'v5');
    write9Router();
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('imports connections with sealed credentials and hashed keys', () => {
    const result = import9Router({ dbPath: sourceDb, targetDir });
    assert.equal(result.connections, 1);
    assert.equal(result.keys, 1);
    assert.equal(result.credentials, 1);
    assert.equal(result.combos, 1);
    assert.equal(result.combosImported, 0);
    assert.equal(result.usage, 1);

    const db = openDatabase(join(targetDir, 'state.db'));
    try {
      const connection = db.prepare('SELECT * FROM connections WHERE id = ?').get('c9');
      assert.equal(connection.provider_id, 'groq');
      assert.equal(connection.auth_type, 'api-key');
      assert.equal(connection.account, 'nine@example.com');
      const data = JSON.parse(connection.data);
      assert.equal(JSON.stringify(connection).includes('gsk-nine'), false);
      const keyfile = loadOrCreateKeyfile(join(targetDir, 'kek'));
      const credential = JSON.parse(openSealed(JSON.parse(data.credential), keyfile.key, 'c9').toString('utf8'));
      assert.deepEqual(credential, { apiKey: 'gsk-nine' });

      const key = db.prepare('SELECT * FROM api_keys WHERE id = ?').get('k9');
      assert.equal(key.key_hash, createHash('sha256').update('sk-nine-test').digest('hex'));
      assert.deepEqual(JSON.parse(key.allowlist), ['groq']);

      const settings = db.prepare("SELECT value FROM settings WHERE key = '9router.settings'").get();
      assert.equal(JSON.parse(settings.value).strategy, 'fill-first');
    } finally {
      db.close();
    }
  });

  it('supports a dry run without writing', () => {
    const dryTarget = join(root, 'v5-dry');
    const result = import9Router({ dbPath: sourceDb, targetDir: dryTarget, dryRun: true });
    assert.equal(result.connections, 1);
    assert.equal(result.keys, 1);
    assert.equal(existsSync(join(dryTarget, 'state.db')), false);
  });
});
