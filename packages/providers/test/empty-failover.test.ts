import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MapModelRouter, type ProviderAdapter } from '../src/index.ts';

function chunk(content: string | null, finish?: string) {
  return {
    id: 'chunk',
    object: 'chat.completion.chunk',
    model: 'm',
    choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finish ?? null }],
  } as never;
}

/** An adapter that emits only a finish frame (no content) — the empty-turn shape. */
function emptyAdapter(calls: string[], id: string): ProviderAdapter {
  return {
    id: `empty-${id}`,
    async chat() {
      calls.push(id);
      return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
    },
    async *streamChat() {
      calls.push(id);
      yield chunk(null, 'stop');
    },
  };
}

function contentAdapter(calls: string[], id: string): ProviderAdapter {
  return {
    id: `ok-${id}`,
    async chat() {
      calls.push(id);
      return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
    },
    async *streamChat() {
      calls.push(id);
      yield chunk('hello');
      yield chunk(null, 'stop');
    },
  };
}

describe('empty-stream failover', () => {
  it('moves to the next account when the first answers 200 with no content', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    router.set('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-1',
      priority: 1,
      adapter: emptyAdapter(calls, 'acct-1'),
    });
    router.add('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-2',
      priority: 1,
      adapter: contentAdapter(calls, 'acct-2'),
    });
    const target = router.resolve('acme/model');
    assert.ok(target);
    const chunks: unknown[] = [];
    for await (const item of target.adapter.streamChat({} as never, target, 'model')) chunks.push(item);
    assert.deepEqual(calls, ['acct-1', 'acct-2']);
    assert.equal(target.connectionId, 'acct-2');
    assert.ok(JSON.stringify(chunks).includes('hello'));
    assert.equal(
      target.attemptPath?.some((a) => a.errorCode === 'empty'),
      true,
    );
  });

  it('does not retry a content-filter finish', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    const filtered: ProviderAdapter = {
      id: 'filtered',
      async chat() {
        return { id: 'c', object: 'chat.completion', model: 'm', choices: [] } as never;
      },
      async *streamChat() {
        calls.push('acct-1');
        yield chunk(null, 'content_filter');
      },
    };
    router.set('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-1',
      priority: 1,
      adapter: filtered,
    });
    router.add('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-2',
      priority: 1,
      adapter: contentAdapter(calls, 'acct-2'),
    });
    const target = router.resolve('acme/model');
    assert.ok(target);
    for await (const _ of target.adapter.streamChat({} as never, target, 'model')) {
      // drain
    }
    assert.deepEqual(calls, ['acct-1']);
  });

  it('passes the last empty turn through when every account is empty', async () => {
    const calls: string[] = [];
    const router = new MapModelRouter();
    router.set('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-1',
      priority: 1,
      adapter: emptyAdapter(calls, 'acct-1'),
    });
    router.add('acme/model', {
      providerId: 'acme',
      baseUrl: 'https://a',
      connectionId: 'acct-2',
      priority: 1,
      adapter: emptyAdapter(calls, 'acct-2'),
    });
    const target = router.resolve('acme/model');
    assert.ok(target);
    const chunks: unknown[] = [];
    for await (const item of target.adapter.streamChat({} as never, target, 'model')) chunks.push(item);
    assert.deepEqual(calls, ['acct-1', 'acct-2']);
    assert.equal(chunks.length, 1);
    assert.equal(target.connectionId, 'acct-2');
  });
});
