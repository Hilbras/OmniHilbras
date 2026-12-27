import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ProviderRecord } from '../../components/ProviderCard';
import {
  type GatewayConnection,
  type GatewayRoutingState,
  getGatewayProviderHealth,
  getGatewayRoutingState,
  listGatewayConnections,
} from '../../lib/gatewayClient';
import { useGatewayReload } from '../../lib/useGatewayStatus';
import { statusMeta, unknownStatusMeta } from './primitives';

/**
 * How long to wait for the connection list before treating the read as failed.
 *
 * The gateway answers `/v1/connections` in single-digit milliseconds, so this is not a budget
 * for a slow gateway — it is a ceiling on how long the page will claim a provider is
 * unconnected while knowing nothing. Without it, a request that stalls (a loaded machine, a
 * suspended laptop, six connections already open to the gateway) leaves the page asserting
 * "Not connected" indefinitely, which is worse than any error: it is a confident wrong answer
 * about a credential.
 */
const CONNECTION_LOAD_TIMEOUT_MS = 10_000;

export function useProviderConnections(provider: ProviderRecord) {
  const [connection, setConnection] = useState<GatewayConnection | undefined>();
  /** Every signed-in account for this provider, in gateway order. The first is also `connection`. */
  const [connections, setConnections] = useState<GatewayConnection[]>([]);
  const [connectionHealthy, setConnectionHealthy] = useState(false);
  /**
   * What the last health read established, and whether one has happened yet.
   *
   * `connectionHealthy` alone was a second, thinner copy of the providers page's health — and it was
   * only ever set by pressing **Test provider**. So the two pages described one fact differently
   * about the same provider at the same moment:
   *
   * ```
   * /providers            opencode   Credential check   100%
   * /providers/opencode   opencode   ROUTE HEALTH       Pending
   * ```
   *
   * Both were "correct" about their own state and the page was simply never told. `undefined` now
   * means *not read yet*, which is the answer the old code rendered as "Pending" — a word that claimed
   * a check was in progress when nothing had been asked.
   */
  const [connectionVerified, setConnectionVerified] = useState<'credential' | 'inference' | undefined>(undefined);
  const [connectionPingMs, setConnectionPingMs] = useState<number | undefined>();
  const [connectionAdded, setConnectionAdded] = useState(provider.status !== 'available');
  /**
   * Whether the connection list has been read at all.
   *
   * `connectionAdded` alone cannot carry this. It is initialised to `false` for an unconnected
   * provider, so a read that is still in flight — or that hung and then failed — is
   * indistinguishable from a provider with no connection. On a loaded machine that request can
   * take a minute, and the page spent that minute saying "Not connected" about a connection
   * that existed. Three states, because the difference is the whole point.
   */
  const [connectionState, setConnectionState] = useState<'loading' | 'ready' | 'failed'>(
    provider.status !== 'available' ? 'ready' : 'loading',
  );
  /** Each probed row's own verdict and latency, keyed by connection id. */
  const [connectionProbeResults, setConnectionProbeResults] = useState<
    Record<string, { healthy: boolean; latencyMs?: number }>
  >({});
  const [routingState, setRoutingState] = useState<GatewayRoutingState | undefined>();

  /**
   * Reads this provider's saved connection.
   *
   * Kept as a named callback because the gateway-restore hook has to be able to run it: a
   * page whose only fetch failed makes no further requests, so it would never learn the
   * gateway came back.
   */
  const loadConnection = useCallback(() => {
    let active = true;
    setConnectionState((current) => (current === 'failed' ? 'loading' : current));
    void listGatewayConnections(AbortSignal.timeout(CONNECTION_LOAD_TIMEOUT_MS), { meta: true })
      .then((connections) => {
        if (!active) return;
        // A provider's own connection wins. A card that deliberately shares another's account names its
        // owner via `connectionProviderId`; that is the fallback when no own account exists yet.
        const ownId = provider.catalogId ?? provider.id;
        const owner = provider.connectionProviderId ?? ownId;
        const own = connections.filter((item) => item.providerId === ownId && item.hasCredential);
        const saved =
          own.length > 0 ? own : connections.filter((item) => item.providerId === owner && item.hasCredential);
        setConnections(saved);
        const savedConnection = saved[0];
        setConnection(savedConnection);
        setConnectionAdded(Boolean(savedConnection));
        setConnectionState('ready');
      })
      .catch(() => {
        if (!active) return;
        // Deliberately *not* `setConnectionAdded(false)`. A read that timed out or was refused
        // says nothing about whether a connection exists, and rendering that as "No connection
        // yet" offered an Add connection button for a provider that was already connected —
        // inviting a second connection, and hiding a working one behind a wrong answer.
        setConnectionState('failed');
      });
    return () => {
      active = false;
    };
  }, [provider.id]);

  /**
   * Each account's measured round trip, from the gateway's routing state. A Map rather than a lookup
   * per row so the panel does not walk the whole state once per account.
   */
  const latencyByConnection = useMemo(() => {
    const map = new Map<string, { latencyMs: number; samples: number }>();
    for (const entry of routingState?.connections ?? []) {
      if (entry.latency)
        map.set(entry.connectionId, { latencyMs: entry.latency.latencyMs, samples: entry.latency.samples });
    }
    return map;
  }, [routingState]);

  // Before the read lands, the badge must not assert a credential state it has not checked.
  const meta =
    connectionState === 'ready'
      ? statusMeta(
          connectionAdded
            ? provider.id === 'openrouter' && !connectionHealthy
              ? 'attention'
              : provider.status === 'available'
                ? 'connected'
                : provider.status
            : 'available',
        )
      : unknownStatusMeta(connectionState);

  useEffect(() => {
    // Any provider can have a saved connection, not just the first one that
    // shipped with a flow. Gating this on one id made every other provider
    // report "No connection" on a fresh load, however it was added.
    void loadConnection();
  }, [provider.id]);

  // Reload when the gateway comes back, for the same reason as the list: a page that failed
  // to load makes no further requests, so nothing else would ever notice the change.
  useGatewayReload(loadConnection, [provider.id]);

  /**
   * Read this provider's health on load, which is what the providers page already does.
   *
   * It used to be read only when someone pressed **Test provider**, so a page opened cold reported
   * "ROUTE HEALTH: Pending" for a connection the providers page was simultaneously showing a live
   * health poll for. Two pages, one fact, two answers, and nothing to reconcile them.
   *
   * The single-provider read is used rather than `/health` for the reason the Test button gives: this
   * page asks about one provider, and waiting for every adapter to be probed made the button look
   * broken. Same reason applies to a page load, which is worse — nobody is watching a button.
   *
   * A failure is swallowed rather than surfaced. Health is already shown on the providers page, and a
   * detail page that replaced its content with an error because a *health* read failed would be worse
   * than one that simply does not know. The connection state, which is what the page is about, has its
   * own error path.
   */
  useEffect(() => {
    let active = true;
    void getGatewayProviderHealth(provider.id)
      .then((health) => {
        if (!active) return;
        if (health.accounts) {
          const readings = Object.fromEntries(
            health.accounts.map((account) => [
              account.connectionId,
              {
                healthy: account.healthy,
                ...(account.latencyMs === undefined ? {} : { latencyMs: account.latencyMs }),
              },
            ]),
          ) as Record<string, { healthy: boolean; latencyMs?: number }>;
          setConnectionProbeResults(readings);
          setConnectionHealthy(health.accounts.some((account) => account.healthy));
          const fastest = health.accounts
            .filter((account) => account.healthy)
            .map((account) => account.latencyMs)
            .filter((value): value is number => typeof value === 'number');
          setConnectionPingMs(fastest.length > 0 ? Math.min(...fastest) : undefined);
        } else {
          setConnectionHealthy(health.status === 'healthy');
          setConnectionPingMs(health.status === 'healthy' ? health.latencyMs : undefined);
        }
        setConnectionVerified(health.verified);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [provider.id]);

  useEffect(() => {
    let active = true;
    void getGatewayRoutingState()
      .then((state) => {
        if (active) setRoutingState(state);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [provider.id]);

  return {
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
  };
}

export type ProviderConnectionsState = ReturnType<typeof useProviderConnections>;
