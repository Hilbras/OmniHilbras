import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MapModelRouter, type ProviderAdapter, ProviderRequestError } from '../src/index.ts';

/**
 * NVIDIA NIM answers `400 ... DEGRADED function cannot be invoked` when the cluster serving one
 * model is down. The account is healthy and other models work; the model is cooled on the account
 * that reported it and a sibling account still serves it.
 */
function degradedAdapter(calls: string[], status: number, body: string): ProviderAdapter {
  return {
    id: 'fake',
    async chat(_request, target) {
      calls.push(target.connectionId ?? '?');
      throw new ProviderRequestError('nvidia', status, body);
    },
    async *streamChat() {
      calls.push('stream');
      if (status !== 0) throw new ProviderRequestError('nvidia', status, body);
      yield undefined as never;
    },
  };
}

describe('degraded model cooldown', () => {
  it('cools the model on the reporting account, not the account itself', async () => {
    const calls: string[] = [];
    const degradedBody = '{"error":{"message":"Function id \'x\': DEGRADED function cannot be invoked"}}';
    const router = new MapModelRouter();
    router.set('nvidia/model', {
      providerId: 'nvidia',
      baseUrl: 'https://a',
      connectionId: 'acct-1',
      priority: 1,
      adapter: degradedAdapter(calls, 400, degradedBody),
    });
    const first = router.resolve('nvidia/model');
    assert.ok(first);
    await assert.rejects(() => first.adapter.chat({} as never, first, 'model'));
    // The account is healthy: a sibling account on the same model still leads the route.
    router.add('nvidia/model', {
      providerId: 'nvidia',
      baseUrl: 'https://a',
      connectionId: 'acct-2',
      priority: 1,
      adapter: degradedAdapter(calls, 400, degradedBody),
    });
    const next = router.resolve('nvidia/model');
    assert.ok(next);
    assert.equal(next.connectionId, 'acct-2', 'the cooled model on acct-1 is skipped for a sibling');
    // A different model on the same account is not affected by the degraded cooldown.
    router.set('nvidia/other', {
      providerId: 'nvidia',
      baseUrl: 'https://a',
      connectionId: 'acct-1',
      priority: 1,
      adapter: degradedAdapter(calls, 0, ''),
    });
    assert.equal(router.resolve('nvidia/other')?.connectionId, 'acct-1');
  });
});
