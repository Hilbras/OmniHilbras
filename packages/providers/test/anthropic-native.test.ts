import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { createAnthropicAdapter, fromAnthropicResponse, toAnthropicRequest } from '../src/index.ts';

let server: ReturnType<typeof createServer>;
let port = 0;
let seenBody: Record<string, unknown> = {};
let seenHeaders: Record<string, string | string[] | undefined> = {};

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenHeaders = req.headers;
      if (seenBody.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          [
            'message_start',
            { type: 'message_start', message: { id: 'msg_1', model: 'claude-x', usage: { input_tokens: 2 } } },
          ],
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
          ['message_stop', { type: 'message_stop' }],
        ];
        for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-x',
          content: [{ type: 'text', text: 'hello' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 3 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 0;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

function baseUrl(): string {
  return `http://127.0.0.1:${port}/v1`;
}

function request(): ChatCompletionRequest {
  return {
    model: 'public-model',
    max_tokens: 32,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: 'd', parameters: { type: 'object' } } }],
    tool_choice: { type: 'function', function: { name: 'lookup' } },
  };
}

const adapter = createAnthropicAdapter();

describe('native anthropic adapter', () => {
  it('sends a Messages request and converts the response', async () => {
    const response = await adapter.chat(
      request(),
      { providerId: 'anthropic', baseUrl: baseUrl(), apiKey: 'sk-ant' },
      'claude-x',
    );
    assert.equal(seenBody.model, 'claude-x');
    assert.equal(seenBody.max_tokens, 32);
    assert.equal(seenBody.system, 'sys');
    assert.equal((seenBody.tools as Array<{ input_schema: unknown }>)[0]?.input_schema !== undefined, true);
    assert.deepEqual(seenBody.tool_choice, { type: 'tool', name: 'lookup' });
    assert.equal(seenHeaders['x-api-key'], 'sk-ant');
    assert.equal(seenHeaders['anthropic-version'], '2023-06-01');
    assert.equal(response.choices[0]?.message.content, 'hello');
    assert.equal(response.usage?.total_tokens, 5);
    assert.equal(response.model, 'public-model');
  });

  it('parses the Messages SSE stream into OpenAI chunks', async () => {
    const chunks = [];
    for await (const chunk of adapter.streamChat(
      request(),
      { providerId: 'anthropic', baseUrl: baseUrl(), apiKey: 'sk-ant' },
      'claude-x',
    )) {
      chunks.push(chunk);
    }
    const text = chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join('');
    assert.equal(text, 'hi');
    const final = chunks.at(-1);
    assert.equal(final?.choices[0]?.finish_reason, 'stop');
    assert.equal(final?.usage?.total_tokens, 5);
  });

  it('translates tool_use and tools in both directions', () => {
    const wire = toAnthropicRequest({
      model: 'm',
      max_tokens: 10,
      messages: [
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 't1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
        },
        { role: 'tool', tool_call_id: 't1', content: 'ok' },
      ],
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
    });
    const first = wire.messages[0];
    const second = wire.messages[1];
    assert.ok(first);
    assert.ok(second);
    assert.equal((first.content[0] as { type: string }).type, 'tool_use');
    assert.equal((second.content[0] as { type: string }).type, 'tool_result');

    const converted = fromAnthropicResponse({
      id: 'msg_2',
      type: 'message',
      role: 'assistant',
      model: 'claude-x',
      content: [{ type: 'tool_use', id: 't2', name: 'lookup', input: { q: 'y' } }],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    assert.equal(converted.choices[0]?.finish_reason, 'tool_calls');
    assert.equal(converted.choices[0]?.message.tool_calls?.[0]?.function.name, 'lookup');
  });

  it('maps PDF files to document blocks and keeps unsupported media visible', () => {
    const wire = toAnthropicRequest({
      model: 'm',
      max_tokens: 10,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
            { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
            { type: 'video_url', video_url: { url: 'https://example.test/v.mp4' } },
          ],
        },
      ],
    });
    const blocks = wire.messages[0]?.content;
    assert.ok(Array.isArray(blocks));
    assert.equal(blocks[0]?.type, 'document');
    assert.equal((blocks[0] as { title?: string }).title, 'a.pdf');
    assert.equal(blocks[1]?.type, 'text');
    assert.match((blocks[1] as { text: string }).text, /audio is not supported/);
    assert.equal(blocks[2]?.type, 'text');
    assert.match((blocks[2] as { text: string }).text, /video: https:\/\/example\.test/);
  });
});
