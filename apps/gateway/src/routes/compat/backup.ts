import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { listConnections, nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { mergeBackupPayload } from '../../backup-merge.ts';
import { splitCustomProviders } from '../../custom-providers.ts';
import { fail, requireOwner } from '../../http.ts';
import { openMcpSecrets } from '../../mcp-secrets.ts';
import { exportOperatorRecords, OPERATOR_SETTING_KEYS } from '../../operator-stores.ts';
import { type CompatDeps, type Loose, readBody } from './types.ts';

/**
 * AES-256-GCM with a scrypt-derived key. The passphrase never leaves the request.
 *
 * New envelopes use N=2^17 (OWASP's current floor for r=8/p=1) and record the KDF parameters so
 * a future default can change without orphaning old backups. `openBackup` accepts the previous
 * N=2^15 default and clamps imported parameters: before this, a crafted envelope chose its own
 * N/r/maxmem and could ask the importer for an unbounded allocation.
 */
const BACKUP_KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const BACKUP_KDF_MIN_N = 2 ** 14;
const BACKUP_KDF_MAX_N = 2 ** 18;
const BACKUP_KDF_MAX_MEM = 256 * 1024 * 1024;

function sealBackup(passphrase: string, payload: Loose): Loose {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, BACKUP_KDF);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    // The outer tag v4 wrote and the dashboard's file picker checks. It is metadata, not a secret;
    // `openBackup` ignores it. Without it a backup exported by this build was rejected by its own
    // import dialog as "not an OmniHilbras backup envelope".
    format: 'omnihilbras-backup',
    version: 2,
    createdAt: nowIso(),
    algorithm: 'aes-256-gcm',
    kdf: 'scrypt',
    kdfParams: { ...BACKUP_KDF },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function openBackup(passphrase: string, backup: Loose): Loose {
  if (
    backup.algorithm !== 'aes-256-gcm' ||
    typeof backup.salt !== 'string' ||
    typeof backup.iv !== 'string' ||
    typeof backup.tag !== 'string' ||
    typeof backup.data !== 'string'
  ) {
    throw new Error('The backup is not an OmniHilbras AES-256-GCM envelope.');
  }
  const params = backup.kdfParams && typeof backup.kdfParams === 'object' ? (backup.kdfParams as Loose) : {};
  if (backup.kdf !== undefined && backup.kdf !== 'scrypt') {
    throw new Error('The backup uses an unsupported KDF.');
  }
  const N = typeof params.N === 'number' && params.N > 1 ? params.N : undefined;
  if (N !== undefined) {
    const r = typeof params.r === 'number' ? params.r : 8;
    const p = typeof params.p === 'number' ? params.p : 1;
    const maxmem = typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024;
    // Accept the previous default through the current one; anything outside the recorded range is
    // a malformed or hostile envelope, not a backup this build ever wrote.
    if (!Number.isInteger(N) || N < BACKUP_KDF_MIN_N || N > BACKUP_KDF_MAX_N) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
    if (r !== 8 || p !== 1 || !Number.isFinite(maxmem) || maxmem > BACKUP_KDF_MAX_MEM) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
  }
  const key = scryptSync(
    passphrase,
    Buffer.from(backup.salt, 'base64'),
    32,
    N
      ? {
          N,
          r: typeof params.r === 'number' ? params.r : 8,
          p: typeof params.p === 'number' ? params.p : 1,
          maxmem: typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024,
        }
      : undefined,
  );
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(backup.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(backup.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(backup.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as Loose;
}

/** Every table a full-workspace backup mirrors, in restore-safe order. */
const MIRRORED_TABLES = [
  'usage',
  'spend_entries',
  'budgets',
  'guardrails',
  'webhooks',
  'batches',
  'cache_entries',
] as const;

function dumpMirrored(db: Database): Record<string, Loose[]> {
  const tables: Record<string, Loose[]> = {};
  for (const table of MIRRORED_TABLES) tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as unknown as Loose[];
  return tables;
}

function mirroredCounts(tables: Loose): Record<string, number> {
  if (!tables || typeof tables !== 'object') return {};
  const counts: Record<string, number> = {};
  for (const table of MIRRORED_TABLES) {
    const rows = (tables as Record<string, unknown>)[table];
    counts[table] = Array.isArray(rows) ? rows.length : 0;
  }
  return counts;
}

/** Full-workspace backup: export seals every section; verify opens without writing; import merges. */
export function registerBackupRoutes({ app, db, vault, registry, config, onChanged, dataDir }: CompatDeps): void {
  // ── Backup ─────────────────────────────────────────────────────────────────
  app.post('/v1/backup/export', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.passphrase !== 'string' || parsed.value.passphrase.length < 12) {
      return fail(c, 'INVALID_REQUEST', 'The passphrase must be at least 12 characters.');
    }
    let unreadableCredentials = 0;
    const connections = listConnections(db).map((connection) => {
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
    });
    const keys = db
      .prepare(
        'SELECT id, name, key_hash, prefix, role, allowlist, enabled, limits, created_at, updated_at, revoked_at, budget_micro_usd, budget_period FROM api_keys',
      )
      .all() as unknown as Loose[];
    const settings = (db.prepare('SELECT key, value, updated_at FROM settings').all() as unknown as Loose[]).filter(
      (setting) => !OPERATOR_SETTING_KEYS.includes(String(setting.key)),
    );
    const operatorStores = exportOperatorRecords(db, vault);
    const prompts = db.prepare('SELECT * FROM prompts').all() as unknown as Loose[];
    const mcpServers = (db.prepare('SELECT * FROM mcp_servers').all() as unknown as Loose[]).map((row) => {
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
    });
    const tables = dumpMirrored(db);
    const payload = {
      version: 2,
      createdAt: nowIso(),
      source: { dataDir: dataDir ?? null, version: config.version },
      connections,
      keys,
      settings,
      operatorStores,
      prompts,
      mcpServers,
      tables,
    };
    return c.json({
      backup: sealBackup(parsed.value.passphrase, payload),
      sections: {
        connections: connections.length,
        // Provider keys and tokens live inside `connections`. Count them separately so the preview
        // shows how many accounts actually carry a credential, not only how many rows exist.
        credentials: connections.filter((row) => row.credential != null).length,
        // Only non-zero in the export response: a sealed envelope that no longer opens is left as a
        // null credential so the row and the rest of the workspace still travel.
        credentialsUnreadable: unreadableCredentials,
        apiKeys: keys.length,
        settings: settings.length,
        operatorRecords: operatorStores.proxyPools.length + operatorStores.tunnels.length + operatorStores.mitm.length,
        prompts: prompts.length,
        mcpServers: mcpServers.length,
        usage: tables.usage?.length ?? 0,
        spendEntries: tables.spend_entries?.length ?? 0,
        budgets: tables.budgets?.length ?? 0,
        guardrails: tables.guardrails?.length ?? 0,
        webhooks: tables.webhooks?.length ?? 0,
        batches: tables.batches?.length ?? 0,
        cacheEntries: tables.cache_entries?.length ?? 0,
      },
    });
  });

  app.post('/v1/backup/verify', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (
      typeof parsed.value.passphrase !== 'string' ||
      typeof parsed.value.backup !== 'object' ||
      parsed.value.backup === null
    ) {
      return fail(c, 'INVALID_REQUEST', 'A passphrase and a backup envelope are required.');
    }
    try {
      const payload = openBackup(parsed.value.passphrase, parsed.value.backup as Loose);
      return c.json({
        valid: true,
        version: Number(payload.version ?? 1),
        createdAt: String(payload.createdAt ?? ''),
        source: payload.source ?? null,
        sections: {
          connections: Array.isArray(payload.connections) ? payload.connections.length : 0,
          credentials: Array.isArray(payload.connections)
            ? payload.connections.filter((entry) => (entry as { credential?: unknown })?.credential != null).length
            : 0,
          apiKeys: Array.isArray(payload.keys) ? payload.keys.length : 0,
          settings: Array.isArray(payload.settings) ? payload.settings.length : 0,
          operatorRecords:
            typeof payload.operatorStores === 'object' && payload.operatorStores !== null
              ? (['proxyPools', 'tunnels', 'mitm'] as const).reduce((total, kind) => {
                  const rows = (payload.operatorStores as Loose)[kind];
                  return total + (Array.isArray(rows) ? rows.length : 0);
                }, 0)
              : 0,
          prompts: Array.isArray(payload.prompts) ? payload.prompts.length : 0,
          mcpServers: Array.isArray(payload.mcpServers) ? payload.mcpServers.length : 0,
          ...mirroredCounts(payload.tables as Loose),
        },
        notCarried: [],
      });
    } catch {
      return fail(c, 'INVALID_REQUEST', 'The backup could not be opened with that passphrase.');
    }
  });

  app.post('/v1/backup/import', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (
      typeof parsed.value.passphrase !== 'string' ||
      typeof parsed.value.backup !== 'object' ||
      parsed.value.backup === null
    ) {
      return fail(c, 'INVALID_REQUEST', 'A passphrase and a backup envelope are required.');
    }
    let payload: Loose;
    try {
      payload = openBackup(parsed.value.passphrase, parsed.value.backup as Loose);
    } catch {
      return fail(c, 'INVALID_REQUEST', 'The backup could not be opened with that passphrase.');
    }
    let report: ReturnType<typeof mergeBackupPayload>;
    /**
     * A backup restores data, not trust. Imported API-key roles are downgraded to viewer and
     * imported MCP servers arrive disabled unless the caller explicitly asks to trust the file;
     * those rows are executable configuration (a command line, a hash whose plaintext the file's
     * author chose).
     */
    const trustKeys = parsed.value.trustKeys === true;
    const trustMcp = parsed.value.trustMcp === true;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Merge, never replace. Every destination row survives; the file adds only what is missing.
      report = mergeBackupPayload(db, vault, payload, { trustKeys, trustMcp });
      // Imported custom accounts arrive under whatever id the source workspace used; register a
      // manifest for each derived id and split any legacy `openai-compatible` rows by endpoint.
      splitCustomProviders(db, registry);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    onChanged?.();
    const tableSections = Object.fromEntries(
      Object.entries(report.tables).map(([table, counts]) => [table, counts.added]),
    );
    const carried = Array.isArray(payload.connections) ? payload.connections.length : 0;
    const credentials = Array.isArray(payload.connections)
      ? payload.connections.filter((entry) => (entry as { credential?: unknown })?.credential != null).length
      : 0;
    return c.json({
      mode: 'merge',
      // How the trusted-file decision was applied, so the UI can explain why a restored key reads
      // read-only and a restored MCP server shows as off.
      safety: { importedKeysAreViewers: !trustKeys, importedMcpDisabled: !trustMcp },
      connections: report.connections.added,
      strategies: 0,
      aliases: 0,
      apiKeys: report.apiKeys.added,
      removed: 0,
      source: payload.source ?? null,
      sections: {
        // What this import actually added, section by section. The counts are additions, not the
        // file's total: an account the destination already had is reported as skipped below.
        connections: report.connections.added,
        credentials,
        apiKeys: report.apiKeys.added,
        settings: report.settings.added,
        operatorRecords: report.operatorRecords.added,
        prompts: report.prompts.added,
        mcpServers: report.mcpServers.added,
        ...tableSections,
      },
      carried: {
        connections: carried,
        credentials,
        apiKeys: report.apiKeys.added + report.apiKeys.skipped,
        settings: report.settings.added + report.settings.skipped,
        operatorRecords: report.operatorRecords.added + report.operatorRecords.skipped,
        prompts: report.prompts.added + report.prompts.skipped,
        mcpServers: report.mcpServers.added + report.mcpServers.skipped,
      },
      merged: {
        connections: report.connections,
        apiKeys: report.apiKeys,
        settings: report.settings,
        operatorRecords: report.operatorRecords,
        prompts: report.prompts,
        mcpServers: report.mcpServers,
        tables: report.tables,
      },
      applied: report.applied,
      skipped: report.skipped,
      updated: report.updated,
      notCarried: vault ? [] : ['connection credentials'],
    });
  });
}
