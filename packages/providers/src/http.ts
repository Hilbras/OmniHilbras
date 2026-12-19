import { lookup as dnsLookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { Agent } from 'undici';

/**
 * DNS answers are rotated per connection attempt.
 *
 * A provider edge behind one hostname can publish several addresses and one of them can blackhole
 * (`Connect Timeout Error (attempted addresses: 54.209.113.133:443, timeout: 15000ms)`), while the
 * others answer in 160 ms. The OS resolver returns them in a stable order, so every fresh socket —
 * including the transient retry — started from the same dead edge. This lookup hands Node the list
 * starting at the next address, so a retry naturally tries another one. `autoSelectFamily` then
 * still falls through the rest of the list.
 */
const lookupCursor = new Map<string, number>();

const rotatingLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    const list = addresses as Array<{ address: string; family: number }>;
    if (list.length === 0) {
      callback(Object.assign(new Error(`No address found for ${hostname}`), { code: 'ENOTFOUND' }), '', 0);
      return;
    }
    const cursor = (lookupCursor.get(hostname) ?? 0) % list.length;
    lookupCursor.set(hostname, cursor + 1);
    const rotated = list.length > 1 ? [...list.slice(cursor), ...list.slice(0, cursor)] : list;
    if (options.all) {
      callback(null, rotated);
      return;
    }
    callback(null, rotated[0]?.address ?? '', rotated[0]?.family);
  });
};

/**
 * One keep-alive pool for every provider request.
 *
 * Node's global `fetch` keeps an idle connection for four seconds. Measured against NVIDIA: a cold
 * TLS+request is ~585 ms, a reused connection ~190 ms, and a request five seconds later paid the
 * handshake again. The dashboard probes on page load, saves a key, refreshes a catalog and tests a
 * model minutes apart, so every one of those calls was cold. This Agent keeps the connection for two
 * minutes and negotiates HTTP/2 where the provider supports it, so a second request reuses the
 * session instead of rebuilding it.
 *
 * Set `OMNIHILBRAS_PROVIDER_HTTP2=0` to force HTTP/1.1 globally.
 */
export const PROVIDER_KEEP_ALIVE_MS = 120_000;

export const providerDispatcher = new Agent({
  allowH2: process.env.OMNIHILBRAS_PROVIDER_HTTP2 !== '0',
  // Two minutes, not 65 s: a dashboard session tests a provider, opens its page and tests again
  // within that window. Servers that close idle sessions sooner surface as GOAWAY and are handled
  // by the HTTP/1.1 fallback below.
  keepAliveTimeout: PROVIDER_KEEP_ALIVE_MS,
  keepAliveMaxTimeout: 600_000,
  connections: 32,
  /**
   * Reasoning streams can run for several minutes with sparse output. Undici's default 300 s
   * body/headers timeout cut four legitimate deepseek reasoning turns (`stream failed: terminated:
   * Body Timeout Error` at 351–595 s in the ledger). A streaming request has no fixed duration;
   * the 10-minute idle read timeout is long enough to cover a slow thinking turn while still
   * releasing a genuinely dead socket.
   */
  headersTimeout: 10 * 60_000,
  bodyTimeout: 10 * 60_000,
  // 15 s, not 5: TLS + ALPN against a distant edge can exceed 5 s even when the request later
  // succeeds — measured Groq at 7 s on HTTP/1.1, which a 5 s connect budget turned into 'fetch failed'.
  // Happy Eyeballs stays explicit: an edge with several A records must try the next address when one
  // blackholes, instead of spending the whole 15 s on it and reporting a connect timeout.
  connect: {
    timeout: 15_000,
    autoSelectFamily: true,
    autoSelectFamilyAttemptTimeout: 250,
    lookup: rotatingLookup,
  },
});

/**
 * The HTTP/1.1 pool used when an origin closes its HTTP/2 session.
 *
 * `GOAWAY` with code 0 is a graceful "this connection is going away" — common on Cloudflare-style
 * edges and after an idle session outlives the server's own limit. Undici surfaces the in-flight
 * request as `fetch failed: HTTP/2: "GOAWAY" frame received with code 0` instead of retrying it, so
 * the gateway used to report a network failure for a request the provider never saw.
 */
const http1Dispatcher = new Agent({
  allowH2: false,
  // Two minutes, not 65 s: a dashboard session tests a provider, opens its page and tests again
  // within that window. Servers that close idle sessions sooner surface as GOAWAY and are handled
  // by the HTTP/1.1 fallback below.
  keepAliveTimeout: 120_000,
  keepAliveMaxTimeout: 600_000,
  connections: 32,
  headersTimeout: 10 * 60_000,
  bodyTimeout: 10 * 60_000,
  connect: {
    timeout: 15_000,
    autoSelectFamily: true,
    autoSelectFamilyAttemptTimeout: 250,
    lookup: rotatingLookup,
  },
});

/** How long an origin stays on HTTP/1.1 after a GOAWAY. */
function cooldownMs(): number {
  const configured = Number(process.env.OMNIHILBRAS_PROVIDER_HTTP1_COOLDOWN_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 5 * 60_000;
}

const http1Until = new Map<string, number>();

/** True when the request failed on a closing HTTP/2 connection, where one HTTP/1.1 retry is safe. */
export function isHttp2Goaway(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === 'string') {
      if (/GOAWAY|ERR_HTTP2_GOAWAY|REFUSED_STREAM/i.test(current)) return true;
      break;
    }
    if (typeof current !== 'object') break;
    const record = current as { message?: unknown; code?: unknown; cause?: unknown };
    if (typeof record.message === 'string' && /GOAWAY|REFUSED_STREAM/i.test(record.message)) return true;
    if (typeof record.code === 'string' && /GOAWAY|REFUSED_STREAM/i.test(record.code)) return true;
    current = record.cause;
  }
  return false;
}

function originOf(input: Parameters<typeof fetch>[0]): string | undefined {
  try {
    if (input instanceof URL) return input.origin;
    if (typeof input === 'string') return new URL(input).origin;
    if (typeof input === 'object' && input !== null && 'url' in input) return new URL(String(input.url)).origin;
  } catch {
    // A relative URL has no origin to pin; the caller's base is elsewhere.
  }
  return undefined;
}

/**
 * A failure that happened before the provider could answer: the socket died while the request was
 * still being written (a stale keep-alive socket the edge closed first), a TLS handshake was reset,
 * the TCP connect timed out, or a temporary DNS failure. None of these is a provider answer, so a
 * fresh attempt is safe.
 */
const TRANSIENT_MESSAGE =
  /EPIPE|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Connect Timeout|socket hang up|other side closed|Client network socket disconnected|secure TLS connection/i;
const TRANSIENT_CODE = /^(EPIPE|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;
const TLS_HANDSHAKE_MESSAGE = /secure TLS connection|Client network socket disconnected/i;
const CONNECT_TIMEOUT_MESSAGE = /Connect Timeout|UND_ERR_CONNECT_TIMEOUT/i;

function errorChain(error: unknown): unknown[] {
  const seen = new Set<unknown>();
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    chain.push(current);
    if (typeof current !== 'object') break;
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

function recordMessage(current: unknown): string | undefined {
  if (typeof current === 'string') return current;
  if (typeof current !== 'object' || current === null) return undefined;
  const message = (current as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}

export function isTransientTransportFailure(error: unknown): boolean {
  for (const current of errorChain(error)) {
    if (typeof current === 'string') {
      if (TRANSIENT_MESSAGE.test(current)) return true;
      continue;
    }
    if (typeof current !== 'object' || current === null) continue;
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_CODE.test(code)) return true;
    const message = recordMessage(current);
    if (message && TRANSIENT_MESSAGE.test(message)) return true;
  }
  return false;
}

/** True when the TCP/TLS connect itself timed out (usually one dead address of several). */
export function isConnectTimeout(error: unknown): boolean {
  return errorChain(error).some((current) => {
    if (typeof current === 'string') return CONNECT_TIMEOUT_MESSAGE.test(current);
    if (typeof current !== 'object' || current === null) return false;
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && CONNECT_TIMEOUT_MESSAGE.test(code)) return true;
    const message = recordMessage(current);
    return message !== undefined && CONNECT_TIMEOUT_MESSAGE.test(message);
  });
}

/** True when a provider's edge reset the TLS handshake before any response existed. */
export function isTlsHandshakeFailure(error: unknown): boolean {
  return errorChain(error).some((current) => {
    const message = recordMessage(current);
    return message !== undefined && TLS_HANDSHAKE_MESSAGE.test(message);
  });
}

/**
 * `fetch` with the shared dispatcher and retries for a failure that produced no response.
 *
 * Retries are deliberately limited to errors raised **before a response exists** (this function's
 * await is the header phase): a GOAWAY means the stream was not answered, so re-sending it cannot
 * bill or generate twice. A failure after headers is surfaced to the adapter as a stream error.
 * A stale keep-alive socket (`write EPIPE` / ECONNRESET), a connect timeout and a temporary DNS
 * failure get one fresh attempt; a reset TLS handshake gets two, because that edge behavior is
 * fast, intermittent and happened before the provider saw the request.
 *
 * A caller can pass its own `dispatcher` (a proxy agent from a proxy-pool connection). Retries then
 * stay on that dispatcher: falling back to the direct pool would leak a request outside the
 * configured egress.
 */
export type ProviderRequestInit = RequestInit & { dispatcher?: unknown };

async function fetchWithTransientRetries(
  input: Parameters<typeof fetch>[0],
  init: ProviderRequestInit,
  dispatcher: unknown,
  initialError: unknown,
): Promise<Response> {
  // A connect timeout gets a third attempt: the rotating lookup starts the next socket on a
  // different address, so the retry is not condemned to the edge that just blackholed.
  const attempts = isTlsHandshakeFailure(initialError) || isConnectTimeout(initialError) ? 3 : 2;
  let lastError = initialError;
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    // A short pause lets a closing keep-alive connection settle instead of handing the retry the
    // same dead socket; the TLS case gets a longer second pause so a rate-limited edge can recover.
    await new Promise((resolve) => setTimeout(resolve, attempt === 1 ? 200 : 700));
    if (init.signal?.aborted === true) throw lastError;
    try {
      return await fetch(input, { ...init, dispatcher } as RequestInit & { dispatcher: unknown });
    } catch (error) {
      lastError = error;
      if (!isTransientTransportFailure(error)) throw error;
    }
  }
  throw lastError;
}

export async function providerFetch(
  input: Parameters<typeof fetch>[0],
  init: ProviderRequestInit = {},
): Promise<Response> {
  /**
   * Redirects are handled here, not by fetch.
   *
   * A provider edge that answers 3xx makes fetch follow it with the original headers. `authorization`
   * and cookies are stripped cross-origin by the fetch spec, but `x-api-key` is not, so a redirect to
   * another host could hand that provider's credential to whoever controls it. The default also
   * reaches loopback or the cloud metadata service if the Location points there.
   *
   * Rules: follow at most three hops, only for GET/HEAD with no body (a stream cannot be replayed),
   * never https→http, never to a metadata host, and strip credential headers on any origin change.
   * A redirect that does not qualify is returned to the caller as-is, which the adapters surface as
   * an error instead of silently following it.
   */
  let current: Parameters<typeof fetch>[0] = input;
  const first = urlOf(input);
  if (first && isMetadataHost(first.hostname)) {
    throw new Error('That address is not a provider endpoint.');
  }
  let currentInit: ProviderRequestInit = init.redirect === undefined ? { ...init, redirect: 'manual' } : init;
  let response = await providerFetchOnce(current, currentInit);
  for (let hop = 0; hop < 3; hop += 1) {
    if (!REDIRECT_STATUS.has(response.status)) return response;
    const location = response.headers.get('location');
    const method = (currentInit.method ?? 'GET').toUpperCase();
    if (!location || (method !== 'GET' && method !== 'HEAD') || currentInit.body !== undefined) return response;
    let from: URL;
    let to: URL;
    try {
      from = new URL(
        typeof current === 'string' ? current : current instanceof URL ? current.toString() : String(current.url),
      );
      to = new URL(location, from);
    } catch {
      return response;
    }
    if (to.protocol !== 'http:' && to.protocol !== 'https:') return response;
    if (from.protocol === 'https:' && to.protocol !== 'https:') return response;
    if (isMetadataHost(to.hostname)) return response;
    await response.body?.cancel().catch(() => undefined);
    const sameOrigin = to.origin === from.origin;
    const headers = new Headers(currentInit.headers);
    if (!sameOrigin) {
      for (const name of CREDENTIAL_HEADERS) headers.delete(name);
    }
    current = to.toString();
    currentInit = { ...currentInit, headers, redirect: 'manual' };
    response = await providerFetchOnce(current, currentInit);
  }
  return response;
}

const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'cookie', 'proxy-authorization'];
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * Pin an origin to HTTP/1.1 for the cooldown window.
 *
 * A stale HTTP/2 session can accept a request and then answer GOAWAY mid-stream; no pre-header
 * retry can see that, and the client gets a terminated stream. Pinning means the next turn for this
 * origin does not reuse the session that just died.
 */
export function pinProviderOriginToHttp1(input: Parameters<typeof fetch>[0]): void {
  const origin = originOf(input);
  if (origin) http1Until.set(origin, Date.now() + cooldownMs());
}

/** One request over the HTTP/1.1 pool, for retrying a stream that produced no client output. */
export function providerFetchOverHttp1(
  input: Parameters<typeof fetch>[0],
  init: ProviderRequestInit = {},
): Promise<Response> {
  return providerFetch(input, { ...init, dispatcher: http1Dispatcher });
}

function urlOf(input: Parameters<typeof fetch>[0]): URL | undefined {
  try {
    if (input instanceof URL) return input;
    if (typeof input === 'string') return new URL(input);
    if (typeof input === 'object' && input !== null && 'url' in input) return new URL(String(input.url));
  } catch {
    // A relative URL has no absolute form here.
  }
  return undefined;
}

/** Addresses that are never a provider: cloud metadata endpoints (the SSRF crown jewels). */
function isMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === '169.254.169.254' ||
    host === '100.100.100.200' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === '[fd00:ec2::254]' ||
    host === 'fd00:ec2::254'
  );
}

async function providerFetchOnce(
  input: Parameters<typeof fetch>[0],
  init: ProviderRequestInit = {},
): Promise<Response> {
  const origin = originOf(input);
  const now = Date.now();
  const provided = init.dispatcher;
  const pinned = provided === undefined && origin !== undefined && (http1Until.get(origin) ?? 0) > now;
  const dispatcher = provided ?? (pinned ? http1Dispatcher : providerDispatcher);
  try {
    return await fetch(input, { ...init, dispatcher } as RequestInit & { dispatcher: unknown });
  } catch (error) {
    if (init.signal?.aborted === true) throw error;
    if (provided !== undefined) {
      // A proxy route has no alternate direct path to fall back to. A closing tunnel or a dead
      // socket gets fresh attempts through the same proxy.
      if (isHttp2Goaway(error)) {
        return fetch(input, { ...init, dispatcher: provided } as RequestInit & { dispatcher: unknown });
      }
      if (!isTransientTransportFailure(error)) throw error;
      return fetchWithTransientRetries(input, init, provided, error);
    }
    if (origin && !pinned && isHttp2Goaway(error)) {
      // Pin the origin for a cooldown so the next request does not repeat the failure, and retry this
      // one over HTTP/1.1. Keep-alive on that pool means only the first retry pays a handshake.
      http1Until.set(origin, now + cooldownMs());
      return fetch(input, { ...init, dispatcher: http1Dispatcher } as RequestInit & { dispatcher: unknown });
    }
    if (origin && !pinned && isConnectTimeout(error)) {
      /**
       * A dead A record (or an edge that stalls on the HTTP/2 handshake) produced a connect timeout.
       * Move this request to the HTTP/1.1 pool and pin the origin for the cooldown; each retry opens
       * a fresh socket and the rotating lookup starts it on the next DNS answer.
       */
      http1Until.set(origin, now + cooldownMs());
      return fetchWithTransientRetries(input, init, http1Dispatcher, error);
    }
    if (!isTransientTransportFailure(error)) throw error;
    return fetchWithTransientRetries(input, init, dispatcher, error);
  }
}
