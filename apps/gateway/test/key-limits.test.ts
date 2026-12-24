import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { MapModelRouter, type ProviderAdapter, type ProviderTarget } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { keyRateLimiter } from '../src/rate-limit.ts';

/**
 * Per-key limits are enforced (2026-12-24 audit finding 004): expiry, requests per minute, tokens
 * per minute, and the model/provider/route allowlists.
 */

const model = 'test/model';
const auth = (secret: string) => ({ authorization: `Bearer ${secret}`, 'content-type': 'application/json' });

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
  async *streamChat() {
    yield {
      id: 'chunk-1',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [{ index: 0, delta: { content: 'x' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    };
  },
};

function setup(providerId = 'fake') {
  const db = openDatabase(':memory:');
  migrate(db);
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const operator = createApiKey(db, { name: 'operator', role: 'operator' });
  const router = new MapModelRouter(adapter);
  router.set(model, { providerId, baseUrl: 'http://fake.invalid' } satisfies Partial<ProviderTarget> as never);
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, owner: owner.secret, operator: operator.secret, operatorId: operator.key.id };
}

function chat(app: ReturnType<typeof setup>['app'], secret: string) {
  return app.request('http://localhost/v1/chat/completions', {
    method: 'POST',
    headers: auth(secret),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], stream: false }),
  });
}

function patch(app: ReturnType<typeof setup>['app'], owner: string, id: string, body: unknown) {
  return app.request(`http://localhost/v1/keys/${id}`, {
    method: 'PATCH',
    headers: auth(owner),
    body: JSON.stringify(body),
  });
}

describe('per-key limits', () => {
  it('refuses an expired key on every authenticated route', async () => {
    const { db, app, owner, operator, operatorId } = setup();
    try {
      const saved = await patch(app, owner, operatorId, { expiresAt: '2020-01-01T00:00:00.000Z' });
      assert.equal(saved.status, 200);
      const call = await chat(app, operator);
      assert.equal(call.status, 403);
      const body = (await call.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, 'FORBIDDEN');
      assert.match(body.error.message, /expired/i);
      const models = await app.request('http://localhost/v1/models', { headers: auth(operator) });
      assert.equal(models.status, 403);
    } finally {
      closeDatabase(db);
    }
  });

  it('applies requests-per-minute as a rolling window with 429 and a retry-after', async () => {
    const { db, app, owner, operator, operatorId } = setup();
    try {
      keyRateLimiter.reset();
      await patch(app, owner, operatorId, { rpm: 2 });
      assert.equal((await chat(app, operator)).status, 200);
      assert.equal((await chat(app, operator)).status, 200);
      const third = await chat(app, operator);
      assert.equal(third.status, 429);
      const body = (await third.json()) as { error: { code: string; retryAfterMs?: number } };
      assert.equal(body.error.code, 'RATE_LIMITED');
      assert.ok((body.error.retryAfterMs ?? 0) > 0);
      assert.ok(third.headers.get('retry-after'));
    } finally {
      keyRateLimiter.reset();
      closeDatabase(db);
    }
  });

  it('applies tokens-per-minute after usage is recorded', async () => {
    const { db, app, owner, operator, operatorId } = setup();
    try {
      keyRateLimiter.reset();
      await patch(app, owner, operatorId, { tpm: 5 });
      // First call consumes 2+3 = 5 tokens, filling the rolling minute.
      assert.equal((await chat(app, operator)).status, 200);
      const second = await chat(app, operator);
      assert.equal(second.status, 429);
      const body = (await second.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'RATE_LIMITED');
    } finally {
      keyRateLimiter.reset();
      closeDatabase(db);
    }
  });

  it('enforces the model, provider and route allowlists', async () => {
    const { db, app, owner, operator, operatorId } = setup();
    try {
      keyRateLimiter.reset();
      await patch(app, owner, operatorId, { allowedModels: ['gpt-*'] });
      const deniedModel = await chat(app, operator);
      assert.equal(deniedModel.status, 403);
      const modelBody = (await deniedModel.json()) as { error: { code: string; message: string } };
      assert.equal(modelBody.error.code, 'POLICY_DENIED');
      assert.match(modelBody.error.message, /not allowed to use model test\/model/);

      await patch(app, owner, operatorId, { allowedModels: null, allowedProviders: ['other-*'] });
      const deniedProvider = await chat(app, operator);
      assert.equal(deniedProvider.status, 403);
      const providerBody = (await deniedProvider.json()) as { error: { message: string } };
      assert.match(providerBody.error.message, /not allowed to use provider fake/);

      await patch(app, owner, operatorId, { allowedProviders: null, allowedRoutes: ['/v1/messages'] });
      const deniedRoute = await chat(app, operator);
      assert.equal(deniedRoute.status, 403);
      const routeBody = (await deniedRoute.json()) as { error: { message: string } };
      assert.match(routeBody.error.message, /not allowed to use route \/v1\/chat\/completions/);

      // An allowed pattern passes.
      await patch(app, owner, operatorId, { allowedRoutes: ['/v1/chat/*'] });
      assert.equal((await chat(app, operator)).status, 200);
    } finally {
      keyRateLimiter.reset();
      closeDatabase(db);
    }
  });

  it('rejects an invalid expiresAt at patch time', async () => {
    const { db, app, owner, operatorId } = setup();
    try {
      const bad = await patch(app, owner, operatorId, { expiresAt: 'not-a-date' });
      assert.equal(bad.status, 400);
      const body = (await bad.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'INVALID_REQUEST');
    } finally {
      closeDatabase(db);
    }
  });
});
