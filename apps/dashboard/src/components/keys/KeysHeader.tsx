import { Plus, RefreshCw } from 'lucide-react';

export function KeysHeader({
  loading,
  onRefresh,
  onCreate,
}: {
  loading: boolean;
  onRefresh: () => void;
  onCreate: () => void;
}) {
  return (
    <div className="mb-6 flex flex-col justify-between gap-5 sm:mb-8 sm:flex-row sm:items-end">
      <div>
        <span className="eyebrow">
          <span className="eyebrow-dot" aria-hidden="true" />
          Access control
        </span>
        <h2 className="mt-4 text-2xl font-semibold tracking-[-0.035em] sm:text-3xl">Keys for your clients.</h2>
        <p className="muted mt-2 max-w-xl text-sm leading-relaxed">
          Create a key for every tool that talks to this gateway. Secrets are shown once, then only a hash is kept on
          disk.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onRefresh()}
          disabled={loading}
          className="btn-ghost !px-3 !py-2.5 !text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
        <button type="button" onClick={() => onCreate()} className="btn-gold !px-3 !py-2.5 !text-xs">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Create key
        </button>
      </div>
    </div>
  );
}
