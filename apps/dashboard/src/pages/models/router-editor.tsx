import { Plus, Trash2 } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import type { GatewayConnection } from '../../lib/gatewayClient';
import type { Draft, DraftRole } from '../models-draft';
import { blankTarget } from './draft-helpers';
import { TargetRows } from './target-rows';

export function RouterEditor({
  draft,
  connections,
  setDraft,
}: {
  draft: Draft;
  connections: GatewayConnection[];
  setDraft: Dispatch<SetStateAction<Draft | null>>;
}) {
  const addBrainTarget = () =>
    setDraft((current) =>
      current
        ? {
            ...current,
            brainTargets: [...current.brainTargets, blankTarget(connections, current.brainTargets.length)],
          }
        : current,
    );

  const addRole = () =>
    setDraft((current) => {
      if (!current) return current;
      return {
        ...current,
        roles: [
          ...current.roles,
          {
            id: `role${current.roles.length + 1}`,
            label: 'Specialist',
            description: '',
            enabled: true,
            targets: [blankTarget(connections, 0)],
          },
        ],
      };
    });

  const patchRole = (index: number, patch: Partial<DraftRole>) =>
    setDraft((current) =>
      current
        ? { ...current, roles: current.roles.map((role, at) => (at === index ? { ...role, ...patch } : role)) }
        : current,
    );

  return (
    <>
      <div className="mt-5">
        <div className="flex items-center justify-between">
          <span className="mono-label">Brain — routes, does not write</span>
          <button type="button" onClick={addBrainTarget} className="btn-ghost !px-2.5 !py-1.5 !text-[11px]">
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add brain target
          </button>
        </div>
        <TargetRows
          targets={draft.brainTargets}
          connections={connections}
          onChange={(brainTargets) => setDraft((current) => (current ? { ...current, brainTargets } : current))}
        />
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mono-label mb-1.5 block">Brain answer cap (tokens)</span>
            <input
              type="number"
              min={32}
              max={1024}
              value={draft.brainMaxTokens}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, brainMaxTokens: Number(event.target.value) } : current))
              }
              className="input"
            />
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Digest limit (characters)</span>
            <input
              type="number"
              min={1000}
              max={20000}
              value={draft.digestMaxChars}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, digestMaxChars: Number(event.target.value) } : current))
              }
              className="input"
            />
          </label>
        </div>
        <p className="muted mt-2 text-[10px]">
          The brain sees a compact digest, never the tool transcript, and answers with one role id. That is where the
          token saving comes from.
        </p>
      </div>

      <div className="mt-5">
        <div className="flex items-center justify-between">
          <span className="mono-label">Specialists</span>
          <button type="button" onClick={addRole} className="btn-ghost !px-2.5 !py-1.5 !text-[11px]">
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add specialist
          </button>
        </div>
        <div className="mt-2 space-y-3">
          {draft.roles.map((role, index) => (
            <div key={index} className="rounded-xl border border-line bg-bg-soft p-3">
              <div className="grid gap-2 sm:grid-cols-[140px_1fr_auto_auto]">
                <label className="block">
                  <span className="mono-label mb-1 block text-[9px]">Role id</span>
                  <input
                    value={role.id}
                    onChange={(event) => patchRole(index, { id: event.target.value.toLowerCase() })}
                    placeholder="coder"
                    className="input font-mono !py-1.5 !text-xs"
                  />
                </label>
                <label className="block">
                  <span className="mono-label mb-1 block text-[9px]">Label</span>
                  <input
                    value={role.label}
                    onChange={(event) => patchRole(index, { label: event.target.value })}
                    placeholder="Coding writer"
                    className="input !py-1.5 !text-xs"
                  />
                </label>
                <label className="flex items-center gap-2 self-end pb-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={role.enabled}
                    onChange={(event) => patchRole(index, { enabled: event.target.checked })}
                  />
                  Enabled
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            roles: current.roles.filter((_, at) => at !== index),
                            ...(current.defaultRole === role.id ? { defaultRole: '' } : {}),
                          }
                        : current,
                    )
                  }
                  className="muted mt-4 grid h-8 w-8 place-items-center rounded-lg hover:bg-bg hover:text-danger"
                  aria-label="Remove specialist"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <label className="mt-2 block">
                <span className="mono-label mb-1 block text-[9px]">When should the brain pick it?</span>
                <input
                  value={role.description}
                  onChange={(event) => patchRole(index, { description: event.target.value })}
                  placeholder="Writes, edits and debugs code."
                  className="input !py-1.5 !text-xs"
                />
              </label>
              <div className="mt-3 flex items-center justify-between">
                <span className="mono-label">Targets</span>
                <button
                  type="button"
                  onClick={() =>
                    patchRole(index, { targets: [...role.targets, blankTarget(connections, role.targets.length)] })
                  }
                  className="btn-ghost !px-2.5 !py-1.5 !text-[11px]"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  Add target
                </button>
              </div>
              <TargetRows
                targets={role.targets}
                connections={connections}
                onChange={(targets) => patchRole(index, { targets })}
              />
            </div>
          ))}
        </div>
        <label className="mt-3 block">
          <span className="mono-label mb-1.5 block">Default role</span>
          <select
            value={draft.defaultRole}
            onChange={(event) =>
              setDraft((current) => (current ? { ...current, defaultRole: event.target.value } : current))
            }
            className="input"
          >
            <option value="">First enabled specialist</option>
            {draft.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.label} ({role.id})
              </option>
            ))}
          </select>
          <span className="muted mt-1 block text-[10px]">
            Used when the brain fails, the answer is invalid, or the request is a tool-loop continuation. A tool loop
            reuses the first chosen specialist instead of asking again.
          </span>
        </label>
      </div>
    </>
  );
}
