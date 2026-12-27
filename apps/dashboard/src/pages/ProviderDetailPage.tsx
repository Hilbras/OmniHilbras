import { useEffect, useMemo, useRef, useState } from 'react';
import { ProviderAccountsPanel } from '../components/ProviderAccountsPanel';
import type { ProviderRecord } from '../components/ProviderCard';
import { ProviderPlayground } from '../components/ProviderPlayground';
import { useToast } from '../components/Toast';
import { AccountsSection } from './provider-detail/accounts-section';
import { webCookieProviders } from './provider-detail/config';
import { ModelsSection } from './provider-detail/models-section';
import { OpencodeRuntimeCard } from './provider-detail/opencode-card';
import { ProviderDialogs } from './provider-detail/provider-dialogs';
import { ProviderHero } from './provider-detail/provider-hero';
import { RoutingPolicySection } from './provider-detail/routing-policy-section';
import { StatsGrid } from './provider-detail/stats-grid';
import { UsageTab } from './provider-detail/usage-tab';
import { useProviderActions } from './provider-detail/use-provider-actions';
import { useProviderConnections } from './provider-detail/use-provider-connections';
import { useProviderDialogs } from './provider-detail/use-provider-dialogs';
import { useProviderModels } from './provider-detail/use-provider-models';

export function ProviderDetailContent({
  provider,
  tab = 'overview',
}: {
  provider: ProviderRecord;
  tab?: 'overview' | 'usage';
}) {
  const { notify } = useToast();

  /**
   * Every outcome of an action is a notification, not a strip in the page.
   *
   * Kept as a named function rather than replacing 20 call sites: the *shape* of the call is right —
   * message plus tone — and only the destination changed, from local state to the app's toast viewport.
   */
  function flash(message: string, tone: 'success' | 'error' = 'success') {
    notify(message, tone);
  }

  const [testingConnection, setTestingConnection] = useState(false);
  const scrollAnchorRef = useRef<number | null>(null);

  const connectionData = useProviderConnections(provider);
  const {
    connection,
    setConnection,
    connections,
    setConnections,
    connectionAdded,
    setConnectionAdded,
    connectionState,
    connectionHealthy,
    setConnectionHealthy,
    connectionVerified,
    setConnectionVerified,
    connectionPingMs,
    setConnectionPingMs,
    connectionProbeResults,
    setConnectionProbeResults,
    routingState,
    setRoutingState,
    loadConnection,
    latencyByConnection,
    meta,
  } = connectionData;

  const dialogs = useProviderDialogs({ provider, connection, connections, flash });

  /** Which account the Usage tab is filtered to; undefined means every account of the provider. */
  const [usageConnectionId, setUsageConnectionId] = useState<string | undefined>();
  /**
   * Start the Usage tab on the first account when one exists, so its allowance is visible without a
   * second click. "All accounts" remains selectable and still hides the per-account allowance.
   */
  useEffect(() => {
    setUsageConnectionId((current) => current ?? (connections[0]?.id as string | undefined));
  }, [connections]);
  useEffect(() => {
    setUsageConnectionId(connection?.id);
  }, [connection?.id]);

  const activeConnectionCount = useMemo(() => connections.filter((item) => item.enabled).length, [connections]);

  const models = useProviderModels({
    provider,
    connection,
    connections,
    setConnection,
    loadConnection,
    testingConnection,
    flash,
    scrollAnchorRef,
    connectionPingMs,
  });

  const actions = useProviderActions({
    provider,
    connection,
    connections,
    setConnection,
    setConnections,
    setConnectionAdded,
    setConnectionHealthy,
    setConnectionVerified,
    setConnectionPingMs,
    setConnectionProbeResults,
    routingState,
    setRoutingState,
    loadConnection,
    setAddOpen: dialogs.setAddOpen,
    testing: models.testing,
    testingConnection,
    setTestingConnection,
    scrollAnchorRef,
    flash,
  });

  return (
    <>
      <ProviderHero
        provider={provider}
        tab={tab}
        meta={meta}
        connection={connection}
        refreshingModels={actions.refreshingModels}
        testingConnection={testingConnection}
        testing={models.testing}
        connectionsCount={connections.length}
        oauthFlowAvailable={dialogs.oauthFlowAvailable}
        planned={dialogs.planned}
        onRefreshModels={actions.refreshModels}
        onTestConnection={() => void actions.testConnection()}
        onAddConnection={dialogs.openAddConnection}
      />
      {tab === 'usage' ? (
        /*
          The filter follows the **connection**, not the card. For an ordinary card those are the same id; for
          a card that deliberately shares another account (`connectionProviderId`) the gateway records usage
          under the owner, and filtering by the card would show an empty tab. ClinePass no longer shares —
          it has its own connection — so this is the general rule rather than a workaround for one card.
        */
        <UsageTab
          providerId={connection?.providerId ?? provider.connectionProviderId ?? provider.id}
          connections={connections}
          usageConnectionId={usageConnectionId}
          onUsageConnectionChange={setUsageConnectionId}
        />
      ) : (
        <>
          <StatsGrid
            connectionState={connectionState}
            activeConnectionCount={activeConnectionCount}
            connectionsCount={connections.length}
            connectionAdded={connectionAdded}
            allModelsCount={models.allModels.length}
            connectionPingMs={connectionPingMs}
            connectionHealthy={connectionHealthy}
            providerLatency={provider.latency}
            connectionVerified={connectionVerified}
          />

          {provider.id === 'opencode-console' && <OpencodeRuntimeCard />}

          <AccountsSection
            provider={provider}
            connections={connections}
            connectionAdded={connectionAdded}
            connectionState={connectionState}
            connectionProbeResults={connectionProbeResults}
            connectionHealthy={connectionHealthy}
            connectionPingMs={connectionPingMs}
            probingConnectionId={actions.probingConnectionId}
            testing={models.testing}
            togglingConnectionId={actions.togglingConnectionId}
            deletingConnectionId={actions.deletingConnectionId}
            isOauth={dialogs.isOauth}
            oauthFlowAvailable={dialogs.oauthFlowAvailable}
            supportsApiKey={dialogs.supportsApiKey}
            planned={dialogs.planned}
            onTest={(row) => void actions.testConnection(row)}
            onEditConnection={dialogs.openEditConnection}
            onReconnectAccount={dialogs.reconnectAccount}
            onToggleEnabled={(row) => void actions.toggleConnectionEnabled(row)}
            onDelete={(row) => void actions.deleteConnection(row)}
            onAddConnection={dialogs.openAddConnection}
            onRetryLoad={loadConnection}
          />

          <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.25fr)_minmax(300px,0.75fr)]">
            <ModelsSection provider={provider} models={models} testingConnection={testingConnection} />
            <RoutingPolicySection
              provider={provider}
              connection={connection}
              routingState={routingState}
              onSaveResilience={actions.saveResilience}
              onSaveStrategy={actions.saveStrategy}
            />
          </div>

          <ProviderAccountsPanel
            connections={connections}
            providerName={provider.name}
            onSaved={loadConnection}
            // Not offered for a web-cookie provider: its connection is an exported session, so an "edit"
            // would have to re-paste one — which the connect dialog next to the row already does.
            {...(webCookieProviders.has(provider.id) ? {} : { onEdit: dialogs.openEditConnection })}
            latencyByConnection={latencyByConnection}
            // Offered only where the connect dialog can carry it: an OAuth flow with a served start route.
            {...(dialogs.isOauth && dialogs.oauthFlowAvailable
              ? {
                  onAddAccount: () => {
                    dialogs.setAddAccountOpen(true);
                    dialogs.openAddConnection();
                  },
                }
              : {})}
          />

          <section id="endpoint" className="card mt-4 p-3.5 sm:mt-5 sm:p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-semibold">Endpoint details</h2>
                <p className="muted mt-1 text-xs">The base URL OmniHilbras will use for this provider.</p>
              </div>
              <code className="max-w-full overflow-x-auto rounded-lg border border-line bg-bg-soft px-3 py-2 font-mono text-[11px] text-muted sm:max-w-[420px]">
                {connection?.endpoint ?? provider.endpoint}
              </code>
            </div>
          </section>
        </>
      )}
      {/* Last on the page, after everything that establishes the connection. The point of this
          one is to be reached *after* connecting, so it explains rather than offering a control
          that can only fail — and when a provider is not connected the chat is exactly the
          thing a person wants to be able to skip. */}
      <ProviderPlayground provider={provider} connection={connection} />
      <ProviderDialogs
        provider={provider}
        connection={connection}
        dialogs={dialogs}
        onAddConnection={actions.handleAddConnection}
        onAddConnections={actions.handleAddConnections}
        onOauthConnected={actions.handleOauthConnected}
      />
    </>
  );
}
