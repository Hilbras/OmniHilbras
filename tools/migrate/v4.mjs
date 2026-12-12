#!/usr/bin/env node
/**
 * Imports an OmniHilbras v4 data directory into the v5 SQLite state.
 *
 * v4 stores connection metadata in connections.json and credentials in
 * secrets.enc, encrypted with scrypt(masterKey, salt) + AES-256-GCM and the
 * AAD "omnihilbras-credentials-v1". The importer decrypts each credential and
 * re-seals it with the v5 vault KEK; nothing is written in plaintext.
 */
import { createDecipheriv, createHash, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadOrCreateKeyfile, seal } from '../../packages/crypto/src/index.ts';
import { migrate, openDatabase } from '../../packages/state/src/index.ts';

const AAD = Buffer.from('omnihilbras-credentials-v1');

function secretsEnvelopePath(sourceDir) {
  const json = join(sourceDir, 'secrets.enc.json');
  if (existsSync(json)) return json;
  const legacy = join(sourceDir, 'secrets.enc');
  return existsSync(legacy) ? legacy : undefined;
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readV4Secrets(sourceDir) {
  const keyText = readFileSync(join(sourceDir, 'secrets.key'), 'utf8').trim();
  const masterKey = Buffer.from(keyText, 'base64');
  if (masterKey.length !== 32) throw new Error('v4 secrets.key is not a 32-byte key');
  const path = secretsEnvelopePath(sourceDir);
  if (!path) throw new Error(`no secrets.enc.json or secrets.enc in ${sourceDir}`);
  const envelope = JSON.parse(readFileSync(path, 'utf8'));
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(masterKey, salt, 32), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext);
}

function mapAuthType(credentialType) {
  if (credentialType === 'oauth') return 'oauth';
  if (credentialType === 'api-key') return 'api-key';
  return 'local';
}

function budgetMicroUsd(budget) {
  if (!budget || typeof budget !== 'object') return null;
  const usd = Number(budget.monthlyUsd ?? budget.monthly ?? budget.limitUsd ?? budget.usd ?? budget.amountUsd);
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : null;
}

export function hashApiKey(secret) {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function importV4({ sourceDir, targetDir, dryRun = false }) {
  const connectionsFile = readJson(join(sourceDir, 'connections.json'), { connections: [] });
  const connections = Array.isArray(connectionsFile.connections) ? connectionsFile.connections : [];
  const keysFile = readJson(join(sourceDir, 'api-keys.json'), { keys: [] });
  const keys = Array.isArray(keysFile.keys) ? keysFile.keys : [];
  const credentials = secretsEnvelopePath(sourceDir) ? readV4Secrets(sourceDir) : {};

  if (dryRun) {
    return {
      dryRun: true,
      connections: connections.length,
      keys: keys.length,
      credentials: Object.keys(credentials).length,
      requireApiKey: keysFile.requireApiKey ?? null,
    };
  }

  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  chmodSync(targetDir, 0o700);
  const dbPath = join(targetDir, 'state.db');
  const db = openDatabase(dbPath);
  migrate(db);
  chmodSync(dbPath, 0o600);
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
    for (const record of connections) {
      if (typeof record?.id !== 'string' || typeof record?.providerId !== 'string') continue;
      const data = {
        v4: {
          endpoint: record.endpoint,
          modelIds: record.modelIds,
          proxyPool: record.proxyPool,
          quotaTier: record.quotaTier,
          workspaceId: record.workspaceId,
          credentialType: record.credentialType,
        },
      };
      const credential = credentials[record.id];
      if (credential !== undefined) {
        data.credential = JSON.stringify(seal(JSON.stringify(credential), keyfile.key, record.id, 'v4-import'));
        sealedCredentials += 1;
      }
      const result = insertConnection.run(
        record.id,
        record.providerId,
        record.name ?? record.id,
        mapAuthType(record.credentialType),
        record.email ?? null,
        Number(record.priority ?? 0),
        record.enabled === false ? 0 : 1,
        JSON.stringify(data),
        record.createdAt ?? now,
        record.updatedAt ?? now,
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
    for (const key of keys) {
      if (typeof key?.id !== 'string' || typeof key?.keyHash !== 'string') continue;
      const role = key.role === 'viewer' ? 'viewer' : key.role === 'operator' ? 'operator' : 'owner';
      const result = insertKey.run(
        key.id,
        key.name ?? 'imported',
        key.keyHash,
        key.prefix ?? '',
        role,
        budgetMicroUsd(key.budget),
        null,
        key.createdAt ?? now,
        key.enabled === false ? now : null,
      );
      importedKeys += Number(result.changes);
    }
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'requireApiKey',
      JSON.stringify(Boolean(keysFile.requireApiKey)),
      now,
    );
    const settings = readJson(join(sourceDir, 'settings.json'), null);
    if (settings && typeof settings === 'object') {
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        'v4.settings',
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
    requireApiKey: Boolean(keysFile.requireApiKey),
    target: dbPath,
  };
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const defaultSource = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'omnihilbras');
  const sourceDir = resolve(argument('source', defaultSource));
  const target = argument('target', null);
  const dryRun = process.argv.includes('--dry-run');
  if (!target) {
    console.error('usage: node tools/migrate/v4.mjs --source <v4-dir> --target <v5-dir> [--dry-run]');
    process.exit(1);
  }
  try {
    console.log(JSON.stringify(importV4({ sourceDir, targetDir: resolve(target), dryRun }), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
