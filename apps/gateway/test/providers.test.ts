import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, registry: createProviderRegistry() });
  return { db, app, key };
}

describe('provider catalog routes', () => {
  it('lists the manifests', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/providers', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { data: Array<{ id: string }> };
      assert.ok(body.data.length >= 8);
      assert.ok(body.data.some((provider) => provider.id === 'openai'));
    } finally {
      closeDatabase(db);
    }
  });

  it('returns a provider by id and by alias', async () => {
    const { db, app, key } = setup();
    try {
      for (const id of ['openai', 'gpt', 'claude']) {
        const response = await app.request(`http://localhost/v1/providers/${id}`, { headers: auth(key.secret) });
        assert.equal(response.status, 200, id);
      }
      const alias = await app.request('http://localhost/v1/providers/gpt', { headers: auth(key.secret) });
      const body = (await alias.json()) as { id: string };
      assert.equal(body.id, 'openai');
    } finally {
      closeDatabase(db);
    }
  });

  it('404s an unknown provider', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/providers/nope', { headers: auth(key.secret) });
      assert.equal(response.status, 404);
    } finally {
      closeDatabase(db);
    }
  });

  it('lists the translation pairs the adapters implement', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/translators', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        data: Array<{ source: string; target: string; direction: string }>;
      };
      assert.ok(body.data.length >= 6);
      for (const pair of body.data) {
        assert.ok(pair.source.length > 0);
        assert.ok(pair.target.length > 0);
        assert.ok(pair.direction === 'inbound' || pair.direction === 'outbound');
      }
      assert.ok(body.data.some((pair) => pair.target === 'anthropic.messages'));
      assert.ok(body.data.some((pair) => pair.target === 'gemini.generateContent'));
    } finally {
      closeDatabase(db);
    }
  });

  it('requires a key', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/providers');
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
