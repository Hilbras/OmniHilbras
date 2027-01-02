import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatCompletionChunk } from '@omnihilbras/contract';
import { chunkHasContent, emptyFinishIsFinal, peekForContent } from '../src/empty-stream.ts';

function chunk(delta: Record<string, unknown>, finish?: string): ChatCompletionChunk {
  return {
    id: 'c',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'm',
    choices: [{ index: 0, delta: delta as never, ...(finish ? { finish_reason: finish as never } : {}) }],
  };
}

function stream(chunks: ChatCompletionChunk[]): AsyncIterator<ChatCompletionChunk> {
  let i = 0;
  return {
    async next() {
      if (i < chunks.length) return { value: chunks[i++] as ChatCompletionChunk, done: false };
      return { value: undefined as never, done: true };
    },
  };
}

describe('empty-stream detection', () => {
  it('reports content as soon as a delta carries text, reasoning or a tool call', async () => {
    const text = await peekForContent(stream([chunk({ role: 'assistant' }), chunk({ content: 'hi' })]));
    assert.equal(text.outcome, 'content');
    const reasoning = await peekForContent(stream([chunk({ reasoning_content: 'think' })]));
    assert.equal(reasoning.outcome, 'content');
    const tool = await peekForContent(
      stream([chunk({ tool_calls: [{ index: 0, function: { name: 'Bash', arguments: '{}' } }] })]),
    );
    assert.equal(tool.outcome, 'content');
    assert.equal(chunkHasContent(chunk({ role: 'assistant' })), false);
  });

  it('flags a stream that ends with no delta as empty', async () => {
    const result = await peekForContent(stream([chunk({ role: 'assistant' }, 'stop')]));
    assert.equal(result.outcome, 'empty');
    if (result.outcome === 'empty') assert.equal(result.finishReason, 'stop');
  });

  it('a content-filter finish is final and is not retried', async () => {
    const result = await peekForContent(stream([chunk({}, 'content_filter')]));
    assert.equal(result.outcome, 'empty');
    assert.equal(result.finishReason, 'content_filter');
    assert.equal(emptyFinishIsFinal(result.outcome === 'empty' ? result.finishReason : null), true);
    assert.equal(emptyFinishIsFinal('stop'), false);
  });

  it('fails open as content when the stream is silent past the deadline', async () => {
    const never: AsyncIterator<ChatCompletionChunk> = {
      next: () => new Promise(() => {}),
    };
    const result = await peekForContent(never, { deadlineMs: 20 });
    assert.equal(result.outcome, 'content');
  });

  it('returns an iterator error instead of throwing', async () => {
    const failing: AsyncIterator<ChatCompletionChunk> = {
      async next() {
        throw new Error('boom');
      },
    };
    const result = await peekForContent(failing);
    assert.equal(result.outcome, 'error');
  });
});
