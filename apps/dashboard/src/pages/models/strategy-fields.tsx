import type { Dispatch, SetStateAction } from 'react';
import type { Draft } from '../models-draft';

export function StrategyFields({
  draft,
  setDraft,
}: {
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
}) {
  return (
    <>
      {(draft.strategy === 'smart' ||
        draft.strategy === 'fusion' ||
        draft.strategy === 'router' ||
        draft.strategy === 'phase') && (
        <p
          role="note"
          className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-[11px] text-warning sm:col-span-2"
        >
          {draft.strategy === 'smart'
            ? 'Smart spends one additional billable router turn before each new conversation. Low confidence or a router error keeps the declared target order.'
            : draft.strategy === 'fusion'
              ? 'Fusion spends one billable turn on every enabled target plus one billable judge turn. Panel answers are anonymised as Source N before the judge sees them.'
              : draft.strategy === 'phase'
                ? 'Plan / execute spends no classifier call: the client names the phase and the gateway picks that target. Plan mode uses the strong target; execution uses the fast one.'
                : 'Auto spends one capped brain turn before the answer. The brain sees a compact digest and returns one role id; the specialist writes the answer and owns tools. A tool loop reuses the chosen role instead of asking the brain again.'}
        </p>
      )}
      {draft.strategy === 'smart' && (
        <>
          <label className="block sm:col-span-2">
            <span className="mono-label mb-1.5 block">Router model id</span>
            <input
              value={draft.routerModel}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, routerModel: event.target.value } : current))
              }
              placeholder="openai/gpt-4o-mini"
              className="input font-mono"
            />
            <span className="muted mt-1 block text-[10px]">
              A concrete model the gateway can call. It must not be an <code className="font-mono">oh/</code> id.
            </span>
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Confidence threshold (0–1)</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={draft.confidenceThreshold}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, confidenceThreshold: Number(event.target.value) } : current,
                )
              }
              className="input"
            />
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={draft.sessionSticky}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, sessionSticky: event.target.checked } : current))
              }
            />{' '}
            Sticky per conversation
          </label>
        </>
      )}
      {draft.strategy === 'fusion' && (
        <>
          <label className="block sm:col-span-2">
            <span className="mono-label mb-1.5 block">Judge model id</span>
            <input
              value={draft.judgeModel}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, judgeModel: event.target.value } : current))
              }
              placeholder="openai/gpt-4o-mini"
              className="input font-mono"
            />
            <span className="muted mt-1 block text-[10px]">
              A concrete model that synthesises the panel. It must not be an <code className="font-mono">oh/</code> id.
            </span>
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Quorum</span>
            <input
              type="number"
              min={1}
              value={draft.quorum}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, quorum: Number(event.target.value) } : current))
              }
              className="input"
            />
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Grace after quorum (ms)</span>
            <input
              type="number"
              min={0}
              value={draft.graceMs}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, graceMs: Number(event.target.value) } : current))
              }
              className="input"
            />
          </label>
          <label className="block">
            <span className="mono-label mb-1.5 block">Hard timeout (ms)</span>
            <input
              type="number"
              min={0}
              value={draft.hardTimeoutMs}
              onChange={(event) =>
                setDraft((current) => (current ? { ...current, hardTimeoutMs: Number(event.target.value) } : current))
              }
              className="input"
            />
          </label>
        </>
      )}
    </>
  );
}
