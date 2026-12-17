import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionChunk, ChatCompletionRequest } from '@omnihilbras/contract';
import { createOpenAICompatibleAdapter } from '../src/adapters/openai-compatible.ts';
import type { ProviderTarget } from '../src/types.ts';

/**
 * A reused HTTP/2 session can accept a streamed request and then close it before the first chunk
 * ("terminated: other side closed"). No pre-header retry sees that, so an agent turn used to end
 * with "The provider stream failed. (0 network)". Nothing reached the client yet, so the adapter
 * replays the request once over the HTTP/1.1 pool and the client gets the completion.
 */
describe('a stream closed before its first chunk', () => {
  let server: ReturnType<typeof createServer>;
  let baseUrl = '';
  let attempts = 0;

  before(async () => {
    server = createServer((request, response) => {
      request.on('data', () => undefined);
      request.on('end', () => {
        attempts += 1;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        if (attempts === 1) {
          // The edge closes the socket with the status line sent and no event written.
          setTimeout(() => response.socket?.destroy(), 5);
          return;
        }
        response.end('data: {"id":"x","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n' + 'data: [DONE]\n\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('replays once and delivers the completion', async () => {
    const adapter = createOpenAICompatibleAdapter();
    const request = {
      model: 'deepseek/deepseek-v4.1-flash-1214-free',
      messages: [{ role: 'user', content: 'hi' }],
    } as ChatCompletionRequest;
    const target = { providerId: 'tokenrouter', baseUrl } as ProviderTarget;
    const chunks: ChatCompletionChunk[] = [];
    for await (const chunk of adapter.streamChat(request, target, request.model)) chunks.push(chunk);

    assert.equal(attempts, 2, 'the closed stream must be replayed exactly once');
    assert.equal(chunks[0]?.choices[0]?.delta.content, 'hi');
  });
});
