import { Clock3, KeyRound, LoaderCircle, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { EnabledSwitch } from '../../components/EnabledSwitch';
import type { ProviderRecord } from '../../components/ProviderCard';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';
import { credentialExpiryLabel } from './primitives.tsx';

export function ConnectionRow({
  provider,
  connection,
  healthy,
  pingMs,
  testing,
  onTest,
  onEdit,
  onReconnect,
  onToggleEnabled,
  togglingEnabled,
  onDelete,
  deleting,
}: {
  provider: ProviderRecord;
  connection?: GatewayConnection;
  healthy: boolean;
  pingMs?: number;
  testing: boolean;
  onTest: () => void;
  onEdit?: () => void;
  onReconnect?: () => void;
  onToggleEnabled?: () => void;
  togglingEnabled?: boolean;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  const connectionName = connection?.name ?? provider.name;
  const expiry = credentialExpiryLabel(connection);
  const endpoint = connection?.endpoint ?? provider.endpoint;
  const priority = connection?.priority ?? 1;
  return (
    <div
      data-connection-state={connection ? (connection.enabled ? 'enabled' : 'disabled') : 'unsaved'}
      className={`flex flex-col gap-4 rounded-xl border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between ${connection && !connection.enabled ? 'border-line/40 bg-black/50' : 'border-line bg-bg-soft/55'}`}
    >
      {/* The account's own description is dimmed when it is off — it is still there, and still this
          row, but it is not in play. The switch is left at full contrast, because it is the way back. */}
      <div className={`flex min-w-0 items-start gap-3 ${connection && !connection.enabled ? 'opacity-55' : ''}`}>
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${connection && !connection.enabled ? 'border-line/50 bg-surface/50 text-muted' : badgeTone.ok}`}
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{connectionName} · account</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[9px] ${healthy ? badgeTone.ok : badgeTone.warn}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${healthy ? 'bg-success' : 'bg-gold'}`} />
              {healthy ? 'credential accepted' : 'not checked'}
            </span>
            {connection?.email && (
              <span className="truncate font-mono text-[10px] text-muted" title={connection.email}>
                {connection.email}
              </span>
            )}
            {expiry && (
              <span
                data-credential-state={connection?.credentialState}
                title={
                  connection?.credentialExpiresAt
                    ? `expires ${new Date(connection.credentialExpiresAt).toISOString()}`
                    : undefined
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] ${expiry.tone === 'ok' ? badgeTone.ok : expiry.tone === 'warn' ? badgeTone.warn : badgeTone.bad}`}
              >
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                {expiry.text}
              </span>
            )}
            {pingMs !== undefined && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface px-2 py-0.5 font-mono text-[9px] text-muted">
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                Ping {pingMs} ms
              </span>
            )}
            <span className="rounded-full border border-line-strong px-2 py-0.5 font-mono text-[9px] text-muted">
              {provider.auth}
            </span>
            <span className="font-mono text-[10px] text-muted">priority #{priority}</span>
            {connection && (
              <span className="rounded-full border border-line-strong px-2 py-0.5 font-mono text-[9px] text-muted">
                {connection.modelPolicy === 'free' ? 'free import' : 'all import'}
              </span>
            )}
          </div>
          <p className="muted mt-2 truncate font-mono text-[10px]">{endpoint}</p>
        </div>
      </div>
      <div className="flex flex-wrap shrink-0 items-center gap-2">
        {onReconnect && (
          <button type="button" onClick={onReconnect} className="btn-ghost !px-3 !py-2 !text-xs">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Reconnect
          </button>
        )}
        <button type="button" onClick={() => onTest()} disabled={testing} className="btn-ghost !px-3 !py-2 !text-xs">
          {testing ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {testing ? 'Testing' : 'Test account'}
        </button>
        {/* An auth provider is reconnected, not edited: it holds a session this page never sees, so an
            "Edit" form for it would be a form over a credential the user cannot type. API-key cards keep
            the button, because there the credential *is* the thing being edited. */}
        {onEdit && (
          <button type="button" onClick={onEdit} className="btn-quiet !px-2 !py-2 text-xs">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
        )}
        {/* Forget the account, not just switch it off. Placed beside Edit and deliberately not gold:
            the switch is the reversible action, this one is not. */}
        {connection && onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            aria-busy={deleting}
            aria-label={`Delete the ${connectionName} account`}
            title="Delete this account"
            className="btn-quiet !px-2 !py-2 text-xs text-danger hover:!bg-danger/10"
          >
            {deleting ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
        {/* On the far side of the row from the account's identity, the same place the accounts panel
            puts it. Both surfaces write `PUT /v1/connections/:id/enabled` and both re-read what the
            gateway returns, so neither can hold a state the other does not. */}
        {connection && onToggleEnabled && (
          <EnabledSwitch
            enabled={connection.enabled}
            busy={Boolean(togglingEnabled)}
            onToggle={onToggleEnabled}
            label={connection.enabled ? `Disable ${connectionName}` : `Enable ${connectionName}`}
          />
        )}
      </div>
    </div>
  );
}
