import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp(
    { logErrors: false },
    {
      db,
      requireApiKey: true,
      vault: new CredentialVault(Buffer.alloc(32, 5), 'test'),
    },
  );
  return { db, app, key };
}

describe('pipeline routes', () => {
  it('creates a webhook without returning the secret', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/webhooks', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          url: 'https://example.com/hook',
          events: ['request.completed'],
          secret: 'super-secret-123456',
        }),
      });
      assert.equal(response.status, 201);
      const body = (await response.json()) as Record<string, unknown>;
      assert.equal('secret' in body, false);
      const stored = db.prepare('SELECT secret FROM webhooks').get();
      assert.ok(stored);
      assert.ok(stored.secret);
      assert.equal(String(stored.secret).includes('super-secret'), false);
    } finally {
      closeDatabase(db);
    }
  });

  it('creates and updates a batch', async () => {
    const { db, app, key } = setup();
    try {
      const created = await app.request('http://localhost/v1/batches', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: '/v1/chat/completions', input: { model: 'x' } }),
      });
      assert.equal(created.status, 201);
      const batch = (await created.json()) as { id: string };
      const patched = await app.request(`http://localhost/v1/batches/${batch.id}`, {
        method: 'PATCH',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'completed', output: { ok: true } }),
      });
      assert.equal(patched.status, 200);
      const body = (await patched.json()) as { status: string };
      assert.equal(body.status, 'completed');
    } finally {
      closeDatabase(db);
    }
  });

  it('puts, gets and deletes a cache entry', async () => {
    const { db, app, key } = setup();
    try {
      const put = await app.request('http://localhost/v1/cache/hello', {
        method: 'PUT',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ value: 'world', ttlSeconds: 60 }),
      });
      assert.equal(put.status, 200);
      const get = await app.request('http://localhost/v1/cache/hello', { headers: auth(key.secret) });
      assert.equal(get.status, 200);
      assert.equal(((await get.json()) as { value: string }).value, 'world');
      const deleted = await app.request('http://localhost/v1/cache/hello', {
        method: 'DELETE',
        headers: auth(key.secret),
      });
      assert.equal(deleted.status, 204);
    } finally {
      closeDatabase(db);
    }
  });

  it('requires auth', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/batches');
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
