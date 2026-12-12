import { Agent } from 'undici';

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
  // 15 s, not 5: TLS + ALPN against a distant edge can exceed 5 s even when the request later
  // succeeds — measured Groq at 7 s on HTTP/1.1, which a 5 s connect budget turned into 'fetch failed'.
  // Happy Eyeballs stays explicit: an edge with several A records must try the next address when one
  // blackholes, instead of spending the whole 15 s on it and reporting a connect timeout.
  connect: { timeout: 15_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500 },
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
  connect: { timeout: 15_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500 },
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
 * still being written (a stale keep-alive socket the edge closed first), the TCP connect timed out,
 * or a temporary DNS failure. None of these is a provider answer, so one fresh attempt is safe.
 */
export function isTransientTransportFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === 'string') {
      return /EPIPE|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Connect Timeout|socket hang up|other side closed/i.test(current);
    }
    if (typeof current !== 'object') return false;
    const record = current as { message?: unknown; code?: unknown; cause?: unknown };
    if (
      typeof record.code === 'string' &&
      /^(EPIPE|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(record.code)
    ) {
      return true;
    }
    if (
      typeof record.message === 'string' &&
      /EPIPE|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Connect Timeout|socket hang up|other side closed/i.test(record.message)
    ) {
      return true;
    }
    current = record.cause;
  }
  return false;
}

/**
 * `fetch` with the shared dispatcher, plus one retry for a failure that produced no response.
 *
 * The retry is deliberately limited to errors raised **before a response exists** (this function's
 * await is the header phase): a GOAWAY means the stream was not answered, so re-sending it cannot
 * bill or generate twice. A failure after headers is surfaced to the adapter as a stream error.
 * A connect timeout, a stale keep-alive socket (`write EPIPE` / ECONNRESET) and a temporary DNS
 * failure get the same one-shot treatment: the provider never answered, so the only cost of
 * retrying is one more connection attempt.
 *
 * A caller can pass its own `dispatcher` (a proxy agent from a proxy-pool connection). Retries then
 * stay on that dispatcher: falling back to the direct pool would leak a request outside the
 * configured egress.
 */
export type ProviderRequestInit = RequestInit & { dispatcher?: unknown };

export async function providerFetch(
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
      // socket gets one fresh attempt through the same proxy.
      if (isHttp2Goaway(error)) {
        return fetch(input, { ...init, dispatcher: provided } as RequestInit & { dispatcher: unknown });
      }
      if (!isTransientTransportFailure(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
      return fetch(input, { ...init, dispatcher: provided } as RequestInit & { dispatcher: unknown });
    }
    if (origin && !pinned && isHttp2Goaway(error)) {
      // Pin the origin for a cooldown so the next request does not repeat the failure, and retry this
      // one over HTTP/1.1. Keep-alive on that pool means only the first retry pays a handshake.
      http1Until.set(origin, now + cooldownMs());
      return fetch(input, { ...init, dispatcher: http1Dispatcher } as RequestInit & { dispatcher: unknown });
    }
    if (!isTransientTransportFailure(error)) throw error;
    // A fresh socket is dialled because the failed one is gone from the pool; the short pause lets a
    // closing keep-alive connection settle instead of handing the retry the same dead socket.
    await new Promise((resolve) => setTimeout(resolve, 200));
    return fetch(input, { ...init, dispatcher } as RequestInit & { dispatcher: unknown });
  }
}
