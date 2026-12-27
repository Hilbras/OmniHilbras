import { LoaderCircle, Pencil, Play, Trash2 } from 'lucide-react';
import type { GatewayConnection, GatewayRoutingState, GatewayVirtualModel } from '../../lib/gatewayClient';
import { strategies } from '../models-draft';
import { providerLabel, statusFor, toneClass } from './model-helpers';

export function ModelCard({
  model,
  connections,
  connectionById,
  routing,
  busy,
  testing,
  probe,
  onToggle,
  onTest,
  onEdit,
  onRemove,
}: {
  model: GatewayVirtualModel;
  connections: GatewayConnection[];
  connectionById: Map<string, GatewayConnection>;
  routing?: GatewayRoutingState;
  busy: boolean;
  testing: boolean;
  probe?: { ok: boolean; text: string };
  onToggle: (model: GatewayVirtualModel) => void;
  onTest: (model: GatewayVirtualModel) => void;
  onEdit: (model: GatewayVirtualModel) => void;
  onRemove: (model: GatewayVirtualModel) => void;
}) {
  return (
    <article className={`card flex flex-col p-5 ${model.enabled ? '' : 'opacity-70'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-semibold text-gold-text">{model.id}</p>
          <p className="muted mt-1 truncate text-xs">{model.name}</p>
        </div>
        <button
          type="button"
          onClick={() => onToggle(model)}
          disabled={busy}
          aria-pressed={model.enabled}
          aria-label={`${model.enabled ? 'Disable' : 'Enable'} ${model.id}`}
          className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors ${model.enabled ? 'border-gold bg-gold' : 'border-line bg-bg-soft'}`}
        >
          <span
            className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-bg transition-all ${model.enabled ? 'left-[18px]' : 'left-0.5'}`}
          />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <span className="rounded-full border border-line bg-bg-soft px-2 py-0.5 font-mono text-[10px] text-muted">
          {strategies.find((strategy) => strategy.value === model.strategy)?.label ?? model.strategy}
        </span>
        <span className="rounded-full border border-line bg-bg-soft px-2 py-0.5 font-mono text-[10px] text-muted">
          {model.strategy === 'router'
            ? `${(model.roles ?? []).filter((role) => role.enabled).length} specialists · ${
                model.brain?.targets.length ?? 0
              } brain`
            : model.strategy === 'phase'
              ? `${model.phases?.plan.length ?? 0} plan · ${model.phases?.execute.length ?? 0} execute`
              : `${model.targets.filter((target) => target.enabled).length} targets`}
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${model.enabled ? 'border-success/25 bg-success/10 text-success' : 'border-line bg-bg-soft text-muted'}`}
        >
          {model.enabled ? 'active' : 'disabled'}
        </span>
      </div>
      <ul className="mt-4 flex-1 space-y-2">
        {model.targets.map((target, index) => (
          <li
            key={`${target.connectionId}-${target.upstreamModelId}-${index}`}
            className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg-soft px-2.5 py-2 font-mono text-[10px]"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {connectionById.has(target.connectionId)
                  ? providerLabel(connectionById.get(target.connectionId)!, connections)
                  : target.connectionId}
              </span>
              <span className="muted block truncate">{target.upstreamModelId}</span>
            </span>
            {(() => {
              const status = statusFor(target.connectionId, routing);
              return (
                <span
                  className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] ${toneClass(status.tone)}`}
                  title="Live routing state for this account"
                >
                  {status.label}
                </span>
              );
            })()}
          </li>
        ))}
      </ul>
      {probe && (
        <p
          className={`mt-3 rounded-lg border px-2.5 py-2 text-[10px] leading-relaxed ${probe.ok ? 'border-line bg-bg-soft text-muted' : 'border-danger/30 bg-danger/10 text-danger'}`}
        >
          {probe.text}
        </p>
      )}
      <div className="mt-4 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => onTest(model)}
          disabled={busy || testing || !model.enabled}
          title={
            model.enabled
              ? 'Sends one real turn through this combo and names the member that answers. A few tokens, billed to that member.'
              : 'Enable this model to test it.'
          }
          className="btn-ghost !px-2.5 !py-1.5 !text-[11px]"
        >
          {testing ? (
            <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="h-3 w-3" aria-hidden="true" />
          )}
          {testing ? 'Testing' : 'Test'}
        </button>
        <button
          type="button"
          onClick={() => onEdit(model)}
          disabled={busy}
          className="btn-ghost !px-2.5 !py-1.5 !text-[11px]"
        >
          <Pencil className="h-3 w-3" aria-hidden="true" />
          Edit
        </button>
        <button
          type="button"
          onClick={() => onRemove(model)}
          disabled={busy}
          className="btn-ghost !px-2.5 !py-1.5 !text-[11px] text-danger"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          Delete
        </button>
      </div>
    </article>
  );
}
