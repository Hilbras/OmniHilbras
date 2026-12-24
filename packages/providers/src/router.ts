import type { ChatCompletionChunk } from '@omnihilbras/contract';
import { createOpenAICompatibleAdapter, ProviderRequestError } from './adapters/openai-compatible.ts';
import { classifyProviderError, saysAccountRestricted, shouldRotateAccount } from './errors.ts';
import { nextProxy, proxyDispatcherFor } from './proxy.ts';
import type {
  ChatTarget,
  ModelRouter,
  ProviderAdapter,
  ProviderStrategy,
  ProviderTarget,
  RouteDefinition,
} from './types.ts';

/**
 * Exact ids win, then `provider/*`, then the `*` fallback. A model may have several routes (one per
 * account of the same provider): the provider's strategy decides which account leads — the default
 * follows the saved priority (lowest number first, the rest are fallbacks), `round-robin` lets
 * equal-priority accounts take turns, and `fastest` orders them by measured request round trip.
 * Whatever the order, a failed attempt fails over to the next account (before any streamed output).
 */
export class MapModelRouter implements ModelRouter {
  private readonly routes = new Map<string, RouteDefinition[]>();
  /** Public aliases that resolve like a route but are not published by `models()`. */
  private readonly aliases = new Map<string, string>();
  /** Rotation cursor, only used by a provider whose strategy is `round-robin`. */
  private readonly cursors = new Map<string, number>();
  /** Per-connection cooldown after an account-level provider failure. */
  private readonly unavailable = new Map<string, number>();
  /** Which provider owns a connection id, for resolving a bare model against an account. */
  private readonly connectionProviders = new Map<string, string>();
  /** Per-provider traffic strategy; absent means `priority`. */
  private readonly strategies = new Map<string, ProviderStrategy>();
  /** Measured round trip per account, from successful requests (`fastest` ordering, routing state). */
  private readonly latency = new Map<string, { latencyMs: number; samples: number; measuredAt: string }>();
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

  /** How a provider's accounts share traffic. Read at resolve time, so a change applies at once. */
  setStrategy(providerId: string, strategy: ProviderStrategy): this {
    this.strategies.set(providerId, strategy);
    return this;
  }

  strategyFor(providerId: string): ProviderStrategy {
    return this.strategies.get(providerId) ?? 'priority';
  }

  /**
   * Records one successful request's round trip for an account (EWMA, like v4's ledger).
   *
   * A failure is not a sample: an account that timed out was unreachable, not slow. An account with
   * no samples has no reading at all, and `fastest` orders it after measured ones.
   */
  recordLatency(connectionId: string, latencyMs: number): void {
    if (!connectionId || !Number.isFinite(latencyMs) || latencyMs < 0) return;
    const previous = this.latency.get(connectionId);
    const smoothed = previous ? previous.latencyMs * 0.75 + latencyMs * 0.25 : latencyMs;
    this.latency.delete(connectionId);
    this.latency.set(connectionId, {
      latencyMs: Math.round(smoothed),
      samples: (previous?.samples ?? 0) + 1,
      measuredAt: new Date().toISOString(),
    });
    while (this.latency.size > 256) {
      const oldest = this.latency.keys().next();
      if (oldest.done) break;
      this.latency.delete(oldest.value);
    }
  }

  latencyFor(connectionId: string): { latencyMs: number; samples: number; measuredAt: string } | undefined {
    return this.latency.get(connectionId);
  }

  /**
   * Replace every route and alias in place, keeping the instance the routes already hold.
   *
   * Rotation cursors, cooldowns and measured latency survive the rebuild intentionally: a rebuild
   * happens after any connection edit or probe, and resetting them would restart every provider at
   * its first account (and forget an account that was just told to wait).
   */
  replaceWith(other: MapModelRouter): this {
    this.routes.clear();
    this.aliases.clear();
    this.connectionProviders.clear();
    for (const [name, routes] of other.routes) this.routes.set(name, routes);
    for (const [name, target] of other.aliases) this.aliases.set(name, target);
    for (const [connectionId, providerId] of other.connectionProviders) {
      this.connectionProviders.set(connectionId, providerId);
    }
    this.strategies.clear();
    for (const [providerId, strategy] of other.strategies) this.strategies.set(providerId, strategy);
    return this;
  }

  resolve(
    model: string,
    options?: { providerId?: string; connectionId?: string; preview?: boolean },
  ): ChatTarget | undefined {
    const pinned = options?.connectionId;
    /** The provider the request is confined to: named, or the pinned account's own provider. */
    const provider = options?.providerId ?? (pinned ? this.connectionProviders.get(pinned) : undefined);
    // A connection id names its provider; if it names nothing the account is gone or disabled.
    if (pinned && !provider) return undefined;
    const narrow = (routes: RouteDefinition[] | undefined): RouteDefinition[] => {
      const list = routes ?? [];
      const scoped = provider ? list.filter((route) => route.providerId === provider) : list;
      if (!pinned) return scoped;
      // A pin must name an account that actually serves this route; otherwise there is no route.
      return scoped.some((route) => route.connectionId === pinned) ? scoped : [];
    };
    const target = (routes: RouteDefinition[], upstream: string): ChatTarget =>
      this.toTarget(model, routes, upstream, {
        ...(options?.preview === true ? { preview: true } : {}),
        ...(pinned ? { pinned } : {}),
      });
    const canonical = this.aliases.get(model) ?? model;
    const exact = narrow(this.routes.get(canonical));
    if (exact.length) return target(exact, exact[0]?.upstreamModel ?? canonical);

    /**
     * A test or a virtual-model target names a **connection** and the bare model id. Several
     * providers publish the same bare id, so the bare route list may belong to a different provider
     * and filtering it by provider yields nothing. Try that account's own `provider/model` route
     * before falling through to the wildcard: the connection has a valid route for this model, it is
     * simply filed under the provider-qualified id.
     */
    if (provider) {
      const qualified = narrow(this.routes.get(`${provider}/${canonical}`));
      if (qualified.length) {
        return target(qualified, qualified[0]?.upstreamModel ?? canonical);
      }
      /**
       * A pass-through provider (`acceptsAnyModel`) publishes a `provider/*` wildcard rather than
       * one route per model id. Its models can be claimed bare by another provider first (a relay
       * listing the same id), so `provider/model` is empty too and the request failed with
       * "no route for model" even though the provider serves it. Resolve inside its own wildcard.
       */
      const own = narrow(this.routes.get(`${provider}/*`));
      if (own.length) {
        // A client-qualified id (`deepseek/deepseek-v4-pro`) keeps the provider prefix off the wire.
        const upstream = canonical.startsWith(`${provider}/`) ? canonical.slice(provider.length + 1) : canonical;
        return target(own, upstream);
      }
    }

    const slash = canonical.indexOf('/');
    if (slash > 0) {
      const wildcard = narrow(this.routes.get(`${canonical.slice(0, slash)}/*`));
      if (wildcard.length) {
        return target(wildcard, wildcard[0]?.upstreamModel ?? canonical.slice(slash + 1));
      }
    }

    const fallback = narrow(this.routes.get('*'));
    if (fallback.length) return target(fallback, fallback[0]?.upstreamModel ?? canonical);
    return undefined;
  }

  models(): string[] {
    return [...this.routes.keys()].filter((model) => model !== '*' && !model.endsWith('/*')).sort();
  }

  /**
   * Order the accounts of one route: tier, then priority, then the provider strategy within every
   * equal-priority band. The array is what the adapter walks — the first element leads, the rest
   * fail over in order.
   */
  private orderAccounts(
    model: string,
    routes: RouteDefinition[],
    options: { preview: boolean; pinned: boolean },
  ): RouteDefinition[] {
    const tierOf = (route: RouteDefinition): number =>
      route.quotaTier === 'free' ? 2 : route.quotaTier === 'cheap' ? 1 : 0;
    // Array.prototype.sort is stable, so equal accounts keep their saved order.
    const sorted = [...routes].sort(
      (left, right) => tierOf(left) - tierOf(right) || (left.priority ?? 0) - (right.priority ?? 0),
    );
    const head = sorted[0];
    if (!head) return sorted;
    // Group into bands of (tier, priority); the strategy only reorders inside a band.
    const bands: RouteDefinition[][] = [];
    for (const route of sorted) {
      const band = bands[bands.length - 1];
      const last = band?.[0];
      if (band && last && tierOf(last) === tierOf(route) && (last.priority ?? 0) === (route.priority ?? 0)) {
        band.push(route);
      } else {
        bands.push([route]);
      }
    }
    const strategy = this.strategyFor(head.providerId);
    if (strategy === 'round-robin' && !options.preview && !options.pinned) {
      const widest = Math.max(...bands.map((band) => band.length));
      const turn = widest > 1 ? (this.cursors.get(model) ?? 0) % widest : 0;
      if (widest > 1) this.cursors.set(model, turn + 1);
      return bands.flatMap((band) =>
        band.length > 1 ? [...band.slice(turn % band.length), ...band.slice(0, turn % band.length)] : band,
      );
    }
    if (strategy === 'fastest') {
      return bands.flatMap((band) =>
        band.length > 1
          ? [...band].sort((left, right) => {
              const a = left.connectionId ? this.latency.get(left.connectionId) : undefined;
              const b = right.connectionId ? this.latency.get(right.connectionId) : undefined;
              // Unmeasured last: unknown is not fast.
              if (!a && !b) return 0;
              if (!a) return 1;
              if (!b) return -1;
              return a.latencyMs - b.latencyMs;
            })
          : band,
      );
    }
    return sorted;
  }

  private toTarget(
    model: string,
    routes: RouteDefinition[],
    upstreamModel: string,
    options: { preview?: boolean; pinned?: string } = {},
  ): ChatTarget {
    const ordered = this.orderAccounts(model, routes, {
      preview: options.preview === true,
      pinned: options.pinned !== undefined,
    });
    /**
     * A pinned account is a preference, not a fence: it is spent first, then its siblings in their
     * own order when it refuses. Confining routing to it made a provider page's model test pinned
     * to one account report only that account's failure while the provider's other accounts sat
     * idle — the v4 routing engine had the same lesson and promoted the pin to the front instead.
     */
    let ranked = ordered;
    if (options.pinned) {
      const index = ordered.findIndex((route) => route.connectionId === options.pinned);
      if (index > 0) {
        const chosen = ordered[index];
        if (chosen) ranked = [chosen, ...ordered.slice(0, index), ...ordered.slice(index + 1)];
      }
    }
    const now = Date.now();
    const isAvailable = (route: RouteDefinition): boolean =>
      !route.connectionId || (this.unavailable.get(route.connectionId) ?? 0) <= now;
    // A cooled-down account is skipped while any sibling is available, and is still the pool of
    // last resort when every sibling is cooling. The pinned account is the caller's choice, so a
    // cooling pin is still asked first, once, before the siblings take over.
    const available = ranked.filter(isAvailable);
    const pool = available.length > 0 ? available : ranked;
    const pinnedRoute = options.pinned ? ranked[0] : undefined;
    const orderedPool = pinnedRoute && !pool.includes(pinnedRoute) ? [pinnedRoute, ...pool] : pool;
    const accounts = orderedPool.map((route) => this.singleTarget(model, route, upstreamModel));
    const first = accounts[0];
    if (!first) throw new Error(`No account route for ${model}.`);
    // Every route goes through the rotating adapter, even a single account: it is where the one-shot
    // retry for a transient edge 5xx lives. A lone account is never cooled down — there is nowhere to
    // fail over to, and cooling it would turn a transient error into a 30-second outage.
    return {
      ...first,
      adapter: rotatingAdapter(
        first.providerId,
        accounts,
        (connectionId, status) => {
          if (accounts.length === 1) return;
          const cooldown = status === 429 ? 60_000 : status === 401 || status === 403 ? 300_000 : 30_000;
          this.unavailable.set(connectionId, Date.now() + cooldown);
        },
        (connectionId, latencyMs) => this.recordLatency(connectionId, latencyMs),
      ),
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

/**
 * Whether a failed attempt should move on to the **next account**.
 *
 * The provider's wording decides on a spent allowance (an aggregator reports it as 400/422 with
 * `insufficient_quota`), an account restriction stops the rotation (the next account would present
 * the same fingerprint), and a dead credential, network failure or timeout belongs to this account —
 * a sibling can answer. A plain 400/422 is the request itself and every account refuses it the same.
 */
function failoverAllowed(error: unknown, aborted: boolean): boolean {
  if (aborted) return false;
  if (!(error instanceof ProviderRequestError)) return true;
  if (saysAccountRestricted(error.body)) return false;
  if (shouldRotateAccount(error.status, error.body, aborted)) return true;
  return error.status === 0 || error.status === 401 || error.status === 408 || error.status === 425;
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

interface AttemptRecord {
  providerId: string;
  connectionId?: string;
  outcome: 'ok' | 'error';
  errorCode?: string;
  latencyMs?: number;
}

/**
 * Try the accounts in order. A stream is only allowed to fail over before its first chunk: once
 * bytes reached the client, switching accounts would corrupt the turn.
 *
 * The outer target is updated with the account that actually answered, so the usage row, the
 * response's `connection`, and the cost are attributed to the account whose quota was spent rather
 * than the one that failed first. Each attempt is kept on `attempts` / `attemptPath`.
 */
function rotatingAdapter(
  providerId: string,
  accounts: ChatTarget[],
  onFailure: (connectionId: string, status: number) => void,
  onSuccess: (connectionId: string, latencyMs: number) => void,
): ProviderAdapter {
  const record = (routeTarget: ProviderTarget, path: AttemptRecord[]): void => {
    routeTarget.attempts = path.length;
    routeTarget.attemptPath = path;
  };
  const served = (routeTarget: ProviderTarget, account: ChatTarget): void => {
    if (account.connectionId) routeTarget.connectionId = account.connectionId;
    routeTarget.providerId = account.providerId;
  };
  const failedAttempt = (account: ChatTarget, error: unknown, startedAt: number): AttemptRecord => {
    const recordError = error instanceof ProviderRequestError;
    return {
      providerId: account.providerId,
      ...(account.connectionId ? { connectionId: account.connectionId } : {}),
      outcome: 'error',
      ...(recordError ? { errorCode: classifyProviderError(error.status, error.body).code } : {}),
      latencyMs: Date.now() - startedAt,
    };
  };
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
    if (route.phase) account.phase = route.phase;
  };
  return {
    id: `rotating-${providerId}`,
    async chat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      const path: AttemptRecord[] = [];
      for (const account of accounts) {
        const startedAt = Date.now();
        try {
          carry(routeTarget, account);
          const response = await account.adapter.chat(request, account, upstreamModel, signal);
          const latencyMs = Date.now() - startedAt;
          path.push({
            providerId: account.providerId,
            ...(account.connectionId ? { connectionId: account.connectionId } : {}),
            outcome: 'ok',
            latencyMs,
          });
          served(routeTarget, account);
          if (account.connectionId) onSuccess(account.connectionId, latencyMs);
          record(routeTarget, path);
          return response;
        } catch (error) {
          lastError = error;
          path.push(failedAttempt(account, error, startedAt));
          if (!failoverAllowed(error, signal?.aborted === true)) {
            record(routeTarget, path);
            throw error;
          }
          if (account.connectionId && error instanceof ProviderRequestError) {
            onFailure(account.connectionId, error.status);
          }
        }
      }
      // With one account there is no failover left; a 5xx is usually the edge, so wait briefly and
      // ask once more. Multi-account routes already tried every account, and a second full pass
      // would multiply billing for a provider that is genuinely down.
      if (accounts.length === 1 && signal?.aborted !== true) {
        const retryDelay = safeRateLimitRetryDelay(lastError);
        const account = accounts[0];
        if (account && (retryDelay !== undefined || transientServerFailure(lastError))) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay ?? 300));
          const startedAt = Date.now();
          carry(routeTarget, account);
          const response = await account.adapter.chat(request, account, upstreamModel, signal);
          const latencyMs = Date.now() - startedAt;
          path.push({
            providerId: account.providerId,
            ...(account.connectionId ? { connectionId: account.connectionId } : {}),
            outcome: 'ok',
            latencyMs,
          });
          if (account.connectionId) onSuccess(account.connectionId, latencyMs);
          served(routeTarget, account);
          record(routeTarget, path);
          return response;
        }
      }
      record(routeTarget, path);
      throw lastError ?? new Error('Every account for this provider failed.');
    },
    async *streamChat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      const path: AttemptRecord[] = [];
      for (const account of accounts) {
        const startedAt = Date.now();
        carry(routeTarget, account);
        const iterator = account.adapter.streamChat(request, account, upstreamModel, signal)[Symbol.asyncIterator]();
        let first: IteratorResult<ChatCompletionChunk>;
        try {
          first = await iterator.next();
        } catch (error) {
          lastError = error;
          path.push(failedAttempt(account, error, startedAt));
          if (!failoverAllowed(error, signal?.aborted === true)) {
            record(routeTarget, path);
            throw error;
          }
          if (account.connectionId && error instanceof ProviderRequestError) {
            onFailure(account.connectionId, error.status);
          }
          continue;
        }
        if (first.done) {
          path.push({
            providerId: account.providerId,
            ...(account.connectionId ? { connectionId: account.connectionId } : {}),
            outcome: 'ok',
            latencyMs: Date.now() - startedAt,
          });
          served(routeTarget, account);
          if (account.connectionId) onSuccess(account.connectionId, Date.now() - startedAt);
          record(routeTarget, path);
          return;
        }
        // The first chunk is the commit point: from here the account is the one serving the turn.
        served(routeTarget, account);
        yield first.value;
        try {
          while (true) {
            const next = await iterator.next();
            if (next.done) break;
            yield next.value;
          }
        } catch (error) {
          // The stream died mid-answer. The account stays the one recorded on the target — it is the
          // account that spent quota and failed — and the attempt trail keeps the failure.
          path.push(failedAttempt(account, error, startedAt));
          record(routeTarget, path);
          throw error;
        }
        const latencyMs = Date.now() - startedAt;
        path.push({
          providerId: account.providerId,
          ...(account.connectionId ? { connectionId: account.connectionId } : {}),
          outcome: 'ok',
          latencyMs,
        });
        if (account.connectionId) onSuccess(account.connectionId, latencyMs);
        record(routeTarget, path);
        return;
      }
      // Same single-account grace as `chat`: no chunk reached the caller, so an edge 5xx is safe to
      // retry once. Once the retry yields, any later failure propagates — there is no third attempt.
      if (accounts.length === 1 && signal?.aborted !== true) {
        const retryDelay = safeRateLimitRetryDelay(lastError);
        const account = accounts[0];
        if (account && (retryDelay !== undefined || transientServerFailure(lastError))) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay ?? 300));
          const startedAt = Date.now();
          served(routeTarget, account);
          yield* account.adapter.streamChat(request, account, upstreamModel, signal);
          const latencyMs = Date.now() - startedAt;
          path.push({
            providerId: account.providerId,
            ...(account.connectionId ? { connectionId: account.connectionId } : {}),
            outcome: 'ok',
            latencyMs,
          });
          if (account.connectionId) onSuccess(account.connectionId, latencyMs);
          record(routeTarget, path);
          return;
        }
      }
      record(routeTarget, path);
      throw lastError ?? new Error('Every account for this provider failed.');
    },
  };
}
