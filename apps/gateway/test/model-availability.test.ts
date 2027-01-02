import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { MapModelRouter, type ProviderAdapter, ProviderRequestError } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const model = 'test/model';
const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

const degraded: ProviderAdapter = {
  id: 'degraded',
  async chat() {
    throw new ProviderRequestError('nvidia', 400, 'Function id "x": DEGRADED function cannot be invoked');
  },
  async *streamChat() {
    throw new ProviderRequestError('nvidia', 400, 'Function id "x": DEGRADED function cannot be invoked');
    // biome-ignore lint/correctness/noUnreachable: the stream fails before any chunk; the yield keeps this a generator.
    yield undefined as never;
  },
};

function setup(adapter: ProviderAdapter) {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const router = new MapModelRouter();
  router.set(model, { providerId: 'fake', baseUrl: 'http://fake.invalid', connectionId: 'conn-1', adapter });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
  return { db, app, key };
}

describe('model availability', () => {
  it('reports nothing cooling on a healthy router', async () => {
    const ok: ProviderAdapter = {
      id: 'ok',
      async chat() {
        return { id: 'c', object: 'chat.completion', model, choices: [] } as never;
      },
      async *streamChat() {
        yield {
          id: 'c',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
        };
      },
    };
    const { db, app, key } = setup(ok);
    try {
      const response = await app.request('http://localhost/v1/models/availability', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const json = (await response.json()) as { object: string; cooling: unknown[] };
      assert.equal(json.object, 'availability');
      assert.deepEqual(json.cooling, []);
    } finally {
      closeDatabase(db);
    }
  });

  it('lists a degraded model after a DEGRADED failure', async () => {
    const { db, app, key } = setup(degraded);
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(response.status, 502);
      const availability = (await (
        await app.request('http://localhost/v1/models/availability', { headers: auth(key.secret) })
      ).json()) as { cooling: Array<{ model: string; reason: string }> };
      assert.equal(
        availability.cooling.some((entry) => entry.reason === 'degraded'),
        true,
      );
    } finally {
      closeDatabase(db);
    }
  });
});
