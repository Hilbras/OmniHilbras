/**
 * What a backup says about its contents, and what a person should know before importing it.
 *
 * Counts always come from the payload itself (never from the manifest alone): the manifest is a
 * convenience record signed by the envelope checksum, and a mismatch between the two is reported
 * as a warning instead of being trusted.
 */
import {
  BACKUP_SECTIONS,
  type BackupSection,
  fileSectionsOf,
  MIRRORED_TABLES,
  type MirroredTable,
  sectionValue,
} from './sections.ts';

type Loose = Record<string, unknown>;

export interface BackupManifest {
  format: 1;
  exportedAt: string;
  gatewayVersion: string;
  includedSections: BackupSection[];
  counts: Record<string, number>;
  totalRecords: number;
}

export interface BackupWarning {
  code: string;
  section: string;
  message: string;
  count?: number;
}

export function isRecord(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Section counts in the shape the dashboard, manifest and preview all read. */
export function countsOfPayload(payload: Loose): Record<string, number> {
  const connections = arrayOf(payload.connections).filter(isRecord);
  const credentials = connections.filter((entry) => entry.credential !== null && entry.credential !== undefined).length;
  const operatorStores = isRecord(payload.operatorStores) ? payload.operatorStores : undefined;
  const operatorRecords = operatorStores
    ? (['proxyPools', 'tunnels', 'mitm'] as const).reduce(
        (total, kind) => total + arrayOf(operatorStores[kind]).length,
        0,
      )
    : 0;
  const tables = isRecord(payload.tables) ? payload.tables : undefined;
  const counts: Record<string, number> = {
    connections: connections.length,
    credentials,
    apiKeys: arrayOf(payload.keys).length,
    settings: arrayOf(payload.settings).length,
    operatorRecords,
    prompts: arrayOf(payload.prompts).length,
    mcpServers: arrayOf(payload.mcpServers).length,
  };
  for (const table of MIRRORED_TABLES) {
    counts[table] = tables ? arrayOf(tables[table]).length : 0;
  }
  return counts;
}

export function totalRecordsOf(counts: Record<string, number>): number {
  const countable: BackupSection[] = [
    'connections',
    'apiKeys',
    'settings',
    'operatorRecords',
    'prompts',
    'mcpServers',
    ...MIRRORED_TABLES,
  ];
  return countable.reduce((total, section) => total + (counts[section] ?? 0), 0);
}

export function buildManifest(input: {
  createdAt: string;
  gatewayVersion: string;
  includedSections: BackupSection[];
  counts: Record<string, number>;
}): BackupManifest {
  return {
    format: 1,
    exportedAt: input.createdAt,
    gatewayVersion: input.gatewayVersion,
    includedSections: input.includedSections,
    counts: input.counts,
    totalRecords: totalRecordsOf(input.counts),
  };
}

/** All-zero section map, used when a payload cannot be opened or for an empty workspace. */
export function emptyCounts(): Record<string, number> {
  const counts: Record<string, number> = {
    connections: 0,
    credentials: 0,
    apiKeys: 0,
    settings: 0,
    operatorRecords: 0,
    prompts: 0,
    mcpServers: 0,
  };
  for (const table of MIRRORED_TABLES) counts[table] = 0;
  return counts;
}

function sectionCount(counts: Record<string, number>, section: BackupSection): number {
  if (section === 'apiKeys') return counts.apiKeys ?? 0;
  return counts[section] ?? 0;
}

function manifestMismatchCount(payload: Loose, actual: Record<string, number>): number {
  const manifest = isRecord(payload.manifest) ? payload.manifest : undefined;
  if (!manifest || !isRecord(manifest.counts)) return 0;
  const declared = manifest.counts;
  return BACKUP_SECTIONS.filter((section) => {
    const expected = declared[section];
    return typeof expected === 'number' && expected !== sectionCount(actual, section);
  }).length;
}

/**
 * Everything a careful person wants to know before importing a file.
 *
 * These are honest observations about the file and the options chosen, not verdicts: a connection
 * with no credential still travels as an account row; a key stored as viewer can be promoted later;
 * an MCP server arrives disabled so a command line from another machine does not run unasked.
 */
export function analyzeBackupWarnings(
  payload: Loose,
  options: { trustKeys?: boolean; trustMcp?: boolean } = {},
): BackupWarning[] {
  const warnings: BackupWarning[] = [];
  const counts = countsOfPayload(payload);

  const mismatched = manifestMismatchCount(payload, counts);
  if (mismatched > 0) {
    warnings.push({
      code: 'manifest-mismatch',
      section: 'backup',
      message: `The manifest disagrees with the decrypted file in ${mismatched} section${mismatched === 1 ? '' : 's'}.`,
      count: mismatched,
    });
  }

  const connections = arrayOf(payload.connections).filter(isRecord);
  const credentialless = connections.filter((entry) => {
    if (entry.credential !== null && entry.credential !== undefined) return false;
    const record = isRecord(entry.record) ? entry.record : {};
    const authType = text(record.authType) || 'api-key';
    return authType !== 'local' && authType !== 'none';
  }).length;
  if (credentialless > 0) {
    warnings.push({
      code: 'connections-without-credential',
      section: 'connections',
      message: `${credentialless} connection${credentialless === 1 ? ' has' : 's have'} no credential in the file (unreadable at export or never saved); ${credentialless === 1 ? 'it imports' : 'they import'} as account rows only.`,
      count: credentialless,
    });
  }

  const keys = arrayOf(payload.keys).filter(isRecord);
  const invalidHash = keys.filter(
    (key) => typeof key.key_hash !== 'string' || !/^[0-9a-f]{64}$/.test(key.key_hash),
  ).length;
  if (invalidHash > 0) {
    warnings.push({
      code: 'key-invalid-hash',
      section: 'apiKeys',
      message: `${invalidHash} API key${invalidHash === 1 ? '' : 's'} in the file ${invalidHash === 1 ? 'does' : 'do'} not carry a SHA-256 hash and cannot be used until fixed.`,
      count: invalidHash,
    });
  }
  const unknownRole = keys.filter(
    (key) => key.role !== undefined && key.role !== null && !['owner', 'operator', 'viewer'].includes(String(key.role)),
  ).length;
  if (unknownRole > 0) {
    warnings.push({
      code: 'key-unknown-role',
      section: 'apiKeys',
      message: `${unknownRole} API key${unknownRole === 1 ? ' has' : 's have'} an unknown role; ${unknownRole === 1 ? 'it is' : 'they are'} stored as viewer.`,
      count: unknownRole,
    });
  }
  const privileged = keys.filter((key) => key.role === 'owner' || key.role === 'operator').length;
  if (privileged > 0 && options.trustKeys !== true) {
    warnings.push({
      code: 'key-role-downgraded',
      section: 'apiKeys',
      message: `${privileged} API key${privileged === 1 ? '' : 's'} have an owner or operator role in the file; ${privileged === 1 ? 'it is' : 'they are'} stored as viewer unless "Restore API key roles from the backup" is on.`,
      count: privileged,
    });
  }
  const revoked = keys.filter((key) => typeof key.revoked_at === 'string' && key.revoked_at.length > 0).length;
  if (revoked > 0) {
    warnings.push({
      code: 'key-revoked',
      section: 'apiKeys',
      message: `${revoked} API key${revoked === 1 ? ' was' : 's were'} revoked in the source workspace and stay revoked here.`,
      count: revoked,
    });
  }

  const servers = arrayOf(payload.mcpServers).filter(isRecord);
  const enabledServers = servers.filter((server) => Number(server.enabled ?? 1) !== 0).length;
  if (enabledServers > 0 && options.trustMcp !== true) {
    warnings.push({
      code: 'mcp-disabled',
      section: 'mcpServers',
      message: `${enabledServers} MCP server${enabledServers === 1 ? ' is' : 's are'} enabled in the file; ${enabledServers === 1 ? 'it arrives' : 'they arrive'} disabled unless "Enable imported MCP servers" is on.`,
      count: enabledServers,
    });
  }

  // Sections listed as included but carrying nothing, when others carry data, usually means a
  // selective export — worth saying plainly rather than letting the preview look empty.
  const sections = fileSectionsOf(payload);
  const empty = sections.filter((section) => {
    if (section === 'connections') return counts.connections === 0;
    if (section === 'apiKeys') return counts.apiKeys === 0;
    return sectionCount(counts, section) === 0 && sectionValue(payload, section) !== undefined;
  });
  if (empty.length > 0 && sections.length > 0 && totalRecordsOf(counts) > 0) {
    warnings.push({
      code: 'sections-empty',
      section: 'backup',
      message: `These sections travel in the file but carry no rows: ${empty.join(', ')}.`,
      count: empty.length,
    });
  }

  return warnings;
}

/** Narrow a raw manifest from a payload into the fields the page reads. */
export function readManifest(payload: Loose): BackupManifest | null {
  const manifest = payload.manifest;
  if (!isRecord(manifest)) return null;
  const counts = isRecord(manifest.counts) ? manifest.counts : {};
  return {
    format: 1,
    exportedAt: text(manifest.exportedAt),
    gatewayVersion: text(manifest.gatewayVersion),
    includedSections: Array.isArray(manifest.includedSections)
      ? manifest.includedSections.filter(
          (value): value is BackupSection =>
            typeof value === 'string' && BACKUP_SECTIONS.includes(value as BackupSection),
        )
      : [],
    counts: Object.fromEntries(
      Object.entries(counts).filter((entry): entry is [string, number] => typeof entry[1] === 'number'),
    ),
    totalRecords: typeof manifest.totalRecords === 'number' ? manifest.totalRecords : 0,
  };
}

export type { MirroredTable };
