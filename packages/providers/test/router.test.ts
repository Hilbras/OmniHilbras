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
