import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey, listUsage } from '@omnihilbras/core';
import { MapModelRouter, type ProviderAdapter } from '@omnihilbras/providers';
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

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const router = new MapModelRouter(adapter);
  router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, key };
}

function body(stream: boolean) {
  return JSON.stringify({ model, input: 'hi', instructions: 'sys', stream });
}

describe('responses lane', () => {
  it('returns a Responses object and records usage', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        object: string;
        output: Array<{ type: string; content: Array<{ text: string }> }>;
        usage: { input_tokens: number; output_tokens: number };
      };
      assert.equal(json.object, 'response');
      assert.equal(json.output[0]?.content[0]?.text, 'hello');
      assert.equal(json.usage.input_tokens, 2);
      assert.equal(json.usage.output_tokens, 3);
      assert.equal(listUsage(db, { limit: 5 })[0]?.endpoint, '/v1/responses');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams Responses events', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.ok(text.includes('event: response.created'), text);
      assert.ok(text.includes('event: response.output_text.delta'), text);
      assert.ok(text.includes('"delta":"hel"'), text);
      assert.ok(text.includes('event: response.completed'), text);
      assert.equal(listUsage(db, { limit: 5 })[0]?.totalTokens, 5);
    } finally {
      closeDatabase(db);
    }
  });

  it('requires auth', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/responses', {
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
