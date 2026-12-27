import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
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

const toolAdapter: ProviderAdapter = {
  id: 'tool-fake',
  async chat(request) {
    return {
      id: 'resp-tool',
      object: 'chat.completion',
      created: 1,
      model: request.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{"city":"Cairo"}' } },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    };
  },
  async *streamChat(request) {
    yield {
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'weather', arguments: '' } }],
          },
          finish_reason: null,
        },
      ],
    };
    yield {
      id: 'c2',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":"Cairo"}' } }] },
          finish_reason: 'tool_calls',
        },
      ],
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

const setupWith = setup;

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

  it('emits a tool call in a non-stream response and records the request', async () => {
    const { db, app, key } = setupWith(toolAdapter);
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          input: 'what is the weather?',
          tools: [{ type: 'function', name: 'weather', parameters: { type: 'object' } }],
          stream: false,
        }),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        output: Array<{ type: string; call_id?: string; name?: string; arguments?: string }>;
      };
      const call = json.output.find((item) => item.type === 'function_call');
      assert.ok(call, JSON.stringify(json));
      assert.equal(call?.name, 'weather');
      assert.equal(call?.call_id, 'call_1');
      assert.equal(call?.arguments, '{"city":"Cairo"}');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams the tool-call event sequence', async () => {
    const { db, app, key } = setupWith(toolAdapter);
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          input: 'what is the weather?',
          tools: [{ type: 'function', name: 'weather', parameters: { type: 'object' } }],
          stream: true,
        }),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      const events = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1]);
      const added = events.indexOf('response.output_item.added');
      const delta = events.indexOf('response.function_call_arguments.delta');
      const done = events.indexOf('response.function_call_arguments.done');
      const itemDone = events.indexOf('response.output_item.done');
      const completed = events.indexOf('response.completed');
      assert.ok(
        added >= 0 && delta > added && done > delta && itemDone > done && completed > itemDone,
        events.join(','),
      );
      assert.match(text, /"type":"function_call"/);
      assert.match(text, /"name":"weather"/);
      assert.match(text, /"arguments":"\{\\"city\\":\\"Cairo\\"\}"/);
    } finally {
      closeDatabase(db);
    }
  });

  it('answers a pre-first-event stream failure with the provider HTTP status', async () => {
    const { db, app, key } = setup(rateLimited);
    try {
      const response = await app.request('http://localhost/v1/responses', {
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

  it('passes a function_call + function_call_output follow-up to the adapter as tool messages', async () => {
    const seen: ChatCompletionRequest[] = [];
    const capturing: ProviderAdapter = {
      id: 'capturing',
      async chat(request) {
        seen.push(request);
        return {
          id: 'resp-2',
          object: 'chat.completion',
          created: 1,
          model: request.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'It is 22C.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        };
      },
      async *streamChat() {
        yield {
          id: 'c1',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
        };
      },
    };
    const { db, app, key } = setupWith(capturing);
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          input: [
            { role: 'user', content: 'what is the weather in Cairo?' },
            { type: 'function_call', call_id: 'call_1', name: 'weather', arguments: '{"city":"Cairo"}' },
            { type: 'function_call_output', call_id: 'call_1', output: '{"temp":22}' },
          ],
          stream: false,
        }),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as { output: Array<{ content?: Array<{ text: string }> }> };
      assert.equal(json.output[0]?.content?.[0]?.text, 'It is 22C.');
      const messages = seen[0]?.messages ?? [];
      assert.deepEqual(
        messages.map((m) => m.role),
        ['user', 'assistant', 'tool'],
      );
      assert.equal(messages[1]?.tool_calls?.[0]?.function.name, 'weather');
      assert.equal(messages[2]?.tool_call_id, 'call_1');
      assert.equal(messages[2]?.content, '{"temp":22}');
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
