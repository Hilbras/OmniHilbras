import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

describe('system route', () => {
  it('reports the process and counts from the same database', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    const key = createApiKey(db, { name: 'owner', role: 'owner' });
    const app = createApp({ logErrors: false }, { db, requireApiKey: true, registry: createProviderRegistry() });
    try {
      const response = await app.request('http://localhost/v1/system', {
        headers: { authorization: `Bearer ${key.secret}` },
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        build: { version: string };
        runtime: { node: string };
        memory: { rssBytes: number };
        counts: { providers: number; connections: number; keys: number };
        uptimeMs: number;
      };
      assert.ok(body.build.version.length > 0);
      assert.match(body.runtime.node, /^v\d+/);
      assert.ok(body.memory.rssBytes > 0);
      assert.equal(typeof body.counts.providers, 'number');
      assert.equal(body.counts.connections, 0);
      assert.equal(body.counts.keys, 1);
      assert.ok(body.uptimeMs >= 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('requires auth', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    const app = createApp({ logErrors: false }, { db, requireApiKey: true });
    try {
      const response = await app.request('http://localhost/v1/system');
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
