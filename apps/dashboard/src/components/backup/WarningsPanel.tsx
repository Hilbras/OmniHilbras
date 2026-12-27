import { Check, CircleAlert, ShieldAlert } from 'lucide-react';
import type { GatewayBackupIntegrity, GatewayBackupWarning } from '../../lib/gateway/backup';
import { badgeTone } from '../../ui/primitives';

const toneClass = {
  ok: badgeTone.ok,
  warn: badgeTone.warn,
  bad: badgeTone.bad,
  neutral: badgeTone.neutral,
} as const;

/**
 * The honesty strip under a preview: whether the file's checksum verified and every warning the
 * gateway found in it (connections without credentials, roles that will be downgraded, …). Nothing
 * here blocks an import; it tells the person what they are about to merge.
 */
export function WarningsPanel({
  integrity,
  warnings,
}: {
  integrity?: GatewayBackupIntegrity;
  warnings?: GatewayBackupWarning[];
}) {
  const list = warnings ?? [];
  if (!integrity && list.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5 text-[11px]">
      {integrity && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 ${integrity.checksum === 'ok' ? toneClass.ok : integrity.checksum === 'mismatch' ? toneClass.bad : toneClass.neutral}`}
        >
          {integrity.checksum === 'ok' ? (
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>
            {integrity.checksum === 'ok'
              ? `Checksum verified · format ${integrity.formatVersion}`
              : integrity.checksum === 'mismatch'
                ? 'Checksum mismatch — the file is damaged and cannot be imported'
                : 'No checksum — this older backup cannot be checked for damage, only decrypted'}
          </span>
        </div>
      )}
      {list.map((warning) => (
        <div
          key={`${warning.code}:${warning.section}`}
          className={`flex items-start gap-2 rounded-lg border px-3 py-1.5 leading-relaxed ${warning.code === 'manifest-mismatch' ? toneClass.bad : toneClass.warn}`}
        >
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{warning.message}</span>
        </div>
      ))}
    </div>
  );
}
