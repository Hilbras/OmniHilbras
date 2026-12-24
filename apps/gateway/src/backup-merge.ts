import { createHash } from 'node:crypto';
import { boundCredentialFields, type CredentialVault, listConnections, newId, nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { sealMcpSecrets } from './mcp-secrets.ts';
import { mergeOperatorRecords, OPERATOR_SETTING_KEYS, type OperatorMergeCounts } from './operator-stores.ts';

/**
 * The merge half of the portable backup.
 *
 * One encrypted file moves a workspace between the browser dashboard, the Windows app, the .deb and
 * the snap. Import never deletes: every destination row survives, and the file only contributes rows
 * the destination does not already have. Within a section the natural identity decides what "already
 * have" means — a connection's provider + account (or provider + endpoint + credential), an API
 * key's hash, a setting's key, a prompt's name + version, an MCP server's name, a usage row's request
 * id. A file can therefore be imported into the same workspace repeatedly, or into a workspace that
 * already has its own data, without losing either side.
 */

type Loose = Record<string, unknown>;

export interface MergeStat {
  added: number;
  skipped: number;
  updated: number;
}

export interface BackupMergeReport {
  connections: MergeStat;
  apiKeys: MergeStat;
  settings: MergeStat;
  operatorRecords: OperatorMergeCounts;
  prompts: MergeStat;
  mcpServers: MergeStat;
  tables: Record<string, MergeStat>;
  /** Every inserted or refreshed row, for the page's one-line result. */
  applied: number;
  skipped: number;
  updated: number;
}

const MIRRORED_TABLES = [
  'usage',
  'spend_entries',
  'budgets',
  'guardrails',
  'webhooks',
  'batches',
  'cache_entries',
] as const;

function stat(): MergeStat {
  return { added: 0, skipped: 0, updated: 0 };
}

function isRecord(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function bindValue(value: unknown): string | number | bigint | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return JSON.stringify(value);
}

/** A deterministic digest of a credential, used only to tell two keyless-by-label accounts apart. */
function credentialFingerprint(credential: unknown): string {
  const seen = new WeakSet<object>();
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (isRecord(value)) {
      if (seen.has(value)) return null;
      seen.add(value);
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, stable(value[key])]),
      );
    }
    return value;
  };
  return createHash('sha256')
    .update(JSON.stringify(stable(credential)) ?? '')
    .digest('hex');
}

function normalisedEndpoint(record: Loose): string {
  const endpoint = text(record.endpoint) || text(record.baseUrl);
  return endpoint.replace(/\/+$/, '').toLowerCase();
}

/**
 * What makes two connection rows the same account.
 *
 * The account name (an OAuth e-mail, profile ARN or provider UUID) is the strongest identity. API-key
 * accounts usually have none, so the endpoint plus a digest of the credential is used; two different
 * keys for one provider stay two accounts. A keyless provider falls back to provider + label +
 * endpoint, which is what an Ollama or vLLM row is.
 */
function connectionIdentity(record: Loose, credential: unknown): string {
  const provider = text(record.providerId).toLowerCase();
  const account = text(record.account).trim().toLowerCase();
  if (account) return `${provider}\u0000account\u0000${account}`;
  const endpoint = normalisedEndpoint(record);
  if (credential !== undefined && credential !== null) {
    return `${provider}\u0000credential\u0000${endpoint}\u0000${credentialFingerprint(credential)}`;
  }
  return `${provider}\u0000label\u0000${text(record.label).toLowerCase()}\u0000${endpoint}`;
}

function openCredential(vault: CredentialVault | undefined, id: string, sealed: unknown): Loose | undefined {
  if (!vault || typeof sealed !== 'string' || !sealed) return undefined;
  try {
    const opened = vault.open<unknown>(id, sealed);
    return isRecord(opened) ? opened : undefined;
  } catch {
    return undefined;
  }
}

function connectionData(
  record: Loose,
  credential: Loose | undefined,
  vault: CredentialVault | undefined,
  id: string,
): Loose {
  const data: Loose = { ...record };
  delete data.id;
  delete data.providerId;
  delete data.label;
  delete data.authType;
  delete data.priority;
  delete data.enabled;
  delete data.createdAt;
  delete data.updatedAt;
  delete data.account;
  if (credential && vault) Object.assign(data, boundCredentialFields(vault, id, record.endpoint, credential));
  return data;
}

function insertConnection(
  db: Database,
  record: Loose,
  credential: Loose | undefined,
  vault: CredentialVault | undefined,
  id: string,
): void {
  db.prepare(
    `INSERT INTO connections
       (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    text(record.providerId) || 'openai',
    text(record.label) || text(record.providerId) || 'openai',
    text(record.authType) || 'api-key',
    typeof record.account === 'string' ? record.account : null,
    Number(record.priority ?? 0),
    record.enabled === false ? 0 : 1,
    JSON.stringify(connectionData(record, credential, vault, id)),
    text(record.createdAt) || nowIso(),
    text(record.updatedAt) || nowIso(),
  );
}

interface ExistingConnection {
  id: string;
  providerId: string;
  label: string;
  account?: string;
  data: Loose;
  credential?: Loose;
}

function existingConnections(db: Database, vault: CredentialVault | undefined): ExistingConnection[] {
  return listConnections(db).map((connection) => {
    const record = connection as unknown as Loose;
    const credential = openCredential(vault, connection.id, record.credential);
    return {
      id: connection.id,
      providerId: connection.providerId,
      label: connection.label,
      ...(connection.account === undefined ? {} : { account: connection.account }),
      data: record,
      ...(credential === undefined ? {} : { credential }),
    };
  });
}

/**
 * Fill fields the destination lacks on an account both sides have. A local credential that opens is
 * never replaced; an imported credential only replaces one that is missing or unreadable.
 */
function mergeExistingConnection(
  db: Database,
  existing: ExistingConnection,
  incoming: Loose,
  incomingCredential: Loose | undefined,
  vault: CredentialVault | undefined,
): boolean {
  const data: Loose = { ...(existing.data as Loose) };
  const localCredential = openCredential(vault, existing.id, data.credential);
  let changed = false;
  if (incomingCredential && vault && !localCredential) {
    Object.assign(data, boundCredentialFields(vault, existing.id, data.endpoint, incomingCredential));
    changed = true;
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'id' || key === 'providerId' || key === 'label' || key === 'authType') continue;
    if (key === 'account' || key === 'createdAt' || key === 'updatedAt' || key === 'priority' || key === 'enabled') {
      continue;
    }
    if (key === 'credential') continue;
    if (data[key] === undefined && value !== undefined) {
      data[key] = value;
      changed = true;
    } else if (key === 'probe' && isRecord(data[key]) && isRecord(value)) {
      // A backup may know the provider catalog while this installation has never probed it.
      const probe = data[key] as Loose;
      for (const [probeKey, probeValue] of Object.entries(value)) {
        if (probe[probeKey] === undefined && probeValue !== undefined) {
          probe[probeKey] = probeValue;
          changed = true;
        }
      }
    }
  }
  if (!changed) return false;
  db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(data),
    nowIso(),
    existing.id,
  );
  return true;
}

function mergeConnections(db: Database, vault: CredentialVault | undefined, rawConnections: unknown[]): MergeStat {
  const result = stat();
  const existing = existingConnections(db, vault);
  const byIdentity = new Map(existing.map((row) => [connectionIdentity(row.data, row.credential), row]));
  const insertedIds = new Set(existing.map((row) => row.id));

  for (const item of rawConnections) {
    if (!isRecord(item) || !isRecord(item.record)) {
      result.skipped += 1;
      continue;
    }
    const incoming = item.record;
    const incomingCredential = isRecord(item.credential) ? item.credential : undefined;
    const identity = connectionIdentity(incoming, incomingCredential);
    let id = text(incoming.id) || newId('conn');

    const sameIdentity = byIdentity.get(identity);
    if (sameIdentity) {
      if (mergeExistingConnection(db, sameIdentity, incoming, incomingCredential, vault)) result.updated += 1;
      else result.skipped += 1;
      continue;
    }

    // The imported id is kept when free, so re-importing into the same workspace is a no-op. When it
    // already names a different account, this row is added under a fresh id rather than overwriting.
    if (insertedIds.has(id)) id = newId('conn');
    try {
      insertConnection(db, incoming, incomingCredential, vault, id);
      insertedIds.add(id);
      const saved = {
        id,
        providerId: text(incoming.providerId) || 'openai',
        label: text(incoming.label) || text(incoming.providerId) || 'openai',
        ...(typeof incoming.account === 'string' ? { account: incoming.account } : {}),
        data: {
          ...incoming,
          ...(incomingCredential && vault
            ? boundCredentialFields(vault, id, incoming.endpoint, incomingCredential)
            : {}),
        },
        ...(incomingCredential === undefined ? {} : { credential: incomingCredential }),
      } satisfies ExistingConnection;
      byIdentity.set(identity, saved);
      result.added += 1;
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}

function mergeApiKeys(db: Database, raw: unknown[], options: { trustKeys?: boolean } = {}): MergeStat {
  const result = stat();
  const trust = options.trustKeys === true;
  const rows = db.prepare('SELECT id, key_hash FROM api_keys').all() as unknown as Array<{
    id: string;
    key_hash: string;
  }>;
  const ids = new Set(rows.map((row) => row.id));
  const hashes = new Set(rows.map((row) => row.key_hash));
  for (const key of raw) {
    if (!isRecord(key)) {
      result.skipped += 1;
      continue;
    }
    const id = text(key.id);
    const hash = text(key.key_hash);
    if (!id || !hash || ids.has(id) || hashes.has(hash)) {
      result.skipped += 1;
      continue;
    }
    try {
      db.prepare(
        `INSERT INTO api_keys
           (id, name, key_hash, prefix, role, allowlist, enabled, limits, created_at, updated_at, revoked_at, budget_micro_usd, budget_period)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        text(key.name) || 'restored key',
        hash,
        text(key.prefix),
        /**
         * A backup is a file from somewhere else, so its key roles are not trusted by default: a
         * crafted row (`role:"owner"`, `key_hash: sha256(chosen)`) would otherwise mint a permanent
         * owner credential the user never issued. The import asks for `trustKeys: true` to restore
         * roles verbatim.
         */
        trust ? text(key.role) || 'operator' : 'viewer',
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
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}

function mergeSettings(db: Database, raw: unknown[]): MergeStat {
  const result = stat();
  const operatorKeys = new Set(OPERATOR_SETTING_KEYS);
  for (const setting of raw) {
    if (!isRecord(setting)) {
      result.skipped += 1;
      continue;
    }
    const key = text(setting.key);
    if (!key || operatorKeys.has(key) || setting.value === undefined || setting.value === null) {
      result.skipped += 1;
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
      if (Number(inserted.changes) > 0) result.added += 1;
      else result.skipped += 1;
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}

function mergePrompts(db: Database, raw: unknown[]): MergeStat {
  const result = stat();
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
      continue;
    }
    const id = text(prompt.id);
    const name = text(prompt.name);
    const version = Number(prompt.version ?? 1);
    if (!id || !name || !Number.isFinite(version) || ids.has(id) || versions.has(`${name}\u0000${version}`)) {
      result.skipped += 1;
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
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}

function mergeMcpServers(
  db: Database,
  raw: unknown[],
  options: { trustMcp?: boolean } = {},
  vault?: CredentialVault,
): MergeStat {
  const result = stat();
  const trust = options.trustMcp === true;
  const rows = db.prepare('SELECT id, name FROM mcp_servers').all() as unknown as Array<{ id: string; name: string }>;
  const ids = new Set(rows.map((row) => row.id));
  const names = new Set(rows.map((row) => row.name));
  for (const server of raw) {
    if (!isRecord(server)) {
      result.skipped += 1;
      continue;
    }
    const id = text(server.id);
    const name = text(server.name);
    if (!id || !name || ids.has(id) || names.has(name)) {
      result.skipped += 1;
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
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}

function columnsOf(db: Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function insertTableRow(db: Database, table: string, columns: string[], row: Loose, omit: string[] = []): void {
  const selected = columns.filter((column) => !omit.includes(column));
  db.prepare(
    `INSERT INTO ${table} (${selected.map((column) => `"${column}"`).join(', ')}) VALUES (${selected
      .map(() => '?')
      .join(', ')})`,
  ).run(...selected.map((column) => bindValue(row[column])));
}

function spendKey(row: Loose): string {
  return JSON.stringify([
    text(row.at),
    text(row.day),
    typeof row.api_key_id === 'string' ? row.api_key_id : null,
    Number(row.amount_micro_usd ?? 0),
    text(row.kind),
    typeof row.ref === 'string' ? row.ref : null,
  ]);
}

/**
 * Add mirrored history. SQLite's integer ids are installation-local, so a usage/spend row is always
 * inserted without its imported id and identified by its natural key; this cannot overwrite a local
 * row whose id happens to be the same number.
 */
function mergeMirroredTables(db: Database, rawTables: Loose, result: Record<string, MergeStat>): void {
  for (const table of MIRRORED_TABLES) {
    const rows = rawTables[table];
    if (!Array.isArray(rows)) continue;
    const columns = columnsOf(db, table);
    const counts = result[table] ?? stat();
    result[table] = counts;

    if (table === 'usage') {
      const known = new Set(
        (db.prepare('SELECT request_id FROM usage').all() as unknown as Array<{ request_id: string }>).map(
          (row) => row.request_id,
        ),
      );
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const requestId = text(row.request_id);
        if (!requestId || known.has(requestId)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row, ['id']);
          known.add(requestId);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    if (table === 'spend_entries') {
      const known = new Set(
        (
          db
            .prepare('SELECT at, day, api_key_id, amount_micro_usd, kind, ref FROM spend_entries')
            .all() as unknown as Loose[]
        ).map(spendKey),
      );
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const key = spendKey(row);
        if (known.has(key)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row, ['id']);
          known.add(key);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    if (table === 'budgets') {
      const existing = db.prepare('SELECT id, scope, scope_id, window FROM budgets').all() as unknown as Array<{
        id: string;
        scope: string;
        scope_id: string | null;
        window: string;
      }>;
      const ids = new Set(existing.map((row) => row.id));
      const scopes = new Set(existing.map((row) => JSON.stringify([row.scope, row.scope_id, row.window])));
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const id = text(row.id);
        const scope = JSON.stringify([
          text(row.scope),
          typeof row.scope_id === 'string' ? row.scope_id : null,
          text(row.window),
        ]);
        if (!id || ids.has(id) || scopes.has(scope)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row);
          ids.add(id);
          scopes.add(scope);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    if (table === 'guardrails') {
      const existing = db.prepare('SELECT id, name FROM guardrails').all() as unknown as Array<{
        id: string;
        name: string;
      }>;
      const ids = new Set(existing.map((row) => row.id));
      const names = new Set(existing.map((row) => row.name));
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const id = text(row.id);
        const name = text(row.name);
        if (!id || !name || ids.has(id) || names.has(name)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row);
          ids.add(id);
          names.add(name);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    if (table === 'webhooks') {
      const existing = db
        .prepare('SELECT id, url, events, secret, created_at FROM webhooks')
        .all() as unknown as Array<{
        id: string;
        url: string;
        events: string;
        secret: string | null;
        created_at: string;
      }>;
      const ids = new Set(existing.map((row) => row.id));
      const hooks = new Set(existing.map((row) => JSON.stringify([row.url, row.events, row.secret, row.created_at])));
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const id = text(row.id);
        const hook = JSON.stringify([
          text(row.url),
          text(row.events),
          typeof row.secret === 'string' ? row.secret : null,
          text(row.created_at),
        ]);
        if (!id || ids.has(id) || hooks.has(hook)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row);
          ids.add(id);
          hooks.add(hook);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    if (table === 'batches') {
      const ids = new Set(
        (db.prepare('SELECT id FROM batches').all() as unknown as Array<{ id: string }>).map((row) => row.id),
      );
      for (const row of rows) {
        if (!isRecord(row)) {
          counts.skipped += 1;
          continue;
        }
        const id = text(row.id);
        if (!id || ids.has(id)) {
          counts.skipped += 1;
          continue;
        }
        try {
          insertTableRow(db, table, columns, row);
          ids.add(id);
          counts.added += 1;
        } catch {
          counts.skipped += 1;
        }
      }
      continue;
    }

    // cache_entries is keyed by `key`; the destination's cached value wins.
    const keys = new Set(
      (db.prepare('SELECT key FROM cache_entries').all() as unknown as Array<{ key: string }>).map((row) => row.key),
    );
    for (const row of rows) {
      if (!isRecord(row)) {
        counts.skipped += 1;
        continue;
      }
      const key = text(row.key);
      if (!key || keys.has(key)) {
        counts.skipped += 1;
        continue;
      }
      try {
        insertTableRow(db, table, columns, row);
        keys.add(key);
        counts.added += 1;
      } catch {
        counts.skipped += 1;
      }
    }
  }
}

export function mergeBackupPayload(
  db: Database,
  vault: CredentialVault | undefined,
  payload: Loose,
  options: { trustKeys?: boolean; trustMcp?: boolean } = {},
): BackupMergeReport {
  const connections = mergeConnections(db, vault, Array.isArray(payload.connections) ? payload.connections : []);
  const apiKeys = mergeApiKeys(db, Array.isArray(payload.keys) ? payload.keys : [], options);
  const settings = mergeSettings(db, Array.isArray(payload.settings) ? payload.settings : []);
  const operatorRecords = mergeOperatorRecords(db, vault, payload.operatorStores);
  const prompts = mergePrompts(db, Array.isArray(payload.prompts) ? payload.prompts : []);
  const mcpServers = mergeMcpServers(db, Array.isArray(payload.mcpServers) ? payload.mcpServers : [], options, vault);
  const tables: Record<string, MergeStat> = {};
  mergeMirroredTables(db, isRecord(payload.tables) ? payload.tables : {}, tables);

  const report: BackupMergeReport = {
    connections,
    apiKeys,
    settings,
    operatorRecords,
    prompts,
    mcpServers,
    tables,
    applied: 0,
    skipped: 0,
    updated: 0,
  };
  const add = (value: MergeStat): void => {
    report.applied += value.added;
    report.skipped += value.skipped;
    report.updated += value.updated;
  };
  add(connections);
  add(apiKeys);
  add(settings);
  add(prompts);
  add(mcpServers);
  report.applied += operatorRecords.added;
  report.skipped += operatorRecords.skipped;
  for (const value of Object.values(tables)) add(value);
  return report;
}
