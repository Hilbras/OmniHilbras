import { ProxyAgent } from 'undici';

/**
 * Provider egress through an operator-configured HTTP(S) proxy.
 *
 * A proxy pool is a list of URLs; every request that resolves through a connection naming the pool
 * picks the next URL (round-robin) and reuses one `ProxyAgent` per URL, so tunnels stay warm like
 * the direct pool. `ProxyAgent` is undici's CONNECT/absolute-form dispatcher: for an HTTPS
 * provider it opens a CONNECT tunnel through the proxy and then performs the target TLS handshake
 * itself, so certificates are still verified against the provider, not the proxy.
 *
 * SOCKS entries are accepted by the store (v4 did) but not applied here: there is no built-in
 * dispatcher for them, and silently falling back to a direct connection would leak the provider
 * request outside the configured egress. They produce an explicit error instead.
 */

export type ProxyResolution = {
  dispatcher?: ProxyAgent;
  url?: string;
  /** Why this entry cannot be applied; never includes the credential part of the URL. */
  error?: string;
};

const agents = new Map<string, ProxyAgent>();
const failures = new Map<string, string>();
const cursors = new Map<string, number>();

/** Host and port only — a proxy URL routinely carries `user:pass@`. */
function safeLabel(url: URL): string {
  return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`;
}

export function proxyDispatcherFor(url: string): ProxyResolution {
  const cached = agents.get(url);
  if (cached) return { dispatcher: cached, url };
  const failed = failures.get(url);
  if (failed) return { error: failed, url };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    const error = 'A proxy pool entry is not a valid URL.';
    failures.set(url, error);
    return { error, url };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const error = `Proxy ${safeLabel(parsed)} uses ${parsed.protocol.replace(':', '').toUpperCase()}, which this build does not apply yet. Use an http:// or https:// proxy entry.`;
    failures.set(url, error);
    return { error, url };
  }

  try {
    const dispatcher = new ProxyAgent({
      uri: url,
      keepAliveTimeout: 120_000,
      keepAliveMaxTimeout: 600_000,
      connections: 8,
      // Same reasoning as the direct pool: a slow reasoning stream can run several minutes, and
      // undici's 300 s default body timeout would cut it mid-stream.
      headersTimeout: 10 * 60_000,
      bodyTimeout: 10 * 60_000,
      // Tunnelling keeps a plain-HTTP provider request on the same CONNECT path as HTTPS, so a
      // proxy that only allows CONNECT behaves identically for both.
      proxyTunnel: true,
      requestTls: { timeout: 15_000 },
      proxyTls: { timeout: 15_000 },
    });
    agents.set(url, dispatcher);
    return { dispatcher, url };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The proxy could not be configured.';
    failures.set(url, message);
    return { error: message, url };
  }
}

/**
 * The subset of pool entries this build can apply, plus why the rest were skipped.
 *
 * The route is built from this so a mixed pool does not fail intermittently when the rotation
 * happens to land on a SOCKS entry.
 */
export function usableProxyUrls(entries: readonly string[]): { urls: string[]; error?: string } {
  const urls: string[] = [];
  const rejected: string[] = [];
  for (const entry of entries) {
    const parsed = (() => {
      try {
        return new URL(entry);
      } catch {
        return undefined;
      }
    })();
    if (!parsed) {
      rejected.push('an invalid URL');
      continue;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      urls.push(entry);
      continue;
    }
    rejected.push(`${safeLabel(parsed)} (${parsed.protocol.replace(':', '')})`);
  }
  if (urls.length > 0) return { urls };
  if (rejected.length > 0) {
    return {
      urls,
      error: `This pool has no usable proxy entry: ${rejected.join(', ')}. Use an http:// or https:// proxy.`,
    };
  }
  return { urls, error: 'This proxy pool has no entries.' };
}

/** Round-robin across a connection's usable entries. The counter is per connection, not global. */
export function nextProxy(urls: readonly string[], key: string): string | undefined {
  if (urls.length === 0) return undefined;
  const next = (cursors.get(key) ?? 0) % urls.length;
  cursors.set(key, next + 1);
  return urls[next];
}

/** Test seam: forget pooled agents and rotation state. */
export function resetProxyDispatchers(): void {
  agents.clear();
  failures.clear();
  cursors.clear();
}
