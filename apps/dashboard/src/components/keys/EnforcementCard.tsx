import { CircleAlert, ShieldCheck } from 'lucide-react';
import { Switch } from '../../ui/Switch';

export function EnforcementCard({
  requireApiKey,
  loading,
  saving,
  loaded,
  activeCount,
  keyCount,
  onToggle,
}: {
  requireApiKey: boolean | null;
  loading: boolean;
  saving: boolean;
  loaded: boolean;
  activeCount: number;
  keyCount: number;
  onToggle: (next: boolean) => void;
}) {
  return (
    <section className="card p-4 sm:p-5" aria-labelledby="enforcement-title">
      <h2 id="enforcement-title" className="text-sm font-semibold">
        Require API key
      </h2>
      <div className="mt-3 flex items-start justify-between gap-4">
        <p className="muted text-xs leading-relaxed">
          When enforcement is on, gateway clients must send a valid key. The dashboard stays exempt so it can keep
          testing models.
        </p>
        <Switch
          checked={requireApiKey === true}
          disabled={saving || requireApiKey === null}
          onChange={(next) => void onToggle(next)}
          label="Require API key"
        />
      </div>
      {requireApiKey === null && (
        <p className="muted mt-3 text-[11px]" role="status">
          {loading
            ? 'Reading this setting from the gateway…'
            : 'The gateway did not answer, so whether keys are required is unknown — and the switch is left alone until it does.'}
        </p>
      )}
      {loaded && requireApiKey === true && keyCount === 0 && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[11px] text-danger">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Enforcement is on and no keys exist, so every gateway client is rejected.
        </p>
      )}
      {loaded && requireApiKey === true && keyCount > 0 && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-gold/25 bg-gold-soft px-3 py-2 text-[11px] text-gold-text">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {activeCount === 0
            ? 'All keys are paused, so no client can authenticate.'
            : 'Clients authenticate with a bearer token on every request.'}
        </p>
      )}
    </section>
  );
}
