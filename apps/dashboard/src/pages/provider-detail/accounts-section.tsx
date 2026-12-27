import { ArrowUpRight, RefreshCw, Server } from 'lucide-react';
import type { ProviderRecord } from '../../components/ProviderCard';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { webCookieProviders } from './config';
import { ConnectionRow } from './connection-row';

export function AccountsSection({
  provider,
  connections,
  connectionAdded,
  connectionState,
  connectionProbeResults,
  connectionHealthy,
  connectionPingMs,
  probingConnectionId,
  testing,
  togglingConnectionId,
  deletingConnectionId,
  isOauth,
  oauthFlowAvailable,
  supportsApiKey,
  planned,
  onTest,
  onEditConnection,
  onReconnectAccount,
  onToggleEnabled,
  onDelete,
  onAddConnection,
  onRetryLoad,
}: {
  provider: ProviderRecord;
  connections: GatewayConnection[];
  connectionAdded: boolean;
  connectionState: 'loading' | 'ready' | 'failed';
  connectionProbeResults: Record<string, { healthy: boolean; latencyMs?: number }>;
  connectionHealthy: boolean;
  connectionPingMs: number | undefined;
  probingConnectionId: string | null;
  testing: boolean;
  togglingConnectionId: string | null;
  deletingConnectionId: string | null;
  isOauth: boolean;
  oauthFlowAvailable: boolean;
  supportsApiKey: boolean;
  planned: boolean;
  onTest: (connection: GatewayConnection) => void;
  onEditConnection: (connection: GatewayConnection) => void;
  onReconnectAccount: (connection: GatewayConnection) => void;
  onToggleEnabled: (connection: GatewayConnection) => void;
  onDelete: (connection: GatewayConnection) => void;
  onAddConnection: () => void;
  onRetryLoad: () => void;
}) {
  return (
    <section className="card mt-5 overflow-hidden" aria-labelledby="connections-title">
      <div className="flex flex-col justify-between gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:p-5">
        <div>
          <h2 id="connections-title" className="text-sm font-semibold">
            Accounts
          </h2>
          <p className="muted mt-1 text-xs">
            One row per account. Credentials, endpoint and limits are isolated by account.
          </p>
        </div>
        <span className="rounded-full border border-line bg-bg-soft px-2.5 py-1 font-mono text-[10px] text-muted">
          {connectionState !== 'ready'
            ? 'Unknown'
            : connections.length === 0
              ? 'No account'
              : connections.length === 1
                ? '1 account'
                : `${connections.length} accounts`}
        </span>
      </div>
      <div className="p-4 sm:p-5">
        {connectionAdded ? (
          <div
            className={`flex flex-col gap-3${connections.length > 5 ? ' max-h-[34rem] overflow-y-auto pr-1' : ''}`}
            data-account-scroll={connections.length > 5 ? 'true' : undefined}
          >
            {/* Every connection, not just the first: a provider can hold several accounts, and this
            card used to render one row while its own header counted two. The first is the one the
            page's single-connection panels describe; the rest are listed here so nothing is
            invisible. */}
            {connections.map((item, index) => (
              <ConnectionRow
                key={item.id}
                provider={provider}
                connection={item}
                healthy={connectionProbeResults[item.id]?.healthy ?? (index === 0 ? connectionHealthy : false)}
                pingMs={connectionProbeResults[item.id]?.latencyMs ?? (index === 0 ? connectionPingMs : undefined)}
                testing={probingConnectionId === item.id || testing}
                onTest={() => onTest(item)}
                // Edit targets this row, not "add one": the row a person clicks is the account they
                // mean, and it used to open the add-a-connection dialog instead.
                onEdit={isOauth || webCookieProviders.has(provider.id) ? undefined : () => onEditConnection(item)}
                // A web session is an auth provider too: its credential is a signed-in session, so the
                // action is "connect again", never "edit". Without this, removing Edit would leave such a
                // card with no way to repair a credential at all.
                onReconnect={
                  (isOauth && oauthFlowAvailable) || webCookieProviders.has(provider.id)
                    ? () => onReconnectAccount(item)
                    : undefined
                }
                onToggleEnabled={() => onToggleEnabled(item)}
                togglingEnabled={togglingConnectionId === item.id}
                onDelete={() => onDelete(item)}
                deleting={deletingConnectionId === item.id}
              />
            ))}
          </div>
        ) : connectionState === 'ready' ? (
          <div className="flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed border-line-strong p-6 text-center sm:flex-row sm:text-left">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gold/25 bg-gold-soft text-gold-text">
                <Server className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-semibold">No account yet</p>
                <p className="muted mt-1 text-xs">
                  {planned
                    ? provider.unavailableReason
                    : isOauth
                      ? oauthFlowAvailable
                        ? supportsApiKey
                          ? 'Sign in, or use an API key — both connect this provider.'
                          : 'Sign in to finish connecting this provider.'
                        : 'Sign-in for this provider is not available yet.'
                      : 'Add an API key or point OmniHilbras at a local endpoint.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onAddConnection}
              disabled={!oauthFlowAvailable || planned}
              title={
                planned
                  ? provider.unavailableReason
                  : !oauthFlowAvailable
                    ? `${provider.name} sign-in is not available yet.`
                    : undefined
              }
              className="btn-gold !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              Add account <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed border-line-strong p-6 text-center sm:flex-row sm:text-left">
            <div className="flex items-start gap-3">
              <span
                className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gold/25 bg-gold-soft text-gold-text ${connectionState === 'loading' ? 'animate-pulse' : ''}`}
              >
                <Server className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-semibold">
                  {connectionState === 'loading' ? 'Checking the gateway' : "Couldn't read the gateway"}
                </p>
                <p className="muted mt-1 text-xs">
                  {connectionState === 'loading'
                    ? 'Asking which accounts are saved. This is usually instant.'
                    : `OmniHilbras asked the local gateway which accounts are saved and did not get an answer, so it does not yet know whether ${provider.name} is connected. Nothing has been changed.`}
                </p>
              </div>
            </div>
            {connectionState === 'failed' && (
              <button type="button" onClick={onRetryLoad} className="btn-gold !px-3 !py-2 !text-xs">
                Try again <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
