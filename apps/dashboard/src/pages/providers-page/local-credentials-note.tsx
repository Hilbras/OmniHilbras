import { ShieldCheck } from 'lucide-react';

export function LocalCredentialsNote() {
  return (
    <div className="mt-5 flex flex-col items-start justify-between gap-3 rounded-xl border border-gold/20 bg-gold-soft/45 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-gold-text" aria-hidden="true" />
        <div>
          <p className="text-xs font-semibold">Local credentials stay local.</p>
          <p className="muted mt-1 text-[11px]">
            OpenRouter keys are validated by the loopback gateway and stored in the local encrypted vault.
          </p>
        </div>
      </div>
      <span className="font-mono text-[10px] text-gold-text">BYOK · local mode</span>
    </div>
  );
}
