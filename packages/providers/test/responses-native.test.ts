import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import {
  createResponsesAdapter,
  fromResponsesWireResponse,
  toChatRequest,
  toResponsesWireRequest,
} from '../src/index.ts';

let server: ReturnType<typeof createServer>;
let port = 0;
let seenBody: Record<string, unknown> = {};
let seenUrl = '';
let seenAuth: string | string[] | undefined;

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenUrl = req.url ?? '';
      seenAuth = req.headers.authorization;
      if (seenBody.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n');
        res.write(
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}\n\n',
        );
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'resp_1',
          object: 'response',
          created_at: 1,
          model: 'gpt-x',
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] }],
          usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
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
    max_tokens: 64,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: 'd', parameters: { type: 'object' } } }],
    tool_choice: { type: 'function', function: { name: 'lookup' } },
  };
}

const adapter = createResponsesAdapter();

describe('native responses adapter', () => {
  it('sends a Responses request and converts the response', async () => {
    const response = await adapter.chat(
      request(),
      { providerId: 'responses', baseUrl: baseUrl(), apiKey: 'sk-x' },
      'gpt-x',
    );
    assert.match(seenUrl, /\/responses$/);
    assert.equal(seenAuth, 'Bearer sk-x');
    assert.equal(seenBody.model, 'gpt-x');
    assert.equal(seenBody.max_output_tokens, 64);
    assert.equal(seenBody.instructions, 'sys');
    assert.equal((seenBody.tools as Array<{ name: string }>)[0]?.name, 'lookup');
    assert.deepEqual(seenBody.tool_choice, { type: 'function', name: 'lookup' });
    assert.equal(response.choices[0]?.message.content, 'hello');
    assert.equal(response.usage?.total_tokens, 5);
    assert.equal(response.model, 'public-model');
  });

  it('parses Responses SSE into chat chunks', async () => {
    const chunks = [];
    for await (const chunk of adapter.streamChat(
      request(),
      { providerId: 'responses', baseUrl: baseUrl(), apiKey: 'sk-x' },
      'gpt-x',
    )) {
      chunks.push(chunk);
    }
    assert.equal(chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join(''), 'hi');
    const final = chunks.at(-1);
    assert.equal(final?.choices[0]?.finish_reason, 'stop');
    assert.equal(final?.usage?.total_tokens, 5);
  });

  it('translates tool items in both directions', () => {
    const wire = toResponsesWireRequest({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 't1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
        },
        { role: 'tool', tool_call_id: 't1', content: 'ok' },
      ],
    });
    assert.equal(wire.input[0]?.type, 'function_call');
    assert.equal(wire.input[1]?.type, 'function_call_output');

    const converted = fromResponsesWireResponse({
      id: 'resp_2',
      created_at: 1,
      model: 'gpt-x',
      output: [{ type: 'function_call', call_id: 't2', name: 'lookup', arguments: '{"q":"y"}' }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
    assert.equal(converted.choices[0]?.finish_reason, 'tool_calls');
    assert.equal(converted.choices[0]?.message.tool_calls?.[0]?.function.name, 'lookup');
  });

  it('maps function_call and function_call_output items into assistant tool_calls and tool messages', () => {
    const internal = toChatRequest({
      model: 'm',
      instructions: 'sys',
      input: [
        { role: 'user', content: 'what is the weather in Cairo?' },
        { type: 'function_call', call_id: 'call_1', name: 'weather', arguments: '{"city":"Cairo"}' },
        { type: 'function_call', call_id: 'call_2', name: 'time', arguments: '{"tz":"Africa/Cairo"}' },
        { type: 'function_call_output', call_id: 'call_1', output: '{"temp":22}' },
        { type: 'function_call_output', call_id: 'call_2', output: { now: '12:00' } },
        { role: 'assistant', content: 'It is 22C at 12:00.' },
        { role: 'user', content: 'thanks' },
      ],
    });
    assert.deepEqual(
      internal.messages.map((m) => m.role),
      ['system', 'user', 'assistant', 'tool', 'tool', 'assistant', 'user'],
    );
    const assistant = internal.messages[2];
    assert.equal(assistant?.content, null);
    assert.deepEqual(
      assistant?.tool_calls?.map((c) => ({ id: c.id, name: c.function.name, args: c.function.arguments })),
      [
        { id: 'call_1', name: 'weather', args: '{"city":"Cairo"}' },
        { id: 'call_2', name: 'time', args: '{"tz":"Africa/Cairo"}' },
      ],
    );
    assert.equal(internal.messages[3]?.tool_call_id, 'call_1');
    assert.equal(internal.messages[3]?.content, '{"temp":22}');
    assert.equal(internal.messages[4]?.tool_call_id, 'call_2');
    assert.equal(internal.messages[4]?.content, '{"now":"12:00"}');
  });

  it('attaches a call to an assistant text message from the same turn', () => {
    const internal = toChatRequest({
      model: 'm',
      input: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'Let me check.' },
        { type: 'function_call', call_id: 'c1', name: 'lookup', arguments: '{}' },
      ],
    });
    assert.equal(internal.messages.length, 2);
    assert.equal(internal.messages[1]?.content, 'Let me check.');
    assert.equal(internal.messages[1]?.tool_calls?.[0]?.id, 'c1');
  });

  it('accepts image, file, audio and video input items', () => {
    const internal = toChatRequest({
      model: 'm',
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'look' },
            { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
            { type: 'input_file', filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' },
            { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
            { type: 'input_video', video_url: 'https://example.test/v.mp4' },
          ],
        },
      ],
    });
    const content = internal.messages[0]?.content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(
      content.map((part) => part.type),
      ['text', 'image_url', 'file', 'input_audio', 'video_url'],
    );

    const wire = toResponsesWireRequest({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
            { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
            { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
            { type: 'video_url', video_url: { url: 'https://example.test/v.mp4', processing: 'agentic' } },
          ],
        },
      ],
    });
    const parts = wire.input[0]?.content ?? [];
    assert.deepEqual(parts[0], { type: 'input_text', text: 'look' });
    assert.deepEqual(parts[1], { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'high' });
    assert.equal(parts[2]?.type, 'input_file');
    assert.equal((parts[2] as { filename?: string }).filename, 'a.pdf');
    assert.equal(parts[3]?.type, 'input_audio');
    assert.deepEqual(parts[4], {
      type: 'input_video',
      video_url: 'https://example.test/v.mp4',
      processing: 'agentic',
    });
  });
});
