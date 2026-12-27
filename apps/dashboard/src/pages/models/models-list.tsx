import { Boxes, Plus } from 'lucide-react';
import type { GatewayConnection, GatewayRoutingState, GatewayVirtualModel } from '../../lib/gatewayClient';
import { Skeleton, SkeletonText } from '../../ui/Skeleton';
import { ModelCard } from './model-card';

export function ModelsList({
  loading,
  models,
  connections,
  connectionById,
  routing,
  busyId,
  testingId,
  probes,
  onCreate,
  onToggle,
  onTest,
  onEdit,
  onRemove,
}: {
  loading: boolean;
  models: GatewayVirtualModel[];
  connections: GatewayConnection[];
  connectionById: Map<string, GatewayConnection>;
  routing?: GatewayRoutingState;
  busyId?: string;
  testingId?: string;
  probes: Record<string, { ok: boolean; text: string }>;
  onCreate: () => void;
  onToggle: (model: GatewayVirtualModel) => void;
  onTest: (model: GatewayVirtualModel) => void;
  onEdit: (model: GatewayVirtualModel) => void;
  onRemove: (model: GatewayVirtualModel) => void;
}) {
  if (loading && models.length === 0) {
    return (
      <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="card space-y-3 p-4">
            <div className="flex items-center gap-2">
              <Skeleton className="h-5 w-5 rounded-full" />
              <Skeleton className="h-4 w-36 max-w-[60%]" />
              <Skeleton className="ml-auto h-3 w-16" />
            </div>
            <SkeletonText lines={3} />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if (models.length === 0) {
    return (
      <div className="card mt-6 flex flex-col items-center px-6 py-14 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-2xl border border-gold/25 bg-gold-soft text-gold-text">
          <Boxes className="h-5 w-5" aria-hidden="true" />
        </span>
        <h2 className="mt-4 text-sm font-semibold">No virtual models yet</h2>
        <p className="muted mt-1.5 max-w-md text-xs leading-relaxed">
          A virtual model is a public <code className="font-mono">oh/</code> id with one or more saved account/model
          targets. It is how one model name can route across providers.
        </p>
        <button
          type="button"
          onClick={onCreate}
          disabled={connections.length === 0}
          className="btn-gold mt-5 !px-3.5 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Create model
        </button>
        {connections.length === 0 && <p className="muted mt-3 text-[11px]">Connect a provider first.</p>}
      </div>
    );
  }

  return (
    <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {models.map((model) => (
        <ModelCard
          key={model.id}
          model={model}
          connections={connections}
          connectionById={connectionById}
          routing={routing}
          busy={busyId === model.id}
          testing={testingId === model.id}
          probe={probes[model.id]}
          onToggle={onToggle}
          onTest={onTest}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}
