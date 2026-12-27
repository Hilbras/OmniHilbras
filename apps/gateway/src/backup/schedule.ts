import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { CredentialVault } from '@omnihilbras/core';
import { nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { writeJsonSetting } from '../v4.ts';
import { sealBackupAsync } from './envelope.ts';
import { collectBackupPayload } from './payload.ts';
import { BACKUP_SECTIONS } from './sections.ts';

type Loose = Record<string, unknown>;

export const SCHEDULE_SETTING_KEY = 'v5.backupSchedule';
const SCHEDULE_AAD = 'v5.backupSchedule';
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 24 * 30;
const MAX_RETENTION = 100;
const FILE_PREFIX = 'omnihilbras-backup-';

/** What the API and dashboard see; the passphrase is never part of it. */
export interface PublicBackupSchedule {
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
}

interface StoredBackupSchedule {
  enabled: boolean;
  intervalHours: number;
  folder: string;
  retention: number;
  passphraseSealed?: string;
  lastRunAt?: string;
  lastStatus?: 'ok' | 'error';
  lastError?: string;
  lastFile?: string;
  lastBytes?: number;
  nextRunAt?: string;
}

export function isRecord(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStored(db: Database): StoredBackupSchedule | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SCHEDULE_SETTING_KEY) as unknown as
    | { value: string }
    | undefined;
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return isRecord(parsed) ? (parsed as unknown as StoredBackupSchedule) : undefined;
  } catch {
    return undefined;
  }
}

function writeStored(db: Database, stored: StoredBackupSchedule): void {
  writeJsonSetting(db, SCHEDULE_SETTING_KEY, stored);
}

function publicView(stored: StoredBackupSchedule | undefined): PublicBackupSchedule {
  return {
    configured: Boolean(stored?.passphraseSealed),
    enabled: stored?.enabled === true,
    intervalHours: stored?.intervalHours ?? 24,
    folder: stored?.folder ?? '',
    retention: stored?.retention ?? 7,
    lastRunAt: stored?.lastRunAt ?? null,
    lastStatus: stored?.lastStatus ?? null,
    lastError: stored?.lastError ?? null,
    lastFile: stored?.lastFile ?? null,
    lastBytes: stored?.lastBytes ?? null,
    nextRunAt: stored?.nextRunAt ?? null,
  };
}

export function readBackupSchedule(db: Database): PublicBackupSchedule {
  return publicView(readStored(db));
}

function openPassphrase(
  vault: CredentialVault | undefined,
  stored: StoredBackupSchedule | undefined,
): string | undefined {
  if (!vault || !stored?.passphraseSealed) return undefined;
  try {
    const value = vault.open<string>(SCHEDULE_AAD, stored.passphraseSealed);
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function newFolderProblem(folder: string): string | undefined {
  const trimmed = folder.trim();
  if (!trimmed) return 'Choose a folder for scheduled backups.';
  if (!isAbsolute(trimmed)) return 'The backup folder must be an absolute path (for example /home/you/backups).';
  try {
    const info = statSync(trimmed);
    if (!info.isDirectory()) return 'The backup folder path is not a directory.';
  } catch {
    // A missing folder is created on save; it is not a problem yet.
  }
  return undefined;
}

export interface SchedulePatch {
  enabled?: boolean;
  intervalHours?: number;
  folder?: string;
  retention?: number;
  passphrase?: string;
  /** Explicitly remove the stored passphrase (clears the schedule's key). */
  forgetPassphrase?: boolean;
}

/** Validate and persist a schedule change; returns the public view or a sentence for the user. */
export function saveBackupSchedule(
  db: Database,
  vault: CredentialVault | undefined,
  patch: SchedulePatch,
): { ok: true; schedule: PublicBackupSchedule } | { ok: false; message: string } {
  const existing = readStored(db);
  const next: StoredBackupSchedule = {
    enabled: existing?.enabled === true,
    intervalHours: existing?.intervalHours ?? 24,
    folder: existing?.folder ?? '',
    retention: existing?.retention ?? 7,
    ...(existing?.passphraseSealed ? { passphraseSealed: existing.passphraseSealed } : {}),
    ...(existing?.lastRunAt ? { lastRunAt: existing.lastRunAt } : {}),
    ...(existing?.lastStatus ? { lastStatus: existing.lastStatus } : {}),
    ...(existing?.lastError ? { lastError: existing.lastError } : {}),
    ...(existing?.lastFile ? { lastFile: existing.lastFile } : {}),
    ...(typeof existing?.lastBytes === 'number' ? { lastBytes: existing.lastBytes } : {}),
    ...(existing?.nextRunAt ? { nextRunAt: existing.nextRunAt } : {}),
  };

  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  if (patch.intervalHours !== undefined) {
    if (
      !Number.isInteger(patch.intervalHours) ||
      patch.intervalHours < MIN_INTERVAL_HOURS ||
      patch.intervalHours > MAX_INTERVAL_HOURS
    ) {
      return {
        ok: false,
        message: `intervalHours must be a whole number between ${MIN_INTERVAL_HOURS} and ${MAX_INTERVAL_HOURS}.`,
      };
    }
    if (next.intervalHours !== patch.intervalHours) next.nextRunAt = undefined;
    next.intervalHours = patch.intervalHours;
  }
  if (patch.retention !== undefined) {
    if (!Number.isInteger(patch.retention) || patch.retention < 1 || patch.retention > MAX_RETENTION) {
      return { ok: false, message: `retention must be a whole number between 1 and ${MAX_RETENTION}.` };
    }
    next.retention = patch.retention;
  }
  if (patch.folder !== undefined) {
    const folder = patch.folder.trim();
    const problem = newFolderProblem(folder);
    if (problem) return { ok: false, message: problem };
    next.folder = folder;
  }
  if (patch.forgetPassphrase === true) {
    delete next.passphraseSealed;
    next.enabled = false;
    next.nextRunAt = undefined;
  }
  if (patch.passphrase !== undefined && patch.passphrase !== '') {
    if (patch.passphrase.length < 12) {
      return { ok: false, message: 'The scheduled backup passphrase must be at least 12 characters.' };
    }
    if (!vault)
      return { ok: false, message: 'Credential encryption is not configured, so a passphrase cannot be stored.' };
    next.passphraseSealed = vault.seal(SCHEDULE_AAD, patch.passphrase);
  }
  if (next.enabled) {
    if (!next.folder) return { ok: false, message: 'Choose a folder before enabling the schedule.' };
    const folderProblem = newFolderProblem(next.folder);
    if (folderProblem) return { ok: false, message: folderProblem };
    if (!next.passphraseSealed)
      return { ok: false, message: 'Enter a backup passphrase before enabling the schedule.' };
    if (!openPassphrase(vault, next)) {
      return { ok: false, message: 'The stored passphrase cannot be opened by this workspace; enter it again.' };
    }
    try {
      mkdirSync(next.folder, { recursive: true, mode: 0o700 });
    } catch (error) {
      return {
        ok: false,
        message: `The backup folder cannot be created: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!next.nextRunAt) {
      const nextAt = new Date(Date.now() + next.intervalHours * 3_600_000).toISOString();
      next.nextRunAt = nextAt;
    }
  } else if (!next.enabled) {
    next.nextRunAt = undefined;
  }
  writeStored(db, next);
  return { ok: true, schedule: publicView(next) };
}

export function nextRunAfter(intervalHours: number, from = Date.now()): string {
  return new Date(from + intervalHours * 3_600_000).toISOString();
}

export interface ScheduledBackupResult {
  path: string;
  fileName: string;
  bytes: number;
  createdAt: string;
  kept: number;
  removed: number;
}

function stampForFile(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Keep the newest `retention` scheduled files; remove older ones this schedule wrote. */
function pruneOldFiles(folder: string, retention: number): { kept: number; removed: number } {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.startsWith(FILE_PREFIX) && name.endsWith('.json'));
  } catch {
    return { kept: 0, removed: 0 };
  }
  const dated = names
    .map((name) => {
      try {
        return { name, mtime: statSync(join(folder, name)).mtimeMs };
      } catch {
        return { name, mtime: 0 };
      }
    })
    .sort((a, b) => b.mtime - a.mtime);
  const keep = dated.slice(0, retention);
  const drop = dated.slice(retention);
  let removed = 0;
  for (const entry of drop) {
    try {
      unlinkSync(join(folder, entry.name));
      removed += 1;
    } catch {
      // A file that cannot be removed stays where it is; the next run tries again.
    }
  }
  return { kept: keep.length, removed };
}

/**
 * Write one scheduled backup to the configured folder and update the schedule record.
 *
 * This is the one path that writes a backup without a browser asking: the passphrase is opened from
 * the vault (sealed at settings time), the payload carries every section, the envelope is sealed
 * asynchronously and read back, and the file is written owner-only with a timestamped free name.
 */
export async function runScheduledBackup(
  db: Database,
  vault: CredentialVault | undefined,
  context: { version: string; dataDir?: string },
): Promise<
  | { ok: true; result: ScheduledBackupResult; schedule: PublicBackupSchedule }
  | { ok: false; message: string; schedule: PublicBackupSchedule }
> {
  const stored = readStored(db);
  if (!stored || !stored.enabled) {
    return { ok: false, message: 'Scheduled backups are not enabled.', schedule: publicView(stored) };
  }
  const passphrase = openPassphrase(vault, stored);
  if (!passphrase) {
    return {
      ok: false,
      message: 'The stored backup passphrase cannot be opened by this workspace.',
      schedule: publicView(stored),
    };
  }
  const folderProblem = newFolderProblem(stored.folder);
  if (folderProblem) return { ok: false, message: folderProblem, schedule: publicView(stored) };

  try {
    mkdirSync(stored.folder, { recursive: true, mode: 0o700 });
    const { payload } = collectBackupPayload(
      { db, vault, version: context.version, ...(context.dataDir === undefined ? {} : { dataDir: context.dataDir }) },
      [...BACKUP_SECTIONS],
    );
    const sealed = await sealBackupAsync(passphrase, payload);
    const now = new Date();
    const fileName = `${FILE_PREFIX}${stampForFile(now)}.json`;
    const path = join(stored.folder, fileName);
    const content = `${JSON.stringify(sealed, null, 2)}\n`;
    writeFileSync(path, content, { mode: 0o600 });
    const pruned = pruneOldFiles(stored.folder, stored.retention);
    const result: ScheduledBackupResult = {
      path,
      fileName,
      bytes: Buffer.byteLength(content),
      createdAt: now.toISOString(),
      kept: pruned.kept,
      removed: pruned.removed,
    };
    const next: StoredBackupSchedule = {
      ...stored,
      lastRunAt: now.toISOString(),
      lastStatus: 'ok',
      lastFile: fileName,
      lastBytes: result.bytes,
      nextRunAt: nextRunAfter(stored.intervalHours, now.getTime()),
    };
    delete next.lastError;
    writeStored(db, next);
    return { ok: true, result, schedule: publicView(next) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const next: StoredBackupSchedule = {
      ...stored,
      lastRunAt: nowIso(),
      lastStatus: 'error',
      lastError: message,
      nextRunAt: nextRunAfter(stored.intervalHours),
    };
    writeStored(db, next);
    return { ok: false, message, schedule: publicView(next) };
  }
}
