import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compressMessages, MemoryCcrStore } from '../src/index.ts';
import type { SavableMessage } from '../src/types.ts';

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

test('a pass never grows the conversation, empties a message or invalidates JSON', () => {
  const json = JSON.stringify(
    Array.from({ length: 200 }, (_, index) => ({
      id: index,
      status: index === 3 ? 'error: fatal' : 'ok',
      payload: 'x'.repeat(40),
    })),
  );
  const messages: SavableMessage[] = [
    { role: 'user', content: 'inspect' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'c', content: json },
    { role: 'user', content: 'continue' },
    { role: 'assistant', content: 'working' },
    { role: 'user', content: 'continue again' },
  ];
  const store = new MemoryCcrStore(50);
  const result = compressMessages(messages, { ccr: store, protectRecent: 2, reversible: true });
  assert.ok(bytes(result.value) <= bytes(messages));
  for (const [index, message] of result.value.entries()) {
    if (typeof messages[index]?.content === 'string' && messages[index]?.content) {
      assert.ok(typeof message.content === 'string' && message.content.length > 0);
    }
    const content = message.content;
    if (message.role === 'tool' && typeof content === 'string' && content.startsWith('[')) {
      assert.doesNotThrow(() => JSON.parse(content));
    }
  }
});

test('a tool result marked as an error is byte-identical after the pass', () => {
  const content = 'ERROR: the thing failed\n' + 'stack line\n'.repeat(500);
  const messages: SavableMessage[] = [
    { role: 'user', content: 'inspect' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'c', content, isError: true },
    { role: 'user', content: 'continue' },
    { role: 'assistant', content: 'working' },
    { role: 'user', content: 'continue again' },
  ];
  const result = compressMessages(messages, { ccr: new MemoryCcrStore(10), protectRecent: 1, reversible: true });
  assert.equal(result.value[2]?.content, content);
});
