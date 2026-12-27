import type { CredentialVault } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { mergeBackupPayload } from '../backup-merge.ts';
import { isRecord } from './manifest.ts';
import { BACKUP_SECTION_LABELS, BACKUP_SECTIONS, type BackupSection, fileSectionsOf } from './sections.ts';

type Loose = Record<string, unknown>;

const SAMPLE_LIMIT = 25;
const TOTAL_SAMPLE_LIMIT = 400;

export interface BackupDiffItem {
  outcome: 'added' | 'skipped' | 'updated';
  identity: string;
  name?: string;
}

export interface BackupDiffSection {
  added: number;
  skipped: number;
  updated: number;
  label: string;
  items: BackupDiffItem[];
  truncated: boolean;
}

export interface BackupDiff {
  totals: { added: number; skipped: number; updated: number };
  sections: Record<string, BackupDiffSection>;
  truncated: boolean;
  /** True when the file has nothing this workspace lacks. */
  isNoop: boolean;
}

export interface DryRunOptions {
  trustKeys?: boolean;
  trustMcp?: boolean;
}

/**
 * What an import of this file would do, record by record, without keeping any write.
 *
 * The merge runs inside a transaction that is always rolled back, so the answer is exact — the same
 * identity rules, the same trust downgrades, the same skip decisions the real import will make —
 * and a dry run can never leave a row behind. Samples are capped per section so a 30 000-row usage
 * history does not travel to the browser; the counts are complete.
 */
export function dryRunImport(
  db: Database,
  vault: CredentialVault | undefined,
  payload: Loose,
  options: DryRunOptions = {},
): BackupDiff {
  const sections: Record<string, BackupDiffSection> = {};
  for (const section of BACKUP_SECTIONS) {
    sections[section] = {
      added: 0,
      skipped: 0,
      updated: 0,
      label: BACKUP_SECTION_LABELS[section],
      items: [],
      truncated: false,
    };
  }
  let totalSampled = 0;
  let anyTruncated = false;

  const observer = (event: {
    section: BackupSection;
    outcome: 'added' | 'skipped' | 'updated';
    identity: string;
    name?: string;
  }): void => {
    const bucket = sections[event.section];
    if (!bucket) return;
    bucket[event.outcome] += 1;
    if (bucket.items.length >= SAMPLE_LIMIT || totalSampled >= TOTAL_SAMPLE_LIMIT) {
      bucket.truncated = true;
      anyTruncated = true;
      return;
    }
    bucket.items.push({
      outcome: event.outcome,
      identity: event.identity,
      ...(event.name ? { name: event.name } : {}),
    });
    totalSampled += 1;
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    mergeBackupPayload(db, vault, payload, { ...options, observer });
  } finally {
    // Always undo the dry run, including when the merge threw halfway through.
    db.exec('ROLLBACK');
  }

  const totals = { added: 0, skipped: 0, updated: 0 };
  const fileSections = fileSectionsOf(payload);
  const result: Record<string, BackupDiffSection> = {};
  for (const section of BACKUP_SECTIONS) {
    const bucket = sections[section];
    if (!bucket) continue;
    const hasOutcomes = bucket.added + bucket.skipped + bucket.updated > 0;
    // Keep a section the file carries even when nothing was reported, so "absent" and "empty" are
    // distinguishable in the diff.
    if (!hasOutcomes && !fileSections.includes(section)) continue;
    totals.added += bucket.added;
    totals.skipped += bucket.skipped;
    totals.updated += bucket.updated;
    result[section] = bucket;
  }
  return {
    totals,
    sections: result,
    truncated: anyTruncated,
    isNoop: totals.added === 0 && totals.updated === 0,
  };
}

export { isRecord };
