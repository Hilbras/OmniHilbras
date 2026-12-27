import type { CredentialVault } from '@omnihilbras/core';
import { nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { sealMcpSecrets } from '../mcp-secrets.ts';
import { OPERATOR_SETTING_KEYS } from '../operator-stores.ts';
import { isRecord, type MergeObserver, type MergeStat, notify, stat, text } from './types.ts';

function trustedRole(value: unknown): 'owner' | 'operator' | 'viewer' {
  // `trustKeys` restores a role the file recorded; an unknown string (a hand-edited file, a future
  // role) fails closed to `viewer` rather than reaching the database as an unclassified role.
  return value === 'owner' || value === 'operator' || value === 'viewer' ? value : 'viewer';
}

export function mergeApiKeys(
  db: Database,
  raw: unknown[],
  options: { trustKeys?: boolean; observer?: MergeObserver } = {},
): MergeStat {
  const result = stat();
  const trust = options.trustKeys === true;
  const observer = options.observer;
  const rows = db.prepare('SELECT id, key_hash FROM api_keys').all() as unknown as Array<{
    id: string;
    key_hash: string;
  }>;
  const ids = new Set(rows.map((row) => row.id));
  const hashes = new Set(rows.map((row) => row.key_hash));
  for (const key of raw) {
    if (!isRecord(key)) {
      result.skipped += 1;
      notify(observer, 'apiKeys', 'skipped', 'malformed key');
      continue;
    }
    const id = text(key.id);
    const hash = text(key.key_hash);
    const keyName = text(key.name) || text(key.prefix) || 'restored key';
    if (!id || !hash || ids.has(id) || hashes.has(hash)) {
      result.skipped += 1;
      notify(observer, 'apiKeys', 'skipped', keyName, keyName);
      continue;
    }
    try {
      db.prepare(
        `INSERT INTO api_keys
           (id, name, key_hash, prefix, role, allowlist, enabled, limits, created_at, updated_at, revoked_at, budget_micro_usd, budget_period)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        keyName,
        hash,
        text(key.prefix),
        /**
         * A backup is a file from somewhere else, so its key roles are not trusted by default: a
         * crafted row (`role:"owner"`, `key_hash: sha256(chosen)`) would otherwise mint a permanent
         * owner credential the user never issued. The import asks for `trustKeys: true` to restore
         * roles verbatim.
         */
        trust ? trustedRole(key.role) : 'viewer',
        key.allowlist === undefined || key.allowlist === null ? null : String(key.allowlist),
        Number(key.enabled ?? 1),
        key.limits === undefined || key.limits === null ? null : String(key.limits),
        text(key.created_at) || nowIso(),
        typeof key.updated_at === 'string' ? key.updated_at : null,
        typeof key.revoked_at === 'string' ? key.revoked_at : null,
        typeof key.budget_micro_usd === 'number' ? key.budget_micro_usd : null,
        key.budget_period === 'day' ||
          key.budget_period === 'week' ||
          key.budget_period === 'month' ||
          key.budget_period === 'total'
          ? key.budget_period
          : null,
      );
      ids.add(id);
      hashes.add(hash);
      result.added += 1;
      notify(observer, 'apiKeys', 'added', keyName, keyName);
    } catch {
      result.skipped += 1;
      notify(observer, 'apiKeys', 'skipped', keyName, keyName);
    }
  }
  return result;
}

export function mergeSettings(db: Database, raw: unknown[], options: { observer?: MergeObserver } = {}): MergeStat {
  const result = stat();
  const observer = options.observer;
  const operatorKeys = new Set(OPERATOR_SETTING_KEYS);
  for (const setting of raw) {
    if (!isRecord(setting)) {
      result.skipped += 1;
      notify(observer, 'settings', 'skipped', 'malformed setting');
      continue;
    }
    const key = text(setting.key);
    if (!key || operatorKeys.has(key) || setting.value === undefined || setting.value === null) {
      result.skipped += 1;
      notify(observer, 'settings', 'skipped', key || 'malformed setting', key || undefined);
      continue;
    }
    try {
      const inserted = db
        .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run(
          key,
          typeof setting.value === 'string' ? setting.value : JSON.stringify(setting.value),
          text(setting.updated_at) || nowIso(),
        );
      if (Number(inserted.changes) > 0) {
        result.added += 1;
        notify(observer, 'settings', 'added', key, key);
      } else {
        result.skipped += 1;
        notify(observer, 'settings', 'skipped', key, key);
      }
    } catch {
      result.skipped += 1;
      notify(observer, 'settings', 'skipped', key, key);
    }
  }
  return result;
}

export function mergePrompts(db: Database, raw: unknown[], options: { observer?: MergeObserver } = {}): MergeStat {
  const result = stat();
  const observer = options.observer;
  const rows = db.prepare('SELECT id, name, version FROM prompts').all() as unknown as Array<{
    id: string;
    name: string;
    version: number;
  }>;
  const ids = new Set(rows.map((row) => row.id));
  const versions = new Set(rows.map((row) => `${row.name}\u0000${row.version}`));
  for (const prompt of raw) {
    if (!isRecord(prompt)) {
      result.skipped += 1;
      notify(observer, 'prompts', 'skipped', 'malformed prompt');
      continue;
    }
    const id = text(prompt.id);
    const name = text(prompt.name);
    const version = Number(prompt.version ?? 1);
    const promptLabel = `${name || 'prompt'} v${Number.isFinite(version) ? version : 1}`;
    if (!id || !name || !Number.isFinite(version) || ids.has(id) || versions.has(`${name}\u0000${version}`)) {
      result.skipped += 1;
      notify(observer, 'prompts', 'skipped', promptLabel, name || undefined);
      continue;
    }
    try {
      db.prepare('INSERT INTO prompts (id, name, body, version, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id,
        name,
        String(prompt.body ?? ''),
        version,
        Number(prompt.active ?? 0),
        text(prompt.updated_at) || nowIso(),
      );
      ids.add(id);
      versions.add(`${name}\u0000${version}`);
      result.added += 1;
      notify(observer, 'prompts', 'added', promptLabel, name);
    } catch {
      result.skipped += 1;
      notify(observer, 'prompts', 'skipped', promptLabel, name);
    }
  }
  return result;
}

export function mergeMcpServers(
  db: Database,
  raw: unknown[],
  options: { trustMcp?: boolean; observer?: MergeObserver } = {},
  vault?: CredentialVault,
): MergeStat {
  const result = stat();
  const trust = options.trustMcp === true;
  const observer = options.observer;
  const rows = db.prepare('SELECT id, name FROM mcp_servers').all() as unknown as Array<{ id: string; name: string }>;
  const ids = new Set(rows.map((row) => row.id));
  const names = new Set(rows.map((row) => row.name));
  for (const server of raw) {
    if (!isRecord(server)) {
      result.skipped += 1;
      notify(observer, 'mcpServers', 'skipped', 'malformed MCP server');
      continue;
    }
    const id = text(server.id);
    const name = text(server.name);
    const serverLabel = name || id || 'MCP server';
    if (!id || !name || ids.has(id) || names.has(name)) {
      result.skipped += 1;
      notify(observer, 'mcpServers', 'skipped', serverLabel, name || undefined);
      continue;
    }
    try {
      const parsedConfig = (() => {
        if (typeof server.config === 'string') {
          try {
            return JSON.parse(server.config) as Record<string, unknown>;
          } catch {
            return {};
          }
        }
        return server.config && typeof server.config === 'object' && !Array.isArray(server.config)
          ? (server.config as Record<string, unknown>)
          : {};
      })();
      // A backup carries plaintext env/headers so it stays portable; the destination seals them
      // with its own KEK before the row exists, exactly like a row created through the API.
      const stored = sealMcpSecrets(parsedConfig, vault);
      db.prepare(
        'INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        name,
        text(server.transport) || 'stdio',
        JSON.stringify(stored),
        /**
         * An imported MCP server is a command line, and an enabled one runs on the next chat. It
         * arrives disabled; `trustMcp: true` restores the file's own enabled flag.
         */
        trust ? Number(server.enabled ?? 1) : 0,
        text(server.created_at) || nowIso(),
      );
      ids.add(id);
      names.add(name);
      result.added += 1;
      notify(observer, 'mcpServers', 'added', serverLabel, name);
    } catch {
      result.skipped += 1;
      notify(observer, 'mcpServers', 'skipped', serverLabel, name);
    }
  }
  return result;
}
