import type { CredentialVault } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { type PublicBackupSchedule, readBackupSchedule, runScheduledBackup } from './schedule.ts';

function readBackupScheduleSafely(db: Database): PublicBackupSchedule | undefined {
  try {
    return readBackupSchedule(db);
  } catch {
    return undefined;
  }
}

export interface BackupSchedulerOptions {
  db: Database;
  vault: CredentialVault | undefined;
  version: string;
  dataDir?: string;
  /** How often the schedule record is checked. One minute keeps a 1-hour interval honest. */
  tickMs?: number;
  /** Called after a run so a listener (the log) can record the outcome. */
  onRun?: (outcome: { ok: boolean; at: string; message?: string; file?: string }) => void;
}

/**
 * The timer behind scheduled local backups.
 *
 * It wakes once a minute, reads the schedule record, and runs when `nextRunAt` has passed. The
 * record is the only state: a gateway restart picks up where it left off rather than needing a
 * separate job store. Runs are serialised — a slow scrypt derivation skips the next tick instead of
 * starting a second copy.
 */
export class BackupScheduler {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private readonly options: BackupSchedulerOptions;

  constructor(options: BackupSchedulerOptions) {
    this.options = options;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether a run is currently in flight, for the schedule endpoint to report honestly. */
  get busy(): boolean {
    return this.running;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    const { db, vault, version, dataDir } = this.options;
    const schedule = readBackupScheduleSafely(db);
    if (!schedule || !schedule.enabled || !schedule.configured) return;
    const due = schedule.nextRunAt ? Date.parse(schedule.nextRunAt) <= Date.now() : true;
    if (!due) return;
    this.running = true;
    try {
      const outcome = await runScheduledBackup(db, vault, {
        version,
        ...(dataDir === undefined ? {} : { dataDir }),
      });
      this.options.onRun?.(
        outcome.ok
          ? {
              ok: true,
              at: new Date().toISOString(),
              ...(outcome.result.fileName ? { file: outcome.result.fileName } : {}),
            }
          : { ok: false, at: new Date().toISOString(), message: outcome.message },
      );
    } catch (error) {
      this.options.onRun?.({
        ok: false,
        at: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running = false;
    }
  }
}
