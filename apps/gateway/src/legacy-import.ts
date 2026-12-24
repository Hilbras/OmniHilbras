/**
 * One-way import of the OmniHilbras 4.x data directory.
 *
 * The 4.x desktop wrote its connections, keys and usage as JSON and left a `state.db` from an
 * earlier SQLite state engine whose schema is not the v5 schema. v5 opening that file crashed in
 * migration 1 (`table settings already exists`), so the desktop showed “the gateway process
 * exited”. The legacy database is moved aside first — it is never deleted and never read as v5 —
 * then this module imports the JSON stores that were the actual v4 source of truth.
 *
 * The import is deliberately one transaction: either the connection/key/usage history arrives or
 * the v5 database stays empty. A marker setting makes it idempotent, so a restart does not duplicate
 * usage rows.
 */
import { createDecipheriv, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boundCredentialFields, type CredentialVault } from '@omnihilbras/core';
import { effectiveBaseUrl, type ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';

const AAD = Buffer.from('omnihilbras-credentials-v1');
const MARKER = 'legacy.v4ImportedAt';

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function secretEnvelope(dir: string): string | undefined {
  const json = join(dir, 'secrets.enc.json');
  if (existsSync(json)) return json;
  const legacy = join(dir, 'secrets.enc');
  return existsSync(legacy) ? legacy : undefined;
}

function readLegacyCredentials(dir: string): Record<string, unknown> {
  const keyPath = join(dir, 'secrets.key');
  const envelopePath = secretEnvelope(dir);
  if (!existsSync(keyPath) || !envelopePath) return {};
  try {
    const masterKey = Buffer.from(readFileSync(keyPath, 'utf8').trim(), 'base64');
    if (masterKey.length !== 32) return {};
    const envelope = JSON.parse(readFileSync(envelopePath, 'utf8')) as {
      salt: string;
      iv: string;
      authTag: string;
      ciphertext: string;
    };
    const decipher = createDecipheriv(
      'aes-256-gcm',
      scryptSync(masterKey, Buffer.from(envelope.salt, 'base64'), 32),
      Buffer.from(envelope.iv, 'base64'),
    );
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plaintext) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    // A missing/rotated old key must not block the app; the connections still import without
    // credentials and the user can re-enter them.
    return {};
  }
}

/**
 * Detect the 4.x SQLite file (migration table, no PRAGMA user_version) and move it aside.
 * Returns the backup path when it moved something.
 */
export function quarantineLegacyState(dir: string): string | undefined {
  const path = join(dir, 'state.db');
  if (!existsSync(path)) return undefined;
  let legacy = false;
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const table = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
        .get();
      const version = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
      legacy = Boolean(table) && !version?.user_version;
    } finally {
      db.close();
    }
  } catch {
    // An unreadable file is left for the normal migration path to report.
    return undefined;
  }
  if (!legacy) return undefined;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${path}.v4-${stamp}`;
  renameSync(path, backup);
  for (const suffix of ['-wal', '-shm']) {
    const source = `${path}${suffix}`;
    if (existsSync(source)) renameSync(source, `${backup}${suffix}`);
  }
  return backup;
}

type LegacyConnection = {
  id?: string;
  providerId?: string;
  name?: string;
  endpoint?: string;
  priority?: number;
  proxyPool?: string;
  enabled?: boolean;
  quotaTier?: string;
  modelPolicy?: string;
  modelIds?: string[];
  customModelIds?: string[];
  modelMeta?: Record<string, unknown>;
  resilience?: Record<string, unknown>;
  responsibility?: unknown;
  credentialType?: string;
  email?: string;
  createdAt?: string;
  updatedAt?: string;
  catalogRefreshedAt?: string;
  lastUsed?: string;
};

function authTypeFor(credential: Record<string, unknown> | undefined, declared?: string): string {
  const type = credential?.type ?? declared;
  if (type === 'oauth') return 'oauth';
  if (type === 'api-key') return 'api-key';
  return 'local';
}

function mapCredential(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (record.type === 'none') return undefined;
  if (record.type === 'api-key' || (typeof record.apiKey === 'string' && !record.type)) {
    const apiKey = typeof record.value === 'string' ? record.value : record.apiKey;
    return typeof apiKey === 'string' && apiKey ? { type: 'api-key', apiKey } : undefined;
  }
  if (record.type === 'oauth' || typeof record.accessToken === 'string' || typeof record.value === 'string') {
    const accessToken = typeof record.accessToken === 'string' ? record.accessToken : record.value;
    if (typeof accessToken !== 'string' || !accessToken) return undefined;
    return {
      type: 'oauth',
      accessToken,
      ...(typeof record.refreshToken === 'string' ? { refreshToken: record.refreshToken } : {}),
      ...(typeof record.expiresAt === 'string' ? { expiresAt: record.expiresAt } : {}),
      ...(typeof record.email === 'string' ? { email: record.email } : {}),
      ...(typeof record.orgId === 'string' ? { orgId: record.orgId } : {}),
      ...(typeof record.accountId === 'string' ? { accountId: record.accountId } : {}),
      ...(typeof record.region === 'string' ? { region: record.region } : {}),
      ...(typeof record.profileArn === 'string' ? { profileArn: record.profileArn } : {}),
    };
  }
  return undefined;
}

function budgetMicroUsd(budget: unknown): number | null {
  if (!budget || typeof budget !== 'object') return null;
  const record = budget as Record<string, unknown>;
  const usd = Number(record.monthlyUsd ?? record.monthly ?? record.limitUsd ?? record.usd ?? record.amountUsd);
  return Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1_000_000) : null;
}

function iso(value: unknown): string {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
  return new Date().toISOString();
}

export function importLegacyJson({
  db,
  dir,
  vault,
  registry,
  force = false,
}: {
  db: Database;
  dir: string;
  vault: CredentialVault;
  /** Resolves a v4 endpoint against the manifest's API base; omitted by tests that import no manifest. */
  registry?: ProviderRegistry;
  force?: boolean;
}): { skipped?: string; connections?: number; keys?: number; usage?: number } {
  const marker = db.prepare('SELECT value FROM settings WHERE key = ?').get(MARKER) as { value: string } | undefined;
  if (marker) return { skipped: 'already imported' };
  const existing = db.prepare('SELECT COUNT(*) AS count FROM connections').get() as { count: number };
  if (!force && existing.count > 0) return { skipped: 'destination already has connections' };

  const connectionsFile = readJson<{ connections?: LegacyConnection[] }>(join(dir, 'connections.json'), {});
  const keysFile = readJson<{ keys?: Array<Record<string, unknown>>; requireApiKey?: boolean }>(
    join(dir, 'api-keys.json'),
    {},
  );
  const connections = Array.isArray(connectionsFile.connections) ? connectionsFile.connections : [];
  const keys = Array.isArray(keysFile.keys) ? keysFile.keys : [];
  if (!force && connections.length === 0 && keys.length === 0) return { skipped: 'nothing to import' };

  const credentials = readLegacyCredentials(dir);
  const usageFile = readJson<{ records?: Array<Record<string, unknown>> }>(join(dir, 'usage.json'), {});
  const usage = Array.isArray(usageFile.records) ? usageFile.records : [];
  const now = new Date().toISOString();
  let importedConnections = 0;
  let importedKeys = 0;
  let importedUsage = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertConnection = db.prepare(
      `INSERT OR IGNORE INTO connections
        (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const record of connections) {
      if (typeof record.id !== 'string' || typeof record.providerId !== 'string') continue;
      const mapped = mapCredential(credentials[record.id]);
      /**
       * v4 wrote the provider's site origin here and appended its own paths at request time. A v5
       * adapter appends only `/chat/completions` (or `/messages`), so the manifest's API prefix has
       * to be in the base or the request lands on a route the host does not serve. A custom
       * endpoint on another origin is kept verbatim.
       */
      const manifest = registry?.get(record.providerId);
      const endpoint =
        manifest && typeof record.endpoint === 'string'
          ? effectiveBaseUrl(manifest.baseUrl, record.endpoint)
          : typeof record.endpoint === 'string'
            ? record.endpoint
            : '';
      const data: Record<string, unknown> = {
        endpoint,
        modelIds: Array.isArray(record.modelIds) ? record.modelIds.filter((id) => typeof id === 'string') : [],
        customModelIds: Array.isArray(record.customModelIds) ? record.customModelIds : [],
        modelMeta: record.modelMeta && typeof record.modelMeta === 'object' ? record.modelMeta : {},
        ...(typeof record.proxyPool === 'string' && record.proxyPool && record.proxyPool !== 'none'
          ? { proxyPool: record.proxyPool }
          : {}),
        ...(typeof record.quotaTier === 'string' ? { quotaTier: record.quotaTier } : {}),
        ...(typeof record.modelPolicy === 'string' ? { modelPolicy: record.modelPolicy } : {}),
        ...(record.resilience && typeof record.resilience === 'object' ? { resilience: record.resilience } : {}),
        ...(record.responsibility !== undefined ? { responsibility: record.responsibility } : {}),
        ...(typeof record.catalogRefreshedAt === 'string' ? { catalogRefreshedAt: record.catalogRefreshedAt } : {}),
        ...(typeof record.credentialType === 'string' ? { credentialType: record.credentialType } : {}),
        ...(mapped ? boundCredentialFields(vault, record.id, endpoint, mapped) : {}),
      };
      const result = insertConnection.run(
        record.id,
        record.providerId,
        typeof record.name === 'string' && record.name ? record.name : record.id,
        authTypeFor(mapped, record.credentialType),
        typeof record.email === 'string' ? record.email : null,
        Number.isInteger(record.priority) ? Number(record.priority) : 0,
        record.enabled === false ? 0 : 1,
        JSON.stringify(data),
        iso(record.createdAt),
        iso(record.updatedAt),
      );
      importedConnections += Number(result.changes);
    }

    const insertKey = db.prepare(
      `INSERT OR IGNORE INTO api_keys
        (id, name, key_hash, prefix, role, budget_micro_usd, allowlist, created_at, revoked_at, enabled, limits, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const key of keys) {
      if (typeof key.id !== 'string' || typeof key.keyHash !== 'string') continue;
      const role = key.role === 'viewer' ? 'viewer' : key.role === 'operator' ? 'operator' : 'owner';
      const result = insertKey.run(
        key.id,
        typeof key.name === 'string' ? key.name : 'imported',
        key.keyHash,
        typeof key.prefix === 'string' ? key.prefix : '',
        role,
        budgetMicroUsd(key.budget),
        null,
        iso(key.createdAt),
        key.enabled === false ? now : null,
        key.enabled === false ? 0 : 1,
        key.limits === undefined ? null : JSON.stringify(key.limits),
        iso(key.updatedAt),
      );
      importedKeys += Number(result.changes);
    }

    const insertUsage = db.prepare(
      `INSERT OR IGNORE INTO usage
        (request_id, at, provider_id, model, connection_id, api_key_id, endpoint, status,
         prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, cache_write_tokens,
         cost_micro_usd, latency_ms, meta, saved_tokens, saved_bytes, compression)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const record of usage) {
      const requestId =
        typeof record.requestId === 'string' ? record.requestId : typeof record.id === 'string' ? record.id : undefined;
      if (!requestId || typeof record.at !== 'string') continue;
      const compression =
        record.compression && typeof record.compression === 'object'
          ? (record.compression as Record<string, unknown>)
          : undefined;
      const meta = {
        outcome: record.outcome,
        ...(typeof record.errorCode === 'string' ? { errorCode: record.errorCode } : {}),
        ...(typeof record.incomplete === 'boolean' ? { incomplete: record.incomplete } : {}),
        ...(typeof record.attempts === 'number' ? { attempts: record.attempts } : {}),
        ...(typeof record.apiKeyPrefix === 'string' ? { apiKeyPrefix: record.apiKeyPrefix } : {}),
        ...(record.toolContract && typeof record.toolContract === 'object'
          ? { toolContract: record.toolContract }
          : {}),
        ...(Array.isArray(record.path) ? { path: record.path } : {}),
      };
      const result = insertUsage.run(
        requestId,
        record.at,
        typeof record.providerId === 'string' ? record.providerId : null,
        typeof record.model === 'string' ? record.model : null,
        typeof record.connectionId === 'string' ? record.connectionId : null,
        typeof record.apiKeyId === 'string' ? record.apiKeyId : null,
        typeof record.endpoint === 'string' ? record.endpoint : '/v1/chat/completions',
        record.outcome === 'success' ? 200 : record.outcome === 'cancelled' ? 499 : 502,
        Number(record.inputTokens ?? 0) || 0,
        Number(record.outputTokens ?? 0) || 0,
        Number(record.reasoningTokens ?? 0) || 0,
        Number(record.cacheReadTokens ?? 0) || 0,
        Number(record.cacheWriteTokens ?? 0) || 0,
        Number.isFinite(Number(record.costUsd)) ? Math.round(Number(record.costUsd) * 1_000_000) : null,
        Number.isFinite(Number(record.latencyMs)) ? Math.round(Number(record.latencyMs)) : null,
        JSON.stringify(meta),
        Number(compression?.totalTokensSaved ?? 0) || 0,
        Number(compression?.totalBytesSaved ?? 0) || 0,
        compression ? JSON.stringify(compression) : null,
      );
      importedUsage += Number(result.changes);
    }

    if (typeof keysFile.requireApiKey === 'boolean') {
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        'requireApiKey',
        JSON.stringify(keysFile.requireApiKey),
        now,
      );
    }
    const settings = readJson<Record<string, unknown> | null>(join(dir, 'settings.json'), null);
    if (settings && typeof settings === 'object') {
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        'v4.settings',
        JSON.stringify(settings),
        now,
      );
    }
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      MARKER,
      JSON.stringify({ at: now, connections: importedConnections, keys: importedKeys, usage: importedUsage }),
      now,
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw new Error(`legacy v4 import failed: ${String(error)}`);
  }

  /**
   * The v4 secret stores are spent: every imported credential is sealed in the v5 database under
   * the current KEK. Leaving `secrets.key` next to `secrets.enc.json` kept the old provider tokens
   * decryptable forever, and copying the data dir copied both halves.
   */
  for (const name of ['secrets.key', 'secrets.enc.json', 'secrets.enc']) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // A read-only directory leaves the files; the import itself succeeded.
    }
  }

  return { connections: importedConnections, keys: importedKeys, usage: importedUsage };
}
