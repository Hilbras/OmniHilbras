import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import type { ChatCompletionChunk, ChatCompletionRequest } from '@omnihilbras/contract';
import { createAnthropicAdapter } from '../src/adapters/anthropic.ts';
import { createOpenAICompatibleAdapter, ProviderRequestError } from '../src/adapters/openai-compatible.ts';
import { classifyProviderError } from '../src/errors.ts';
import { adaptProviderRequestBody, providerRequestHeaders } from '../src/quirks.ts';
import type { ProviderTarget } from '../src/types.ts';

/**
 * Provider request quirks:
 * - OpenCode Go / Zen refuse requests without an `x-opencode-session` header.
 * - CodeBuddy (CN + Global) refuse requests without the plugin's request/conversation headers,
 *   and only serve streaming turns with a leading system prompt and typed content blocks.
 * These tests pin the header/body wiring so the quirks cannot disappear.
 */
describe('provider request quirks', () => {
  it('mints an x-opencode-session for the OpenCode lanes', () => {
    const go = providerRequestHeaders('opencode-go');
    assert.match(go['x-opencode-session'] ?? '', /^ses_[0-9a-f]{32}$/);
    const zen = providerRequestHeaders('opencode');
    assert.match(zen['x-opencode-session'] ?? '', /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    assert.equal(zen['x-opencode-client'], 'desktop');
    // Fresh per call.
    assert.notEqual(providerRequestHeaders('opencode-go')['x-opencode-session'], go['x-opencode-session']);
  });

  it('sends the CodeBuddy channel identifiers with a shared request id', () => {
    for (const id of ['codebuddy-cn', 'codebuddy-intl']) {
      const headers = providerRequestHeaders(id);
      assert.ok(headers['X-Request-ID']);
      assert.ok(headers['X-Conversation-ID']);
      assert.equal(headers['X-Request-ID'], headers['X-Conversation-Request-ID']);
      assert.equal(headers['X-Request-ID'], headers['X-Conversation-Message-ID']);
      assert.notEqual(headers['X-Conversation-ID'], headers['X-Request-ID']);
    }
    assert.deepEqual(providerRequestHeaders('openai'), {});
  });

  it('shapes a CodeBuddy body: stream on, system prompt first, user text as typed blocks', () => {
    const body = {
      model: 'x',
      messages: [
        { role: 'system', content: "You are Claude Code, Anthropic's official CLI." },
        { role: 'user', content: 'hello' },
      ],
      stream: false,
      max_tokens: 16,
    } as ChatCompletionRequest;
    const shaped = adaptProviderRequestBody('codebuddy-intl', body, 'glm-5.2', false);
    assert.equal(shaped.stream, true);
    assert.equal(shaped.model, 'glm-5.2');
    const messages = shaped.messages as Array<{ role: string; content: unknown }>;
    assert.equal(messages[0]?.role, 'system');
    assert.equal(messages[0]?.content, 'You are a helpful AI assistant that helps with software engineering tasks.');
    assert.deepEqual(messages[1]?.content, [{ type: 'text', text: 'hello' }]);
  });

  it('normalizes reasoning_effort for NVIDIA: a client picker value cannot 400 the turn', () => {
    const request = (extra: Record<string, unknown>) =>
      ({
        model: 'nv/nvidia/nemotron-3.5-super-vl-120b-a12b',
        messages: [{ role: 'user', content: 'hi' }],
        stream: false,
        ...extra,
      }) as ChatCompletionRequest;
    // The value ZCode sends for its "enabled" reasoning level used to reach NVIDIA verbatim and
    // come back as `400 unknown variant 'enabled'`.
    assert.equal(
      adaptProviderRequestBody('nvidia', request({ reasoning_effort: 'enabled' }), 'm', false).reasoning_effort,
      'medium',
    );
    assert.equal(
      adaptProviderRequestBody('nvidia', request({ reasoning_effort: 'high' }), 'm', false).reasoning_effort,
      'high',
    );
    // A disabled level becomes the validator's own `none`; an unmappable value is dropped, not sent.
    assert.equal(
      adaptProviderRequestBody('nvidia', request({ reasoning_effort: 'disabled' }), 'm', false).reasoning_effort,
      'none',
    );
    assert.equal(
      adaptProviderRequestBody('nvidia', request({ reasoning_effort: 'turbo' }), 'm', false).reasoning_effort,
      undefined,
    );
    // The nested reasoning object carries the same value and is normalized the same way; NIM
    // rejects the nested object itself (qwen answers 422), so it collapses to the top-level field.
    const nested = adaptProviderRequestBody('nvidia', request({ reasoning: { effort: 'enabled' } }), 'm', false);
    assert.equal(nested.reasoning_effort, 'medium');
    assert.equal(nested.reasoning, undefined);
    const thinking = adaptProviderRequestBody('nvidia', request({ thinking: { type: 'enabled' } }), 'm', false);
    assert.equal(thinking.reasoning_effort, 'medium');
    assert.equal(thinking.thinking, undefined);
    // Another provider keeps the value it was sent.
    assert.equal(
      adaptProviderRequestBody('openai', request({ reasoning_effort: 'enabled' }), 'm', false).reasoning_effort,
      'enabled',
    );
  });

  it('maps reasoning_effort onto the per-model variants NVIDIA actually accepts', () => {
    const request = (extra: Record<string, unknown>) =>
      ({
        model: 'x',
        messages: [{ role: 'user', content: 'hi' }],
        stream: false,
        ...extra,
      }) as ChatCompletionRequest;
    const effort = (model: string, value: string) =>
      adaptProviderRequestBody('nvidia', request({ reasoning_effort: value }), model, false).reasoning_effort;
    // qwen/qwen4-35b-a3b rejects `minimal`, `medium` and `max` with `400 Invalid request`; the
    // picker's `enabled` must land on an accepted variant (high), not `medium`.
    assert.equal(effort('qwen/qwen4-35b-a3b', 'enabled'), 'high');
    assert.equal(effort('qwen/qwen4-35b-a3b', 'medium'), 'high');
    assert.equal(effort('qwen/qwen4-35b-a3b', 'minimal'), 'low');
    // `max` is one step from both `xhigh` and `ultra`; the higher variant wins the tie.
    assert.equal(effort('qwen/qwen4-35b-a3b', 'max'), 'ultra');
    assert.equal(effort('qwen/qwen4-35b-a3b', 'high'), 'high');
    // The nemotron rows accept the full enum, so `enabled` keeps mapping to `medium`.
    assert.equal(effort('nvidia/nemotron-3-ultra-550b-a55b', 'enabled'), 'medium');
    assert.equal(effort('nvidia/nemotron-3-ultra-550b-a55b', 'max'), 'max');
  });

  it('forwards the request headers on the wire and streams a CodeBuddy non-stream ask', async () => {
    let seenHeaders: Record<string, string | string[] | undefined> = {};
    let seenBody: Record<string, unknown> = {};
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => {
        raw += chunk;
      });
      request.on('end', () => {
        seenHeaders = request.headers;
        seenBody = JSON.parse(raw) as Record<string, unknown>;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end('data: {"id":"x","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    try {
      const adapter = createOpenAICompatibleAdapter('codebuddy-intl');
      const target = { providerId: 'codebuddy-intl', baseUrl, apiKey: 'k' } as ProviderTarget;
      const request = {
        model: 'glm-5.2',
        messages: [{ role: 'user', content: 'hi' }],
      } as ChatCompletionRequest;
      const chunks: ChatCompletionChunk[] = [];
      for await (const chunk of adapter.streamChat(request, target, 'glm-5.2')) chunks.push(chunk);
      assert.equal(chunks[0]?.choices[0]?.delta.content, 'ok');
      assert.ok(seenHeaders['x-request-id']);
      assert.ok(seenHeaders['x-conversation-id']);
      assert.equal(seenBody.stream, true);
      assert.equal((seenBody.messages as Array<{ role: string }>)[0]?.role, 'system');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps the upstream Retry-After header on provider errors', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' });
      response.end('{"error":{"message":"Too many requests"}}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    try {
      const adapter = createOpenAICompatibleAdapter('tokenrouter');
      const target = { providerId: 'tokenrouter', baseUrl, apiKey: 'k' } as ProviderTarget;
      const request = {
        model: 'deepseek/deepseek-v4.1-flash-1214-free',
        messages: [{ role: 'user', content: 'hi' }],
      } as ChatCompletionRequest;
      await assert.rejects(
        () => adapter.chat(request, target, request.model),
        (error: unknown) =>
          error instanceof ProviderRequestError &&
          error.status === 429 &&
          error.retryAfterMs === 2000 &&
          error.retryAfterExplicit,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('classifies NVIDIA-style 403/404 sentences by what they mean', () => {
    assert.equal(classifyProviderError(403, 'Authorization failed').code, 'auth');
    assert.equal(classifyProviderError(403, '{}', undefined).code, 'permission');
    assert.equal(classifyProviderError(404, "Function 'abc': Not found for account 'x'").code, 'model_not_found');
    assert.equal(classifyProviderError(404, 'model not supported').code, 'model_not_found');
    assert.equal(classifyProviderError(404, '404 page not found').code, 'not_found');
  });

  it('turns an anthropic-wire empty business envelope into a provider error, not a TypeError', async () => {
    const server = createServer((request, response) => {
      request.on('data', () => undefined);
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ code: 0, msg: '', logid: 'abc' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    try {
      const adapter = createAnthropicAdapter('zcode');
      const target = { providerId: 'zcode', baseUrl, apiKey: 'k' } as ProviderTarget;
      const request = {
        model: 'glm-5.3',
        messages: [{ role: 'user', content: 'hi' }],
      } as ChatCompletionRequest;
      await assert.rejects(
        () => adapter.chat(request, target, 'glm-5.3'),
        (error: unknown) =>
          error instanceof ProviderRequestError && error.status === 502 && /empty envelope/.test(error.body),
      );
      await assert.rejects(
        async () => {
          for await (const _chunk of adapter.streamChat(request, target, 'glm-5.3')) {
            // nothing yielded
          }
        },
        (error: unknown) => error instanceof ProviderRequestError && error.status === 502,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
