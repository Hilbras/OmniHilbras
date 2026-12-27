/**
 * The sections a portable backup can carry, in the order a person reads them.
 *
 * One list is shared by the export builder, the importer, the diff planner, the manifest and the
 * dashboard, so a section name is written once. The high-volume history tables stay together under
 * `tables` in the payload (their names are `MIRRORED_TABLES`); the remaining sections are top-level
 * keys (`keys` for API keys, `operatorStores` for the operator records).
 */

export const MIRRORED_TABLES = [
  'usage',
  'spend_entries',
  'budgets',
  'guardrails',
  'webhooks',
  'batches',
  'cache_entries',
] as const;

export type MirroredTable = (typeof MIRRORED_TABLES)[number];

export const BACKUP_SECTIONS = [
  'connections',
  'apiKeys',
  'settings',
  'operatorRecords',
  'prompts',
  'mcpServers',
  ...MIRRORED_TABLES,
] as const;

export type BackupSection = (typeof BACKUP_SECTIONS)[number];

export const BACKUP_SECTION_LABELS: Record<BackupSection, string> = {
  connections: 'Connections and credentials',
  apiKeys: 'API keys',
  settings: 'Settings',
  operatorRecords: 'Operator stores',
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

/**
 * Settings the backup never carries raw. The operator stores travel as `operatorStores` (opened),
 * and the schedule holds a vault-sealed passphrase bound to this installation, so neither belongs
 * in a file that opens somewhere else.
 */
export const INTERNAL_BACKUP_SETTING_KEYS = ['v5.backupSchedule'] as const;

export type MergeOutcome = 'added' | 'skipped' | 'updated';

export interface MergeEvent {
  section: BackupSection;
  outcome: MergeOutcome;
  identity: string;
  name?: string;
}

export type MergeObserver = (event: MergeEvent) => void;

type Loose = Record<string, unknown>;

export function isMirroredTable(value: string): value is MirroredTable {
  return (MIRRORED_TABLES as readonly string[]).includes(value);
}

export function isBackupSection(value: string): value is BackupSection {
  return (BACKUP_SECTIONS as readonly string[]).includes(value);
}

/** The payload key a section lives under: nested under `tables` for history tables. */
export function sectionValue(payload: Loose, section: BackupSection): unknown {
  switch (section) {
    case 'connections':
      return payload.connections;
    case 'apiKeys':
      return payload.keys;
    case 'settings':
      return payload.settings;
    case 'operatorRecords':
      return payload.operatorStores;
    case 'prompts':
      return payload.prompts;
    case 'mcpServers':
      return payload.mcpServers;
    default: {
      const tables = payload.tables;
      return tables && typeof tables === 'object' && !Array.isArray(tables) ? (tables as Loose)[section] : undefined;
    }
  }
}

/**
 * Validate a caller-supplied section selection.
 *
 * Absent means every section (an older caller exporting everything keeps working). An explicit
 * selection must name real sections and carry at least one; unknown names are refused instead of
 * silently dropped so a typo cannot produce a backup missing data the caller expected.
 */
export function normalizeSections(
  input: unknown,
): { ok: true; sections: BackupSection[] } | { ok: false; message: string } {
  if (input === undefined || input === null) return { ok: true, sections: [...BACKUP_SECTIONS] };
  if (!Array.isArray(input)) return { ok: false, message: 'sections must be an array of section names.' };
  if (input.length === 0) return { ok: false, message: 'Choose at least one section to carry.' };
  const chosen = new Set<BackupSection>();
  for (const value of input) {
    if (typeof value !== 'string' || !isBackupSection(value)) {
      return {
        ok: false,
        message: `Unknown backup section "${String(value)}". Valid sections: ${BACKUP_SECTIONS.join(', ')}.`,
      };
    }
    chosen.add(value);
  }
  return { ok: true, sections: BACKUP_SECTIONS.filter((section) => chosen.has(section)) };
}

/** Sections whose data actually exists in a payload, in canonical order. */
export function payloadPresentSections(payload: Loose): BackupSection[] {
  return BACKUP_SECTIONS.filter((section) => sectionValue(payload, section) !== undefined);
}

/**
 * What the file says it carries.
 *
 * New exports record `includedSections`, which distinguishes "not selected" from "selected but
 * empty". Older files have no such list, so the sections present in the payload are the answer.
 * Declared sections missing from the payload are dropped rather than reported as carried.
 */
export function fileSectionsOf(payload: Loose): BackupSection[] {
  const declared = payload.includedSections;
  if (Array.isArray(declared)) {
    const chosen = new Set(
      declared.filter((value): value is BackupSection => typeof value === 'string' && isBackupSection(value)),
    );
    return BACKUP_SECTIONS.filter((section) => chosen.has(section) && sectionValue(payload, section) !== undefined);
  }
  return payloadPresentSections(payload);
}

/** Keep only the selected sections' data (metadata such as `source` and `manifest` stays). */
export function pickPayloadSections(payload: Loose, sections: readonly BackupSection[]): Loose {
  const chosen = new Set(sections);
  const picked: Loose = { ...payload };
  if (!chosen.has('connections')) delete picked.connections;
  if (!chosen.has('apiKeys')) delete picked.keys;
  if (!chosen.has('settings')) delete picked.settings;
  if (!chosen.has('operatorRecords')) delete picked.operatorStores;
  if (!chosen.has('prompts')) delete picked.prompts;
  if (!chosen.has('mcpServers')) delete picked.mcpServers;
  const tables = payload.tables;
  if (tables && typeof tables === 'object' && !Array.isArray(tables)) {
    const nextTables: Loose = {};
    for (const table of MIRRORED_TABLES) {
      if (chosen.has(table) && table in (tables as Loose)) nextTables[table] = (tables as Loose)[table];
    }
    picked.tables = nextTables;
  }
  return picked;
}
