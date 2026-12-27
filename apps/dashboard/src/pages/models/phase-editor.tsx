import { Plus } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import type { GatewayConnection } from '../../lib/gatewayClient';
import type { Draft } from '../models-draft';
import { blankTarget } from './draft-helpers';
import { TargetRows } from './target-rows';

export function PhaseEditor({
  draft,
  connections,
  setDraft,
}: {
  draft: Draft;
  connections: GatewayConnection[];
  setDraft: Dispatch<SetStateAction<Draft | null>>;
}) {
  return (
    <>
      <div className="mt-5">
        <div className="flex items-center justify-between">
          <span className="mono-label">Plan phase — strong reasoning</span>
          <button
            type="button"
            onClick={() =>
              setDraft((current) =>
                current
                  ? {
                      ...current,
                      planTargets: [...current.planTargets, blankTarget(connections, current.planTargets.length)],
                    }
                  : current,
              )
            }
            className="btn-ghost !px-2.5 !py-1.5 !text-[11px]"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add target
          </button>
        </div>
        <TargetRows
          targets={draft.planTargets}
          connections={connections}
          onChange={(planTargets) => setDraft((current) => (current ? { ...current, planTargets } : current))}
        />
      </div>
      <div className="mt-5">
        <div className="flex items-center justify-between">
          <span className="mono-label">Execute phase — fast implementation</span>
          <button
            type="button"
            onClick={() =>
              setDraft((current) =>
                current
                  ? {
                      ...current,
                      executeTargets: [
                        ...current.executeTargets,
                        blankTarget(connections, current.executeTargets.length),
                      ],
                    }
                  : current,
              )
            }
            className="btn-ghost !px-2.5 !py-1.5 !text-[11px]"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add target
          </button>
        </div>
        <TargetRows
          targets={draft.executeTargets}
          connections={connections}
          onChange={(executeTargets) => setDraft((current) => (current ? { ...current, executeTargets } : current))}
        />
      </div>
      <label className="mt-3 block">
        <span className="mono-label mb-1.5 block">Default phase</span>
        <select
          value={draft.defaultPhase}
          onChange={(event) =>
            setDraft((current) =>
              current ? { ...current, defaultPhase: event.target.value as 'plan' | 'execute' } : current,
            )
          }
          className="input"
        >
          <option value="execute">Execute</option>
          <option value="plan">Plan</option>
        </select>
        <span className="muted mt-1 block text-[10px]">
          Clients ask for a phase with <code className="font-mono">oh/id:plan</code> /{' '}
          <code className="font-mono">:execute</code> or the <code className="font-mono">x-omnihilbras-phase</code>{' '}
          header. No router call is made; a tool loop reuses the phase it started in.
        </span>
      </label>
    </>
  );
}
