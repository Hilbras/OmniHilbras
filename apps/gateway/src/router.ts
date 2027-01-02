import type { ConnectionCredential, CredentialVault } from '@omnihilbras/core';
import {
  connectionModelIds,
  credentialBearer,
  listConnections,
  openConnectionCredential,
  setConnectionCredential,
} from '@omnihilbras/core';
import {
  applyProviderModelOverrides,
  createAdapterFor,
  descriptor,
  effectiveBaseUrl,
  MapModelRouter,
  type ProviderOAuthCredential,
  type ProviderRegistry,
  type ProviderStrategy,
  providerSlug,
  type RouteDefinition,
  refreshCodexToken,
  refreshDescriptorCredential,
  refreshKiroCredential,
  refreshNousCredential,
  usableProxyUrls,
  zcodeEffectiveBaseUrl,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { registerAutoRoutes } from './auto-router.ts';
import { readModelCatalog } from './model-catalog.ts';
import { enrichModelMeta } from './model-prices.ts';
import { readProxyPool } from './operator-stores.ts';
import { registerSmartRoutes } from './smart-router.ts';
import { readJsonSetting } from './v4.ts';
import { readVirtualModels } from './virtual-models.ts';

/**
 * Routing built from what the operator saved.
 *
 * Every enabled connection with a known manifest contributes routes:
 *   - `<providerId>/<modelId>` for each catalogued model,
 *   - the bare model id when no earlier provider claimed it,
 *   - `*` for the highest-priority connection, so an unlisted model still has a target.
 *
 * The credential is opened here, in memory, and handed to the route; it is never written anywhere.
 * A connection whose credential cannot be opened is skipped rather than served without auth.
 */
export function buildRouterFromConnections(
  db: Database,
  vault: CredentialVault,
  registry: ProviderRegistry,
  onRefreshed?: () => void,
): MapModelRouter {
  const router = new MapModelRouter();
  /** Model name → provider that owns it. A second account of the same provider adds a route. */
  const claimed = new Map<string, string>();
  /** Operator-disabled ids are neither routed nor listed; aliases/custom entries follow the store. */
  const catalog = readModelCatalog(db);
  const disabled = new Set(catalog.disabled);
  router.setDisabled(catalog.disabled);
  /**
   * Bare ids that belong to another provider by their prefix (`nvidia/nemotron-…`). A relay that
   * also lists the id must not take it before the named provider has had its turn; if that
   * provider is not connected, the deferred claim applies after the loop.
   */
  const deferredBare = new Map<string, { route: RouteDefinition; providerId: string }>();
  const connections = listConnections(db)
    .filter((connection) => connection.enabled)
    .sort((a, b) => a.priority - b.priority);
  /**
   * The provider strategy the dashboard saved (`PUT /v1/providers/:id/strategy` →
   * `v4.strategy.<providerId>`). It decides how equal-priority accounts share traffic; an absent
   * setting is `priority`.
   */
  const savedStrategies = new Map<string, ProviderStrategy>();
  for (const connection of connections) {
    const providerId = connection.providerId;
    if (savedStrategies.has(providerId)) continue;
    const strategy = readJsonSetting<unknown>(db, `v4.strategy.${providerId}`, undefined);
    if (strategy === 'priority' || strategy === 'round-robin' || strategy === 'fastest') {
      savedStrategies.set(providerId, strategy);
    }
  }
  for (const [providerId, strategy] of savedStrategies) router.setStrategy(providerId, strategy);

  for (const connection of connections) {
    const manifest = registry.get(connection.providerId);
    if (!manifest) continue;

    const sealed = (connection as Record<string, unknown>).credential;
    let apiKey: string | undefined;
    let credential: ConnectionCredential | undefined;
    if (typeof sealed === 'string') {
      credential = openConnectionCredential(vault, connection.id, sealed, {
        endpoint: (connection as Record<string, unknown>).endpoint,
        endpointHash: (connection as Record<string, unknown>).credentialEndpointHash,
      });
      if (!credential) continue;
      apiKey = credentialBearer(credential);
    }
    if ((manifest.authType === 'api-key' || manifest.authType === 'oauth') && !apiKey) continue;

    const providerCredential = toProviderCredential(manifest.id, credential);
    const refresh =
      manifest.id === 'kiro' && providerCredential && typeof sealed === 'string'
        ? async (current: ProviderOAuthCredential): Promise<ProviderOAuthCredential | undefined> => {
            const next = await refreshKiroCredential(current);
            if (!next) return undefined;
            const merged: ConnectionCredential = {
              ...credential,
              type: credential?.type ?? 'oauth',
              accessToken: next.accessToken,
              ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
              ...(next.expiresAt ? { expiresAt: next.expiresAt } : {}),
              ...(next.profileArn ? { profileArn: next.profileArn } : {}),
              ...(next.authMethod ? { authMethod: next.authMethod } : {}),
              ...(next.region ? { region: next.region } : {}),
            };
            setConnectionCredential(db, connection.id, vault.seal(connection.id, merged), next.expiresAt);
            onRefreshed?.();
            return next;
          }
        : manifest.id === 'codex' && providerCredential && typeof sealed === 'string'
          ? async (current: ProviderOAuthCredential): Promise<ProviderOAuthCredential | undefined> => {
              if (!current.refreshToken) return undefined;
              const next = await refreshCodexToken(current.refreshToken);
              if (!next) return undefined;
              const expiresAt =
                next.expiresIn === undefined
                  ? current.expiresAt
                  : new Date(Date.now() + next.expiresIn * 1000).toISOString();
              const merged: ConnectionCredential = {
                ...credential,
                type: 'oauth',
                accessToken: next.accessToken,
                refreshToken: next.refreshToken ?? current.refreshToken,
                ...(expiresAt ? { expiresAt } : {}),
                ...((next.idToken ?? current.idToken) ? { idToken: next.idToken ?? current.idToken } : {}),
                ...((next.accountId ?? current.chatgptAccountId)
                  ? { chatgptAccountId: next.accountId ?? current.chatgptAccountId }
                  : {}),
                ...((next.planType ?? current.planType) ? { planType: next.planType ?? current.planType } : {}),
                authMethod: 'codex',
              };
              setConnectionCredential(db, connection.id, vault.seal(connection.id, merged), expiresAt);
              onRefreshed?.();
              return {
                accessToken: next.accessToken,
                refreshToken: next.refreshToken ?? current.refreshToken,
                ...(expiresAt ? { expiresAt } : {}),
                ...((next.idToken ?? current.idToken) ? { idToken: next.idToken ?? current.idToken } : {}),
                ...((next.accountId ?? current.chatgptAccountId)
                  ? { chatgptAccountId: next.accountId ?? current.chatgptAccountId }
                  : {}),
                ...((next.planType ?? current.planType) ? { planType: next.planType ?? current.planType } : {}),
                authMethod: 'codex',
              };
            }
          : manifest.id === 'nous' && providerCredential && typeof sealed === 'string'
            ? async (current: ProviderOAuthCredential): Promise<ProviderOAuthCredential | undefined> => {
                const next = await refreshNousCredential(current);
                if (!next) return undefined;
                const merged: ConnectionCredential = {
                  ...credential,
                  type: 'oauth',
                  accessToken: next.accessToken,
                  ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
                  ...(next.expiresAt ? { expiresAt: next.expiresAt } : {}),
                };
                setConnectionCredential(db, connection.id, vault.seal(connection.id, merged), next.expiresAt);
                onRefreshed?.();
                return next;
              }
            : descriptor(manifest.id) && providerCredential && typeof sealed === 'string'
              ? async (current: ProviderOAuthCredential): Promise<ProviderOAuthCredential | undefined> => {
                  if (!current.refreshToken) return undefined;
                  const next = await refreshDescriptorCredential(manifest.id, current.refreshToken);
                  if (!next) return undefined;
                  const expiresAt =
                    next.expiresIn === undefined
                      ? current.expiresAt
                      : new Date(Date.now() + next.expiresIn * 1000).toISOString();
                  const merged: ConnectionCredential = {
                    ...credential,
                    type: 'oauth',
                    accessToken: next.accessToken,
                    refreshToken: next.refreshToken ?? current.refreshToken,
                    ...(expiresAt ? { expiresAt } : {}),
                    authMethod: manifest.id,
                  };
                  setConnectionCredential(db, connection.id, vault.seal(connection.id, merged), expiresAt);
                  onRefreshed?.();
                  return {
                    accessToken: next.accessToken,
                    refreshToken: next.refreshToken ?? current.refreshToken,
                    ...(expiresAt ? { expiresAt } : {}),
                    ...(current.orgId ? { orgId: current.orgId } : {}),
                    ...(current.orgName ? { orgName: current.orgName } : {}),
                    ...(current.accountId ? { accountId: current.accountId } : {}),
                    ...(current.email ? { email: current.email } : {}),
                    authMethod: manifest.id,
                  };
                }
              : undefined;

    /**
     * A connection may name a proxy pool. The pool is sealed, so it is opened here once per rebuild;
     * only entries this build can apply (HTTP/S CONNECT) reach the route, and a pool that cannot be
     * used becomes `proxyError` rather than a silent direct request.
     */
    const proxyPool =
      typeof (connection as unknown as { proxyPool?: unknown }).proxyPool === 'string'
        ? (connection as unknown as { proxyPool: string }).proxyPool.trim()
        : '';
    const namedPool = proxyPool && proxyPool !== 'none' ? proxyPool : '';
    let proxyUrls: string[] = [];
    let proxyError: string | undefined;
    if (namedPool) {
      const pool = readProxyPool(db, vault, namedPool);
      if (!pool) {
        proxyError = `This account names proxy pool "${namedPool}", but that pool does not exist.`;
      } else if (!pool.enabled) {
        proxyError = `This account names proxy pool "${namedPool}", but the pool is disabled.`;
      } else {
        const usable = usableProxyUrls(pool.proxies);
        if (usable.urls.length > 0) proxyUrls = usable.urls;
        else proxyError = `Proxy pool "${namedPool}" cannot be applied: ${usable.error ?? 'it has no usable entry.'}`;
      }
    }

    const rawTier = (connection as unknown as { quotaTier?: unknown }).quotaTier;
    const quotaTier: RouteDefinition['quotaTier'] =
      rawTier === 'paid' || rawTier === 'cheap' || rawTier === 'free' ? rawTier : undefined;
    const base: RouteDefinition = {
      providerId: manifest.id,
      quotaTier,
      /*
       * A v4 import kept the site origin, but the adapter appends only the wire path. Repair it
       * against the manifest, whose base carries the API prefix; a genuinely custom endpoint on
       * another origin still wins (see `effectiveBaseUrl`).
       */
      baseUrl:
        (manifest.id === 'zcode'
          ? zcodeEffectiveBaseUrl(
              apiKey,
              typeof (connection as unknown as { endpoint?: unknown }).endpoint === 'string'
                ? (connection as unknown as { endpoint: string }).endpoint
                : undefined,
            )
          : undefined) ??
        effectiveBaseUrl(
          manifest.baseUrl,
          typeof (connection as unknown as { endpoint?: unknown }).endpoint === 'string'
            ? (connection as unknown as { endpoint: string }).endpoint
            : undefined,
        ),
      adapter: createAdapterFor(manifest.wire, manifest.id),
      connectionId: connection.id,
      priority: connection.priority,
      ...(apiKey ? { apiKey } : {}),
      ...(providerCredential ? { credential: providerCredential } : {}),
      ...(refresh ? { refresh } : {}),
      ...(manifest.headers || (typeof credential?.orgId === 'string' && credential.orgId)
        ? {
            headers: {
              ...manifest.headers,
              // Kilo Code scopes a token to an organisation; the header is part of the credential,
              // not a preference, so it travels with the route.
              ...(typeof credential?.orgId === 'string' && credential.orgId
                ? manifest.id === 'opencode-console'
                  ? { 'x-opencode-org-id': credential.orgId }
                  : { 'X-Kilocode-OrganizationID': credential.orgId }
                : {}),
            },
          }
        : {}),
      ...(typeof (connection as unknown as { modelMeta?: unknown }).modelMeta === 'object' &&
      (connection as unknown as { modelMeta?: unknown }).modelMeta !== null
        ? {
            modelMeta: applyProviderModelOverrides(
              manifest.id,
              enrichModelMeta(
                manifest.id,
                (connection as unknown as { modelMeta: Record<string, Record<string, unknown>> }).modelMeta,
              ) ?? (connection as unknown as { modelMeta: Record<string, Record<string, unknown>> }).modelMeta,
            ),
          }
        : {}),
      ...(namedPool ? { proxyPool: namedPool } : {}),
      ...(proxyUrls.length > 0 ? { proxyUrls } : {}),
      ...(proxyError ? { proxyError } : {}),
    };

    // The catalog a check or a public read fetched is the one that routes; a manifest list is a fallback.
    const fetched = connectionModelIds(connection);
    const modelIds = fetched.length > 0 ? [...new Set(fetched)] : manifest.models.map((model) => model.id);
    const claimRoute = (key: string, route: RouteDefinition): void => {
      if (disabled.has(key)) return;
      const owner = claimed.get(key);
      if (owner === undefined) {
        router.set(key, route);
        claimed.set(key, manifest.id);
        return;
      }
      // A second account of the same provider joins the route; another provider never does.
      if (owner === manifest.id) router.add(key, route);
    };

    for (const modelId of modelIds) {
      const declared = manifest.models.find((model) => model.id === modelId);
      const upstreamModel = declared?.upstreamId ?? modelId;
      const qualified = `${manifest.id}/${modelId}`;
      claimRoute(qualified, { ...base, upstreamModel });
      // v4 publishes `nv/model`, and the dashboard copies that id for a client. It has to resolve,
      // but it is an alias rather than a second published id.
      const slug = providerSlug(manifest.id);
      if (slug !== manifest.id && !disabled.has(`${slug}/${modelId}`)) router.alias(`${slug}/${modelId}`, qualified);
      /**
       * A model id that starts with a provider's own id (`nvidia/nemotron-…`) is that provider's
       * model, not a bare id a relay happens to list too. Relays (anyrouter, kilocode, …) publish
       * the same upstream ids and were read first, so the bare claim sent `nvidia/…` to the relay —
       * a 401 for a key it never had — while the model's own provider sat idle. When the prefix
       * names a registered provider, defer the bare claim until that provider has had its turn.
       */
      const slash = modelId.indexOf('/');
      const prefixOwner = slash > 0 ? modelId.slice(0, slash) : undefined;
      if (prefixOwner && prefixOwner !== manifest.id && registry.get(prefixOwner)) {
        const pending = deferredBare.get(modelId);
        if (!pending) deferredBare.set(modelId, { route: { ...base, upstreamModel }, providerId: manifest.id });
        continue;
      }
      claimRoute(modelId, { ...base, upstreamModel });
    }

    /**
     * A pass-through provider publishes no ids, so `provider/<any-model>` has to resolve through a
     * provider wildcard. Without it every unknown id falls to the single global `*`, which belongs to
     * whichever pass-through connection was read first — making all other pass-through providers
     * unreachable by name.
     */
    if (manifest.acceptsAnyModel) claimRoute(`${manifest.id}/*`, base);

    claimRoute('*', base);
  }

  /**
   * A deferred bare id (`nvidia/nemotron-…` seen on a relay first) is claimed by its prefix's own
   * provider when that provider is connected; otherwise the first relay that listed it keeps it,
   * so a model is never dropped just because the named provider is not connected.
   */
  for (const [modelId, pending] of deferredBare) {
    if (claimed.has(modelId) || disabled.has(modelId)) continue;
    router.set(modelId, pending.route);
    claimed.set(modelId, pending.providerId);
  }

  // Operator aliases and custom model ids resolve through the routes already registered.
  for (const entry of catalog.aliases) {
    if (!disabled.has(entry.alias) && !disabled.has(entry.target)) router.alias(entry.alias, entry.target);
  }
  for (const entry of catalog.custom) {
    if (!disabled.has(entry.id) && !disabled.has(entry.target)) router.alias(entry.id, entry.target);
  }

  // Virtual models are last: their adapter resolves specialist targets through this same router,
  // and a connection route must exist before an oh/auto route can point at one.
  const virtualModels = readVirtualModels(db).filter((model) => !disabled.has(model.id));
  registerAutoRoutes(router, db, virtualModels);
  registerSmartRoutes(router, db, virtualModels);

  return router;
}

function toProviderCredential(
  providerId: string,
  credential: ConnectionCredential | undefined,
): ProviderOAuthCredential | undefined {
  if (!credential) return undefined;
  const accessToken = credential.accessToken ?? credential.apiKey;
  if (!accessToken) return undefined;
  const authMethod =
    typeof credential.authMethod === 'string' && credential.authMethod
      ? credential.authMethod
      : providerId === 'kiro' && typeof credential.apiKey === 'string' && !credential.accessToken
        ? 'api_key'
        : credential.type === 'api-key' && providerId === 'kiro'
          ? 'api_key'
          : undefined;
  return {
    accessToken,
    ...(typeof credential.refreshToken === 'string' ? { refreshToken: credential.refreshToken } : {}),
    ...(typeof credential.expiresAt === 'string' ? { expiresAt: credential.expiresAt } : {}),
    ...(typeof credential.profileArn === 'string' ? { profileArn: credential.profileArn } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(typeof credential.region === 'string' ? { region: credential.region } : {}),
    ...(typeof credential.oauthClientId === 'string' ? { clientId: credential.oauthClientId } : {}),
    ...(typeof credential.oauthClientSecret === 'string' ? { clientSecret: credential.oauthClientSecret } : {}),
    ...(typeof credential.tokenEndpoint === 'string' ? { tokenEndpoint: credential.tokenEndpoint } : {}),
    ...(typeof credential.scope === 'string' ? { scope: credential.scope } : {}),
    ...(typeof credential.chatgptAccountId === 'string' ? { chatgptAccountId: credential.chatgptAccountId } : {}),
    ...(typeof credential.planType === 'string' ? { planType: credential.planType } : {}),
    ...(typeof credential.idToken === 'string' ? { idToken: credential.idToken } : {}),
    ...(typeof credential.orgId === 'string' ? { orgId: credential.orgId } : {}),
    ...(typeof credential.orgName === 'string' ? { orgName: credential.orgName } : {}),
    ...(typeof credential.accountId === 'string' ? { accountId: credential.accountId } : {}),
    ...(typeof credential.email === 'string' ? { email: credential.email } : {}),
  };
}
