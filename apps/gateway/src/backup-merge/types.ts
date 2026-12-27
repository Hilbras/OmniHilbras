import type { MergeEvent, MergeObserver, MirroredTable } from '../backup/sections.ts';
import { MIRRORED_TABLES } from '../backup/sections.ts';
import type { OperatorMergeCounts } from '../operator-stores.ts';

export type { MergeObserver, MirroredTable };

export type Loose = Record<string, unknown>;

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

/** How a merge treats the file's executable rows, and where per-record outcomes go. */
export interface MergeOptions {
  trustKeys?: boolean;
  trustMcp?: boolean;
  observer?: MergeObserver;
}

export { MIRRORED_TABLES };

export function stat(): MergeStat {
  return { added: 0, skipped: 0, updated: 0 };
}

export function isRecord(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function bindValue(value: unknown): string | number | bigint | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return JSON.stringify(value);
}

/** Report one record outcome to the dry-run/import observer, when there is one. */
export function notify(
  observer: MergeObserver | undefined,
  section: MergeEvent['section'],
  outcome: MergeEvent['outcome'],
  identity: string,
  name?: string,
): void {
  if (!observer) return;
  observer({ section, outcome, identity, ...(name ? { name } : {}) });
}
