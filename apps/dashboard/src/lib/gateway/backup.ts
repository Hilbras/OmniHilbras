import { requestJson } from './core.ts';

export type BackupSection =
  | 'connections'
  | 'apiKeys'
  | 'settings'
  | 'operatorRecords'
  | 'prompts'
  | 'mcpServers'
  | 'usage'
  | 'spend_entries'
  | 'budgets'
  | 'guardrails'
  | 'webhooks'
  | 'batches'
  | 'cache_entries';

export type GatewayBackupSource = { dataDir?: string | null; version?: string } | null;

export type GatewayBackupManifest = {
  format: number;
  exportedAt: string;
  gatewayVersion: string;
  includedSections: BackupSection[];
  counts: Record<string, number>;
  totalRecords: number;
};

export type GatewayBackupWarning = {
  code: string;
  section: string;
  message: string;
  count?: number;
};

export type GatewayBackupIntegrity = {
  checksum: 'ok' | 'missing' | 'mismatch';
  formatVersion: number;
};

export type GatewayBackupDiffItem = {
  outcome: 'added' | 'skipped' | 'updated';
  identity: string;
  name?: string;
};

export type GatewayBackupDiffSection = {
  added: number;
  skipped: number;
  updated: number;
  label: string;
  items: GatewayBackupDiffItem[];
  truncated: boolean;
};

export type GatewayBackupDiff = {
  totals: { added: number; skipped: number; updated: number };
  sections: Record<string, GatewayBackupDiffSection>;
  truncated: boolean;
  isNoop: boolean;
};

export type GatewayBackupPreview = {
  valid: true;
  version: number;
  createdAt?: string;
  source?: GatewayBackupSource;
  sections: Record<string, number>;
  includedSections?: BackupSection[];
  manifest?: GatewayBackupManifest | null;
  integrity?: GatewayBackupIntegrity;
  warnings?: GatewayBackupWarning[];
  notCarried: string[];
  diff?: GatewayBackupDiff;
};

export type GatewayBackupExportResult = {
  backup: unknown;
  sections: Record<string, number>;
  includedSections?: BackupSection[];
  manifest?: GatewayBackupManifest;
  integrity?: GatewayBackupIntegrity & { verified?: boolean };
};

export type GatewayBackupSchedule = {
  configured: boolean;
  enabled: boolean;
  intervalHours: number;
  folder: string;
  retention: number;
  lastRunAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  lastFile: string | null;
  lastBytes: number | null;
  nextRunAt: string | null;
};

export type GatewayBackupSchedulePatch = {
  enabled?: boolean;
  intervalHours?: number;
  folder?: string;
  retention?: number;
  passphrase?: string;
  forgetPassphrase?: boolean;
};

export function exportGatewayBackup(
  passphrase: string,
  options: { sections?: BackupSection[] } = {},
  signal?: AbortSignal,
): Promise<GatewayBackupExportResult> {
  return requestJson<GatewayBackupExportResult>('/v1/backup/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase, ...(options.sections ? { sections: options.sections } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function verifyGatewayBackup(
  passphrase: string,
  backup: unknown,
  options: { trustKeys?: boolean; trustMcp?: boolean; sections?: BackupSection[]; diff?: boolean } = {},
  signal?: AbortSignal,
) {
  return requestJson<GatewayBackupPreview>('/v1/backup/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      passphrase,
      backup,
      ...(options.trustKeys ? { trustKeys: true } : {}),
      ...(options.trustMcp ? { trustMcp: true } : {}),
      ...(options.sections ? { sections: options.sections } : {}),
      ...(options.diff ? { diff: true } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
}

/** Dry-run of an import: every record that would be added, skipped or refreshed, with nothing kept. */
export function previewGatewayBackupImport(
  passphrase: string,
  backup: unknown,
  options: { trustKeys?: boolean; trustMcp?: boolean; sections?: BackupSection[] } = {},
  signal?: AbortSignal,
) {
  return requestJson<GatewayBackupPreview>('/v1/backup/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      passphrase,
      backup,
      diff: true,
      ...(options.trustKeys ? { trustKeys: true } : {}),
      ...(options.trustMcp ? { trustMcp: true } : {}),
      ...(options.sections ? { sections: options.sections } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
}

export type GatewayMergeStat = { added: number; skipped: number; updated: number };

export type GatewayBackupImportResult = {
  mode: 'merge';
  /** Which trust defaults the gateway applied to this import. */
  safety?: { importedKeysAreViewers: boolean; importedMcpDisabled: boolean };
  connections: number;
  strategies: number;
  aliases: number;
  apiKeys: number;
  removed: number;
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
  includedSections?: BackupSection[];
};

export type GatewayBackupImportOptions = {
  /** Keep the owner/operator roles the backup recorded instead of storing every imported key as a viewer. */
  trustKeys?: boolean;
  /** Keep imported MCP servers enabled as exported instead of arriving disabled. */
  trustMcp?: boolean;
  /** Apply only these sections; absent means every section the file carries. */
  sections?: BackupSection[];
};

export function importGatewayBackup(
  passphrase: string,
  backup: unknown,
  options: GatewayBackupImportOptions = {},
  signal?: AbortSignal,
) {
  return requestJson<GatewayBackupImportResult>('/v1/backup/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      passphrase,
      backup,
      ...(options.trustKeys ? { trustKeys: true } : {}),
      ...(options.trustMcp ? { trustMcp: true } : {}),
      ...(options.sections ? { sections: options.sections } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
}

export function getGatewayBackupSchedule(signal?: AbortSignal) {
  return requestJson<{ schedule: GatewayBackupSchedule }>('/v1/backup/schedule', { signal });
}

export function saveGatewayBackupSchedule(patch: GatewayBackupSchedulePatch, signal?: AbortSignal) {
  return requestJson<{ schedule: GatewayBackupSchedule }>('/v1/backup/schedule', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
    ...(signal ? { signal } : {}),
  });
}

export function runGatewayBackupScheduleNow(signal?: AbortSignal) {
  return requestJson<{
    result: { path: string; fileName: string; bytes: number; createdAt: string; kept: number; removed: number };
    schedule: GatewayBackupSchedule;
  }>('/v1/backup/schedule/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    ...(signal ? { signal } : {}),
  });
}
