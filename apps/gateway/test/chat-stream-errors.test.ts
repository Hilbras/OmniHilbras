import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey, listUsage } from '@omnihilbras/core';
import { MapModelRouter, type ProviderAdapter, ProviderRequestError } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const model = 'test/model';
const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

const failing: ProviderAdapter = {
  id: 'failing',
  async chat() {
    throw new ProviderRequestError('fake', 429, 'rate');
  },
  streamChat() {
    return {
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            throw new ProviderRequestError('fake', 429, 'rate');
          },
        };
      },
    };
  },
};

const rateLimitedWithRetryAfter: ProviderAdapter = {
  id: 'rate-limited',
  async chat() {
    throw new ProviderRequestError(
      'fake',
      429,
      '{"error":{"message":"Too many requests"}}',
      new Headers({ 'retry-after': '2' }),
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
              new Headers({ 'retry-after': '2' }),
            );
          },
        };
      },
    };
  },
};

const midStreamFailure: ProviderAdapter = {
  id: 'mid-stream-failure',
  async chat() {
    throw new ProviderRequestError('fake', 500, 'mid-stream failure');
  },
  async *streamChat(request) {
    yield {
      id: 'partial-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }],
    };
    throw new ProviderRequestError(
      'fake',
      429,
      '{"error":{"message":"Too many requests"}}',
      new Headers({ 'retry-after': '60' }),
    );
  },
};

function setup(selected: ProviderAdapter) {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const router = new MapModelRouter(selected);
  router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, key };
}

function body(stream: boolean) {
  return JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], stream });
}

describe('chat stream and provider errors', () => {
  it('maps a provider failure to 502 and records the upstream status', async () => {
    const { db, app, key } = setup(failing);
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 502);
      const json = (await response.json()) as {
        error: {
          code: string;
          provider?: string;
          status?: number;
          providerCode?: string;
          hint?: string;
          retryable?: boolean;
          retryAfterMs?: number;
        };
      };
      assert.equal(json.error.code, 'PROVIDER_ERROR');
      assert.equal(json.error.provider, 'fake');
      assert.equal(json.error.status, 429);
      assert.equal(json.error.providerCode, 'rate_limit');
      assert.equal(json.error.retryable, true);
      assert.equal(json.error.retryAfterMs, 5000);
      assert.match(json.error.hint ?? '', /throttl/i);
      assert.equal(listUsage(db, { limit: 10 })[0]?.status, 429);
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps explicit Retry-After visible in JSON and pre-first stream error responses', async () => {
    const { db, app, key } = setup(rateLimitedWithRetryAfter);
    try {
      const jsonResponse = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(jsonResponse.status, 502);
      const json = (await jsonResponse.json()) as { error: { status?: number; retryAfterMs?: number } };
      assert.equal(json.error.status, 429);
      assert.equal(json.error.retryAfterMs, 2000);

      const streamResponse = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      // A failure before the first event keeps the provider's own HTTP status; a 200 stream with
      // an error frame would not be retried by an OpenAI client.
      assert.equal(streamResponse.status, 429);
      assert.match(streamResponse.headers.get('content-type') ?? '', /application\/json/);
      const streamJson = (await streamResponse.json()) as {
        error: { status?: number; retryAfterMs?: number; providerCode?: string };
      };
      assert.equal(streamJson.error.status, 429);
      assert.equal(streamJson.error.retryAfterMs, 2000);
      assert.equal(streamJson.error.providerCode, 'rate_limit');
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps a provider failure after the first chunk inside the SSE stream', async () => {
    const { db, app, key } = setup(midStreamFailure);
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /"content":"partial"/);
      assert.match(text, /"providerCode":"rate_limit"/);
      assert.match(text, /"retryAfterMs":60000/);
      assert.match(text, /data: \[DONE\]/);
      assert.equal(listUsage(db, { limit: 10 })[0]?.status, 429);
    } finally {
      closeDatabase(db);
    }
  });
});
