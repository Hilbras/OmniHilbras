import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useState } from 'react';
import type { NewProvider } from '../../components/AddProviderModal';
import type { ProviderRecord } from '../../components/ProviderCard';
import { getProviderById } from '../../data/providers';
import {
  deleteGatewayConnection,
  type GatewayConnection,
  type GatewayProviderStrategy,
  type GatewayResilience,
  getGatewayProviderHealth,
  getGatewayRoutingState,
  listGatewayConnections,
  probeGatewayConnection,
  refreshGatewayConnectionModels,
  saveGatewayConnectionDetailed,
  saveOpenRouterConnection,
  setGatewayConnectionEnabled,
  updateGatewayConnectionResilience,
  updateGatewayProviderStrategy,
} from '../../lib/gatewayClient';
import type { ProviderConnectionsState } from './use-provider-connections';
import type { ProviderDialogsState } from './use-provider-dialogs';

export function useProviderActions({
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
  setAddOpen,
  testing,
  testingConnection,
  setTestingConnection,
  scrollAnchorRef,
  flash,
}: {
  provider: ProviderRecord;
  connection: GatewayConnection | undefined;
  connections: GatewayConnection[];
  setConnection: ProviderConnectionsState['setConnection'];
  setConnections: ProviderConnectionsState['setConnections'];
  setConnectionAdded: ProviderConnectionsState['setConnectionAdded'];
  setConnectionHealthy: ProviderConnectionsState['setConnectionHealthy'];
  setConnectionVerified: ProviderConnectionsState['setConnectionVerified'];
  setConnectionPingMs: ProviderConnectionsState['setConnectionPingMs'];
  setConnectionProbeResults: ProviderConnectionsState['setConnectionProbeResults'];
  routingState: ProviderConnectionsState['routingState'];
  setRoutingState: ProviderConnectionsState['setRoutingState'];
  loadConnection: ProviderConnectionsState['loadConnection'];
  setAddOpen: ProviderDialogsState['setAddOpen'];
  testing: boolean;
  testingConnection: boolean;
  setTestingConnection: Dispatch<SetStateAction<boolean>>;
  scrollAnchorRef: { current: number | null };
  flash: (message: string, tone?: 'success' | 'error') => void;
}) {
  const [refreshingModels, setRefreshingModels] = useState(false);
  /** Which row is being probed, so the spinner appears on the row that was clicked and nowhere else. */
  const [probingConnectionId, setProbingConnectionId] = useState<string | null>(null);
  /** Which row's enable/disable call is in flight, for the same reason. */
  const [togglingConnectionId, setTogglingConnectionId] = useState<string | null>(null);
  const [deletingConnectionId, setDeletingConnectionId] = useState<string | null>(null);

  /**
   * Shared by every OAuth dialog.
   *
   * The gateway is the source of truth for a connection record, so the authoritative one
   * is read back rather than trusting whatever shape the sign-in handed over. A partial
   * record here used to reach the resilience panel and blank the page.
   */
  const handleOauthConnected = useCallback(
    async (saved: GatewayConnection) => {
      // Re-read the whole list, not a single find: an add-account sign-in just landed **beside** the
      // first connection, and the accounts panel only updates when the plural state does. The
      // singular state targets the connection that was just saved.
      const ownId = provider.catalogId ?? provider.id;
      const owner = provider.connectionProviderId ?? ownId;
      const list = await listGatewayConnections(undefined, { meta: true })
        .then((all) => {
          const own = all.filter((item) => item.providerId === ownId && item.hasCredential);
          return own.length > 0 ? own : all.filter((item) => item.providerId === owner && item.hasCredential);
        })
        .catch(() => undefined);
      if (list) setConnections(list);
      const next = list?.find((item) => item.id === saved.id) ?? saved;
      setConnection(next);
      setConnectionAdded(true);
      setConnectionHealthy(false);
      setConnectionVerified(undefined);
      flash(`Signed in to ${next.name} with ${next.modelIds.length} models.`);
      void getGatewayRoutingState()
        .then(setRoutingState)
        .catch(() => undefined);
    },
    [provider.connectionProviderId, provider.catalogId, provider.id],
  );

  async function testConnection(target?: GatewayConnection) {
    if (testingConnection || testing) return;
    scrollAnchorRef.current = window.scrollY;
    setTestingConnection(true);
    try {
      /**
       * A row tests **its own** connection. Without a target this is the page-level button and it asks
       * about the provider, which is the only sensible meaning for a card that may hold several
       * accounts; a row passes its connection and gets that account's credential checked.
       */
      if (target) {
        setProbingConnectionId(target.id);
        try {
          const probe = await probeGatewayConnection(target.id);
          // The reading belongs to the row that was probed: a provider-level number would be the
          // first account's, which is the bug this replaced.
          setConnectionProbeResults((current) => ({
            ...current,
            [target.id]: { healthy: probe.valid, latencyMs: probe.latencyMs },
          }));
          const timing = probe.latencyMs === undefined ? '' : ` in ${probe.latencyMs} ms`;
          const refusal = probe.valid
            ? ''
            : `: ${probe.message ?? probe.hint ?? probe.error ?? 'the provider gave no reason'}`;
          flash(
            `${target.name} ${probe.valid ? 'accepted its credential' : 'was refused'}${timing}${refusal}.`,
            probe.valid ? undefined : 'error',
          );
        } finally {
          setProbingConnectionId(null);
        }
        return;
      }
      /**
       * A provider page can hold more than one account. There is no single provider-level answer in
       * that case — the resolver picks the first — so testing "the provider" once only tested the
       * first connection. Probe every saved connection and keep each row's own result.
       */
      if (connections.length > 1) {
        setProbingConnectionId('all');
        const results = await Promise.all(
          connections.map(async (row) => {
            try {
              const probe = await probeGatewayConnection(row.id);
              return { row, valid: probe.valid, latencyMs: probe.latencyMs };
            } catch (error) {
              return {
                row,
                valid: false,
                latencyMs: undefined,
                message: error instanceof Error ? error.message : 'The connection could not be probed.',
              };
            }
          }),
        );
        setConnectionProbeResults((current) => {
          const next = { ...current };
          for (const result of results)
            next[result.row.id] = {
              healthy: result.valid,
              ...(result.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
            };
          return next;
        });
        const failed = results.filter((result) => !result.valid);
        setConnectionHealthy(failed.length === 0);
        setProbingConnectionId(null);
        flash(
          failed.length === 0
            ? `Tested ${results.length} connections; all accepted their credentials.`
            : `${results.length - failed.length} of ${results.length} connections accepted their credentials. Failed: ${failed.map((result) => result.row.name).join(', ')}.`,
          failed.length === 0 ? 'success' : 'error',
        );
        return;
      }
      // This provider, not the whole registry. Reading `/health` here meant waiting for all
      // thirteen adapters to be probed before answering a question about one of them, which
      // on a loaded machine was long enough that the button looked broken.
      const providerHealth = await getGatewayProviderHealth(provider.id, undefined, true);
      const healthy = providerHealth.status === 'healthy';
      setConnectionHealthy(healthy);
      setConnectionVerified(providerHealth.verified);
      setConnectionPingMs(healthy ? providerHealth.latencyMs : undefined);
      if (!healthy) {
        // The provider's own reason, which distinguishes a dead credential from a provider
        // that is up and refusing us. "Not connected to the local gateway" claimed the first
        // when the truth was usually the second.
        throw new Error(providerHealth.message?.trim() || `${provider.name} did not report itself healthy.`);
      }
      const latency = providerHealth.latencyMs === undefined ? '' : ` in ${providerHealth.latencyMs} ms`;
      flash(`${provider.name} provider is healthy${latency}.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The local gateway could not verify this connection.', 'error');
    } finally {
      setTestingConnection(false);
    }
  }

  /**
   * Asks the provider what models it serves now, and saves what it says.
   *
   * A saved model list is a snapshot taken when the connection was made, so it goes stale whenever a
   * provider adds or retires a model. There is no local list to re-read — this is the only way to
   * find out, which is why it is a button rather than something done silently on page load.
   */
  async function refreshModels() {
    if (refreshingModels || !connection?.id) return;
    scrollAnchorRef.current = window.scrollY;
    setRefreshingModels(true);
    try {
      const updated = await refreshGatewayConnectionModels(connection.id);
      setConnection(updated);
      // The list this page renders is the union over **every** account of the provider (`importedModels`),
      // not this one connection's — so updating the singular alone left the page showing what it had before
      // the click. Measured in a browser: the toast read "Updated Coarena models — 20 available." while the
      // Models stat stayed at 19, which is a button the user rightly calls broken. `addModel` below re-reads
      // the list for the same reason, and this is the same step it takes.
      await loadConnection();
      const count = updated.modelIds.length;
      flash(`Updated ${provider.name} models — ${count} available.`);
    } catch (error) {
      flash(
        error instanceof Error ? error.message : `The local gateway could not read ${provider.name} models.`,
        'error',
      );
    } finally {
      setRefreshingModels(false);
    }
  }

  /**
   * Enables or disables one connection from the Connections card.
   *
   * The row is the same account the accounts panel lists, so this is the same route the panel's own
   * button calls — and both take the gateway's answer rather than flipping a local boolean, which is
   * what keeps the two surfaces from disagreeing after one of them is used.
   */
  async function toggleConnectionEnabled(row: GatewayConnection) {
    setTogglingConnectionId(row.id);
    try {
      const updated = await setGatewayConnectionEnabled(row.id, !row.enabled);
      await loadConnection();
      flash(
        updated.enabled
          ? `${updated.name} is enabled — routing can send requests to it again.`
          : `${updated.name} is disabled — it stays saved and takes no traffic.`,
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : `${row.name} could not be changed.`, 'error');
    } finally {
      setTogglingConnectionId(null);
    }
  }

  /**
   * Forgets one account.
   *
   * The switch beside it is the reversible action and stays the obvious one; this is the irreversible
   * one, so it asks first and names the account it is about to forget. The gateway route has existed
   * since the start — what was missing was a way to reach it, which left a mistaken account (or a
   * second account on the wrong provider) removable only by editing the vault by hand.
   */
  async function deleteConnection(row: GatewayConnection) {
    const label = row.email ? `${row.name} (${row.email})` : row.name;
    if (
      !window.confirm(
        `Delete the ${label} account? Its credential is removed from this machine and cannot be recovered. Disable it instead if you only want it out of rotation.`,
      )
    )
      return;
    setDeletingConnectionId(row.id);
    try {
      await deleteGatewayConnection(row.id);
      await loadConnection();
      flash(`${label} was deleted.${connections.length <= 1 ? ' No account is left for this provider.' : ''}`);
    } catch (error) {
      flash(error instanceof Error ? error.message : `${label} could not be deleted.`, 'error');
    } finally {
      setDeletingConnectionId(null);
    }
  }

  async function handleAddConnection(newProvider: NewProvider, apiKey?: string) {
    /**
     * A keyless provider has no key to enter, and the dialog already knows that — it passes no key at all
     * for a card whose `auth` is `'No key'`. This used to be a flat `if (!apiKey) throw`, which is why
     * Ollama could not be connected from this page: the error told the user to *"Enter the Ollama API key"*,
     * an instruction that cannot be followed for a provider that has none.
     */
    const keyless = getProviderById(newProvider.providerId)?.auth === 'No key';
    if (!keyless && !apiKey) throw new Error(`Enter the ${newProvider.name} API key before saving.`);
    if (newProvider.providerId === 'openrouter') {
      if (!apiKey) throw new Error('Enter the OpenRouter API key before saving.');
      const savedConnection = await saveOpenRouterConnection({
        name: newProvider.name,
        apiKey,
        priority: newProvider.priority ?? 1,
        proxyPool: newProvider.proxyPool ?? 'none',
        modelPolicy: newProvider.modelPolicy ?? 'all',
      });
      setConnection(savedConnection);
      setConnectionAdded(true);
      // The page renders rows from `connections`, not from `connection`. Setting only the latter left
      // the Connections card empty after a successful OpenRouter save while the header said
      // "No connection".
      await loadConnection();
      setAddOpen(false);
      setConnectionHealthy(false);
      setConnectionVerified(undefined);
      flash(
        `OpenRouter saved with ${savedConnection.modelIds.length} models (${savedConnection.modelPolicy === 'free' ? 'free import' : 'all import'}).`,
      );
      return;
    }
    // Every other provider is saved through the generic route, which builds an
    // adapter for the endpoint on demand. This used to fall through and only
    // report success: the dialog said "connection added" while nothing was
    // written, so the card looked connected with no credential behind it.
    // "Custom endpoint" is a dashboard card; the gateway's generic wire is `openai-compatible`.
    const gatewayProviderId = newProvider.providerId === 'custom' ? 'openai-compatible' : newProvider.providerId;
    const { connection: savedConnection, duplicate } = await saveGatewayConnectionDetailed(gatewayProviderId, {
      // When the provider already holds a connection, "Add connection" means **add**: a fresh id saves
      // a second connection beside the first instead of overwriting it. An Edit names its own row, so
      // the gateway updates that account and mints nothing. With no connections yet the id is left
      // out and the gateway mints one. An API-key account has no sign-in session, so its rows are
      // managed here and in the accounts panel rather than through a flow.
      ...(newProvider.connectionId
        ? { id: newProvider.connectionId }
        : connections.length > 0
          ? { id: `${gatewayProviderId}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}` }
          : {}),
      // `credential: 'none'` rather than an empty key: the gateway refuses `''`, so sending it made every
      // keyless save a 400 dressed as a connection.
      ...(keyless ? { credential: 'none' as const } : { apiKey: apiKey! }),
      endpoint: newProvider.endpoint,
      name: newProvider.name,
      priority: newProvider.priority ?? 1,
      proxyPool: newProvider.proxyPool ?? 'none',
      modelPolicy: newProvider.modelPolicy ?? 'all',
    });
    await loadConnection();
    setConnection((current) => (current?.id === savedConnection.id ? savedConnection : current));
    setAddOpen(false);
    setConnectionHealthy(false);
    setConnectionVerified(undefined);
    // The gateway compares a vault-local fingerprint of the key against every account of this provider.
    // A key already saved is not an error and not a second row: it is the same account, and the message
    // names which one instead of claiming it added something.
    flash(
      duplicate === 'identical'
        ? `${savedConnection.name} already holds this key — nothing was added. It is the same account, saved once.`
        : duplicate === 'updated'
          ? `${savedConnection.name} was already signed in; its credential was updated in place.`
          : newProvider.connectionId
            ? `${savedConnection.name} updated — its credential was replaced.`
            : `${savedConnection.name} saved with ${savedConnection.modelIds.length} models.`,
    );
  }

  /**
   * The batch, saved one at a time.
   *
   * This function used to be three lines — `setConnectionAdded(true)`, `setAddOpen(false)`, and a
   * `${newProviders.length} connections added.` notice — with **nothing saved**. It reported a batch of
   * connections from a single sentence, which is the same false success the single path's comment records
   * as fixed two releases earlier, in the same file, one function above.
   *
   * `tests/provider-card-honesty.test.js` exists to stop exactly this and could not see it: that guard reads
   * `ProvidersPage.tsx` only, and this handler lives in `ProviderDetailPage.tsx`. Its own header documents
   * the lesson — *"a guard scoped to the merge cannot see a defect in the non-merge path"* — and then scoped
   * itself to one page. It now reads both.
   */
  async function handleAddConnections(entries: Array<{ provider: NewProvider; key: string }>) {
    const saved: string[] = [];
    const failed: string[] = [];
    for (const { provider: entry, key } of entries) {
      try {
        await handleAddConnection(entry, key);
        saved.push(entry.name);
      } catch (error) {
        failed.push(`${entry.name}: ${error instanceof Error ? error.message : 'the gateway refused it'}`);
      }
    }
    if (failed.length > 0) {
      flash(`${saved.length} of ${entries.length} saved. Not saved — ${failed.join('; ')}`, 'error');
    } else if (saved.length > 0) {
      flash(`${saved.length} ${saved.length === 1 ? 'connection' : 'connections'} saved.`);
    }
  }

  async function saveStrategy(providerId: string, strategy: GatewayProviderStrategy) {
    try {
      await updateGatewayProviderStrategy(providerId, strategy);
      setRoutingState(await getGatewayRoutingState().catch(() => routingState));
      flash(
        strategy === 'round-robin'
          ? 'Equal-priority accounts now take turns.'
          : strategy === 'fastest'
            ? 'Equal-priority accounts now follow measured speed.'
            : 'Connections now follow priority.',
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The strategy could not be saved.', 'error');
    }
  }

  async function saveResilience(next: GatewayResilience) {
    if (!connection) return;
    try {
      const updated = await updateGatewayConnectionResilience(connection.id, next);
      setConnection(updated);
      setRoutingState(await getGatewayRoutingState().catch(() => routingState));
      flash('Reliability settings saved.');
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The reliability settings could not be saved.', 'error');
    }
  }

  return {
    refreshingModels,
    probingConnectionId,
    togglingConnectionId,
    deletingConnectionId,
    handleOauthConnected,
    testConnection,
    refreshModels,
    toggleConnectionEnabled,
    deleteConnection,
    handleAddConnection,
    handleAddConnections,
    saveStrategy,
    saveResilience,
  };
}

export type ProviderActionsState = ReturnType<typeof useProviderActions>;
