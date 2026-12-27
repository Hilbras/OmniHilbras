import type { CredentialVault } from '@omnihilbras/core';
import { listConnections, nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { openMcpSecrets } from '../mcp-secrets.ts';
import { exportOperatorRecords, OPERATOR_SETTING_KEYS } from '../operator-stores.ts';
import { CURRENT_BACKUP_VERSION } from './envelope.ts';
import { buildManifest, countsOfPayload } from './manifest.ts';
import { type BackupSection, INTERNAL_BACKUP_SETTING_KEYS, MIRRORED_TABLES } from './sections.ts';

type Loose = Record<string, unknown>;

export interface BackupSourceDeps {
  db: Database;
  vault: CredentialVault | undefined;
  version: string;
  dataDir?: string;
}

/**
 * Read the workspace into one payload.
 *
 * Only the chosen sections are queried and written: a connections-only export never reads the usage
 * table, and the payload simply has no `tables` key for history. The passphrase is not involved
 * here — this is the plaintext object that `sealBackup` encrypts.
 */
export function collectBackupPayload(
  deps: BackupSourceDeps,
  sections: readonly BackupSection[],
): { payload: Loose; counts: Record<string, number>; credentialsUnreadable: number } {
  const chosen = new Set(sections);
  const { db, vault } = deps;
  let unreadableCredentials = 0;

  const connections = chosen.has('connections')
    ? listConnections(db).map((connection) => {
        const copy = { ...connection } as Loose;
        const sealed = copy.credential;
        delete copy.credential;
        let credential: Loose | null = null;
        if (typeof sealed === 'string' && vault) {
          try {
            credential = vault.open<Loose>(connection.id, sealed);
          } catch {
            // One corrupted envelope must not make the whole workspace unexportable. The account row
            // still travels, its credential is reported as not carried, and the preview says so.
            unreadableCredentials += 1;
          }
        }
        return { record: copy, credential };
      })
    : undefined;

  const keys = chosen.has('apiKeys')
    ? (db
        .prepare(
          'SELECT id, name, key_hash, prefix, role, allowlist, enabled, limits, created_at, updated_at, revoked_at, budget_micro_usd, budget_period FROM api_keys',
        )
        .all() as unknown as Loose[])
    : undefined;

  const internalSettings = new Set<string>([...OPERATOR_SETTING_KEYS, ...INTERNAL_BACKUP_SETTING_KEYS]);
  const settings = chosen.has('settings')
    ? (db.prepare('SELECT key, value, updated_at FROM settings').all() as unknown as Loose[]).filter(
        (setting) => !internalSettings.has(String(setting.key)),
      )
    : undefined;

  const operatorStores = chosen.has('operatorRecords') ? exportOperatorRecords(db, vault) : undefined;

  const prompts = chosen.has('prompts') ? (db.prepare('SELECT * FROM prompts').all() as unknown as Loose[]) : undefined;

  const mcpServers = chosen.has('mcpServers')
    ? (db.prepare('SELECT * FROM mcp_servers').all() as unknown as Loose[]).map((row) => {
        let config: Record<string, unknown> = {};
        try {
          config = JSON.parse(String(row.config)) as Record<string, unknown>;
        } catch {
          config = {};
        }
        // Sealed rows would otherwise be undecryptable in the destination workspace. The backup is
        // already encrypted under the passphrase, so its payload carries plaintext and every
        // destination seals it with its own KEK (see mergeMcpServers).
        const opened = openMcpSecrets(config, vault);
        if (opened.env) config.env = opened.env;
        if (opened.headers) config.headers = opened.headers;
        delete config.secretsSealed;
        delete config.secretsAad;
        delete config.envNames;
        delete config.headerNames;
        return { ...row, config: JSON.stringify(config) };
      })
    : undefined;

  const tables: Record<string, Loose[]> = {};
  if (MIRRORED_TABLES.some((table) => chosen.has(table))) {
    for (const table of MIRRORED_TABLES) {
      if (chosen.has(table)) tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as unknown as Loose[];
    }
  }

  const createdAt = nowIso();
  const partial: Loose = { version: CURRENT_BACKUP_VERSION, createdAt };
  if (connections) partial.connections = connections;
  if (keys) partial.keys = keys;
  if (settings) partial.settings = settings;
  if (operatorStores) partial.operatorStores = operatorStores;
  if (prompts) partial.prompts = prompts;
  if (mcpServers) partial.mcpServers = mcpServers;
  if (Object.keys(tables).length > 0) partial.tables = tables;

  const counts = countsOfPayload(partial);
  const includedSections = sections.filter((section) => {
    if (section === 'connections') return connections !== undefined;
    if (section === 'apiKeys') return keys !== undefined;
    if (section === 'settings') return settings !== undefined;
    if (section === 'operatorRecords') return operatorStores !== undefined;
    if (section === 'prompts') return prompts !== undefined;
    if (section === 'mcpServers') return mcpServers !== undefined;
    return tables[section] !== undefined;
  });
  const manifest = buildManifest({
    createdAt,
    gatewayVersion: deps.version,
    includedSections: [...includedSections],
    counts,
  });
  const payload: Loose = {
    ...partial,
    source: { dataDir: deps.dataDir ?? null, version: deps.version },
    includedSections: [...includedSections],
    manifest,
  };
  return { payload, counts, credentialsUnreadable: unreadableCredentials };
}
