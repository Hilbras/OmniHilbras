import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shortenToolResults } from '../src/shorten.ts';
import type { SavableMessage } from '../src/types.ts';

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index} ${'x'.repeat(10)}`).join('\n');

test('shortens a long tool result and keeps head and tail', () => {
  const content = lines(400);
  const messages: SavableMessage[] = [
    { role: 'user', content: 'inspect' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call-1', content },
  ];
  const result = shortenToolResults(messages);
  assert.equal(result.changed, 1);
  const shortened = result.messages[2]?.content;
  assert.equal(typeof shortened, 'string');
  assert.ok(String(shortened).length < content.length);
  assert.match(String(shortened), /lines omitted/);
  assert.ok(String(shortened).startsWith('line 0'));
  assert.ok(String(shortened).endsWith(`line 399 ${'x'.repeat(10)}`));
});

test('never touches an error result, a non-tool message or a short result', () => {
  const long = lines(400);
  const messages: SavableMessage[] = [
    { role: 'user', content: long },
    { role: 'tool', tool_call_id: 'a', content: long, isError: true },
    { role: 'tool', tool_call_id: 'b', content: 'short output' },
    { role: 'tool', tool_call_id: 'c', content: `MCP error: ${long}` },
  ];
  const result = shortenToolResults(messages);
  assert.equal(result.changed, 0);
  assert.equal(result.messages[1]?.content, long);
  assert.equal(result.messages[2]?.content, 'short output');
});

test('keeps every changed line of a large diff', () => {
  const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1 +1,400 @@'];
  for (let index = 0; index < 400; index += 1) {
    diff.push(index % 10 === 0 ? `+changed ${index} ${'y'.repeat(10)}` : ` context ${index} ${'z'.repeat(10)}`);
  }
  const messages: SavableMessage[] = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'd', type: 'function', function: { name: 'git_diff', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'd', content: diff.join('\n') },
  ];
  const result = shortenToolResults(messages);
  assert.equal(result.changed, 1);
  assert.match(String(result.messages[1]?.content), /changed 390/);
  assert.match(String(result.messages[1]?.content), /lines omitted/);
});
