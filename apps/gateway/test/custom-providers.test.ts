import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { customProviderId, splitCustomProviders } from '../src/custom-providers.ts';

/**
 * Two custom endpoints are two providers.
 *
 * They used to share the generic `openai-compatible` id, so the provider card listed them as two
 * accounts of one provider — one endpoint and one model list standing for both. The endpoint now
 * decides the provider id; only a second key for the same endpoint is a second account.
 */

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const registry = createProviderRegistry();
  const vault = new CredentialVault(randomBytes(32), 'test');
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, registry, vault, requireApiKey: true });
  return { db, registry, app, owner: owner.secret };
}

async function save(
  app: ReturnType<typeof setup>['app'],
  owner: string,
  body: Record<string, unknown>,
  id = 'openai-compatible',
) {
  return app.request(`http://localhost/v1/connections/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${owner}` },
    body: JSON.stringify(body),
  });
}

describe('custom endpoints are providers', () => {
  it('derives a different provider id per endpoint and keeps the same endpoint together', async () => {
    const { db, registry, app, owner } = setup();
    try {
      const first = await save(app, owner, {
        name: 'Endpoint A',
        endpoint: 'https://a.example/v1',
        credential: 'none',
      });
      assert.equal(first.status, 201);
      const a = (await first.json()) as { connection: { id: string; providerId: string } };
      assert.match(a.connection.providerId, /^custom-/);

      const second = await save(app, owner, {
        name: 'Endpoint B',
        endpoint: 'https://b.example/v1',
        credential: 'none',
      });
      const b = (await second.json()) as { connection: { id: string; providerId: string } };
      assert.match(b.connection.providerId, /^custom-/);
      assert.notEqual(a.connection.providerId, b.connection.providerId);

      // A second key for the same endpoint is a second account of that provider, not a new provider.
      const same = await save(app, owner, {
        name: 'Endpoint B key 2',
        endpoint: 'https://b.example/v1/',
        credential: 'none',
      });
      const sameBody = (await same.json()) as { connection: { providerId: string } };
      assert.equal(sameBody.connection.providerId, b.connection.providerId);

      const listed = await app.request('http://localhost/v1/connections', {
        headers: { authorization: `Bearer ${owner}` },
      });
      const rows = (await listed.json()) as { data: Array<{ providerId: string }> };
      const bAccounts = rows.data.filter((row) => row.providerId === b.connection.providerId);
      assert.equal(bAccounts.length, 2);

      // Routing and probes resolve the derived id through a manifest cloned from the generic wire.
      const manifest = registry.get(b.connection.providerId);
      assert.ok(manifest);
      assert.equal(manifest.baseUrl, 'https://b.example/v1');
      assert.equal(manifest.authType, 'api-key');
    } finally {
      closeDatabase(db);
    }
  });

  it('splits rows stored under the generic wire by endpoint on boot', () => {
    const { db, registry } = setup();
    try {
      const vault = new CredentialVault(randomBytes(32), 'test');
      void vault;
      const now = new Date().toISOString();
      const insert = db.prepare(
        `INSERT INTO connections (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
         VALUES (?, 'openai-compatible', ?, 'api-key', NULL, 0, 1, ?, ?, ?)`,
      );
      insert.run('conn_a', 'A', JSON.stringify({ endpoint: 'https://a.example/v1' }), now, now);
      insert.run('conn_b', 'B', JSON.stringify({ endpoint: 'https://b.example/v1' }), now, now);

      const changed = splitCustomProviders(db, registry);
      assert.equal(changed, 2);

      const rows = db.prepare('SELECT id, provider_id FROM connections ORDER BY id').all() as unknown as Array<{
        id: string;
        provider_id: string;
      }>;
      assert.equal(rows[0]?.provider_id, customProviderId('https://a.example/v1'));
      assert.equal(rows[1]?.provider_id, customProviderId('https://b.example/v1'));
      assert.ok(registry.get(rows[0]?.provider_id ?? ''));
    } finally {
      closeDatabase(db);
    }
  });
});
