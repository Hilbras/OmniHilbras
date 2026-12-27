import type { GatewayBackupImportResult } from '../../lib/gateway/backup';

/** The parts of a chosen file the page needs; a browser `File` satisfies it. */
export type ReadableBackupFile = { name: string; size: number; text(): Promise<string> };

export type SelectedBackup = {
  name: string;
  size: number;
  envelope: Record<string, unknown>;
  createdAt?: string;
  version?: number;
};

const SECTION_ORDER = [
  'connections',
  'credentials',
  'apiKeys',
  'settings',
  'operatorRecords',
  'prompts',
  'mcpServers',
  'usage',
  'spend_entries',
  'budgets',
  'guardrails',
  'webhooks',
  'batches',
  'cache_entries',
] as const;

const SECTION_LABELS: Record<string, string> = {
  connections: 'Connections',
  credentials: 'Credentials',
  apiKeys: 'API keys',
  settings: 'Settings',
  operatorRecords: 'Operator records',
  prompts: 'Prompts',
  mcpServers: 'MCP servers',
  usage: 'Usage rows',
  spend_entries: 'Spend entries',
  budgets: 'Budgets',
  guardrails: 'Guardrails',
  webhooks: 'Webhooks',
  batches: 'Batches',
  cache_entries: 'Cache rows',
};

export function sectionLabel(key: string): string {
  return SECTION_LABELS[key] ?? key.replace(/_/g, ' ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatBackupDate(value: string | undefined): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Counts in the order a person reads them; unknown future sections are appended, not dropped. */
export function sectionEntries(
  counts: Record<string, number> | undefined,
  options: { includeZero?: boolean } = {},
): Array<{ key: string; label: string; count: number }> {
  const record = counts ?? {};
  const known = new Set<string>(SECTION_ORDER);
  const ordered = [
    ...SECTION_ORDER.filter((key) => key in record),
    ...Object.keys(record).filter((key) => !known.has(key)),
  ];
  return ordered
    .map((key) => ({ key, label: sectionLabel(key), count: Number(record[key] ?? 0) }))
    .filter((entry) => options.includeZero || entry.count > 0);
}

/**
 * Read a chosen file and check that it is an OmniHilbras backup envelope.
 *
 * This is only the outer shape — no decryption — so the page can reject the wrong file immediately
 * and say what is wrong in words the person can act on. Both the tagged envelope and the older
 * untagged v5 shape are accepted, as they were before.
 */
export async function readBackupFile(file: ReadableBackupFile): Promise<SelectedBackup> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new Error('The file could not be read. Check that it is accessible and try again.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON. Choose the .json backup file exported by OmniHilbras.');
  }
  if (!isRecord(parsed)) throw new Error('This is not an OmniHilbras backup file.');
  const candidate = isRecord(parsed.backup) ? parsed.backup : parsed;
  const tagged = candidate.format === 'omnihilbras-backup';
  const untagged =
    candidate.algorithm === 'aes-256-gcm' &&
    typeof candidate.data === 'string' &&
    typeof candidate.salt === 'string' &&
    typeof candidate.iv === 'string' &&
    typeof candidate.tag === 'string';
  if (!tagged && !untagged) {
    throw new Error('This is not an OmniHilbras backup file. Choose the .json file exported by OmniHilbras.');
  }
  return {
    name: file.name,
    size: file.size,
    envelope: candidate,
    ...(typeof candidate.createdAt === 'string' ? { createdAt: candidate.createdAt } : {}),
    ...(typeof candidate.version === 'number' ? { version: candidate.version } : {}),
  };
}

/** What an import actually added, per section — the merge report, not the file's total. */
export function addedEntries(result: GatewayBackupImportResult): Array<{ key: string; label: string; count: number }> {
  const merged = result.merged;
  if (!merged) {
    const flatten = { ...(result.sections ?? {}) } as Record<string, number>;
    delete flatten.credentials;
    return sectionEntries(flatten);
  }
  const counts: Record<string, number> = {
    connections: merged.connections?.added ?? 0,
    apiKeys: merged.apiKeys?.added ?? 0,
    settings: merged.settings?.added ?? 0,
    operatorRecords: merged.operatorRecords?.added ?? 0,
    prompts: merged.prompts?.added ?? 0,
    mcpServers: merged.mcpServers?.added ?? 0,
  };
  for (const [table, stat] of Object.entries(merged.tables ?? {})) counts[table] = stat?.added ?? 0;
  return sectionEntries(counts);
}

/** A second line under a failed check/import when the passphrase itself is the problem. */
export function passphraseHint(message: string): string | undefined {
  return message.toLowerCase().includes('could not be opened with that passphrase')
    ? 'Check Caps Lock, the keyboard layout and stray spaces. The passphrase is not stored and cannot be recovered.'
    : undefined;
}
