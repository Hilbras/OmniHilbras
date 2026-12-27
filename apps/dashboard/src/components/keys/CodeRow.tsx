import { CopyButton } from './CopyButton';

export function CodeRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-bg-soft/60 px-3 py-2">
      <span className="mono-label shrink-0">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-text">{value}</code>
      <CopyButton value={value} label={label} />
    </div>
  );
}
