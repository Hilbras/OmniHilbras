import { ProviderError, type ProviderAdapter, type ProviderHealth, type ProviderRequestContext } from './index.js';;
// The registry lives with routing rather than in the SDK, because it exists to answer one
// question: "who is ejected?". It is read by `resolveRoute` and written here, and the two are
// deliberately the same object so a failure recorded by a request and a failure recorded by a
// sweep cannot disagree.
import { HealthRegistry, saysAllowanceExhausted } from './routing.js';
import type { ModelCooldown } from './connections.js';

/**
 * Health, as its own concern.
 *
 * Extracted from `GatewayService` because health is a **cross-cutting** concern that had ended up
 * as one of nine things the service was simultaneously responsible for, and because a health check
 * that is entangled with routing is a health check that can only be tested by running routing.
 *
 * The boundary is two questions and nothing else: *which adapters exist*, and *what context does
 * this adapter need to be asked*. Both are supplied by the service as closures, so this file has
 * no knowledge of connections, OAuth, or model discovery — and can be exercised without any of it.
 *
 * ## Three things this had wrong once, kept here so they are not re-learned
 *
 * **A sweep per request.** `GET /health` used to call `refreshHealth()` every time, probing
 * thirteen providers on each call — 8.45 s, each probe a real request to somebody's API. Worse,
 * the browser allows six connections per origin and the page asks for health on load, so a sweep
 * that outlived the poll interval queued the next behind it: health requests monopolised the pool
 * and ordinary requests queued behind *them*. A chat turn that answers in six seconds took over a
 * minute, which is indistinguishable from a model that hangs. The report is now served from the
 * last sweep, and `checkedAt` is reported so its age is visible rather than implied.
 *
 * **A check that proved nothing.** DeepSeek Web's check reported `healthy` from a cached
 * credential, so it looked like a successful check because something was returned. A health check
 * has to ask now; the cache is for the request path.
 *
 * **A verdict with no reason.** Four adapters reported `unavailable` from a bare `catch {}` with
 * no message, so the dashboard could not say whether the key was rejected, the endpoint was wrong,
 * or the provider was down. Three different fixes, one indistinguishable answer. The contract test
 * for this is in the SDK; the reason is required here too, because a manager that accepts a
 * reasonless verdict will keep producing them.
 */

export type GatewayProviderHealth = ProviderHealth & {
  providerId: string;
};

export type HealthReport = {
  status: 'ok' | 'degraded';
  checkedAt: string;
  providers: GatewayProviderHealth[];
  /** How long the sweep took, when the caller measured it. */
  durationMs?: number;
};

/**
 * What a health check needs from the rest of the gateway.
 *
 * Deliberately the smallest thing that works. Passing the service itself would have made the
 * extraction cosmetic; passing these two questions makes the manager testable in isolation and
 * makes the coupling visible — if health ever needs a third thing from the gateway, that is the
 * signal that a boundary is wrong rather than a reason to widen this interface.
 */
export type HealthProbeSource = {
  /** Adapters that can actually serve traffic right now. */
  adapters(signal?: AbortSignal): Promise<ProviderAdapter[]>;
  /** The request context an adapter should be asked in, carrying its credential. */
  contextFor(adapterId: string, signal?: AbortSignal): Promise<ProviderRequestContext>;
  /**
   * Whether the stored credential is already known to have expired, without a request.
   *
   * Optional so an embedder that does not track credential expiry is unaffected, and *only* ever
   * used to skip a probe that cannot succeed. A provider's own health check still runs whenever the
   * answer is not already known, because a credential that is not expired may still have been
   * revoked.
   */
  credentialStanding?(adapterId: string, signal?: AbortSignal): Promise<{ state: 'expired' | 'valid' | 'unknown' }>;
};

const defaultHealthIntervalMs = 60_000;
const defaultFailureThreshold = 3;
/**
 * How many adapter probes one sweep runs at once.
 *
 * Three is a compromise, not a measurement of provider capacity: enough to finish a sweep of a dozen
 * providers in a few rounds, few enough that a health pass cannot occupy every slot the gateway's own
 * traffic needs.
 */
const defaultProbeConcurrency = 3;

export class HealthManager {
  private readonly registry: HealthRegistry;
  private readonly onPass?: (report: HealthReport) => void;
  private intervalMs: number;
  private failureThreshold: number;
  private timer?: ReturnType<typeof setInterval>;
  /** The delayed first sweep, when `start` was asked to keep it out of the first-request window. */
  private kickoff?: ReturnType<typeof setTimeout>;
  /** The most recent sweep, served to every `GET /health` until the next one lands. */
  private lastHealth: HealthReport | undefined;
  /** The sweep in flight, so concurrent callers share one rather than each starting one. */
  private inFlight: Promise<HealthReport> | undefined;
  /** How many adapters one sweep probes at once. Small enough to leave the request path room. */
  private readonly probeConcurrency: number;

  constructor(
    private readonly source: HealthProbeSource,
    options: { now?: () => number; recoveryCooldownMs?: number; maxRecoveryCooldownMs?: number; intervalMs?: number; failureThreshold?: number; probeConcurrency?: number; persistCooldown?: (key: string, cooldown: ModelCooldown | undefined) => void; onPass?: (report: HealthReport) => void } = {},
  ) {
    this.registry = new HealthRegistry(options.now ?? (() => Date.now()), options.recoveryCooldownMs, options.maxRecoveryCooldownMs, options.persistCooldown);
    this.intervalMs = options.intervalMs ?? defaultHealthIntervalMs;
    this.failureThreshold = options.failureThreshold ?? defaultFailureThreshold;
    this.probeConcurrency = Math.max(1, options.probeConcurrency ?? defaultProbeConcurrency);
    this.onPass = options.onPass;
  }

  /** Cooldowns read back from the vault at startup. Best-effort and never awaited by a request. */
  seedModelCooldowns(cooldowns: Record<string, ModelCooldown>) {
    this.registry.seedModelCooldowns(cooldowns);
  }

  /** The account answered for this model, so the pair is no longer cooling. */
  clearModelCooldown(providerId: string, modelId: string, connectionId?: string) {
    this.registry.clearModelCooldown(connectionId ?? providerId, modelId);
  }

  setFailureThreshold(threshold: number) {
    this.failureThreshold = threshold;
  }

  getFailureThreshold() {
    return this.failureThreshold;
  }

  /** How often background polling runs. 0 keeps it off. */
  setInterval(intervalMs: number) {
    this.intervalMs = intervalMs;
    if (this.timer) this.start();
  }

  /**
   * Starts polling so routing reflects reality without waiting for a request.
   *
   * `delayMs` exists for the **startup** sweep. A gateway that probes every provider on the same tick
   * it starts listening spends its first seconds competing with the first requests; a short delay
   * lets the server answer, then measures. Direct callers and tests keep the default of zero.
   */
  start(intervalMs = this.intervalMs, options: { delayMs?: number } = {}) {
    this.stop();
    this.intervalMs = intervalMs;
    if (intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.refresh();
    }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
    const delayMs = Math.max(0, options.delayMs ?? 0);
    if (delayMs === 0) {
      void this.refresh();
      return;
    }
    this.kickoff = setTimeout(() => {
      this.kickoff = undefined;
      void this.refresh();
    }, delayMs);
    (this.kickoff as { unref?: () => void }).unref?.();
  }

  stop() {
    if (this.kickoff) clearTimeout(this.kickoff);
    this.kickoff = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Records a success or failure for the ejection counters, for callers outside a sweep. */
  recordSuccess(providerId: string, latencyMs: number, checkedAt: string, connectionId?: string) {
    this.registry.recordSuccess(connectionId ?? providerId, latencyMs, checkedAt);
  }

  noteLoginRefused(providerId: string, reason: string, connectionId?: string) {
    this.registry.noteLoginRefused(connectionId ?? providerId, reason);
  }

  recordFailure(providerId: string, code: string, message: string, connectionId?: string) {
    this.registry.recordFailure(connectionId ?? providerId, code, message);
  }

  /** Routing's view of a provider's health, or undefined when it has never been checked. */
  snapshot(providerId: string) {
    return this.registry.snapshot(providerId, this.failureThreshold);
  }

  /**
   * The registry itself, for `resolveRoute`.
   *
   * Routing reads failure counts to decide who is ejected and should not have to know that the
   * counters live here. Exposing the registry rather than new counting methods keeps
   * `resolveRoute`'s provider-agnostic signature unchanged, and keeps this the single owner of
   * the counters.
   */
  snapshotRegistry() {
    return this.registry;
  }

  /** A cheap change-detection string over stored health state; never probes a provider (Phase 4). */
  healthFingerprint() {
    return this.registry.fingerprint();
  }

  recordModelRateLimit(providerId: string, modelId: string, input: { retryAfterMs?: number }, connectionId?: string) {
    this.registry.recordModelRateLimit(connectionId ?? providerId, modelId, input);
  }

  /**
   * Polls every active adapter and folds the result into routing state.
   *
   * Stores the result, and shares an in-flight sweep between concurrent callers: without the
   * sharing, a page reload and the background timer landing together would each start their own
   * thirteen probes.
   */
  refresh(signal?: AbortSignal): Promise<HealthReport> {
    if (!this.inFlight) {
      const started = Date.now();
      this.inFlight = this.sweep(signal)
        .then((report) => {
          this.onPass?.({ ...report, durationMs: Date.now() - started });
          return report;
        }, (error: unknown) => {
          throw error;
        })
        .finally(() => {
          this.inFlight = undefined;
        });
    }
    return this.inFlight;
  }

  private async sweep(signal?: AbortSignal): Promise<HealthReport> {
    const adapters = await this.source.adapters(signal);
    /**
     * Bounded, not all at once.
     *
     * `Promise.all` over every adapter started every health probe on the same tick: thirteen real
     * requests, each carrying a credential, competing with the traffic the sweep exists to describe
     * (measured 8.45 s for one such pass). A small worker pool keeps the same total work and the same
     * per-adapter timeout while leaving the gateway's own request path room to answer. Order is
     * preserved by index, so the report still reads in adapter order.
     */
    const providers = new Array<GatewayProviderHealth>(adapters.length);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= adapters.length) return;
        providers[index] = await this.probe(adapters[index]!, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.probeConcurrency, adapters.length) }, worker));
    const report: HealthReport = {
      status: providers.some((provider) => provider.status !== 'healthy') ? 'degraded' : 'ok',
      checkedAt: new Date().toISOString(),
      providers,
    };
    this.lastHealth = report;
    return report;
  }

  /**
   * The report, from the last sweep rather than a new one.
   *
   * A background sweep already runs every 60 s, so the freshest honest answer is almost always at
   * most that old — and the caller is told when, rather than being handed something that implies
   * it was just measured.
   */
  report(signal?: AbortSignal): Promise<HealthReport> {
    if (this.lastHealth) return Promise.resolve(this.lastHealth);
    return this.refresh(signal);
  }

  /**
   * Health for one provider, without the cost of the whole sweep.
   *
   * A provider that is not in the active set is named in the error rather than reported
   * unhealthy: "no such provider" and "this provider is down" are different problems, and the
   * second sends the user to fix a credential that was never the issue.
   */
  async forProvider(providerId: string, signal?: AbortSignal): Promise<GatewayProviderHealth> {
    const adapters = await this.source.adapters(signal);
    const adapter = adapters.find((item) => item.id === providerId);
    if (!adapter) {
      const message = `OmniHilbras has no active connection for ${providerId}. Connect it first, then test it.`;
      throw new ProviderError('NOT_FOUND', message, { providerId, publicMessage: message });
    }
    return this.probe(adapter, signal);
  }

  /**
   * Asks one adapter, and records the outcome.
   *
   * `unavailable` returned by an adapter is recorded as a **failure** rather than a success.
   * Recording it as success made routing report a healthy provider with zero failures while
   * `/health` said unavailable, and it corrupted the very counting that drives ejection.
   */
  private async probe(adapter: ProviderAdapter, signal?: AbortSignal): Promise<GatewayProviderHealth> {
    // Asked before anything is spent. A ChatGPT Web check launches a browser, and this is the one
    // question whose answer is already written down in the credential.
    if (this.source.credentialStanding) {
      const standing = await this.source.credentialStanding(adapter.id, signal);
      if (standing.state === 'expired') {
        const message = 'This connection’s session has expired. Sign in again.';
        return { providerId: adapter.id, status: 'unavailable', verified: 'credential', checkedAt: new Date().toISOString(), message };
      }
    }
    if (!adapter.healthCheck) {
      return { providerId: adapter.id, status: 'unavailable', verified: 'credential', checkedAt: new Date().toISOString(), message: 'Health checks are not supported.' };
    }
    const startedAt = Date.now();
    try {
      const context = await this.source.contextFor(adapter.id, signal);
      const health = await adapter.healthCheck(context);
      if (health.status === 'unavailable') {
        /**
         * A verdict without a reason is a guess wearing a status.
         *
         * Four adapters shipped exactly that — a bare `catch {}` reporting `unavailable` with
         * nothing attached — so the dashboard could not say whether the key was rejected, the
         * endpoint was wrong, or the provider was down. Three different fixes, one
         * indistinguishable answer.
         *
         * The provider contract now catches that at build time, but a manager that merely passes
         * the omission along will keep producing it for anything the contract does not cover. The
         * boundary fills the gap so the shape cannot be wrong, rather than trusting nine call
         * sites to each remember.
         */
        const message = health.message?.trim() || `${adapter.name} reported itself unavailable without saying why.`;
        /**
         * An exhausted allowance is reported, never charged to health.
         *
         * This is the second half of the ZCode failure, and the half that did the most damage. This
         * sweep spends a **real turn** per adapter (`healthCheck` posts a chat), so an account with no
         * allowance refuses it — and the refusal was recorded against `adapter.id`, which for a
         * provider with several connections is the **provider**. Both accounts were then read as
         * unhealthy through `isUnhealthy(connection.providerId)`, and the escalation
         * (`30 s × 2^(failures - threshold)`) held them both out for about half an hour, including the
         * account that was working. The dashboard still sees the reason; the router is not lied to.
         */
        if (!saysAllowanceExhausted(message)) this.registry.recordFailure(adapter.id, 'PROVIDER_UNAVAILABLE', message);
        return { ...health, providerId: adapter.id, message };
      }
      this.registry.recordSuccess(adapter.id, health.latencyMs ?? Date.now() - startedAt, health.checkedAt);
      return { providerId: adapter.id, latencyMs: Date.now() - startedAt, ...health };
    } catch (error) {
      this.registry.recordFailure(adapter.id, 'PROVIDER_UNAVAILABLE', 'The provider health check failed.');
      return {
        providerId: adapter.id,
        status: 'unavailable',
        // The probe never got as far as asking, so it established nothing about inference. Say so
        // rather than letting a thrown check read as a verdict about the route.
        verified: 'credential',
        checkedAt: new Date().toISOString(),
        // The underlying reason, because "The provider health check failed" points the user at the
        // provider when the cause was their own connection.
        message: error instanceof Error ? error.message : 'The provider health check failed.',
      };
    }
  }
}
