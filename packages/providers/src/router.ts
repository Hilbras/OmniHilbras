import { createOpenAICompatibleAdapter, ProviderRequestError } from './adapters/openai-compatible.ts';
import { MODEL_DEGRADED_COOLDOWN_MS, saysModelDegraded } from './errors.ts';
import { nextProxy, proxyDispatcherFor } from './proxy.ts';
import { rotatingAdapter } from './rotation.ts';
import type { ChatTarget, ModelRouter, ProviderAdapter, ProviderStrategy, RouteDefinition } from './types.ts';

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
  /** Operator-disabled model ids: hidden from `models()` and never resolved. */
  private readonly disabled = new Set<string>();
  /** Rotation cursor, only used by a provider whose strategy is `round-robin`. */
  private readonly cursors = new Map<string, number>();
  /** Per-connection cooldown after an account-level provider failure. */
  private readonly unavailable = new Map<string, number>();
  /** Per-model cooldown after a model-scoped provider failure (NVIDIA's `degraded` cluster). */
  private readonly degradedModels = new Map<string, number>();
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

  /**
   * Models currently cooling down and why: a degraded model on one account, or an account that is
   * cooling after an account-level failure. Read-only state for `/v1/models/availability` and the
   * dashboard badge; entries expire on their own.
   */
  availability(now = Date.now()): Array<{
    model: string;
    providerId?: string;
    connectionId?: string;
    reason: 'degraded' | 'cooldown';
    until: string;
  }> {
    const cooling: Array<{
      model: string;
      providerId?: string;
      connectionId?: string;
      reason: 'degraded' | 'cooldown';
      until: string;
    }> = [];
    for (const [key, until] of this.degradedModels) {
      if (until <= now) continue;
      const separator = key.indexOf(':');
      const connectionId = separator > 0 ? key.slice(0, separator) : undefined;
      const model = separator > 0 ? key.slice(separator + 1) : key;
      const providerId = connectionId ? this.connectionProviders.get(connectionId) : undefined;
      cooling.push({
        model,
        ...(providerId ? { providerId } : {}),
        ...(connectionId ? { connectionId } : {}),
        reason: 'degraded',
        until: new Date(until).toISOString(),
      });
    }
    for (const [connectionId, until] of this.unavailable) {
      if (until <= now) continue;
      const providerId = this.connectionProviders.get(connectionId);
      for (const [model, routes] of this.routes) {
        if (!routes.some((route) => route.connectionId === connectionId)) continue;
        cooling.push({
          model,
          ...(providerId ? { providerId } : {}),
          connectionId,
          reason: 'cooldown',
          until: new Date(until).toISOString(),
        });
      }
    }
    return cooling;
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

  /** Replace the disabled model id set read from the catalog store. */
  setDisabled(ids: readonly string[]): this {
    this.disabled.clear();
    for (const id of ids) this.disabled.add(id);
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
    this.disabled.clear();
    this.connectionProviders.clear();
    for (const [name, routes] of other.routes) this.routes.set(name, routes);
    for (const [name, target] of other.aliases) this.aliases.set(name, target);
    for (const id of other.disabled) this.disabled.add(id);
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
    const slashIndex = canonical.indexOf('/');
    const suffix = slashIndex > 0 ? canonical.slice(slashIndex + 1) : undefined;
    if (
      this.disabled.has(model) ||
      this.disabled.has(canonical) ||
      (suffix !== undefined && this.disabled.has(suffix))
    ) {
      return undefined;
    }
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
    return [...this.routes.keys()]
      .filter((model) => model !== '*' && !model.endsWith('/*') && !this.disabled.has(model))
      .sort();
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
    // A degraded model cools only that model on the account that reported it (NVIDIA's
    // `degraded function cannot be invoked`): the account is healthy, a sibling may serve another
    // model, and the model itself is retried after the cooldown.
    const degradedKey = (route: RouteDefinition): string =>
      `${route.connectionId ?? route.providerId}:${upstreamModel}`;
    const isAvailable = (route: RouteDefinition): boolean =>
      (!route.connectionId || (this.unavailable.get(route.connectionId) ?? 0) <= now) &&
      (this.degradedModels.get(degradedKey(route)) ?? 0) <= now;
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
        (connectionId, status, error) => {
          // A degraded model cools the model on this account (15 minutes), not the account itself.
          if (error instanceof ProviderRequestError && saysModelDegraded(error.body)) {
            this.degradedModels.set(`${connectionId}:${upstreamModel}`, Date.now() + MODEL_DEGRADED_COOLDOWN_MS);
            return;
          }
          if (accounts.length === 1) return;
          const cooldown = status === 429 ? 60_000 : status === 401 || status === 403 ? 300_000 : 30_000;
          this.unavailable.set(connectionId, Date.now() + cooldown);
        },
        (connectionId, latencyMs) => {
          // An account that just answered is no longer cooling down, even when this request retried
          // it after a 429.
          this.unavailable.delete(connectionId);
          this.degradedModels.delete(`${connectionId}:${upstreamModel}`);
          this.recordLatency(connectionId, latencyMs);
        },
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
