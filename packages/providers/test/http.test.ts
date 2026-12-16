import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { isHttp2Goaway, PROVIDER_KEEP_ALIVE_MS, providerDispatcher, providerFetch } from '../src/http.ts';

/**
 * The pool must actually reuse its connection, and it must be configured to outlive the four-second
 * idle window Node's global fetch uses.
 *
 * The old test slept five seconds to observe that difference, which made this one assertion 40% of
 * `pnpm test`. The behaviour is now checked with a short wait (the server counts TCP connections),
 * and the five-second claim is checked by reading the dispatcher's configured `keepAliveTimeout`
 * directly. `Symbol(options)` is undici's internal options slot; if that disappears the test fails
 * loudly instead of silently losing the assertion.
 */
describe('provider connection pool', () => {
  let server: ReturnType<typeof createServer>;
  let url = '';
  let connections = 0;

  it('keeps idle sockets longer than the four-second fetch default', () => {
    const optionsSymbol = Object.getOwnPropertySymbols(providerDispatcher).find(
      (symbol) => String(symbol) === 'Symbol(options)',
    );
    const options = optionsSymbol
      ? (providerDispatcher as unknown as Record<symbol, { keepAliveTimeout?: number }>)[optionsSymbol]
      : undefined;
    assert.ok(options, 'the dispatcher must expose its options');
    assert.equal(options.keepAliveTimeout, PROVIDER_KEEP_ALIVE_MS);
    assert.ok(PROVIDER_KEEP_ALIVE_MS > 4_000);
  });

  before(async () => {
    server = createServer((request, response) => {
      request.on('data', () => {});
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'acme/model-1' }] }));
      });
    });
    server.on('connection', () => {
      connections += 1;
    });
    // The server must hold the socket longer than the five-second gap this test uses.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    url = `http://127.0.0.1:${address.port}/v1/models`;
  });

  after(() => {
    server.closeAllConnections();
    server.close();
  });

  it('reuses one connection for two requests', async () => {
    const first = await providerFetch(url);
    assert.equal(first.status, 200);
    await first.text();

    // The configured two-minute idle window is asserted above; this wait only proves the socket is
    // still handed back from the pool between requests.
    await new Promise((resolve) => setTimeout(resolve, 250));

    const second = await providerFetch(url);
    assert.equal(second.status, 200);
    await second.text();

    assert.equal(connections, 1);
  });
});

/**
 * HTTP/2 GOAWAY handling.
 *
 * A provider edge closing an idle h2 session used to surface as a network failure for a request the
 * provider never saw, because undici does not retry a request on `GOAWAY`. The pool now retries it
 * once over HTTP/1.1 and pins the origin for a cooldown. These tests stub the global fetch so they
 * exercise the decision, not the network.
 */
describe('providerFetch HTTP/2 GOAWAY fallback', () => {
  it('retries a GOAWAY once over HTTP/1.1 and pins the origin', async () => {
    const original = globalThis.fetch;
    const dispatchers: unknown[] = [];
    let calls = 0;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      dispatchers.push((init as { dispatcher?: unknown } | undefined)?.dispatcher);
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: new Error('HTTP/2: "GOAWAY" frame received with code 0'),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const first = await providerFetch('https://goaway-fallback.test/v1/chat/completions');
      assert.equal(first.status, 200);
      assert.equal(dispatchers.length, 2);
      assert.notEqual(dispatchers[0], dispatchers[1]);

      const second = await providerFetch('https://goaway-fallback.test/v1/chat/completions');
      assert.equal(second.status, 200);
      assert.equal(dispatchers.length, 3);
      assert.equal(dispatchers[2], dispatchers[1], 'the pinned origin must go straight to HTTP/1.1');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not retry an unrelated network failure', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw Object.assign(new TypeError('fetch failed'), {
        cause: new Error('getaddrinfo ENOTFOUND plain-reset.test'),
      });
    }) as typeof fetch;
    try {
      await assert.rejects(() => providerFetch('https://plain-reset.test/v1/models'));
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('recognizes the GOAWAY cause chain and its code', () => {
    assert.equal(
      isHttp2Goaway(
        Object.assign(new TypeError('fetch failed'), {
          cause: new Error('HTTP/2: "GOAWAY" frame received with code 0'),
        }),
      ),
      true,
    );
    assert.equal(isHttp2Goaway({ code: 'ERR_HTTP2_GOAWAY_SESSION' }), true);
    assert.equal(isHttp2Goaway(new Error('HTTP/2: "NGHTTP2_REFUSED_STREAM"')), true);
    assert.equal(isHttp2Goaway(new Error('ECONNRESET')), false);
  });
});

/**
 * Transport retry.
 *
 * A stale keep-alive socket (`write EPIPE`), a connect timeout to an edge address and a temporary
 * DNS failure all happen before the provider answers; one fresh attempt is safe and is what turns a
 * transient relay error into a normal turn.
 */
describe('providerFetch transient transport retry', () => {
  it('retries a stale keep-alive write once over the same pool', async () => {
    const original = globalThis.fetch;
    const dispatchers: unknown[] = [];
    let calls = 0;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      dispatchers.push((init as { dispatcher?: unknown } | undefined)?.dispatcher);
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const response = await providerFetch('https://epipe-retry.test/v1/chat/completions', { method: 'POST' });
      assert.equal(response.status, 200);
      assert.equal(calls, 2);
      assert.equal(dispatchers[0], dispatchers[1], 'the retry uses the normal pool, not the HTTP/1.1 pin');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('retries a connect timeout once', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(
            new Error('Connect Timeout Error (attempted addresses: 32.198.216.181:443, timeout: 15000ms)'),
            { code: 'UND_ERR_CONNECT_TIMEOUT' },
          ),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const response = await providerFetch('https://connect-retry.test/v1/models');
      assert.equal(response.status, 200);
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('retries a reset TLS handshake twice', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(
            new Error('Client network socket disconnected before secure TLS connection was established'),
            { code: 'ECONNRESET' },
          ),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const response = await providerFetch('https://tls-reset.test/v1/chat/completions', { method: 'POST' });
      assert.equal(response.status, 200);
      assert.equal(calls, 3);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not retry after the caller aborted', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
      });
    }) as typeof fetch;
    const controller = new AbortController();
    controller.abort();
    try {
      await assert.rejects(() => providerFetch('https://aborted-retry.test/v1/models', { signal: controller.signal }));
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
});

/**
 * A proxy route must stay on its proxy. Falling back to the direct HTTP/1.1 pool after a GOAWAY (or
 * a dead tunnel) would send a request outside the operator's configured egress.
 */
describe('providerFetch proxy dispatcher', () => {
  it('retries a transient failure on the caller dispatcher', async () => {
    const original = globalThis.fetch;
    const seen: unknown[] = [];
    let calls = 0;
    const fake = { kind: 'proxy-agent' };
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push((init as { dispatcher?: unknown } | undefined)?.dispatcher);
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const response = await providerFetch('https://proxied.test/v1/chat/completions', {
        method: 'POST',
        dispatcher: fake as never,
      });
      assert.equal(response.status, 200);
      assert.equal(calls, 2);
      assert.equal(seen[0], fake);
      assert.equal(seen[1], fake);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('retries a GOAWAY through the proxy, not the direct HTTP/1.1 fallback', async () => {
    const original = globalThis.fetch;
    const seen: unknown[] = [];
    let calls = 0;
    const fake = { kind: 'proxy-agent' };
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push((init as { dispatcher?: unknown } | undefined)?.dispatcher);
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: new Error('HTTP/2: "GOAWAY" frame received with code 0'),
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const response = await providerFetch('https://proxied-goaway.test/v1/models', { dispatcher: fake as never });
      assert.equal(response.status, 200);
      assert.equal(calls, 2);
      assert.equal(seen[0], fake);
      assert.equal(seen[1], fake);
    } finally {
      globalThis.fetch = original;
    }
  });
});
