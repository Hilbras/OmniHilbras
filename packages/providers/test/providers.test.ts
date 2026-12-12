import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { createOpenAICompatibleAdapter, MapModelRouter, ProviderRequestError } from '../src/index.ts';

let server: ReturnType<typeof createServer>;
let port = 0;
let seen: { model?: unknown; auth?: string | undefined; stream?: unknown; tools?: unknown } = {};

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      seen = { model: body.model, auth: req.headers.authorization, stream: body.stream, tools: body.tools };
      if (body.model === 'fail') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":"rate"}');
        return;
      }
      if (body.model === 'stream-only') {
        if (body.stream !== true) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ code: 11101, msg: 'Non-stream chat request is currently not supported' }));
          return;
        }
        const gap = String.fromCharCode(10, 10);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'data: {"id":"s1","object":"chat.completion.chunk","created":1,"model":"up","choices":[{"index":0,"delta":{"content":"hello "},"finish_reason":null}]}' +
            gap +
            'data: {"id":"s1","object":"chat.completion.chunk","created":1,"model":"up","choices":[{"index":0,"delta":{"content":"world"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}' +
            gap +
            'data: [DONE]' +
            gap,
        );
        return;
      }
      if (body.model === 'error-200') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { error: { message: 'no quota left', code: 402 } } }));
        return;
      }
      if (body.model === 'cached') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'c3',
            object: 'chat.completion',
            created: 5,
            model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 10,
              total_tokens: 1010,
              prompt_tokens_details: { cached_tokens: 400, cache_creation_tokens: 100 },
            },
          }),
        );
        return;
      }
      // Cline wraps both shapes in {"data": …}; the adapter must unwrap them.
      if (body.model === 'wrapped') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            data: {
              id: 'w1',
              object: 'chat.completion',
              created: 3,
              model: body.model,
              choices: [{ index: 0, message: { role: 'assistant', content: 'wrapped-ok' }, finish_reason: 'stop' }],
            },
          }),
        );
        return;
      }
      if (body.model === 'wrapped-stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          'data: {"data":{"id":"w2","object":"chat.completion.chunk","created":4,"model":"up","choices":[{"index":0,"delta":{"content":"wrapped-stream"},"finish_reason":null}]}}\n\n',
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"up","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'c2',
          object: 'chat.completion',
          created: 2,
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 2 },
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

function request(model = 'test/echo'): ChatCompletionRequest {
  return { model, messages: [{ role: 'user', content: 'hi' }] };
}

const adapter = createOpenAICompatibleAdapter();

describe('openai-compatible adapter', () => {
  it('sends the upstream model and bearer key, and fills usage totals', async () => {
    const response = await adapter.chat(
      request(),
      { providerId: 'test', baseUrl: baseUrl(), apiKey: 'key-1' },
      'upstream-model',
    );
    assert.equal(seen.model, 'upstream-model');
    assert.equal(seen.auth, 'Bearer key-1');
    assert.equal(response.usage?.total_tokens, 3);
    assert.equal(response.choices[0]?.message.content, 'ok');
  });

  it('strips a surrogate-range tool pattern before forwarding it', async () => {
    const toolRequest: ChatCompletionRequest = {
      ...request('tool-schema'),
      tools: [
        {
          type: 'function',
          function: {
            name: 'mcp__rea__binary_session',
            parameters: {
              type: 'object',
              properties: { text: { type: 'string', pattern: '^[^\\uD800-\\uDFFF]*$' } },
            },
          },
        },
      ],
    };
    const response = await adapter.chat(toolRequest, { providerId: 'test', baseUrl: baseUrl() }, 'upstream-model');
    assert.equal(response.choices[0]?.message.content, 'ok');
    const tools = seen.tools as Array<{
      function: { name: string; parameters: { properties: { text: { pattern?: string } } } };
    }>;
    const tool = tools[0];
    assert.ok(tool);
    assert.equal(tool.function.name, 'mcp__rea__binary_session');
    assert.equal('pattern' in tool.function.parameters.properties.text, false);
  });

  it('streams SSE chunks and stops at DONE', async () => {
    const chunks = [];
    for await (const chunk of adapter.streamChat(
      request(),
      { providerId: 'test', baseUrl: baseUrl() },
      'upstream-model',
    )) {
      chunks.push(chunk);
    }
    assert.equal(seen.stream, true);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.choices[0]?.delta.content, 'hi');
  });

  it('retries a stream-only refusal as a stream and assembles the reply', async () => {
    // CodeBuddy answers 400 "Non-stream chat request is currently not supported" for stream:false.
    const response = await adapter.chat(
      request('stream-only'),
      { providerId: 'test', baseUrl: baseUrl() },
      'stream-only',
    );
    assert.equal(seen.stream, true);
    assert.equal(response.choices[0]?.message.content, 'hello world');
    assert.equal(response.choices[0]?.finish_reason, 'stop');
    assert.equal(response.usage?.total_tokens, 5);
  });

  it('does not retry an ordinary 400 as a stream', async () => {
    await assert.rejects(
      adapter.chat(request('fail'), { providerId: 'test', baseUrl: baseUrl() }, 'fail'),
      (error: unknown) => error instanceof ProviderRequestError && error.status === 429,
    );
  });

  it('keeps cache read and cache write tokens from a nested usage shape', async () => {
    const response = await adapter.chat(request(), { providerId: 'test', baseUrl: baseUrl() }, 'cached');
    assert.equal(response.usage?.cached_tokens, 400);
    assert.equal(response.usage?.cache_creation_tokens, 100);
    assert.equal(response.usage?.prompt_tokens, 1000);
  });

  it('unwraps a {"data": …} completion envelope (Cline)', async () => {
    const response = await adapter.chat(request(), { providerId: 'test', baseUrl: baseUrl() }, 'wrapped');
    assert.equal(response.choices[0]?.message.content, 'wrapped-ok');
  });

  it('unwraps a {"data": …} SSE chunk (Cline)', async () => {
    const chunks = [];
    for await (const chunk of adapter.streamChat(
      request(),
      { providerId: 'test', baseUrl: baseUrl() },
      'wrapped-stream',
    )) {
      chunks.push(chunk);
    }
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.choices[0]?.delta.content, 'wrapped-stream');
  });

  it('throws when a 200 body carries a provider error instead of choices', async () => {
    await assert.rejects(
      adapter.chat(request(), { providerId: 'test', baseUrl: baseUrl() }, 'error-200'),
      (error: unknown) =>
        error instanceof ProviderRequestError && error.status === 402 && /no quota left/.test(error.body),
    );
  });

  it('reports a network failure with its cause instead of a bare fetch error', async () => {
    await assert.rejects(
      adapter.chat(request(), { providerId: 'test', baseUrl: 'http://127.0.0.1:9/v1' }, 'm'),
      (error: unknown) =>
        error instanceof ProviderRequestError && error.status === 0 && /fetch failed/.test(error.body),
    );
  });

  it('maps a provider failure to ProviderRequestError', async () => {
    await assert.rejects(
      adapter.chat(request(), { providerId: 'test', baseUrl: baseUrl() }, 'fail'),
      (error: unknown) => error instanceof ProviderRequestError && error.status === 429 && error.retryable,
    );
  });
});

describe('model router', () => {
  it('resolves exact, provider wildcard and global fallback', () => {
    const router = new MapModelRouter();
    router.set('exact', { providerId: 'p', baseUrl: 'http://x' });
    router.set('test/*', { providerId: 'p', baseUrl: 'http://x' });
    assert.equal(router.resolve('exact')?.upstreamModel, 'exact');
    assert.equal(router.resolve('test/echo')?.upstreamModel, 'echo');
    assert.equal(router.resolve('other'), undefined);
    router.set('*', { providerId: 'p', baseUrl: 'http://x' });
    assert.equal(router.resolve('other')?.upstreamModel, 'other');
    // Provider wildcards resolve by prefix but are not published as model ids.
    assert.deepEqual(router.models(), ['exact']);
  });

  it('restricts resolution to a requested provider or account', () => {
    const router = new MapModelRouter();
    router.set('shared', { providerId: 'a', connectionId: 'conn-a', baseUrl: 'http://a' });
    router.add('shared', { providerId: 'b', connectionId: 'conn-b', baseUrl: 'http://b' });
    assert.equal(router.resolve('shared', { providerId: 'b' })?.baseUrl, 'http://b');
    assert.equal(router.resolve('shared', { connectionId: 'conn-b' })?.providerId, 'b');
    assert.equal(router.resolve('shared', { providerId: 'c' }), undefined);
  });

  it('rotates accounts and fails over on a rate limit', async () => {
    const calls: string[] = [];
    const adapterFor = (name: string, limited: boolean) => ({
      id: name,
      async chat() {
        calls.push(name);
        if (limited) throw new ProviderRequestError('p', 429, 'rate');
        return {
          id: 'r',
          object: 'chat.completion' as const,
          created: 1,
          model: 'm',
          choices: [
            { index: 0, message: { role: 'assistant' as const, content: name }, finish_reason: 'stop' as const },
          ],
        };
      },
      async *streamChat() {
        calls.push(name);
        if (limited) throw new ProviderRequestError('p', 429, 'rate');
        yield {
          id: 'r',
          object: 'chat.completion.chunk' as const,
          created: 1,
          model: 'm',
          choices: [{ index: 0, delta: { content: name }, finish_reason: 'stop' as const }],
        };
      },
    });
    const router = new MapModelRouter();
    router.set('m', { providerId: 'p', baseUrl: 'http://x', connectionId: 'a', adapter: adapterFor('a', true) });
    router.add('m', { providerId: 'p', baseUrl: 'http://x', connectionId: 'b', adapter: adapterFor('b', false) });
    const target = router.resolve('m');
    assert.ok(target);
    const result = await target.adapter.chat(request('m'), target, 'm');
    assert.deepEqual(calls, ['a', 'b']);
    assert.equal(result.choices[0]?.message.content, 'b');
  });
});
