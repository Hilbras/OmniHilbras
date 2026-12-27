import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey, listUsage } from '@omnihilbras/core';
import { MapModelRouter, type ProviderAdapter, ProviderRequestError } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const model = 'test/model';
const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

const adapter: ProviderAdapter = {
  id: 'fake',
  async chat(request) {
    return {
      id: 'resp-1',
      object: 'chat.completion',
      created: 1,
      model: request.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    };
  },
  async *streamChat(request) {
    yield {
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [{ index: 0, delta: { content: 'hel' }, finish_reason: null }],
    };
    yield {
      id: 'c2',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    };
  },
};

const rateLimited: ProviderAdapter = {
  id: 'rate-limited',
  async chat() {
    throw new ProviderRequestError(
      'fake',
      429,
      '{"error":{"message":"Too many requests"}}',
      new Headers({ 'retry-after': '60' }),
    );
  },
  streamChat() {
    return {
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            throw new ProviderRequestError(
              'fake',
              429,
              '{"error":{"message":"Too many requests"}}',
              new Headers({ 'retry-after': '60' }),
            );
          },
        };
      },
    };
  },
};

function setup(selected: ProviderAdapter = adapter) {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const router = new MapModelRouter(selected);
  router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, key };
}

function body(stream: boolean) {
  return JSON.stringify({ model, max_tokens: 64, stream, messages: [{ role: 'user', content: 'hi' }] });
}

describe('anthropic messages lane', () => {
  it('returns an Anthropic message and records usage', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        type: string;
        content: Array<{ type: string; text?: string }>;
        usage: { input_tokens: number; output_tokens: number };
      };
      assert.equal(json.type, 'message');
      assert.equal(json.content[0]?.text, 'hello');
      assert.equal(json.usage.input_tokens, 2);
      assert.equal(json.usage.output_tokens, 3);
      assert.equal(listUsage(db, { limit: 5 })[0]?.endpoint, '/v1/messages');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams Anthropic SSE events', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.ok(text.includes('event: message_start'), text);
      assert.ok(text.includes('event: content_block_delta'), text);
      assert.ok(text.includes('"text":"hel"'), text);
      assert.ok(text.includes('event: message_stop'), text);
      assert.equal(listUsage(db, { limit: 5 })[0]?.totalTokens, 5);
    } finally {
      closeDatabase(db);
    }
  });

  it('answers a pre-first-event stream failure with the provider HTTP status', async () => {
    const { db, app, key } = setup(rateLimited);
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      assert.equal(response.status, 429);
      const json = (await response.json()) as {
        error: { code: string; status?: number; providerCode?: string; retryAfterMs?: number };
      };
      assert.equal(json.error.code, 'PROVIDER_ERROR');
      assert.equal(json.error.status, 429);
      assert.equal(json.error.providerCode, 'rate_limit');
      assert.equal(json.error.retryAfterMs, 60000);
      assert.equal(listUsage(db, { limit: 5 })[0]?.status, 429);
    } finally {
      closeDatabase(db);
    }
  });

  it('requires auth', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
