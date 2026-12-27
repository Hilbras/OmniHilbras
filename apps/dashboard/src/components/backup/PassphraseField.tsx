import { Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';

/**
 * A passphrase field with a show/hide control.
 *
 * Revealing lets a person check a typo before an action that cannot be undone, and lets them paste
 * from a password manager without guessing whether the paste landed (OWASP recommends allowing
 * paste in password fields). It is per-field so revealing the export passphrase does not reveal the
 * import passphrase too.
 */
export function PassphraseField({
  label,
  value,
  onChange,
  placeholder,
  autoComplete = 'off',
  disabled,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="text-xs font-medium">
      <label htmlFor={id}>{label}</label>
      <div className="relative mt-1">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          disabled={disabled}
          spellCheck={false}
          className="input !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !pr-10 !text-xs"
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          disabled={disabled}
          className="muted absolute right-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md hover:bg-bg-soft hover:text-text disabled:opacity-40"
        >
          {visible ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
      {hint && <p className="muted mt-1 text-[11px] font-normal leading-relaxed">{hint}</p>}
    </div>
  );
}
