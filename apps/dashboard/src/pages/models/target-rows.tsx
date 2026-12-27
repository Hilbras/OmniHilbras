import { Trash2 } from 'lucide-react';
import type { GatewayConnection } from '../../lib/gatewayClient';
import type { DraftTarget } from '../models-draft';
import { providerLabel } from './model-helpers';

/** One target row editor, shared by the combo list, the brain and every specialist role. */
export function TargetRows({
  targets,
  connections,
  onChange,
}: {
  targets: DraftTarget[];
  connections: GatewayConnection[];
  onChange: (next: DraftTarget[]) => void;
}) {
  return (
    <div className="mt-2 space-y-2">
      {targets.length === 0 && (
        <p className="muted rounded-xl border border-dashed border-line p-4 text-xs">
          No targets. Add one to make this routable.
        </p>
      )}
      {targets.map((target, index) => {
        const connection = connections.find((entry) => entry.id === target.connectionId);
        return (
          <div
            key={index}
            className="grid gap-2 rounded-xl border border-line bg-bg-soft p-3 sm:grid-cols-[1fr_1fr_auto_auto]"
          >
            <label className="block">
              <span className="mono-label mb-1 block text-[9px]">Provider</span>
              <select
                value={target.connectionId}
                onChange={(event) => {
                  const next = connections.find((entry) => entry.id === event.target.value);
                  onChange(
                    targets.map((row, at) =>
                      at === index
                        ? { ...row, connectionId: event.target.value, upstreamModelId: next?.modelIds[0] ?? '' }
                        : row,
                    ),
                  );
                }}
                className="input !py-1.5 !text-xs"
              >
                {connections.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {providerLabel(entry, connections)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mono-label mb-1 block text-[9px]">Upstream model</span>
              <select
                value={target.upstreamModelId}
                onChange={(event) =>
                  onChange(
                    targets.map((row, at) => (at === index ? { ...row, upstreamModelId: event.target.value } : row)),
                  )
                }
                className="input !py-1.5 !text-xs"
              >
                {(connection?.modelIds ?? []).map((modelId) => (
                  <option key={modelId} value={modelId}>
                    {modelId}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mono-label mb-1 block text-[9px]">Priority</span>
              <input
                type="number"
                min={0}
                max={1000}
                value={target.priority}
                onChange={(event) =>
                  onChange(
                    targets.map((row, at) => (at === index ? { ...row, priority: Number(event.target.value) } : row)),
                  )
                }
                className="input !w-20 !py-1.5 !text-xs"
              />
            </label>
            <button
              type="button"
              onClick={() => onChange(targets.filter((_, at) => at !== index))}
              className="muted mt-4 grid h-8 w-8 place-items-center rounded-lg hover:bg-bg hover:text-danger"
              aria-label="Remove target"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
