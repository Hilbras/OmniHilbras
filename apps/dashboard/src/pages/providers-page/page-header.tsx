import { Plus, RefreshCw } from 'lucide-react';

export function ProvidersPageHeader({
  testingAll,
  onTestAll,
  onAdd,
}: {
  testingAll: boolean;
  onTestAll: () => void;
  onAdd: () => void;
}) {
  return (
    <div className="mb-6 flex flex-col justify-between gap-5 sm:mb-8 sm:flex-row sm:items-end">
      <div>
        <span className="eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          Provider control plane
        </span>
        <h2 className="mt-4 text-2xl font-semibold tracking-[-0.035em] sm:text-3xl">Your provider layer.</h2>
        <p className="muted mt-2 max-w-xl text-sm leading-relaxed">
          Bring every model provider behind one route. Credentials stay in your local workspace while OmniHilbras
          handles selection and fallback.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={onTestAll} disabled={testingAll} className="btn-ghost !px-3 !py-2.5 !text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${testingAll ? 'animate-spin' : ''}`} aria-hidden="true" />
          {testingAll ? 'Testing' : 'Test all'}
        </button>
        <button type="button" onClick={onAdd} className="btn-gold !px-3 !py-2.5 !text-xs">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add provider
        </button>
      </div>
    </div>
  );
}
