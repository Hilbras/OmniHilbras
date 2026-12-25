import { requestJson } from './core.ts';

export function exportGatewayBackup(passphrase: string, signal?: AbortSignal) {
  return requestJson<{ backup: unknown }>('/v1/backup/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.backup);
}

export type GatewayBackupSource = { dataDir?: string | null; version?: string } | null;

export type GatewayBackupPreview = {
  valid: true;
  version: number;
  createdAt?: string;
  /** Where the file was exported from, added by v5 rc.5; older files have no source. */
  source?: GatewayBackupSource;
  sections: Record<string, number>;
  notCarried: string[];
};

export function verifyGatewayBackup(passphrase: string, backup: unknown, signal?: AbortSignal) {
  return requestJson<GatewayBackupPreview>('/v1/backup/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, backup }),
    ...(signal ? { signal } : {}),
  });
}

export type GatewayMergeStat = { added: number; skipped: number; updated: number };

export type GatewayBackupImportResult = {
  mode: 'merge';
  connections: number;
  strategies: number;
  aliases: number;
  apiKeys: number;
  removed: number;
  /** Where the file was exported from, added by v5 rc.5; older files have no source. */
  source?: GatewayBackupSource;
  /** Rows this import added, per section. An existing row is never replaced or removed. */
  sections: Record<string, number>;
  /** How many rows the file carried per section, including rows this workspace already had. */
  carried: Record<string, number>;
  /** Added / skipped / refreshed per section, for a precise result line. */
  merged: {
    connections: GatewayMergeStat;
    apiKeys: GatewayMergeStat;
    settings: GatewayMergeStat;
    operatorRecords: { added: number; skipped: number; collections: Record<string, GatewayMergeStat> };
    prompts: GatewayMergeStat;
    mcpServers: GatewayMergeStat;
    tables: Record<string, GatewayMergeStat>;
  };
  applied: number;
  skipped: number;
  updated: number;
  /** Sections the file did not carry. Those stores keep what they hold; the page says which. */
  notCarried: string[];
};

export function importGatewayBackup(passphrase: string, backup: unknown, signal?: AbortSignal) {
  return requestJson<GatewayBackupImportResult>('/v1/backup/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, backup }),
    ...(signal ? { signal } : {}),
  });
}
