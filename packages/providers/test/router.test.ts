import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MapModelRouter, type ProviderAdapter, ProviderRequestError } from '../src/index.ts';

/**
 * A single-account route has no second account to fail over to. A transient provider-edge 5xx
 * ("Cannot connect to API: write EPIPE" is one relay's wording) is retried once; a refusal of the
 * request itself is not, and a multi-account route already tries every account once.
 */
function oneChunk() {
  return {
    id: 'chunk',
    object: 'chat.completion.chunk',
    model: 'm',
    choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }],
  } as never;
}

function adapter(
  status: number,
  calls: { count: number },
  options: { succeedAfterFirst?: boolean } = {},
): ProviderAdapter {
  const fail = () => new ProviderRequestError('acme', status, 'Cannot connect to API: write EPIPE');
  return {
    id: 'fake',
    async chat() {
      calls.count += 1;
      if (calls.count === 1 || options.succeedAfterFirst === false) throw fail();
      return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
    },
    async *streamChat() {
      calls.count += 1;
      if (calls.count === 1 || options.succeedAfterFirst === false) throw fail();
      yield oneChunk();
    },
  };
}

describe('single-account retry', () => {
  it('retries a 502 once for chat', async () => {
    const calls = { count: 0 };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: adapter(502, calls) });
    const target = router.resolve('m');
    assert.ok(target);
    await target.adapter.chat({} as never, target, 'm');
    assert.equal(calls.count, 2);
  });

  it('retries a 502 once for a stream before its first chunk', async () => {
    const calls = { count: 0 };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: adapter(503, calls) });
    const target = router.resolve('m');
    assert.ok(target);
    const chunks: unknown[] = [];
    for await (const chunk of target.adapter.streamChat({} as never, target, 'm')) chunks.push(chunk);
    assert.equal(calls.count, 2);
    assert.equal(chunks.length, 1);
  });

  it('does not retry a 400', async () => {
    const calls = { count: 0 };
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      baseUrl: 'https://acme.test',
      adapter: adapter(400, calls, { succeedAfterFirst: false }),
    });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.equal(calls.count, 1);
  });

  it('retries one 429 for a single account only when it has a bounded Retry-After', async () => {
    const calls = { count: 0 };
    const fail = () => {
      const error = new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '1' }));
      throw error;
    };
    const retrying: ProviderAdapter = {
      id: 'retrying',
      async chat() {
        calls.count += 1;
        if (calls.count === 1) fail();
        return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
      },
      async *streamChat() {
        calls.count += 1;
        if (calls.count === 1) fail();
        yield oneChunk();
      },
    };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: retrying });
    const target = router.resolve('m');
    assert.ok(target);
    await target.adapter.chat({} as never, target, 'm');
    assert.equal(calls.count, 2);
  });

  it('does not retry a 429 with only the local default Retry-After hint', async () => {
    const calls = { count: 0 };
    const limited: ProviderAdapter = {
      id: 'limited',
      async chat() {
        calls.count += 1;
        throw new ProviderRequestError('acme', 429, 'slow down');
      },
      streamChat() {
        calls.count += 1;
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('acme', 429, 'slow down');
              },
            };
          },
        };
      },
    };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: limited });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.equal(calls.count, 1);
  });

  it('does not retry a 429 with no safe Retry-After delay', async () => {
    const calls = { count: 0 };
    const limited: ProviderAdapter = {
      id: 'limited',
      async chat() {
        calls.count += 1;
        throw new ProviderRequestError('acme', 429, 'slow down');
      },
      streamChat() {
        calls.count += 1;
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('acme', 429, 'slow down');
              },
            };
          },
        };
      },
    };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: limited });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.equal(calls.count, 1);
  });

  it('does not retry a stream 429 after any chunk is visible', async () => {
    const calls = { count: 0 };
    const partial: ProviderAdapter = {
      id: 'partial',
      async chat() {
        throw new ProviderRequestError('acme', 429, 'slow down');
      },
      async *streamChat() {
        calls.count += 1;
        yield oneChunk();
        const error = new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '1' }));
        throw error;
      },
    };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: partial });
    const target = router.resolve('m');
    assert.ok(target);
    const chunks: unknown[] = [];
    await assert.rejects(async () => {
      for await (const chunk of target.adapter.streamChat({} as never, target, 'm')) chunks.push(chunk);
    });
    assert.equal(chunks.length, 1);
    assert.equal(calls.count, 1);
  });

  it('does not retry a 429 whose Retry-After exceeds the bounded wait', async () => {
    const calls = { count: 0 };
    const limited: ProviderAdapter = {
      id: 'limited',
      async chat() {
        calls.count += 1;
        const error = new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '60000' }));
        throw error;
      },
      streamChat() {
        calls.count += 1;
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '60000' }));
              },
            };
          },
        };
      },
    };
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', baseUrl: 'https://acme.test', adapter: limited });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.equal(calls.count, 1);
  });

  it('does not retry the same account when another account exists', async () => {
    const first = { count: 0 };
    const second = { count: 0 };
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      baseUrl: 'https://acme.test',
      connectionId: 'first',
      adapter: adapter(502, first, { succeedAfterFirst: false }),
    });
    router.add('m', {
      providerId: 'acme',
      baseUrl: 'https://acme.test',
      connectionId: 'second',
      adapter: adapter(502, second, { succeedAfterFirst: false }),
    });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.equal(first.count, 1);
    assert.equal(second.count, 1);
  });
});

describe('account-targeted resolution', () => {
  /**
   * `shared` is claimed by another provider, which is what the dashboard sends when it tests a
   * second account: provider + connection + the bare catalog id. The account still has a valid
   * `provider/shared` route, so narrowing must use that instead of answering "no route".
   */
  function sharedModelRouter() {
    const router = new MapModelRouter();
    router.set('shared', { providerId: 'other', connectionId: 'other-1', baseUrl: 'https://other.test' });
    router.add('other/shared', { providerId: 'other', connectionId: 'other-1', baseUrl: 'https://other.test' });
    router.set('acme/shared', { providerId: 'acme', connectionId: 'acme-1', baseUrl: 'https://acme.test' });
    router.add('acme/shared', { providerId: 'acme', connectionId: 'acme-2', baseUrl: 'https://acme.test' });
    return router;
  }

  it('resolves a bare model for a named account through its provider-qualified route', () => {
    const target = sharedModelRouter().resolve('shared', { providerId: 'acme', connectionId: 'acme-2' });
    assert.ok(target);
    assert.equal(target.providerId, 'acme');
    assert.equal(target.connectionId, 'acme-2');
    assert.equal(target.model, 'shared');
  });

  it('rotates across the named provider accounts when only the provider is given', () => {
    const router = sharedModelRouter();
    const first = router.resolve('shared', { providerId: 'acme' });
    const second = router.resolve('shared', { providerId: 'acme' });
    assert.deepEqual(new Set([first?.connectionId, second?.connectionId]), new Set(['acme-1', 'acme-2']));
  });

  it('still uses the bare route when the named connection owns it', () => {
    const target = sharedModelRouter().resolve('shared', { connectionId: 'other-1' });
    assert.equal(target?.providerId, 'other');
    assert.equal(target?.connectionId, 'other-1');
  });
});

describe('a resolved provider that accepts any model', () => {
  it('finds its own wildcard route even when another provider claimed the bare id first', () => {
    const router = new MapModelRouter();
    router.set('shared-id', { providerId: 'first-claimer', baseUrl: 'https://first.example' });
    router.set('deepseek/*', { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' });
    const target = router.resolve('shared-id', { providerId: 'deepseek' });
    assert.equal(target?.providerId, 'deepseek');
    assert.equal(target?.upstreamModel, 'shared-id');
    const qualified = router.resolve('deepseek/shared-id', { providerId: 'deepseek' });
    assert.equal(qualified?.providerId, 'deepseek');
    assert.equal(qualified?.upstreamModel, 'shared-id');
  });
});
