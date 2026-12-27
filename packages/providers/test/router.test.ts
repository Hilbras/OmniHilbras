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

  it('retries a 429 without an explicit Retry-After a couple of times before giving up', async () => {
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
    assert.equal(calls.count, 3);
    assert.equal(target.attempts, 3);
  });

  it('retries a pre-first-chunk stream 429 with the same bounded attempts', async () => {
    const calls = { count: 0 };
    const limited: ProviderAdapter = {
      id: 'limited',
      async chat() {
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
    const chunks: unknown[] = [];
    await assert.rejects(async () => {
      for await (const chunk of target.adapter.streamChat({} as never, target, 'm')) chunks.push(chunk);
    });
    assert.equal(chunks.length, 0);
    assert.equal(calls.count, 3);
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

  it('retries only the accounts that answered 429, then returns the first success', async () => {
    const first = { count: 0 };
    const second = { count: 0 };
    const rateLimited = (calls: { count: number }, succeedOn: number): ProviderAdapter => ({
      id: 'limited',
      async chat() {
        calls.count += 1;
        if (calls.count < succeedOn) {
          throw new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '1' }));
        }
        return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
      },
      async *streamChat() {
        calls.count += 1;
        if (calls.count < succeedOn) {
          throw new ProviderRequestError('acme', 429, 'slow down', new Headers({ 'retry-after-ms': '1' }));
        }
        yield oneChunk();
      },
    });
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      baseUrl: 'https://acme.test',
      connectionId: 'first',
      adapter: rateLimited(first, 2),
    });
    router.add('m', {
      providerId: 'acme',
      baseUrl: 'https://acme.test',
      connectionId: 'second',
      adapter: rateLimited(second, 99),
    });
    const target = router.resolve('m');
    assert.ok(target);
    await target.adapter.chat({} as never, target, 'm');
    assert.equal(first.count, 2);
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

  it('takes turns across the named provider accounts when the strategy is round-robin', () => {
    const router = sharedModelRouter();
    router.setStrategy('acme', 'round-robin');
    const first = router.resolve('shared', { providerId: 'acme' });
    const second = router.resolve('shared', { providerId: 'acme' });
    assert.deepEqual(new Set([first?.connectionId, second?.connectionId]), new Set(['acme-1', 'acme-2']));
  });

  it('follows the saved priority by default instead of rotating', () => {
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', connectionId: 'later', baseUrl: 'https://acme.test', priority: 5 });
    router.add('m', { providerId: 'acme', connectionId: 'leader', baseUrl: 'https://acme.test', priority: 1 });
    router.add('m', { providerId: 'acme', connectionId: 'last', baseUrl: 'https://acme.test', priority: 9 });
    const picks = [1, 2, 3, 4].map(() => router.resolve('m')?.connectionId);
    assert.deepEqual(picks, ['leader', 'leader', 'leader', 'leader']);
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

describe('account ordering and failover attribution', () => {
  function accountAdapter(name: string, status: number, calls: string[]) {
    return {
      id: name,
      async chat(_request: unknown, target: { connectionId?: string }) {
        calls.push(target.connectionId ?? '?');
        if (status) throw new ProviderRequestError('acme', status, status === 403 ? 'insufficient_quota' : 'down');
        return {
          id: `resp-${name}`,
          object: 'chat.completion' as const,
          created: 1,
          model: 'm',
          choices: [
            { index: 0, message: { role: 'assistant' as const, content: name }, finish_reason: 'stop' as const },
          ],
        };
      },
      async *streamChat(_request: unknown, target: { connectionId?: string }) {
        calls.push(target.connectionId ?? '?');
        if (status) throw new ProviderRequestError('acme', status, status === 403 ? 'insufficient_quota' : 'down');
        yield oneChunk();
      },
    };
  }

  it('leads with the lowest priority and keeps the rest as failover order', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      connectionId: 'prio5',
      priority: 5,
      baseUrl: 'https://a',
      adapter: accountAdapter('five', 502, calls),
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'prio1',
      priority: 1,
      baseUrl: 'https://a',
      adapter: accountAdapter('one', 0, calls),
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'prio9',
      priority: 9,
      baseUrl: 'https://a',
      adapter: accountAdapter('nine', 502, calls),
    });
    const target = router.resolve('m');
    assert.equal(target?.connectionId, 'prio1');
    await target?.adapter.chat({} as never, target, 'm');
    assert.deepEqual(calls, ['prio1']);
  });

  it('rotates equal-priority accounts only when the provider strategy is round-robin', () => {
    const router = new MapModelRouter();
    router.set('m', { providerId: 'acme', connectionId: 'a', priority: 1, baseUrl: 'https://a' });
    router.add('m', { providerId: 'acme', connectionId: 'b', priority: 1, baseUrl: 'https://a' });
    assert.deepEqual(
      [0, 1, 2, 3].map(() => router.resolve('m')?.connectionId),
      ['a', 'a', 'a', 'a'],
      'priority keeps the saved order by default',
    );
    router.setStrategy('acme', 'round-robin');
    assert.deepEqual(
      [0, 1, 2, 3].map(() => router.resolve('m')?.connectionId),
      ['a', 'b', 'a', 'b'],
      'round-robin takes turns within the leading band',
    );
  });

  it('orders equal-priority accounts by measured latency for the fastest strategy, unmeasured last', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      connectionId: 'slow',
      priority: 1,
      baseUrl: 'https://a',
      adapter: accountAdapter('slow', 502, calls),
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'unmeasured',
      priority: 1,
      baseUrl: 'https://a',
      adapter: accountAdapter('unmeasured', 502, calls),
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'quick',
      priority: 1,
      baseUrl: 'https://a',
      adapter: accountAdapter('quick', 502, calls),
    });
    router.setStrategy('acme', 'fastest');
    router.recordLatency('slow', 900);
    router.recordLatency('quick', 120);
    const target = router.resolve('m');
    assert.equal(target?.connectionId, 'quick');
    // Failover walks the order: quickest first, then slow, then the unmeasured account.
    await assert.rejects(() => target?.adapter.chat({} as never, target, 'm') as Promise<unknown>);
    assert.deepEqual(calls, ['quick', 'slow', 'unmeasured']);
  });

  it('names the account that actually answered after a failover, not the one that failed first', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    router.set('m', {
      providerId: 'acme',
      connectionId: 'first',
      priority: 1,
      baseUrl: 'https://a',
      adapter: accountAdapter('first', 403, calls),
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'second',
      priority: 2,
      baseUrl: 'https://a',
      adapter: accountAdapter('second', 0, calls),
    });
    const target = router.resolve('m');
    assert.ok(target);
    const response = await target.adapter.chat({} as never, target, 'm');
    assert.deepEqual(calls, ['first', 'second']);
    assert.equal(target.connectionId, 'second', 'the outer target follows the answer to the serving account');
    assert.equal(target.attempts, 2);
    assert.deepEqual(
      target.attemptPath?.map(
        (step) => `${step.connectionId}:${step.outcome}${step.errorCode ? `:${step.errorCode}` : ''}`,
      ),
      ['first:error:quota', 'second:ok'],
    );
    assert.equal(response.choices[0]?.message.content, 'second');
  });

  it('does not rotate away from an account-restricted refusal', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    const restricted = {
      id: 'restricted',
      async chat() {
        calls.push('restricted');
        throw new ProviderRequestError(
          'acme',
          403,
          '{"error":{"message":"request illegal: account has been restricted"}}',
        );
      },
      streamChat() {
        calls.push('restricted');
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('acme', 403, 'request illegal');
              },
            };
          },
        };
      },
    };
    router.set('m', {
      providerId: 'acme',
      connectionId: 'restricted-acct',
      priority: 1,
      baseUrl: 'https://a',
      adapter: restricted,
    });
    router.add('m', {
      providerId: 'acme',
      connectionId: 'sibling',
      priority: 2,
      baseUrl: 'https://a',
      adapter: accountAdapter('sibling', 0, calls),
    });
    const target = router.resolve('m');
    assert.ok(target);
    await assert.rejects(() => target.adapter.chat({} as never, target, 'm'));
    assert.deepEqual(calls, ['restricted'], 'a restricted account stops the rotation');
  });
});

describe('a named account is a preference, not a fence', () => {
  function adapterFor(name: string, status: number, calls: string[]) {
    return {
      id: name,
      async chat(_request: unknown, target: { connectionId?: string }) {
        calls.push(target.connectionId ?? '?');
        if (status) throw new ProviderRequestError('acme', status, 'insufficient_quota');
        return {
          id: `resp-${name}`,
          object: 'chat.completion' as const,
          created: 1,
          model: 'm',
          choices: [
            { index: 0, message: { role: 'assistant' as const, content: name }, finish_reason: 'stop' as const },
          ],
        };
      },
      async *streamChat(_request: unknown, target: { connectionId?: string }) {
        calls.push(target.connectionId ?? '?');
        if (status) throw new ProviderRequestError('acme', status, 'insufficient_quota');
        yield oneChunk();
      },
    };
  }

  /**
   * The provider page's model test sends `x-omnihilbras-connection` naming the row it belongs to.
   * The selected account goes first, and when it refuses the request moves on to its siblings — the
   * alternative was a test pinned to an exhausted account that could only ever report that account's
   * failure while the provider's other accounts sat idle.
   */
  function elevenAccounts() {
    const calls: string[] = [];
    const router = new MapModelRouter();
    for (let index = 1; index <= 11; index += 1) {
      const id = `acct-${String(index).padStart(2, '0')}`;
      const route = {
        providerId: 'acme',
        connectionId: id,
        priority: 1,
        baseUrl: 'https://a',
        adapter: adapterFor(id, index === 11 ? 0 : 403, calls),
      };
      if (index === 1) router.set('acme/model:free', route);
      else router.add('acme/model:free', route);
    }
    return { router, calls };
  }

  it('tries the pinned account first and then its siblings instead of failing on the pin alone', async () => {
    const { router, calls } = elevenAccounts();
    const target = router.resolve('acme/model:free', { providerId: 'acme', connectionId: 'acct-05' });
    assert.ok(target);
    assert.equal(target.connectionId, 'acct-05', 'the pinned account leads');
    const response = await target.adapter.chat({} as never, target, 'model:free');
    assert.equal(response.choices[0]?.message.content, 'acct-11');
    assert.equal(calls[0], 'acct-05', 'pinned account is spent first');
    assert.equal(calls.at(-1), 'acct-11', 'and the sibling that answers is reached');
    assert.equal(calls.length, 11);
    assert.equal(target.connectionId, 'acct-11', 'the target names the account that answered');
  });

  it('still refuses when the pinned account is not an account of the named provider', () => {
    const { router } = elevenAccounts();
    assert.equal(router.resolve('acme/model:free', { providerId: 'acme', connectionId: 'missing' }), undefined);
    assert.equal(router.resolve('acme/model:free', { connectionId: 'missing' }), undefined);
  });
});
