import { Check, CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { badgeTone } from '../../ui/primitives';

export type NoticeTone = 'ok' | 'error' | 'info';

/** One status line, always rendered where the action that caused it is. */
export function Notice({ tone, children, hint }: { tone: NoticeTone; children: ReactNode; hint?: string | undefined }) {
  const toneClass = tone === 'ok' ? badgeTone.ok : tone === 'error' ? badgeTone.bad : badgeTone.neutral;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] leading-relaxed ${toneClass}`}
    >
      {tone === 'ok' ? (
        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : tone === 'error' ? (
        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : null}
      <span>
        {children}
        {hint && <span className="mt-1 block opacity-80">{hint}</span>}
      </span>
    </div>
  );
}
