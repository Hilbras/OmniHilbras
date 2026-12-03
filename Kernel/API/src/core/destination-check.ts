import { lookup, Resolver } from 'node:dns/promises';
import { isPrivateHostname } from './index.js';;

/**
 * Which name resolvers to fall back to when the system one answers with a private address.
 *
 * A router that blackholes a domain — answering `0.0.0.1`, as one was measured doing for a provider
 * host — does not break the *internet*, it breaks the one name. Refusing the provider outright turns
 * that into "this card does not work", which is true of the card and false of the network, and the
 * user is given no way to tell the two apart.
 *
 * The reference implementation (`OmniHilbras.old2/open-sse/utils/proxyFetch.js`) resolves through
 * Google DNS for exactly this reason. This is the same idea, narrowed: the public resolver is asked
 * **only** when the system answer is private, so a working machine does no extra traffic and a
 * deliberately-blocked name still has to survive the same public-address check.
 */
/**
 * The public resolvers, read at call time rather than module load.
 *
 * An embedder that passes a configuration object (or a test that sets the variable after import)
 * otherwise gets the process's boot-time value. Only IPv4 literals are accepted; a hostname here
 * would be resolved by the system resolver before the very check this exists to perform.
 */
function publicDnsServers(): string[] {
  return (process.env.OMNIHILBRAS_PUBLIC_DNS ?? '8.8.8.8,8.8.4.4')
    .split(',')
    .map((server) => server.trim())
    .filter((server) => /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(server));
}

async function resolvePublicly(hostname: string, timeoutMs = 4000): Promise<string[]> {
  const servers = publicDnsServers();
  if (servers.length === 0) return [];
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
  resolver.setServers(servers);
  try {
    return await resolver.resolve4(hostname);
  } catch {
    return [];
  }
}

/**
 * The addresses a hostname should be judged on.
 *
 * Normally this is what the system says. When the system says a *private* address, the same name is
 * asked again of a public resolver, and the two sets are judged together: a name that is private
 * everywhere stays refused, and a name the local resolver invented is rescued.
 *
 * Returned together rather than replacing one with the other, because the transport will connect
 * through whatever resolution it does itself — refusing on any private answer is the safe rule, and
 * the rescue only helps if the public answer is the only public one.
 *
 * The system lookup is also **bounded**: measured on 2026-11, this network's resolver answered some
 * names in 10ms and stalled twenty seconds on others — `inference-api.nousresearch.com` and
 * `api.beatapi.io` hung the full getaddrinfo window while public resolvers held their answers in
 * under 50ms. A stalled lookup is therefore treated like any other unresolvable answer: the public
 * resolver gets its chance, and the check costs a bounded wait instead of a twenty-second stall.
 */
const SYSTEM_LOOKUP_TIMEOUT_MS = 2_500;

export async function resolveForDestinationCheck(hostname: string, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  let addresses: string[];
  try {
    const lookupWork = lookup(hostname, { all: true, verbatim: true });
    const stalled = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`the system resolver did not answer ${hostname} within ${SYSTEM_LOOKUP_TIMEOUT_MS}ms`)), SYSTEM_LOOKUP_TIMEOUT_MS);
      // The losing lookup must not become an unhandled rejection when the timer wins the race.
      lookupWork.catch(() => {});
      timer.unref?.();
    });
    addresses = (await raceAbort(Promise.race([lookupWork, stalled]), signal)).map((entry) => entry.address);
  } catch (error) {
    if (signal?.aborted) throw error;
    // A resolver that fails or stalls is not a verdict about the host: fall through with no local
    // answer and let the public resolver speak, exactly as a private answer would.
    addresses = [];
  }
  // Rescue when the local answer is missing or private — both mean the local resolver is not the
  // authority on this name.
  if (!publicDnsServers().length || (addresses.length > 0 && !addresses.some((address) => isPrivateHostname(address)))) return addresses;

  const published = await resolvePublicly(hostname);
  if (published.length === 0) {
    // Nothing public either: the caller still gets the local answer (possibly none), which is what
    // "did not resolve" was before the rescue existed.
    if (addresses.length === 0) throw new Error(`The host ${hostname} did not resolve.`);
    return addresses;
  }
  // A name blocked locally is the common case; a name that is private *everywhere* keeps every
  // private answer, so the judgement below still refuses it.
  const systemIsAllPrivate = addresses.every((address) => isPrivateHostname(address));
  return systemIsAllPrivate ? published : [...addresses, ...published];
}

/**
 * Refuses a remote provider hostname that resolves to a private or metadata address.
 *
 * The SDK checks the hostname text, which cannot see that `127.0.0.1.nip.io` points at loopback. This
 * check resolves the name and judges every address it returns, with the same rule the SDK applies to
 * literals. A name is refused if any one of its addresses is private, because a client may connect to
 * any of them.
 *
 * ## The limit, stated rather than hidden
 *
 * The transport makes its own connection, which would resolve the name again. A DNS server that answers
 * with a public address to this check and a private one to the connection could win that race. Closing
 * it needs the check to run on the connection's own lookup, which Node's global `fetch` does not expose.
 *
 * The gateway's provider pool (`provider-http.ts`) closes it: the judged addresses are cached with the
 * verdict and handed to the connector's `lookup`, so the address dialled is the address judged and no
 * second resolution happens. With `OMNIHILBRAS_DNS_CACHE_TTL_MS=0` the verdict is not reused, but the
 * addresses just judged are still bound for one second so the same request dials them;
 * `cachedDestinationAddresses` is the seam between the two. The limit that remains is the SDK used on
 * its own, which has no Node connector to hand an address to.
 */
export async function assertPublicDestination(hostname: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const ttl = destinationCacheTtlMs();
  if (ttl > 0) {
    const cached = destinationVerdicts.get(hostname);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.verdict === 'private') throw new Error(`The host ${hostname} resolves to a private address.`);
      return;
    }
    if (cached) destinationVerdicts.delete(hostname);
  }
  // One lookup shared by concurrent requests for the same host, so a health poll and the user
  // request right after it do not each pay for a resolve. A caller's abort ends only that caller's
  // wait; the shared lookup runs to completion and populates the cache for everyone else.
  let work = pendingResolutions.get(hostname);
  if (!work) {
    work = resolveForDestinationCheck(hostname).finally(() => { pendingResolutions.delete(hostname); });
    pendingResolutions.set(hostname, work);
  }
  const addresses = await raceAbort(work, signal);
  if (addresses.length === 0) throw new Error(`The host ${hostname} did not resolve.`);
  const isPrivate = addresses.some((address) => isPrivateHostname(address));
  if (isPrivate) throw new Error(`The host ${hostname} resolves to a private address.`);
  const now = Date.now();
  // Written on every public check, including TTL 0: the connector reads it to dial the address this
  // check judged rather than resolving the name again.
  judgedBindings.set(hostname, { addresses, at: now });
  if (ttl > 0) destinationVerdicts.set(hostname, {
    verdict: 'public',
    // A public verdict carries the addresses it judged, so the connector can dial one of them instead
    // of resolving the name again. A private verdict is never stored: it is refused above.
    addresses,
    expiresAt: now + ttl,
  });
  pruneDestinationMaps(now);
}

/**
 * How long a destination verdict is trusted. `OMNIHILBRAS_DNS_CACHE_TTL_MS=0` disables the cache.
 *
 * The check is a narrowing, not a guarantee (see above), and caching widens that limit by the TTL: a
 * name judged public now is not re-judged for this long. Sixty seconds keeps the traffic win — a
 * health poll and the requests after it share one lookup, and a resolver that stalls for 2.5 s is
 * paid once rather than per request — without holding a stale verdict for the five minutes the
 * reference implementation uses.
 */
export function destinationCacheTtlMs(): number {
  const raw = process.env.OMNIHILBRAS_DNS_CACHE_TTL_MS?.trim();
  if (raw === undefined || raw === '') return 60_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 60_000;
}

type DestinationVerdict = 'public' | 'private';
type CachedDestination = { verdict: DestinationVerdict; addresses: string[]; expiresAt: number };
const destinationVerdicts = new Map<string, CachedDestination>();
const pendingResolutions = new Map<string, Promise<string[]>>();
/**
 * The addresses a check just approved, even when the verdict cache is off.
 *
 * With `OMNIHILBRAS_DNS_CACHE_TTL_MS=0` the verdict is not cached, which is what makes every request
 * re-check — but the connector still asked for the address to dial and, finding nothing, resolved the
 * name a second time and dialled whatever that answer was. That is the DNS-rebinding gap the verdict
 * cache exists to narrow, reopened by the switch that says "check every request". This map is a
 * **binding**, not a cache: the transport writes it immediately before the request, and the connector
 * reads it within the same turn. One second is enough for check→dial and far too short to skip a check
 * for a later request.
 */
const judgedBindings = new Map<string, { addresses: string[]; at: number }>();
const bindingWindowMs = 1_000;
const maxCachedVerdicts = 512;

/** Deletes expired verdicts and bindings, keeping both maps bounded on a long-lived gateway. */
function pruneDestinationMaps(now: number) {
  if (destinationVerdicts.size >= maxCachedVerdicts) {
    for (const [hostname, entry] of destinationVerdicts) {
      if (entry.expiresAt <= now) destinationVerdicts.delete(hostname);
    }
    while (destinationVerdicts.size >= maxCachedVerdicts) {
      const oldest = destinationVerdicts.keys().next();
      if (oldest.done) break;
      destinationVerdicts.delete(oldest.value);
    }
  }
  if (judgedBindings.size >= maxCachedVerdicts) {
    for (const [hostname, entry] of judgedBindings) {
      if (now - entry.at > bindingWindowMs) judgedBindings.delete(hostname);
    }
    while (judgedBindings.size >= maxCachedVerdicts) {
      const oldest = judgedBindings.keys().next();
      if (oldest.done) break;
      judgedBindings.delete(oldest.value);
    }
  }
}

/**
 * The public addresses a hostname was last judged on, or `undefined` when there is no fresh verdict.
 *
 * This is the connector's half of the check. `provider-http.ts` asks it first, so the address dialled is
 * the address judged, and a second resolution — which a network like this one can stall for seconds —
 * is not paid for every new connection. When the cache is disabled (`OMNIHILBRAS_DNS_CACHE_TTL_MS=0`),
 * this returns nothing and the connector resolves for itself; that keeps the "re-check every request"
 * switch honest.
 *
 * Exported rather than kept internal because it is the one fact that ties the security check to the
 * socket, and a test should be able to assert the tie without watching a TLS handshake.
 */
export function cachedDestinationAddresses(hostname: string): string[] | undefined {
  const now = Date.now();
  const cached = destinationVerdicts.get(hostname);
  if (cached && cached.expiresAt > now) {
    if (cached.verdict !== 'public') return undefined;
    return cached.addresses.length > 0 ? [...cached.addresses] : undefined;
  }
  // With the verdict cache off, the binding written by the check immediately before this request is
  // still what the connector must dial — otherwise it resolves again and the judged address is not
  // the connected one.
  const binding = judgedBindings.get(hostname);
  if (binding && now - binding.at <= bindingWindowMs) return [...binding.addresses];
  return undefined;
}

/** Exported for tests and for a caller that wants a re-check after a network change. */
export function clearDestinationCache() {
  destinationVerdicts.clear();
  judgedBindings.clear();
  pendingResolutions.clear();
}

export function destinationCacheSize() {
  return destinationVerdicts.size;
}

function raceAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}
