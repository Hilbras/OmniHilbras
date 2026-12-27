import type { CredentialVault } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { type BackupDiff, dryRunImport } from '../../backup/diff.ts';
import { checksumMatches, openBackupFor } from '../../backup/envelope.ts';
import {
  analyzeBackupWarnings,
  type BackupManifest,
  type BackupWarning,
  countsOfPayload,
  readManifest,
} from '../../backup/manifest.ts';
import type { BackupSection } from '../../backup/sections.ts';
import { BACKUP_SECTIONS, fileSectionsOf, pickPayloadSections } from '../../backup/sections.ts';

type Loose = Record<string, unknown>;

export interface OpenedBackup {
  payload: Loose;
  checksum: boolean | undefined;
  formatVersion: number;
}

export interface PreviewOptions {
  trustKeys?: boolean;
  trustMcp?: boolean;
  sections?: BackupSection[];
  diff?: boolean;
}

/**
 * Decrypt an export body. A missing passphrase, a malformed envelope and a wrong passphrase all
 * answer with a sentence the page can show as-is; the checksum result rides along so the preview
 * can report a damaged file without a second read.
 */
export function openForPreview(
  passphrase: unknown,
  backup: unknown,
): { ok: true; opened: OpenedBackup } | { ok: false; message: string } {
  if (
    typeof passphrase !== 'string' ||
    !passphrase ||
    typeof backup !== 'object' ||
    backup === null ||
    Array.isArray(backup)
  ) {
    return { ok: false, message: 'A passphrase and a backup envelope are required.' };
  }
  const envelope = backup as Loose;
  const result = openBackupFor(passphrase, envelope);
  if (!result.ok) return result;
  return {
    ok: true,
    opened: {
      payload: result.payload,
      checksum: checksumMatches(envelope),
      formatVersion: typeof result.payload.version === 'number' ? result.payload.version : 1,
    },
  };
}

export function integrityOf(opened: OpenedBackup): { checksum: 'ok' | 'missing' | 'mismatch'; formatVersion: number } {
  return {
    checksum: opened.checksum === true ? 'ok' : opened.checksum === false ? 'mismatch' : 'missing',
    formatVersion: opened.formatVersion,
  };
}

export interface BackupPreviewView {
  valid: true;
  version: number;
  createdAt: string;
  source: unknown;
  sections: Record<string, number>;
  includedSections: BackupSection[];
  manifest: BackupManifest | null;
  integrity: { checksum: 'ok' | 'missing' | 'mismatch'; formatVersion: number };
  warnings: BackupWarning[];
  notCarried: string[];
  diff?: BackupDiff;
}

/**
 * The preview of a decrypted file: what it carries, what its manifest says, what a person should
 * know before importing, and — when asked — exactly what would change in this workspace.
 */
export function previewView(
  db: Database,
  vault: CredentialVault | undefined,
  opened: OpenedBackup,
  options: PreviewOptions = {},
): { ok: true; view: BackupPreviewView } | { ok: false; message: string } {
  const { payload } = opened;
  const counts = countsOfPayload(payload);
  const fileSections = fileSectionsOf(payload);
  const manifest = readManifest(payload);
  const warnings = analyzeBackupWarnings(payload, options);
  const selected = options.sections
    ? options.sections.filter((section) => fileSections.includes(section))
    : fileSections;
  const selectedPayload = options.sections ? pickPayloadSections(payload, selected) : payload;

  let diff: BackupDiff | undefined;
  if (options.diff) {
    try {
      diff = dryRunImport(db, vault, selectedPayload, {
        ...(options.trustKeys === undefined ? {} : { trustKeys: options.trustKeys }),
        ...(options.trustMcp === undefined ? {} : { trustMcp: options.trustMcp }),
      });
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'The backup could not be checked against this workspace.',
      };
    }
  }

  const notCarried: string[] = [];
  if (!vault) notCarried.push('connection credentials');
  if (options.sections) {
    for (const section of BACKUP_SECTIONS) {
      if (!fileSections.includes(section)) notCarried.push(section);
    }
  }

  return {
    ok: true,
    view: {
      valid: true,
      version: opened.formatVersion,
      createdAt: String(payload.createdAt ?? ''),
      source: payload.source ?? null,
      sections: counts,
      includedSections: fileSections,
      manifest,
      integrity: integrityOf(opened),
      warnings,
      notCarried,
      ...(diff ? { diff } : {}),
    },
  };
}
