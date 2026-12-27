import { Check, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { copyText } from '../../lib/copyText';

export function CopyButton({ value, label }: { value: string; label: string }) {
  // Three outcomes, not two. `failed` exists because the old fallback for "no clipboard API" was `return` — a button
  // that did nothing at all, silently, which is the same defect as claiming a copy that never happened.
  const [outcome, setOutcome] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (outcome === 'idle') return;
    const timer = window.setTimeout(() => setOutcome('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [outcome]);

  return (
    <button
      type="button"
      onClick={() => {
        void copyText(value).then((ok) => setOutcome(ok ? 'copied' : 'failed'));
      }}
      aria-label={
        outcome === 'copied'
          ? `${label} copied`
          : outcome === 'failed'
            ? `${label} could not be copied`
            : `Copy ${label}`
      }
      title={outcome === 'failed' ? 'The clipboard refused the write. Select the text and copy it by hand.' : undefined}
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg hover:bg-surface-2 ${outcome === 'failed' ? 'text-danger' : 'muted hover:text-gold-text'}`}
    >
      {outcome === 'copied' ? (
        <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
      ) : outcome === 'failed' ? (
        <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}
