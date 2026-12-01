import { providerRegistryRow } from '@omnihilbras/tools';
import { OpenAICompatibleAdapter, type OpenAICompatibleAdapterOptions } from '@omnihilbras/sdk-openai';
import type { ProviderAdapter, ProviderCredential, ProviderRegistry } from './index.js';
import { providerAlias } from './provider-alias.js';
import { providerClientHeaders } from './provider-client-identity.js';
import { providerResponsesPath } from './provider-responses-lane.js';

/**
 * The transport a generic adapter is built with.
 *
 * Derived from the adapter's own options rather than importing the SDK's internal `transport.js`
 * path, so the resolver depends only on the package's public surface.
 */
type AdapterTransport = NonNullable<OpenAICompatibleAdapterOptions['transport']>;

/**
 * Resolving a provider id to something that can serve traffic.
 *
 * Extracted because the resolution path was the last place in the Core that branched on a
 * provider's *name*:
 *
 * ```ts
 * if (providerId === 'cline') return this.clineAdapter();
 * if (providerId === 'opencode') return this.zenAdapter();
 * if (providerId === opencodeConsoleProviderId) return this.opencodeConsoleAdapter(providerId);
 * if (providerId === kiroProviderId) return this.kiroAdapter(providerId);
 * if (providerId === chatGptWebProviderId) return this.chatGptWebAdapter();
 * if (providerId === deepseekWebProviderId) return this.deepSeekAdapter();
 * ```
 *
 * Six lines, and the whole provider-coupled execution surface. They exist for one reason: those
 * adapters must be **built on demand**, because each needs a connection id, a lazily-created
 * driver, or a shared access-token cache. That is a factory, and a factory is a registration.
 *
 * ## What this does and does not achieve
 *
 * **Does:** the resolution algorithm in this file contains no provider id at all, and there is a
 * test that says so and fails if one is added. Adding a provider is a `.onDemand()` call rather
 * than a new branch, so the algorithm is the same shape whatever is registered.
 *
 * **Does not:** the service still names each on-demand provider once, when it registers it. The
 * remaining step towards "a provider adds itself" is for adapter modules to carry their own
 * registration, and that is worth doing — but pretending this file has already solved it would be
 * the kind of claim that reads as progress and is not.
 *
 * ## The fallbacks are load-bearing
 *
 * A provider that is neither registered nor on-demand is served as OpenAI-compatible against its
 * saved endpoint. That is what lets a dashboard-added custom endpoint serve traffic with no code
 * change at all, and it is why the registry lookup is tried *before* this fallback rather than
 * after: an explicitly registered adapter must never be shadowed by a generic one.
 *
 * **Measured for an id nothing registers** (1.44.0), because the claim above had only ever been tested
 * with ids that predate the fallback. Four providers added as catalog cards with no adapter —
 * `kimi`, `qwen`, `groq`, `nvidia` — were saved as connections against a loopback port with nothing
 * listening, and a request routed through each:
 *
 * ```
 * save 200   route 502 PROVIDER_UNAVAILABLE     ← reached the endpoint
 * refused as an UNKNOWN provider? no — the fallback engaged
 * ```
 *
 * The `502` is the whole point. A request refused for an unknown provider and a request that reached a
 * dead endpoint look identical to the client and mean opposite things to whoever is debugging; only the
 * second one proves the fallback built an adapter. `tests/new-provider-cards.test.js` covers the half CI
 * can run — that a new card's id collides with no registered adapter and is not mistaken for a
 * web-session provider.
 */
export type PendingEndpoint = { endpoint: string; name: string };

/** What this resolver needs to know about a saved connection. */
type SavedConnection = { id: string; providerId: string; endpoint: string; name: string };

/** The connection an on-demand adapter should be built for, when one exists. */
export type AdapterContext = {
  providerId: string;
  /**
   * The saved connection for this provider, if it has one.
   *
   * Supplied rather than looked up by the factory, because two callers used to look it up
   * *differently* — the resolution path passed the provider id where the health path passed the
   * connection id — and the adapters built from it write refreshed credentials back to the store
   * under that value. Whichever caller built first won, which made the key depend on whether a
   * health probe or a request happened to arrive first.
   */
  connection?: { id: string; endpoint?: string; name?: string };
};

/** Builds an adapter that cannot be constructed up front, because it needs per-connection state. */
export type AdapterFactory = (context: AdapterContext) => ProviderAdapter;

/**
 * What an on-demand provider needs from the save path.
 *
 * `validateOnSave` exists because a capability cannot be inferred from the factory. Several
 * on-demand adapters *do* have a `validateCredential`, and for most of them running it at save time
 * is wrong: proving a ChatGPT Web credential means opening a browser, so a save would launch one
 * and could fail on a network the connection does not otherwise need. The original code handled
 * this by naming Cline in a literal branch; this is the same decision, stated where it is visible.
 */
/**
 * What the gateway can honestly answer when asked to check a candidate credential.
 *
 * - `credential`: the adapter has a real validator (a 1-token probe, a session check, etc.).
 * - `models`: an authenticated catalog read proves the key. Never use this for a provider whose
 *   model list is public — that reports a bogus key as valid, which is the NVIDIA bug.
 * - `none`: nothing can be checked before saving. The sign-in, device flow or token exchange is
 *   the proof; saying otherwise is how a Check button reports a green result for an empty string.
 */
export type CredentialValidationStrategy = 'credential' | 'models' | 'none';

export type OnDemandOptions = {
  /**
   * Prove the credential before storing it, for a provider that is absent from the registry and
   * therefore invisible to the registry's own capability check.
   *
   * Defaults to false. Guessing `true` because an adapter happens to have a validator is how a save
   * button starts opening browsers.
   *
   * `'api-key'` validates a pasted key but not an OAuth credential. The token exchange already
   * proved that grant; running the key probe afterwards can reject it for a reason that is not
   * about the sign-in — Nous answers 403 for an account whose free probe model is unavailable, and
   * that used to discard a grant the portal had just approved.
   */
  validateOnSave?: boolean | 'api-key';
  /**
   * What a Check request may do with a candidate key. Defaults to `none` so an undeclared provider
   * cannot silently inherit a catalog read that proves nothing.
   */
  validation?: CredentialValidationStrategy;
};

export class ProviderResolver {
  private readonly onDemandFactories = new Map<string, AdapterFactory>();
  private readonly onDemandOptions = new Map<string, OnDemandOptions>();
  private readonly dynamic = new Map<string, { endpoint: string; adapter: ProviderAdapter }>();

  /**
   * `transport` is the gateway's configured one, so a generic adapter built here inherits the same
   * streaming and request budgets as every registered adapter. Without it the adapter built its own
   * transport and fell back to the SDK's 30 s default, which aborted a slow reasoning turn before
   * the executor's deadline.
   */
  constructor(private readonly registry: ProviderRegistry, private readonly transport?: AdapterTransport) {}

  private adapterOptions(): { transport?: AdapterTransport } {
    return this.transport ? { transport: this.transport } : {};
  }

  /**
   * The config a generic adapter carries for a provider that gates on the client's identity.
   *
   * Empty for every provider but the one in the table, and a test pins that: the header this carries is
   * another vendor's client, so sending it anywhere else would misattribute this gateway's traffic to a
   * tool it is not. `provider-client-identity.ts` holds the measurement and what the impersonation is.
   */
  private identityOptions(providerId: string): { headers?: Record<string, string> } {
    const headers = providerClientHeaders(providerId);
    return headers ? { headers } : {};
  }

  /**
   * The Responses lane a generic adapter carries, for a provider that serves part of its catalog there.
   *
   * Empty for every provider but the one in the table, for the same reason the identity option is: a lane
   * configured on the wrong provider is a request sent to an endpoint that does not exist. The measurement,
   * and why the lane is learned per model rather than switched per provider, are in
   * `provider-responses-lane.ts`.
   */
  private responsesOptions(providerId: string): { responsesPath?: string } {
    const path = providerResponsesPath(providerId);
    return path ? { responsesPath: path } : {};
  }

  /**
   * Registers an adapter that has to be built when it is first needed.
   *
   * A factory rather than a value, because an instance would be shared across connections that
   * need different credentials. The factory receives the provider id so a multi-connection
   * provider can build a per-connection adapter.
   */
  onDemand(providerId: string, factory: AdapterFactory, options: OnDemandOptions = {}) {
    this.onDemandFactories.set(providerId, factory);
    this.onDemandOptions.set(providerId, options);
    return this;
  }

  /**
   * Whether a credential for this provider should be proven before the connection is stored.
   *
   * A registered adapter is asked what it can do. An on-demand one is asked what it *declared*,
   * because a factory cannot be inspected without building the adapter — and building it to answer
   * a question is how a save button ends up opening a browser.
   *
   * `'api-key'` depends on the credential, which is why the credential is part of the question: an
   * OAuth grant was proved by its exchange and must not be re-judged by a probe that can fail for
   * reasons unrelated to the sign-in.
   */
  canValidateCredential(providerId: string, credential?: ProviderCredential): boolean {
    const registered = this.registry.get(providerId);
    if (registered) return Boolean(registered.validateCredential);
    const policy = this.onDemandOptions.get(providerId)?.validateOnSave;
    if (policy === 'api-key') return credential?.type !== 'oauth';
    return policy === true;
  }

  /**
   * How the Check route may answer for this provider.
   *
   * A registered adapter is asked what it implements; an on-demand one is asked what it declared.
   * `none` is the default rather than a guess, because a public catalog would otherwise make every
   * unchecked provider answer "valid" for any string.
   */
  validationStrategy(providerId: string): CredentialValidationStrategy {
    const registered = this.registry.get(providerId);
    if (registered) return registered.validateCredential ? 'credential' : 'none';
    return this.onDemandOptions.get(providerId)?.validation ?? 'none';
  }

  /** Whether an on-demand registration stated its strategy, rather than inheriting the safe default. */
  hasDeclaredValidation(providerId: string): boolean {
    const options = this.onDemandOptions.get(providerId);
    return Boolean(options && Object.prototype.hasOwnProperty.call(options, 'validation'));
  }

  /** The ids this resolver builds on demand, in registration order. */
  onDemandIds(): string[] {
    return [...this.onDemandFactories.keys()];
  }

  /**
   * The on-demand adapters whose provider actually has a credential.
   *
   * This replaces six hand-written branches, one per provider, that each looked for a connection
   * with a credential and built an adapter. Two of them needed the connection id and four did not,
   * so the six shapes were not the same shape — and the two that took an id were called with the
   * provider id from one path and the connection id from the other.
   *
   * A provider with no static configuration is only polled once a credential exists, because
   * probing it without one costs a request that cannot succeed. That rule is the whole of this
   * method.
   */
  async active(connections: ReadonlyArray<{ id: string; providerId: string; hasCredential: boolean; endpoint?: string; name?: string }>): Promise<ProviderAdapter[]> {
    const adapters: ProviderAdapter[] = [];
    /**
     * A saved connection for a provider with no dedicated adapter (a generic OpenAI-compatible endpoint, such
     * as apmix or xKiro) is served by the same generic adapter `resolve` builds for it. Without this it is
     * never listed as active, so its health check reports "no active connection" even though a credential
     * is saved and chat reaches it.
     */
    for (const connection of connections) {
      if (!connection.hasCredential) continue;
      if (this.onDemandFactories.has(connection.providerId) || this.registry.get(connection.providerId)) continue;
      // The registry row is the provider's own base; the connection may override it with a custom endpoint.
      const endpoint = connection.endpoint || providerRegistryRow(connection.providerId)?.baseUrl;
      if (!endpoint) continue;
      const cached = this.dynamic.get(connection.providerId);
      if (cached && cached.endpoint === endpoint) {
        adapters.push(cached.adapter);
        continue;
      }
      const adapter = new OpenAICompatibleAdapter({ id: connection.providerId, name: connection.name ?? connection.providerId, baseUrl: endpoint, ...this.identityOptions(connection.providerId), ...this.responsesOptions(connection.providerId) }, this.adapterOptions());
      this.dynamic.set(connection.providerId, { endpoint, adapter });
      adapters.push(adapter);
    }
    for (const [providerId, factory] of this.onDemandFactories) {
      // A provider's own connection wins. The alias fallback remains for a shared card whose owner
      // connection existed before per-record credential links.
      const canonical = providerAlias(providerId) ?? providerId;
      const own = connections.find((item) => item.providerId === providerId && item.hasCredential);
      const connection = own ?? connections.find((item) => item.providerId === canonical && item.hasCredential);
      if (!connection) continue;
      adapters.push(factory({ providerId, connection: { id: connection.id, endpoint: connection.endpoint, name: connection.name } }));
    }
    return adapters;
  }

  /**
   * The connection this provider has, if any.
   *
   * Asked for rather than passed in, so a caller cannot supply a different answer to this and to
   * `active()`.
   */
  private async savedConnectionFor(
    providerId: string,
    listConnections?: () => Promise<ReadonlyArray<SavedConnection>>,
  ): Promise<SavedConnection | undefined> {
    if (!listConnections) return undefined;
    const all = await listConnections();
    // A card that deliberately shares an account reads the owner's connection. The provider id stays
    // the card's, so the adapter and its failures still name what the user asked for. No card aliases
    // another today; Cline and ClinePass have separate records.
    const owner = providerAlias(providerId);
    return all.find((item) => item.providerId === providerId) ?? (owner ? all.find((item) => item.providerId === owner) : undefined);
  }

  /**
   * The routed account, when the caller named one.
   *
   * Resolving by provider id returns the **first** connection, so every account of a provider was
   * served by an adapter built for the first one. That is only cosmetic for a stateless adapter and
   * wrong for one that writes a refreshed token back: the second account's renewal landed on the
   * first. The executor has the connection id at dispatch, so it is passed here rather than guessed.
   */
  private async savedConnectionById(
    connectionId: string,
    listConnections?: () => Promise<ReadonlyArray<SavedConnection>>,
  ): Promise<SavedConnection | undefined> {
    if (!listConnections) return undefined;
    return (await listConnections()).find((item) => item.id === connectionId);
  }

  /**
   * The adapter for a provider, building it if it has to be built.
   *
   * Order matters and is not arbitrary: on-demand first, because those adapters are *specific* to
   * their provider and a generic OpenAI-compatible one would be wrong; then the registry; then the
   * saved-endpoint fallback, which is the only path that invents an adapter.
   */
  async resolve(providerId: string, pendingEndpoint?: PendingEndpoint, listConnections?: () => Promise<ReadonlyArray<SavedConnection>>, connectionId?: string): Promise<ProviderAdapter> {
    // A named connection wins over the provider's first one, and the two are looked up by their own
    // ids rather than by a provider id that happens to equal one of them.
    const saved = connectionId
      ? await this.savedConnectionById(connectionId, listConnections)
      : await this.savedConnectionFor(providerId, listConnections);
    const factory = this.onDemandFactories.get(providerId);
    if (factory) {
      // Only the id crosses. The saved connection is looked up here rather than in the factory, so
      // this path and `active()` cannot disagree about which connection an adapter belongs to — and
      // the rest of the record stays the connection layer's business rather than becoming a second
      // opinion about the endpoint.
      return factory({ providerId, ...(saved ? { connection: { id: saved.id, endpoint: saved.endpoint, name: saved.name } } : {}) });
    }

    // A connection being saved is not in the store yet, so the caller can pass the endpoint it is
    // about to use.
    const own = providerRegistryRow(providerId);
    const endpoint = pendingEndpoint
      ?? (saved?.endpoint ? { endpoint: saved.endpoint, name: saved.name } : undefined)
      ?? (own ? { endpoint: own.baseUrl, name: own.name } : undefined);
    const registered = this.registry.get(providerId);
    if (registered) return registered;
    if (!endpoint) return this.registry.require(providerId);

    // Cached per endpoint, so a stable connection reuses one adapter — and a *changed* endpoint
    // gets a new one, because reusing the old adapter would keep sending to the old host.
    const cached = this.dynamic.get(providerId);
    if (cached && cached.endpoint === endpoint.endpoint) return cached.adapter;
    const adapter = new OpenAICompatibleAdapter({ id: providerId, name: endpoint.name, baseUrl: endpoint.endpoint, ...this.identityOptions(providerId), ...this.responsesOptions(providerId) }, this.adapterOptions());
    this.dynamic.set(providerId, { endpoint: endpoint.endpoint, adapter });
    return adapter;
  }

  /** The registered adapter for a provider, or a named failure. For callers that will not accept a synthesised one. */
  require(providerId: string): ProviderAdapter {
    return this.registry.require(providerId);
  }
}
