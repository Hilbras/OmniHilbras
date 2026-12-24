import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CredentialVault, createApiKey, listConnections, recordUsage } from '@omnihilbras/core';
import { ProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const vaultKey = Buffer.alloc(32, 7);

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const viewer = createApiKey(db, { name: 'viewer', role: 'viewer' });
  const app = createApp(
    { logErrors: false },
    {
      db,
      vault: new CredentialVault(vaultKey, 'k1'),
      requireApiKey: true,
      dashboardToken: 'dash-token',
    },
  );
  return { db, app, owner, viewer };
}

function auth(secret: string) {
  return { authorization: `Bearer ${secret}` };
}

describe('gateway auth and management routes', () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;
  let owner: ReturnType<typeof createApiKey>;
  let viewer: ReturnType<typeof createApiKey>;

  before(() => {
    ({ db, app, owner, viewer } = setup());
  });

  after(() => {
    closeDatabase(db);
  });

  it('requires a bearer key', async () => {
    const response = await app.request('http://localhost/v1/keys');
    assert.equal(response.status, 401);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'UNAUTHORIZED');
  });

  it('rejects a wrong key', async () => {
    const response = await app.request('http://localhost/v1/keys', { headers: auth('oh_wrong') });
    assert.equal(response.status, 401);
  });

  it('accepts the dashboard token', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      headers: { 'x-omnihilbras-dashboard-token': 'dash-token' },
    });
    assert.equal(response.status, 200);
  });

  it('lists keys without secrets', async () => {
    const response = await app.request('http://localhost/v1/keys', { headers: auth(owner.secret) });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: Array<Record<string, unknown>> };
    assert.equal(body.data.length, 2);
    for (const key of body.data) {
      assert.equal('secret' in key, false);
      assert.equal('key_hash' in key, false);
    }
  });

  it('creates a key and returns the secret once', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      method: 'POST',
      headers: { ...auth(owner.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci', role: 'operator' }),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { key: { id: string; role: string }; secret: string };
    assert.ok(body.secret.startsWith('oh_'));
    assert.equal(body.key.role, 'operator');
  });

  it('rejects an invalid key body', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      method: 'POST',
      headers: { ...auth(owner.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'INVALID_REQUEST');
  });

  it('makes a viewer read-only', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      method: 'POST',
      headers: { ...auth(viewer.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'nope' }),
    });
    assert.equal(response.status, 403);
  });

  it('creates a connection with a sealed credential and never returns it', async () => {
    const response = await app.request('http://localhost/v1/connections', {
      method: 'POST',
      headers: { ...auth(owner.secret), 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: 'openai',
        authType: 'api-key',
        credential: { apiKey: 'sk-test-secret' },
      }),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { id: string; credential?: unknown };
    assert.equal('credential' in body, false);

    const stored = listConnections(db).find((item) => item.id === body.id);
    assert.ok(stored);
    const sealed = (stored as unknown as { credential: string }).credential;
    assert.ok(sealed);
    assert.equal(sealed.includes('sk-test-secret'), false);
    const vault = new CredentialVault(vaultKey, 'k1');
    assert.deepEqual(vault.open(body.id, sealed), { apiKey: 'sk-test-secret' });

    const list = await app.request('http://localhost/v1/connections', { headers: auth(owner.secret) });
    assert.equal(list.status, 200);
    const listed = (await list.json()) as { data: Array<Record<string, unknown>> };
    const first = listed.data[0];
    assert.ok(first);
    assert.equal('credential' in first, false);
  });

  it('toggles and deletes a connection', async () => {
    const created = await app.request('http://localhost/v1/connections', {
      method: 'POST',
      headers: { ...auth(owner.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: 'groq', authType: 'api-key' }),
    });
    const { id } = (await created.json()) as { id: string };

    const patched = await app.request(`http://localhost/v1/connections/${id}`, {
      method: 'PATCH',
      headers: { ...auth(owner.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(patched.status, 200);
    assert.equal(((await patched.json()) as { enabled: boolean }).enabled, false);

    const deleted = await app.request(`http://localhost/v1/connections/${id}`, {
      method: 'DELETE',
      headers: auth(owner.secret),
    });
    assert.equal(deleted.status, 204);
  });

  it('serves usage rows and totals', async () => {
    recordUsage(db, {
      requestId: 'route-test-1',
      at: new Date().toISOString(),
      endpoint: '/v1/chat/completions',
      status: 200,
      promptTokens: 4,
      completionTokens: 6,
      totalTokens: 10,
      costMicroUsd: 25,
    });
    const response = await app.request('http://localhost/v1/usage?limit=10', { headers: auth(owner.secret) });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      data: Array<{ requestId: string }>;
      totals: { requests: number; tokens: number };
    };
    assert.equal(
      body.data.some((row) => row.requestId === 'route-test-1'),
      true,
    );
    assert.equal(body.totals.tokens >= 10, true);
  });

  it('exposes the provider retry delay on a failed usage row', async () => {
    recordUsage(db, {
      requestId: 'rate-limited-row',
      at: new Date().toISOString(),
      endpoint: '/v1/chat/completions',
      status: 429,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      meta: { errorCode: 'rate_limit', errorMessage: 'slow down', status: 429, retryAfterMs: 2500 },
    });
    const response = await app.request('http://localhost/v1/usage?limit=10&view=rows', {
      headers: auth(owner.secret),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { records: Array<{ requestId: string; retryAfterMs?: number }> };
    const row = body.records.find((entry) => entry.requestId === 'rate-limited-row');
    assert.equal(row?.retryAfterMs, 2500);
  });

  it('filters the totals by the selected period, not only the breakdown', async () => {
    recordUsage(db, {
      requestId: 'period-old',
      at: '2020-01-01T00:00:00.000Z',
      model: 'period-model',
      endpoint: '/v1/chat/completions',
      status: 200,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
    recordUsage(db, {
      requestId: 'period-new',
      at: new Date().toISOString(),
      model: 'period-model',
      endpoint: '/v1/chat/completions',
      status: 200,
      promptTokens: 4,
      completionTokens: 6,
      totalTokens: 10,
    });

    const recent = await app.request('http://localhost/v1/usage?period=24h&model=period-model', {
      headers: auth(owner.secret),
    });
    assert.equal(recent.status, 200);
    const recentBody = (await recent.json()) as { totals: { requests: number; tokens: number } };
    assert.equal(recentBody.totals.requests, 1);
    assert.equal(recentBody.totals.tokens, 10);

    const all = await app.request('http://localhost/v1/usage?period=all&model=period-model', {
      headers: auth(owner.secret),
    });
    const allBody = (await all.json()) as { totals: { requests: number; tokens: number } };
    assert.equal(allBody.totals.requests, 2);
    assert.equal(allBody.totals.tokens, 12);
  });
});

describe('account names are unique per provider', () => {
  /** A registry whose manifest never reaches the network: probe mode `credential` performs no request. */
  function nameSetup() {
    const db = openDatabase(':memory:');
    migrate(db);
    const vault = new CredentialVault(vaultKey, 'k1');
    const registry = new ProviderRegistry();
    registry.register({
      id: 'acme',
      name: 'Acme',
      group: 'hosted',
      authType: 'api-key',
      baseUrl: 'http://127.0.0.1:9/v1',
      probe: { mode: 'credential' },
      capabilities: ['chat', 'streaming'],
      acceptsAnyModel: true,
      models: [],
    });
    const owner = createApiKey(db, { name: 'owner', role: 'owner' });
    const app = createApp({ logErrors: false }, { db, vault, registry, requireApiKey: true });
    return { db, app, owner };
  }

  it('refuses a second account with an existing name, and a rename onto one', async () => {
    const { db, app, owner } = nameSetup();
    try {
      const save = (name: string, apiKey: string, id?: string) =>
        app.request('http://localhost/v1/connections/acme', {
          method: 'PUT',
          headers: { ...auth(owner.secret), 'content-type': 'application/json' },
          body: JSON.stringify({ ...(id ? { id } : {}), name, endpoint: 'http://127.0.0.1:9/v1', apiKey }),
        });

      const first = await save('work', 'sk-first');
      assert.equal(first.status, 201);
      const firstId = ((await first.json()) as { connection: { id: string } }).connection.id;

      const clash = await save('work', 'sk-second');
      assert.equal(clash.status, 409);
      const clashBody = (await clash.json()) as { error: { code: string; message: string } };
      assert.equal(clashBody.error.code, 'CONFLICT');
      assert.match(clashBody.error.message, /already has an account named "work"/i);
      assert.equal(listConnections(db).length, 1, 'a name clash saves nothing');

      // Case is not a way around the rule: `Work` names the same account of the provider.
      const caseClash = await save('  WORK ', 'sk-third');
      assert.equal(caseClash.status, 409);

      const other = await save('personal', 'sk-personal');
      assert.equal(other.status, 201);
      const otherId = ((await other.json()) as { connection: { id: string } }).connection.id;

      // A rename onto the sibling's name is refused; saving the same account with its own name is not a clash.
      const renameOnto = await save('work', 'sk-personal', otherId);
      assert.equal(renameOnto.status, 409);
      const keepOwn = await save('personal', 'sk-personal', otherId);
      assert.equal(keepOwn.status, 200);
      assert.equal(listConnections(db).find((item) => item.id === firstId)?.label, 'work');
    } finally {
      closeDatabase(db);
    }
  });

  it('names an unnamed save rather than reusing the provider name', async () => {
    const { db, app, owner } = nameSetup();
    try {
      const save = (id?: string) =>
        app.request('http://localhost/v1/connections/acme', {
          method: 'PUT',
          headers: { ...auth(owner.secret), 'content-type': 'application/json' },
          body: JSON.stringify({ ...(id ? { id } : {}), endpoint: 'http://127.0.0.1:9/v1', apiKey: 'sk-one' }),
        });
      const first = await save();
      assert.equal(first.status, 201);
      const second = await save();
      assert.equal(second.status, 201);
      const labels = listConnections(db).map((item) => item.label);
      assert.equal(new Set(labels).size, labels.length, 'two unnamed accounts still get distinct names');
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses a POST-created account that reuses a name', async () => {
    const { db, app, owner } = nameSetup();
    try {
      const create = (label: string) =>
        app.request('http://localhost/v1/connections', {
          method: 'POST',
          headers: { ...auth(owner.secret), 'content-type': 'application/json' },
          body: JSON.stringify({ providerId: 'acme', authType: 'api-key', label }),
        });
      const first = await create('fast');
      assert.equal(first.status, 201);
      const clash = await create('fast');
      assert.equal(clash.status, 409);
      assert.equal(listConnections(db).length, 1);
    } finally {
      closeDatabase(db);
    }
  });
});
