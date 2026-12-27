import { Clock, FolderOpen, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  type GatewayBackupSchedule,
  getGatewayBackupSchedule,
  runGatewayBackupScheduleNow,
  saveGatewayBackupSchedule,
} from '../../lib/gatewayClient';
import { Notice, type NoticeTone } from './Notice';
import { PassphraseField } from './PassphraseField';

const INTERVALS: Array<{ hours: number; label: string }> = [
  { hours: 1, label: 'Every hour' },
  { hours: 6, label: 'Every 6 hours' },
  { hours: 12, label: 'Every 12 hours' },
  { hours: 24, label: 'Every day' },
  { hours: 72, label: 'Every 3 days' },
  { hours: 168, label: 'Every week' },
];

function formatWhen(value: string | null): string {
  if (!value) return 'not scheduled';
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

/**
 * Scheduled local backups: one folder, one interval, one retention count and a passphrase sealed in
 * the workspace vault. The gateway's timer does the rest; this panel shows the last run and lets
 * the owner run one now.
 */
export function ScheduleSection() {
  const [schedule, setSchedule] = useState<GatewayBackupSchedule>();
  const [folder, setFolder] = useState('');
  const [intervalHours, setIntervalHours] = useState(24);
  const [retention, setRetention] = useState(7);
  const [enabled, setEnabled] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState<'save' | 'run' | 'forget' | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; text: string }>();

  useEffect(() => {
    let active = true;
    void getGatewayBackupSchedule()
      .then(({ schedule: next }) => {
        if (!active) return;
        setSchedule(next);
        setFolder(next.folder);
        setIntervalHours(next.intervalHours);
        setRetention(next.retention);
        setEnabled(next.enabled);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    setBusy('save');
    setNotice(undefined);
    try {
      const { schedule: next } = await saveGatewayBackupSchedule({
        enabled,
        intervalHours,
        retention,
        folder,
        ...(passphrase ? { passphrase } : {}),
      });
      setSchedule(next);
      setPassphrase('');
      setNotice({
        tone: 'ok',
        text: next.enabled
          ? `Scheduled: ${next.intervalHours === 1 ? 'hourly' : `every ${next.intervalHours} h`}, keeping the newest ${next.retention} in ${next.folder}. Next run ${formatWhen(next.nextRunAt)}.`
          : 'Schedule saved, switched off.',
      });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'The schedule could not be saved.' });
    } finally {
      setBusy(undefined);
    }
  }

  async function runNow() {
    setBusy('run');
    setNotice(undefined);
    try {
      const { result, schedule: next } = await runGatewayBackupScheduleNow();
      setSchedule(next);
      setNotice({
        tone: 'ok',
        text: `Wrote ${result.fileName} (${Math.round(result.bytes / 1024).toLocaleString()} KB) to ${next.folder}. Kept ${result.kept}${result.removed > 0 ? `, removed ${result.removed} older` : ''}.`,
      });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'The backup could not be written.' });
    } finally {
      setBusy(undefined);
    }
  }

  async function forget() {
    setBusy('forget');
    setNotice(undefined);
    try {
      const { schedule: next } = await saveGatewayBackupSchedule({ forgetPassphrase: true });
      setSchedule(next);
      setEnabled(false);
      setPassphrase('');
      setNotice({ tone: 'info', text: 'Stored passphrase removed; the schedule is off.' });
    } catch (error) {
      setNotice({
        tone: 'error',
        text: error instanceof Error ? error.message : 'The stored passphrase could not be removed.',
      });
    } finally {
      setBusy(undefined);
    }
  }

  if (!loaded) return null;

  return (
    <section className="card p-5" aria-labelledby="backup-schedule-title">
      <h2 id="backup-schedule-title" className="flex items-center gap-2 text-sm font-semibold">
        <Clock className="h-4 w-4 text-gold-text" aria-hidden="true" />
        Scheduled local backups
      </h2>
      <p className="muted mt-2 text-xs leading-relaxed">
        The gateway writes an encrypted backup to a folder you choose on this schedule, keeping the newest files and
        removing the rest. The passphrase is stored sealed in this workspace's vault, never in the backup or the
        settings export. Only this installation can run the schedule.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-medium sm:col-span-2">
          Backup folder
          <input
            type="text"
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            placeholder="/home/you/omnihilbras-backups"
            disabled={busy !== undefined}
            spellCheck={false}
            className="input !mt-1 !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-xs"
          />
          <span className="muted mt-1 block text-[11px] font-normal leading-relaxed">
            An absolute path on the machine running the gateway. The folder is created if it does not exist.
          </span>
        </label>
        <label className="text-xs font-medium">
          How often
          <select
            value={intervalHours}
            onChange={(event) => setIntervalHours(Number(event.target.value))}
            disabled={busy !== undefined}
            className="input !mt-1 !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-xs"
          >
            {INTERVALS.map((entry) => (
              <option key={entry.hours} value={entry.hours}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium">
          Files to keep
          <input
            type="number"
            min={1}
            max={100}
            value={retention}
            onChange={(event) => setRetention(Number(event.target.value))}
            disabled={busy !== undefined}
            className="input !mt-1 !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-xs"
          />
        </label>
        <div className="sm:col-span-2">
          <PassphraseField
            label="Scheduled backup passphrase"
            value={passphrase}
            onChange={setPassphrase}
            placeholder={schedule?.configured ? 'Stored — enter a new one to change it' : 'At least 12 characters'}
            autoComplete="new-password"
            disabled={busy === 'forget'}
            hint={
              schedule?.configured
                ? 'A passphrase is already stored. Leave blank to keep it.'
                : '12 or more characters. The passphrase cannot be recovered if lost.'
            }
          />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            disabled={busy !== undefined || !schedule?.configured}
            className="mt-0.5"
          />
          <span>Run this schedule</span>
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy !== undefined}
          className="btn-gold !px-3 !py-2 !text-xs disabled:opacity-40"
        >
          {busy === 'save' ? 'Saving…' : 'Save schedule'}
        </button>
        <button
          type="button"
          onClick={() => void runNow()}
          disabled={busy !== undefined || !schedule?.configured}
          className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          {busy === 'run' ? 'Writing…' : 'Back up now'}
        </button>
        {schedule?.configured && (
          <button
            type="button"
            onClick={() => void forget()}
            disabled={busy !== undefined}
            className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
          >
            Forget passphrase
          </button>
        )}
      </div>

      {schedule && (
        <div className="mt-4 rounded-lg border border-line bg-bg-soft/60 p-3 text-[11px]">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold">
              {schedule.enabled ? `Next run ${formatWhen(schedule.nextRunAt)}` : 'Schedule is off'}
            </span>
            {schedule.lastRunAt && (
              <span className={schedule.lastStatus === 'error' ? 'text-danger' : 'muted'}>
                Last run {formatWhen(schedule.lastRunAt)}: {schedule.lastStatus === 'ok' ? 'ok' : 'failed'}
                {schedule.lastFile ? ` · ${schedule.lastFile}` : ''}
                {typeof schedule.lastBytes === 'number'
                  ? ` · ${Math.round(schedule.lastBytes / 1024).toLocaleString()} KB`
                  : ''}
              </span>
            )}
          </p>
          {schedule.lastError && <p className="mt-1 text-danger">{schedule.lastError}</p>}
          {schedule.folder && (
            <p className="muted mt-1 flex items-center gap-1 break-all font-mono text-[10px]">
              <FolderOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
              {schedule.folder}
            </p>
          )}
        </div>
      )}

      {notice && (
        <div className="mt-3">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
    </section>
  );
}
