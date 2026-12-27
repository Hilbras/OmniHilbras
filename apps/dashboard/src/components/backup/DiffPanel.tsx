import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { GatewayBackupDiff, GatewayBackupDiffSection } from '../../lib/gateway/backup';

const OUTCOME_CLASS = {
  added: 'text-success',
  updated: 'text-gold-text',
  skipped: 'text-muted',
} as const;

const OUTCOME_ICON = {
  added: ArrowUpRight,
  updated: ArrowDownRight,
  skipped: Minus,
} as const;

/**
 * The dry-run report: what each section would add, refresh or leave alone. A section with rows to
 * add is expanded; a section where everything is already here stays a single quiet line.
 */
export function DiffPanel({ diff }: { diff: GatewayBackupDiff }) {
  const sections = Object.entries(diff.sections).filter(
    (entry): entry is [string, GatewayBackupDiffSection] => entry[1].added + entry[1].skipped + entry[1].updated > 0,
  );
  return (
    <div className="mt-3 rounded-lg border border-line bg-bg-soft/60 p-3 text-[11px]" aria-live="polite">
      <p className="font-semibold">
        {diff.isNoop
          ? 'Nothing would change — every record in this file is already in this workspace'
          : `Import would add ${diff.totals.added.toLocaleString()} record${diff.totals.added === 1 ? '' : 's'}${
              diff.totals.updated > 0
                ? `, refresh ${diff.totals.updated.toLocaleString()} account${diff.totals.updated === 1 ? '' : 's'}`
                : ''
            }`}
        {diff.totals.skipped > 0 && (
          <span className="muted font-normal">
            {' '}
            · {diff.totals.skipped.toLocaleString()} already here and kept unchanged
          </span>
        )}
      </p>
      {sections.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {sections.map(([key, section]) => {
            const shown = section.items.filter((item) => item.outcome !== 'skipped').slice(0, 8);
            return (
              <div key={key}>
                <p className="font-mono text-[10px]">
                  <span className="text-text">{section.label}</span>{' '}
                  <span className={section.added > 0 ? OUTCOME_CLASS.added : 'text-muted'}>+{section.added}</span>
                  {section.updated > 0 && <span className={OUTCOME_CLASS.updated}> ~{section.updated}</span>}
                  {section.skipped > 0 && <span className="text-muted"> ={section.skipped}</span>}
                </p>
                {shown.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5 pl-2.5">
                    {shown.map((item, index) => {
                      const Icon = OUTCOME_ICON[item.outcome];
                      return (
                        <li
                          key={`${item.identity}:${index}`}
                          className={`flex items-start gap-1.5 font-mono text-[10px] ${OUTCOME_CLASS[item.outcome]}`}
                        >
                          <Icon className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="break-all">{item.name || item.identity}</span>
                        </li>
                      );
                    })}
                    {(section.truncated || section.items.filter((item) => item.outcome !== 'skipped').length > 8) && (
                      <li className="muted text-[10px]">
                        …and {Math.max(0, section.added + section.updated - shown.length).toLocaleString()} more
                      </li>
                    )}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
