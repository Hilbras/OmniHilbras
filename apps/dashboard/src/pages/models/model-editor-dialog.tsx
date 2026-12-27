import { LoaderCircle, Plus, X } from 'lucide-react';
import { type Dispatch, type SetStateAction, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { type Draft, strategies } from '../models-draft';
import { blankTarget } from './draft-helpers';
import { PhaseEditor } from './phase-editor';
import { RouterEditor } from './router-editor';
import { StrategyFields } from './strategy-fields';
import { TargetRows } from './target-rows';

export function ModelEditorDialog({
  draft,
  connections,
  editing,
  saving,
  setDraft,
  onSave,
}: {
  draft: Draft;
  connections: GatewayConnection[];
  editing: boolean;
  saving: boolean;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
  onSave: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = dialogRef.current;
    const focusables = () => [
      ...(panel?.querySelectorAll<HTMLElement>('input, select, textarea, button:not([disabled])') ?? []),
    ];
    // Defer by a frame: React's effect for this component can run before the dialog's children have been
    // committed, and focusing an empty panel leaves the browser on whatever the pointer last touched.
    const frame = requestAnimationFrame(() => panel?.querySelector<HTMLElement>('input')?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDraft(null);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [setDraft]);

  const addTarget = () =>
    setDraft((current) => {
      if (!current) return current;
      return {
        ...current,
        targets: [...current.targets, blankTarget(connections, current.targets.length + 1)],
      };
    });

  return createPortal(
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-black/60 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="model-dialog-title"
    >
      <div className="card dashboard-scroll max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl overflow-y-auto p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Virtual model</p>
            <h2 id="model-dialog-title" className="mt-1 text-lg font-semibold">
              {editing ? 'Edit model' : 'Create model'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setDraft(null)}
            className="muted grid h-8 w-8 place-items-center rounded-lg hover:bg-bg-soft hover:text-text"
            aria-label="Close"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="mono-label mb-1.5 block">Public model id</span>
            <input
              value={draft.id}
              onChange={(event) => setDraft((current) => (current ? { ...current, id: event.target.value } : current))}
              placeholder="oh/chat"
              className="input font-mono"
            />
            <span
              className={`mt-1 block text-[10px] ${draft.id.startsWith('oh/') && draft.id.length > 3 ? 'text-muted' : 'text-danger'}`}
            >
              Must start with <code className="font-mono">oh/</code>. Clients send this exact id.
            </span>
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Display name</span>
            <input
              value={draft.name}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, name: event.target.value } : current))
              }
              placeholder="Chat"
              className="input"
            />
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Strategy</span>
            <select
              value={draft.strategy}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, strategy: event.target.value as Draft['strategy'] } : current,
                )
              }
              className="input"
            >
              {strategies.map((strategy) => (
                <option key={strategy.value} value={strategy.value}>
                  {strategy.label} — {strategy.hint}
                </option>
              ))}
            </select>
          </label>
          <StrategyFields draft={draft} setDraft={setDraft} />
        </div>

        {draft.strategy === 'phase' ? (
          <PhaseEditor draft={draft} connections={connections} setDraft={setDraft} />
        ) : draft.strategy !== 'router' ? (
          <div className="mt-5">
            <div className="flex items-center justify-between">
              <span className="mono-label">Targets</span>
              <button type="button" onClick={addTarget} className="btn-ghost !px-2.5 !py-1.5 !text-[11px]">
                <Plus className="h-3 w-3" aria-hidden="true" />
                Add target
              </button>
            </div>
            <TargetRows
              targets={draft.targets}
              connections={connections}
              onChange={(targets) => setDraft((current) => (current ? { ...current, targets } : current))}
            />
          </div>
        ) : (
          <RouterEditor draft={draft} connections={connections} setDraft={setDraft} />
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, enabled: event.target.checked } : current))
              }
            />{' '}
            Enabled
          </label>
          <div className="flex gap-2">
            <button type="button" onClick={() => setDraft(null)} className="btn-ghost !px-3 !py-2 !text-xs">
              Cancel
            </button>
            <button type="button" onClick={onSave} disabled={saving} className="btn-gold !px-3 !py-2 !text-xs">
              {saving ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}Save model
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
