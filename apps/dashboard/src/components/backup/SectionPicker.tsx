import type { BackupSection } from '../../lib/gateway/backup';
import { BACKUP_SECTION_KEYS, BACKUP_SECTION_META, presetOf, SECTION_PRESETS } from './sections';

const PRESETS: Array<{ key: 'all' | 'core' | 'none'; label: string }> = [
  { key: 'all', label: 'Everything' },
  { key: 'core', label: 'Without history' },
  { key: 'none', label: 'Clear' },
];

/** The section checklist shared by Export and Import (sections a backup file carries). */
export function SectionPicker({
  selected,
  onChange,
  disabled,
  title = 'Sections to carry',
  hint,
  available,
}: {
  selected: BackupSection[];
  onChange: (next: BackupSection[]) => void;
  disabled?: boolean;
  title?: string;
  hint?: string;
  /** When set, sections outside this list are shown disabled, because the file has no data for them. */
  available?: readonly BackupSection[];
}) {
  const toggle = (key: BackupSection) => {
    onChange(selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key]);
  };
  const preset = presetOf(selected);
  return (
    <div className="rounded-lg border border-line bg-bg-soft/50 p-3 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-text">{title}</p>
        <div className="flex flex-wrap gap-1">
          {PRESETS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              disabled={disabled}
              onClick={() => onChange([...SECTION_PRESETS[entry.key]])}
              aria-pressed={preset === entry.key}
              className={`rounded-md border px-2 py-0.5 text-[10px] transition-colors disabled:opacity-40 ${
                preset === entry.key
                  ? 'border-gold/50 bg-gold-soft text-gold-text'
                  : 'border-line text-muted hover:text-text'
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      {hint && <p className="muted mt-1 leading-relaxed">{hint}</p>}
      <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        {BACKUP_SECTION_META.map((entry) => {
          const present = !available || available.includes(entry.key);
          const checked = present && selected.includes(entry.key);
          return (
            <label
              key={entry.key}
              className={`flex items-start gap-2 ${present ? 'cursor-pointer' : 'cursor-not-allowed opacity-45'} ${disabled ? 'pointer-events-none opacity-60' : ''}`}
              title={entry.detail}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || !present}
                onChange={() => toggle(entry.key)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium text-text">{entry.label}</span>
                {entry.history && <span className="muted"> · history</span>}
                {!present && <span className="muted"> · not in this file</span>}
              </span>
            </label>
          );
        })}
      </div>
      {selected.length === 0 && <p className="mt-1.5 text-[10px] text-danger">Choose at least one section.</p>}
    </div>
  );
}

export function unionOrder(selected: readonly BackupSection[]): BackupSection[] {
  return BACKUP_SECTION_KEYS.filter((key) => selected.includes(key));
}
