import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey, createConnection, recordUsage } from '@omnihilbras/core';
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

describe('management routes', () => {
  it('reads and writes settings', async () => {
    const { db, app, key } = setup();
    try {
      const initial = await app.request('http://localhost/v1/settings', { headers: auth(key.secret) });
      assert.equal(initial.status, 200);

      const saved = await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ requireApiKey: true, theme: 'dark' }),
      });
      assert.equal(saved.status, 200);
      const body = (await saved.json()) as { appliesAfterRestart: boolean; saved: string[] };
      assert.equal(body.appliesAfterRestart, true);
      assert.deepEqual(body.saved.sort(), ['requireApiKey', 'theme']);

      const read = await app.request('http://localhost/v1/settings', { headers: auth(key.secret) });
      const value = (await read.json()) as { settings: { requireApiKey: boolean; theme: string } };
      assert.equal(value.settings.requireApiKey, true);
      assert.equal(value.settings.theme, 'dark');
    } finally {
      closeDatabase(db);
    }
  });

  it('lists routing from connections and manifests', async () => {
    const { db, app, key } = setup();
    try {
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'primary' },
        { probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 } },
      );
      const response = await app.request('http://localhost/v1/routing', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        data: Array<{ providerId: string; provider: string; models: string[] }>;
        providers: Array<{ id: string }>;
      };
      assert.equal(body.data[0]?.providerId, 'openai');
      assert.equal(body.data[0]?.provider, 'OpenAI');
      assert.ok((body.data[0]?.models.length ?? 0) > 0);
      assert.ok(body.providers.some((provider) => provider.id === 'openai'));
    } finally {
      closeDatabase(db);
    }
  });

  it('lists logs from usage with an error level', async () => {
    const { db, app, key } = setup();
    try {
      recordUsage(db, {
        requestId: 'log-1',
        at: new Date().toISOString(),
        endpoint: '/v1/chat/completions',
        status: 500,
        promptTokens: 1,
        completionTokens: 0,
        totalTokens: 1,
        latencyMs: 12,
      });
      const response = await app.request('http://localhost/v1/logs?limit=10', { headers: auth(key.secret) });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { data: Array<{ level: string; status: number }> };
      assert.equal(body.data[0]?.level, 'error');
      assert.equal(body.data[0]?.status, 500);
    } finally {
      closeDatabase(db);
    }
  });
});
