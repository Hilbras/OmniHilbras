#!/usr/bin/env node
/**
 * Imports a 9router SQLite database into the v5 state.
 *
 * 9router stores connection credentials in plaintext JSON (`providerConnections.data`).
 * They are sealed with the v5 KEK during import and never written in plaintext.
 * Combos and usage history are counted but not imported yet (no v5 tables).
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { loadOrCreateKeyfile, seal } from '../../packages/crypto/src/index.ts';
import { migrate, openDatabase } from '../../packages/state/src/index.ts';

function mapAuthType(value) {
  const text = String(value ?? '').toLowerCase();
  if (text.includes('oauth')) return 'oauth';
  if (text.includes('cookie') || text.includes('web')) return 'web-cookie';
  if (text.includes('api')) return 'api-key';
  if (text.includes('local') || text.includes('free')) return 'local';
  return 'custom';
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function import9Router({ dbPath, targetDir, dryRun = false }) {
  if (!existsSync(dbPath)) throw new Error(`9router database not found: ${dbPath}`);
  const source = new DatabaseSync(dbPath);
  let connections = [];
  let keys = [];
  let settings = null;
  let combos = 0;
  let usage = 0;
  try {
    connections = source.prepare('SELECT * FROM providerConnections').all();
    keys = source.prepare('SELECT * FROM apiKeys').all();
    const settingsRow = source.prepare('SELECT data FROM settings WHERE id = 1').get();
    settings = settingsRow ? parseJson(settingsRow.data, null) : null;
    combos = Number(source.prepare('SELECT COUNT(*) AS count FROM combos').get().count ?? 0);
    usage = Number(source.prepare('SELECT COUNT(*) AS count FROM usageHistory').get().count ?? 0);
  } finally {
    source.close();
  }

  if (dryRun) {
    return {
      dryRun: true,
      connections: connections.length,
      keys: keys.length,
      settings: settings !== null,
      combos,
      usage,
    };
  }

  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  chmodSync(targetDir, 0o700);
  const dbPathTarget = join(targetDir, 'state.db');
  const db = openDatabase(dbPathTarget);
  migrate(db);
  chmodSync(dbPathTarget, 0o600);
  const keyfile = loadOrCreateKeyfile(join(targetDir, 'kek'));
  const now = new Date().toISOString();

  let importedConnections = 0;
  let importedKeys = 0;
  let sealedCredentials = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertConnection = db.prepare(
      `INSERT OR IGNORE INTO connections
        (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of connections) {
      if (typeof row?.id !== 'string' || typeof row?.provider !== 'string') continue;
      const credential = parseJson(row.data, row.data);
      const data = {
        credential: JSON.stringify(seal(JSON.stringify(credential), keyfile.key, row.id, '9router-import')),
        nine: { authType: row.authType ?? null },
      };
      sealedCredentials += 1;
      const result = insertConnection.run(
        row.id,
        row.provider,
        row.name ?? row.provider,
        mapAuthType(row.authType),
        row.email ?? null,
        Number(row.priority ?? 0),
        Number(row.isActive ?? 1) === 0 ? 0 : 1,
        JSON.stringify(data),
        row.createdAt ?? now,
        row.updatedAt ?? now,
      );
      importedConnections += Number(result.changes);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertKey = db.prepare(
      `INSERT OR IGNORE INTO api_keys
        (id, name, key_hash, prefix, role, budget_micro_usd, allowlist, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of keys) {
      if (typeof row?.id !== 'string' || typeof row?.key !== 'string') continue;
      let allowlist = null;
      if (Number(row.accessRestricted ?? 0) === 1 && row.accessAllow) {
        const parsed = parseJson(row.accessAllow, null);
        const list = Array.isArray(parsed)
          ? parsed
          : String(row.accessAllow)
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean);
        allowlist = JSON.stringify(list);
      }
      const result = insertKey.run(
        row.id,
        row.name ?? 'imported',
        createHash('sha256').update(row.key, 'utf8').digest('hex'),
        row.key.slice(0, 8),
        'owner',
        null,
        allowlist,
        row.createdAt ?? now,
        Number(row.isActive ?? 1) === 0 ? now : null,
      );
      importedKeys += Number(result.changes);
    }
    if (settings !== null) {
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        '9router.settings',
        JSON.stringify(settings),
        now,
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  db.close();
  return {
    dryRun: false,
    connections: importedConnections,
    keys: importedKeys,
    credentials: sealedCredentials,
    settings: settings !== null,
    combos,
    combosImported: 0,
    usage,
    target: dbPathTarget,
  };
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dbPath = resolve(argument('db', join(homedir(), '.9router', 'db', 'data.sqlite')));
  const target = argument('target', null);
  const dryRun = process.argv.includes('--dry-run');
  if (!target) {
    console.error('usage: node tools/migrate/9router.mjs --db <data.sqlite> --target <v5-dir> [--dry-run]');
    process.exit(1);
  }
  try {
    console.log(JSON.stringify(import9Router({ dbPath, targetDir: resolve(target), dryRun }), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
