import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatCompletionChunk } from '@omnihilbras/contract';
import { openProviderStream } from '../src/stream-open.ts';

function chunk(content: string): ChatCompletionChunk {
  return {
    id: 'chunk',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function contents(stream: AsyncIterable<ChatCompletionChunk>): Promise<Array<string | undefined>> {
  const out: Array<string | undefined> = [];
  for await (const item of stream) out.push(item.choices[0]?.delta.content);
  return out;
}

/** An iterable whose first `next()` awaits `wait` (when given) and then throws. */
function failing(wait?: Promise<void>): AsyncIterable<ChatCompletionChunk> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        if (wait) await wait;
        throw new Error('boom');
      },
    }),
  };
}

describe('openProviderStream', () => {
  it('returns a pre-first error immediately', async () => {
    const opened = await openProviderStream(failing(), { graceMs: 50 });
    assert.equal(opened.ok, false);
    if (!opened.ok) assert.equal((opened.error as Error).message, 'boom');
  });

  it('opens with the first event when it arrives within the budget', async () => {
    const source = (async function* () {
      yield chunk('a');
      yield chunk('b');
    })();
    const opened = await openProviderStream(source, { graceMs: 50 });
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    assert.deepEqual(await contents(opened.stream), ['a', 'b']);
  });

  it('opens after the grace budget without waiting for a slow first chunk', async () => {
    const first = deferred<void>();
    let released = false;
    const source = (async function* () {
      await first.promise;
      released = true;
      yield chunk('late');
    })();
    const safety = setTimeout(() => {
      released = true;
      first.resolve();
    }, 500);
    try {
      const opened = await openProviderStream(source, { graceMs: 5 });
      assert.equal(opened.ok, true);
      // A helper that awaited the first chunk would have hit the safety timer first.
      assert.equal(released, false);
      first.resolve();
      if (!opened.ok) return;
      assert.deepEqual(await contents(opened.stream), ['late']);
    } finally {
      clearTimeout(safety);
    }
  });

  it('keeps an error that arrives after the budget inside the opened stream', async () => {
    const first = deferred<void>();
    const source = failing(first.promise);
    const safety = setTimeout(() => first.resolve(), 500);
    try {
      const opened = await openProviderStream(source, { graceMs: 5 });
      assert.equal(opened.ok, true);
      first.resolve();
      if (!opened.ok) return;
      await assert.rejects(async () => {
        for await (const item of opened.stream) void item;
      }, /boom/);
    } finally {
      clearTimeout(safety);
    }
  });
});
