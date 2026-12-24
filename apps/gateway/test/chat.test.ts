import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { appendSpend, createApiKey, listUsage } from '@omnihilbras/core';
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
      id: 'chunk-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [{ index: 0, delta: { content: 'hel' }, finish_reason: null }],
    };
    yield {
      id: 'chunk-2',
      object: 'chat.completion.chunk',
      created: 1,
      model: request.model,
      choices: [],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    };
  },
};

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

function setup(selected: ProviderAdapter = adapter, budgetMicroUsd?: number) {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, {
    name: 'owner',
    role: 'owner',
    ...(budgetMicroUsd === undefined ? {} : { budgetMicroUsd }),
  });
  const router = new MapModelRouter(selected);
  router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, key, router };
}

function body(stream: boolean) {
  return JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], stream });
}

describe('chat completions', () => {
  it('returns JSON, records usage, and accepts the model route', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
        usage: { total_tokens: number };
      };
      assert.equal(json.choices[0]?.message.content, 'hello');
      assert.equal(json.usage.total_tokens, 5);

      const rows = listUsage(db, { limit: 10 });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.providerId, 'fake');
      assert.equal(rows[0]?.model, model);
      assert.equal(rows[0]?.totalTokens, 5);
      assert.equal(rows[0]?.status, 200);
    } finally {
      closeDatabase(db);
    }
  });

  it('streams SSE chunks and finishes with DONE', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(true),
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
      const text = await response.text();
      assert.ok(text.includes('"content":"hel"'), text);
      assert.ok(text.includes('data: [DONE]'), text);

      const rows = listUsage(db, { limit: 10 });
      assert.equal(rows[0]?.totalTokens, 5);
      assert.equal(rows[0]?.status, 200);
    } finally {
      closeDatabase(db);
    }
  });

  it('honours the provider and connection test headers when a bare id is shared', async () => {
    const naming: ProviderAdapter = {
      ...adapter,
      async chat(request, target) {
        const response = await adapter.chat(request, target, request.model);
        return {
          ...response,
          choices: [{ index: 0, message: { role: 'assistant', content: target.providerId }, finish_reason: 'stop' }],
        };
      },
    };
    const { db, app, key, router } = setup(naming);
    try {
      router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid', connectionId: 'conn-a' });
      router.add(model, { providerId: 'other', baseUrl: 'http://other.invalid', connectionId: 'conn-b' });
      const send = (headers: Record<string, string>) =>
        app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: { ...auth(key.secret), 'content-type': 'application/json', ...headers },
          body: body(false),
        });

      const byProvider = await send({ 'x-omnihilbras-provider': 'other' });
      assert.equal(byProvider.status, 200);
      const providerJson = (await byProvider.json()) as { choices: Array<{ message: { content: string } }> };
      assert.equal(providerJson.choices[0]?.message.content, 'other');

      const byConnection = await send({ 'x-omnihilbras-connection': 'conn-a' });
      assert.equal(byConnection.status, 200);
      const connectionJson = (await byConnection.json()) as { choices: Array<{ message: { content: string } }> };
      assert.equal(connectionJson.choices[0]?.message.content, 'fake');
    } finally {
      closeDatabase(db);
    }
  });

  it('finds an account route filed under provider/model when another provider owns the bare id', async () => {
    const naming: ProviderAdapter = {
      ...adapter,
      async chat(request, target) {
        const response = await adapter.chat(request, target, request.model);
        return {
          ...response,
          choices: [{ index: 0, message: { role: 'assistant', content: target.providerId }, finish_reason: 'stop' }],
        };
      },
    };
    const { db, app, key, router } = setup(naming);
    try {
      // `shared` is claimed by `other`; the account route for `fake` lives only under its qualified
      // id. This is the shape buildRouterFromConnections produces when two providers publish one id.
      router.set('shared', { providerId: 'other', baseUrl: 'http://other.invalid', connectionId: 'conn-b' });
      router.set('other/shared', { providerId: 'other', baseUrl: 'http://other.invalid', connectionId: 'conn-b' });
      router.set('fake/shared', { providerId: 'fake', baseUrl: 'http://fake.invalid', connectionId: 'conn-a' });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: {
          ...auth(key.secret),
          'content-type': 'application/json',
          'x-omnihilbras-provider': 'fake',
          'x-omnihilbras-connection': 'conn-a',
        },
        body: JSON.stringify({ model: 'shared', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const json = (await response.json()) as { choices: Array<{ message: { content: string } }> };
      assert.equal(json.choices[0]?.message.content, 'fake');
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses a model with no route', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'missing', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(response.status, 404);
      const json = (await response.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'NOT_FOUND');
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses an exhausted budget before dispatch', async () => {
    const { db, app, key } = setup(adapter, 100);
    try {
      appendSpend(db, { apiKeyId: key.key.id, amountMicroUsd: 100, kind: 'settle' });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 402);
      const json = (await response.json()) as { error: { code: string } };
      assert.equal(json.error.code, 'BUDGET_EXCEEDED');
      assert.equal(listUsage(db, { limit: 10 }).length, 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('settles a priced turn into the spend ledger and refuses the next turn at the budget', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    try {
      const pricedModel = 'test/priced-model';
      const pricedAdapter: ProviderAdapter = {
        id: 'fake',
        async chat(request) {
          return {
            id: 'resp-priced',
            object: 'chat.completion',
            created: 1,
            model: request.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
          };
        },
        async *streamChat() {
          yield {
            id: 'chunk',
            object: 'chat.completion.chunk',
            created: 1,
            model: pricedModel,
            choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
          };
        },
      };
      const key = createApiKey(db, { name: 'owner', role: 'owner', budgetMicroUsd: 5_000 });
      const router = new MapModelRouter(pricedAdapter);
      // 0.001/0.002 per token => 2*1000 + 3*2000 = 8000 micro-USD for this fixed usage.
      router.set(pricedModel, {
        providerId: 'fake',
        baseUrl: 'http://fake.invalid',
        modelMeta: { [pricedModel]: { pricing: { prompt: '0.001', completion: '0.002' } } },
      });
      const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
      const send = () =>
        app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: { ...auth(key.secret), 'content-type': 'application/json' },
          body: JSON.stringify({ model: pricedModel, messages: [{ role: 'user', content: 'hi' }], stream: false }),
        });

      const first = await send();
      assert.equal(first.status, 200);
      const spend = db.prepare('SELECT ref, kind, amount_micro_usd FROM spend_entries').all() as unknown as Array<{
        ref: string;
        kind: string;
        amount_micro_usd: number;
      }>;
      assert.equal(spend.length, 1);
      assert.equal(spend[0]?.kind, 'usage');
      assert.equal(spend[0]?.amount_micro_usd, 8_000);

      const second = await send();
      assert.equal(second.status, 402);
      const denied = (await second.json()) as { error: { code: string } };
      assert.equal(denied.error.code, 'BUDGET_EXCEEDED');

      const report = await app.request(`http://localhost/v1/spend?scope=key&id=${key.key.id}&period=month`, {
        headers: auth(key.secret),
      });
      const body = (await report.json()) as {
        spend: { usdMicros: number; requests: number };
        status: { allowed: boolean; remainingUsd?: number };
      };
      assert.equal(body.spend.usdMicros, 8_000);
      assert.equal(body.spend.requests, 1);
      assert.equal(body.status.allowed, false);
      assert.equal(body.status.remainingUsd, 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps caller correlation ids but records each inbound turn under a unique usage id', async () => {
    const { db, app, key } = setup();
    const correlationId = 'agent-reused-correlation-id';
    try {
      const send = () =>
        app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: {
            ...auth(key.secret),
            'content-type': 'application/json',
            'x-request-id': correlationId,
          },
          body: body(false),
        });
      const first = await send();
      const second = await send();
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.equal(first.headers.get('x-request-id'), correlationId);
      assert.equal(second.headers.get('x-request-id'), correlationId);
      const usage = listUsage(db, { limit: 10 });
      assert.equal(usage.length, 2);
      assert.notEqual(usage[0]?.requestId, usage[1]?.requestId);
      assert.equal((usage[0]?.meta as { correlationId?: string } | undefined)?.correlationId, correlationId);
      assert.equal((usage[1]?.meta as { correlationId?: string } | undefined)?.correlationId, correlationId);
    } finally {
      closeDatabase(db);
    }
  });

  it('records the account that answered after a failover, and the attempt trail', async () => {
    // Account 1 answers 403 quota; account 2 (the sibling) answers. The response and the usage row
    // must name account 2 — the account whose quota was spent — and the row keeps both attempts.
    const naming: ProviderAdapter = {
      ...adapter,
      id: 'first-account',
      async chat() {
        throw new ProviderRequestError('fake', 403, '{"error":{"message":"insufficient_quota"}}');
      },
      streamChat() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('fake', 403, '{"error":{"message":"insufficient_quota"}}');
              },
            };
          },
        };
      },
    };
    const { db, app, key, router } = setup(naming);
    try {
      router.set(model, {
        providerId: 'fake',
        baseUrl: 'http://fake.invalid',
        connectionId: 'acct-first',
        priority: 1,
      });
      router.add(model, {
        providerId: 'fake',
        baseUrl: 'http://fake.invalid',
        connectionId: 'acct-second',
        priority: 2,
        adapter: adapter,
      });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as { connection?: string };
      assert.equal(json.connection, 'acct-second');
      const rows = listUsage(db, { limit: 10 });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.connectionId, 'acct-second');
      const meta = rows[0]?.meta as
        | { attempts?: number; path?: Array<{ connectionId?: string; outcome?: string }> }
        | undefined;
      assert.equal(meta?.attempts, 2);
      assert.deepEqual(
        meta?.path?.map((step) => `${step.connectionId}:${step.outcome}`),
        ['acct-first:error', 'acct-second:ok'],
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('a pinned account is tried first but a sibling still answers when it refuses', async () => {
    // The provider page's model test names the account row it belongs to. Before, that pin confined
    // routing to one account: with account 10 refusing the request failed while account 11 sat idle.
    const refused: ProviderAdapter = {
      ...adapter,
      id: 'refused-account',
      async chat() {
        throw new ProviderRequestError('fake', 403, '{"error":{"message":"free_models_disabled"}}');
      },
      streamChat() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new ProviderRequestError('fake', 403, '{"error":{"message":"free_models_disabled"}}');
              },
            };
          },
        };
      },
    };
    const { db, app, key, router } = setup(refused);
    try {
      router.set(model, {
        providerId: 'fake',
        baseUrl: 'http://fake.invalid',
        connectionId: 'acct-pinned',
        priority: 1,
      });
      router.add(model, {
        providerId: 'fake',
        baseUrl: 'http://fake.invalid',
        connectionId: 'acct-sibling',
        priority: 2,
        adapter,
      });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: {
          ...auth(key.secret),
          'content-type': 'application/json',
          'x-omnihilbras-provider': 'fake',
          'x-omnihilbras-connection': 'acct-pinned',
        },
        body: body(false),
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as { connection?: string; choices: Array<{ message: { content: string } }> };
      assert.equal(json.choices[0]?.message.content, 'hello');
      assert.equal(json.connection, 'acct-sibling');
      const row = listUsage(db, { limit: 10 })[0];
      const meta = row?.meta as { attempts?: number; path?: Array<{ connectionId?: string }> } | undefined;
      assert.equal(meta?.attempts, 2);
      assert.deepEqual(
        meta?.path?.map((step) => step.connectionId),
        ['acct-pinned', 'acct-sibling'],
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps the cause of a non-provider throw instead of a bare internal error', async () => {
    // A credential refresh that rejects is this provider's problem, not a gateway crash. The client
    // must read the reason so it can tell "re-sign-in" from "the gateway is broken".
    const throwing: ProviderAdapter = {
      id: 'throwing',
      async chat() {
        throw new Error('refresh token rejected by the provider');
      },
      streamChat() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next: async () => {
                throw new Error('refresh token rejected by the provider');
              },
            };
          },
        };
      },
    };
    const { db, app, key } = setup(throwing);
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: body(false),
      });
      assert.equal(response.status, 502);
      const json = (await response.json()) as {
        error: { code: string; message: string; provider?: string; providerCode?: string };
      };
      assert.equal(json.error.code, 'PROVIDER_ERROR');
      assert.equal(json.error.provider, 'fake');
      assert.match(json.error.message, /refresh token rejected by the provider/);
      assert.equal(json.error.providerCode, 'unknown');
    } finally {
      closeDatabase(db);
    }
  });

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

  it('keeps explicit Retry-After visible in JSON and SSE provider error envelopes', async () => {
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
      assert.equal(streamResponse.status, 200);
      const streamText = await streamResponse.text();
      assert.match(streamText, /"status":429/);
      assert.match(streamText, /"retryAfterMs":2000/);
      assert.match(streamText, /data: \[DONE\]/);
    } finally {
      closeDatabase(db);
    }
  });

  it('passes image, PDF, audio and video content through to an OpenAI-compatible provider', async () => {
    const seen: ChatCompletionRequest[] = [];
    const capturing: ProviderAdapter = {
      id: 'capturing',
      async chat(request) {
        seen.push(request);
        return {
          id: 'resp-media',
          object: 'chat.completion',
          created: 1,
          model: request.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        };
      },
      async *streamChat(request) {
        seen.push(request);
        yield {
          id: 'chunk-media',
          object: 'chat.completion.chunk',
          created: 1,
          model: request.model,
          choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
        };
      },
    };
    const { db, app, key } = setup(capturing);
    try {
      const content = [
        { type: 'text', text: 'describe these' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
        { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
        { type: 'video_url', video_url: { url: 'https://example.test/v.mp4', processing: 'agentic' } },
      ];
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
      });
      assert.equal(response.status, 200);
      await response.json();
      const sent = seen[0]?.messages[0]?.content;
      assert.ok(Array.isArray(sent));
      assert.deepEqual(
        sent.map((part) => part.type),
        ['text', 'image_url', 'file', 'input_audio', 'video_url'],
      );
      assert.deepEqual(sent[4], content[4]);
    } finally {
      closeDatabase(db);
    }
  });

  it('lists routed models', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/models', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        data: Array<{ id: string; architecture?: { input_modalities?: string[]; output_modalities?: string[] } }>;
      };
      assert.equal(json.data[0]?.id, model);
      // A client decides whether it may attach a PDF from this. Without it every model looked
      // text-only and the client extracted the file locally instead of sending it.
      assert.deepEqual(json.data[0]?.architecture?.input_modalities, ['text', 'image']);
      assert.deepEqual(json.data[0]?.architecture?.output_modalities, ['text']);
    } finally {
      closeDatabase(db);
    }
  });
});
