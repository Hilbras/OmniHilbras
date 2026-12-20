import type { ChatCompletionChunk } from '@omnihilbras/contract';
import { createOpenAICompatibleAdapter, ProviderRequestError } from './adapters/openai-compatible.ts';
import { nextProxy, proxyDispatcherFor } from './proxy.ts';
import type { ChatTarget, ModelRouter, ProviderAdapter, ProviderTarget, RouteDefinition } from './types.ts';

/**
 * Exact ids win, then `provider/*`, then the `*` fallback. A model may have several routes (one per
 * account of the same provider): requests start on the next account round-robin and fail over when
 * an account is rate-limited, rejected or failing.
 */
export class MapModelRouter implements ModelRouter {
  private readonly routes = new Map<string, RouteDefinition[]>();
  /** Public aliases that resolve like a route but are not published by `models()`. */
  private readonly aliases = new Map<string, string>();
  /** Round-robin cursor per published model name. */
  private readonly cursors = new Map<string, number>();
  /** Per-connection cooldown after a retryable provider failure. */
  private readonly unavailable = new Map<string, number>();
  /** Which provider owns a connection id, for resolving a bare model against an account. */
  private readonly connectionProviders = new Map<string, string>();
  private readonly adapter: ProviderAdapter;

  constructor(adapter: ProviderAdapter = createOpenAICompatibleAdapter()) {
    this.adapter = adapter;
  }

  private remember(route: RouteDefinition): void {
    if (route.connectionId) this.connectionProviders.set(route.connectionId, route.providerId);
  }

  /** Replace the routes for a model (a single account). */
  set(model: string, route: RouteDefinition): this {
    this.routes.set(model, [route]);
    this.remember(route);
    return this;
  }

  /** Add another account to a model route, keeping existing accounts. */
  add(model: string, route: RouteDefinition): this {
    const list = this.routes.get(model) ?? [];
    if (route.connectionId && list.some((item) => item.connectionId === route.connectionId)) return this;
    this.routes.set(model, [...list, route]);
    this.remember(route);
    return this;
  }

  /** Another name for an existing route, hidden from `models()`. */
  alias(name: string, target: string): this {
    this.aliases.set(name, target);
    return this;
  }

  /** Replace every route and alias in place, keeping the instance the routes already hold. */
  replaceWith(other: MapModelRouter): this {
    this.routes.clear();
    this.aliases.clear();
    this.cursors.clear();
    this.unavailable.clear();
    this.connectionProviders.clear();
    for (const [name, routes] of other.routes) this.routes.set(name, routes);
    for (const [name, target] of other.aliases) this.aliases.set(name, target);
    for (const [name, cursor] of other.cursors) this.cursors.set(name, cursor);
    for (const [id, until] of other.unavailable) this.unavailable.set(id, until);
    for (const [connectionId, providerId] of other.connectionProviders) {
      this.connectionProviders.set(connectionId, providerId);
    }
    return this;
  }

  resolve(model: string, options?: { providerId?: string; connectionId?: string }): ChatTarget | undefined {
    const pick = (routes: RouteDefinition[] | undefined): RouteDefinition[] => {
      const list = routes ?? [];
      if (!options?.providerId && !options?.connectionId) return list;
      return list.filter(
        (route) =>
          (!options.providerId || route.providerId === options.providerId) &&
          (!options.connectionId || route.connectionId === options.connectionId),
      );
    };
    const canonical = this.aliases.get(model) ?? model;
    const exact = pick(this.routes.get(canonical));
    if (exact.length) return this.toTarget(canonical, exact, exact[0]?.upstreamModel ?? canonical);

    /**
     * A test or a virtual-model target names a **connection** and the bare model id. Several
     * providers publish the same bare id, so the bare route list may belong to a different provider
     * and filtering it by connection yields nothing. Try that account's own `provider/model` route
     * before falling through to the wildcard: the connection has a valid route for this model, it is
     * simply filed under the provider-qualified id.
     */
    const provider =
      options?.providerId ?? (options?.connectionId ? this.connectionProviders.get(options.connectionId) : undefined);
    if (provider) {
      const qualified = pick(this.routes.get(`${provider}/${canonical}`));
      if (qualified.length) {
        return this.toTarget(canonical, qualified, qualified[0]?.upstreamModel ?? canonical);
      }
      /**
       * A pass-through provider (`acceptsAnyModel`) publishes a `provider/*` wildcard rather than
       * one route per model id. Its models can be claimed bare by another provider first (a relay
       * listing the same id), so `provider/model` is empty too and the request failed with
       * "no route for model" even though the provider serves it. Resolve inside its own wildcard.
       */
      const ownWildcard = this.routes.get(`${provider}/*`) ?? [];
      const own = ownWildcard.filter(
        (route) =>
          (!options?.providerId || route.providerId === options.providerId) &&
          (!options?.connectionId || route.connectionId === options.connectionId),
      );
      if (own.length) {
        // A client-qualified id (`deepseek/deepseek-v4-pro`) keeps the provider prefix off the wire.
        const upstream = canonical.startsWith(`${provider}/`) ? canonical.slice(provider.length + 1) : canonical;
        return this.toTarget(canonical, own, upstream);
      }
    }

    const slash = canonical.indexOf('/');
    if (slash > 0) {
      const wildcard = pick(this.routes.get(`${canonical.slice(0, slash)}/*`));
      if (wildcard.length) {
        return this.toTarget(canonical, wildcard, wildcard[0]?.upstreamModel ?? canonical.slice(slash + 1));
      }
    }

    const fallback = pick(this.routes.get('*'));
    if (fallback.length) return this.toTarget(canonical, fallback, fallback[0]?.upstreamModel ?? canonical);
    return undefined;
  }

  models(): string[] {
    return [...this.routes.keys()].filter((model) => model !== '*' && !model.endsWith('/*')).sort();
  }

  private toTarget(model: string, routes: RouteDefinition[], upstreamModel: string): ChatTarget {
    const now = Date.now();
    const available = routes.filter(
      (route) => !route.connectionId || (this.unavailable.get(route.connectionId) ?? 0) <= now,
    );
    const pool = available.length > 0 ? available : routes;
    const start = (this.cursors.get(model) ?? 0) % pool.length;
    this.cursors.set(model, start + 1);
    const accounts = pool.map((route) => this.singleTarget(model, route, upstreamModel));
    const first = accounts[start];
    if (!first) throw new Error(`No account route for ${model}.`);
    // Every route goes through the rotating adapter, even a single account: it is where the one-shot
    // retry for a transient edge 5xx lives. A lone account is never cooled down — there is nowhere to
    // fail over to, and cooling it would turn a transient error into a 30-second outage.
    return {
      ...first,
      adapter: rotatingAdapter(first.providerId, accounts, start, (connectionId, status) => {
        if (accounts.length === 1) return;
        const cooldown = status === 429 ? 60_000 : status === 401 || status === 403 ? 300_000 : 30_000;
        this.unavailable.set(connectionId, Date.now() + cooldown);
      }),
    };
  }

  private singleTarget(model: string, route: RouteDefinition, upstreamModel: string): ChatTarget {
    // A proxy is selected per resolve, so round-robin rotates per request rather than per route
    // build. The dispatcher for that URL is cached, keeping the tunnel warm.
    const proxyUrl = route.proxyUrls?.length
      ? nextProxy(route.proxyUrls, route.connectionId ?? route.providerId)
      : undefined;
    const proxy = proxyUrl ? proxyDispatcherFor(proxyUrl) : undefined;
    const proxyError = route.proxyError ?? proxy?.error;
    return {
      providerId: route.providerId,
      baseUrl: route.baseUrl,
      ...(route.apiKey ? { apiKey: route.apiKey } : {}),
      ...(route.headers ? { headers: route.headers } : {}),
      ...(route.modelMeta ? { modelMeta: route.modelMeta } : {}),
      ...(route.connectionId ? { connectionId: route.connectionId } : {}),
      ...(route.credential ? { credential: route.credential } : {}),
      ...(route.refresh ? { refresh: route.refresh } : {}),
      ...(route.proxyPool ? { proxyPool: route.proxyPool } : {}),
      ...(proxy?.dispatcher ? { dispatcher: proxy.dispatcher } : {}),
      ...(proxyError ? { proxyError } : {}),
      model,
      upstreamModel,
      adapter: route.adapter ?? this.adapter,
    };
  }
}

function retryable(error: unknown, aborted: boolean): boolean {
  if (aborted) return false;
  if (!(error instanceof ProviderRequestError)) return true;
  return (
    error.status === 0 ||
    error.status === 401 ||
    error.status === 402 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 408 ||
    error.status === 425 ||
    error.status === 429 ||
    error.status >= 500
  );
}

/**
 * A gateway-level failure, not a refusal of the request: 5xx means the provider's edge or relay
 * failed before producing an answer. A single-account route gets one short retry, which is what
 * turns a transient `Cannot connect to API: write EPIPE` into a normal turn instead of an error.
 */
function transientServerFailure(error: unknown): boolean {
  if (!(error instanceof ProviderRequestError)) return false;
  return error.status >= 500 && error.status <= 504;
}

/**
 * A same-account 429 retry is only safe before output and only when the upstream explicitly tells
 * us to wait. Keep the delay short and bounded: a long rate-limit reset belongs to the provider and
 * should be surfaced to the client, not hold its request open.
 */
const MAX_SINGLE_ACCOUNT_RATE_LIMIT_RETRY_MS = 2_000;

function safeRateLimitRetryDelay(error: unknown): number | undefined {
  if (!(error instanceof ProviderRequestError) || error.status !== 429 || !error.retryAfterExplicit) return undefined;
  const delay = error.retryAfterMs;
  return delay !== undefined && delay >= 0 && delay <= MAX_SINGLE_ACCOUNT_RATE_LIMIT_RETRY_MS ? delay : undefined;
}

/**
 * Try the accounts in order, starting at `start`. A stream is only allowed to fail over before its
 * first chunk: once bytes reached the client, switching accounts would corrupt the turn.
 */
function rotatingAdapter(
  providerId: string,
  accounts: ChatTarget[],
  start: number,
  onFailure: (connectionId: string, status: number) => void,
): ProviderAdapter {
  const order = accounts.map((_, index) => accounts[(start + index) % accounts.length]).filter(Boolean) as ChatTarget[];
  /**
   * The route target carries request-scoped metadata the route set after `resolve` (request id,
   * endpoint, key id, conversation key). The adapter is handed the inner account object, so copy it
   * across before every attempt; a virtual-model adapter needs it to attribute its internal calls.
   */
  const carry = (route: ProviderTarget, account: ChatTarget): void => {
    if (route.requestId) account.requestId = route.requestId;
    if (route.endpoint) account.endpoint = route.endpoint;
    if (route.apiKeyId) account.apiKeyId = route.apiKeyId;
    if (route.conversationId) account.conversationId = route.conversationId;
  };
  return {
    id: `rotating-${providerId}`,
    async chat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      for (const account of order) {
        try {
          carry(routeTarget, account);
          return await account.adapter.chat(request, account, upstreamModel, signal);
        } catch (error) {
          lastError = error;
          if (!retryable(error, signal?.aborted === true)) throw error;
          if (account.connectionId && error instanceof ProviderRequestError) {
            onFailure(account.connectionId, error.status);
          }
        }
      }
      // With one account there is no failover left; a 5xx is usually the edge, so wait briefly and
      // ask once more. Multi-account routes already tried every account, and a second full pass
      // would multiply billing for a provider that is genuinely down.
      if (order.length === 1 && signal?.aborted !== true) {
        const retryDelay = safeRateLimitRetryDelay(lastError);
        const account = order[0];
        if (retryDelay !== undefined && account) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
          carry(routeTarget, account);
          return account.adapter.chat(request, account, upstreamModel, signal);
        }
        if (transientServerFailure(lastError) && account) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          carry(routeTarget, account);
          return account.adapter.chat(request, account, upstreamModel, signal);
        }
      }
      throw lastError ?? new Error('Every account for this provider failed.');
    },
    async *streamChat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      for (const account of order) {
        carry(routeTarget, account);
        const iterator = account.adapter.streamChat(request, account, upstreamModel, signal)[Symbol.asyncIterator]();
        let first: IteratorResult<ChatCompletionChunk>;
        try {
          first = await iterator.next();
        } catch (error) {
          lastError = error;
          if (!retryable(error, signal?.aborted === true)) throw error;
          if (account.connectionId && error instanceof ProviderRequestError) {
            onFailure(account.connectionId, error.status);
          }
          continue;
        }
        if (first.done) return;
        yield first.value;
        while (true) {
          const next = await iterator.next();
          if (next.done) return;
          yield next.value;
        }
      }
      // Same single-account grace as `chat`: no chunk reached the caller, so an edge 5xx is safe to
      // retry once. Once the retry yields, any later failure propagates — there is no third attempt.
      if (order.length === 1 && signal?.aborted !== true) {
        const retryDelay = safeRateLimitRetryDelay(lastError);
        const account = order[0];
        if (retryDelay !== undefined && account) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
          yield* account.adapter.streamChat(request, account, upstreamModel, signal);
          return;
        }
        if (transientServerFailure(lastError) && account) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          yield* account.adapter.streamChat(request, account, upstreamModel, signal);
          return;
        }
      }
      throw lastError ?? new Error('Every account for this provider failed.');
    },
  };
}
