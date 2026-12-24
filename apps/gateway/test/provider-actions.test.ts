import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CredentialVault, createApiKey, listConnections } from '@omnihilbras/core';
import { ProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

/**
 * The provider buttons, against a real local upstream.
 *
 * These are the paths the NVIDIA page uses: Add account (which must fetch the catalog), Update models
 * (which must read it again and fail loudly), Test account (which must probe now, not read a stale
 * timestamp) and a model id in the `nv/...` form the page copies.
 */
let server: ReturnType<typeof createServer>;
let baseUrl = '';
const calls: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url} ${String(request.headers.authorization ?? '')}`);
    const authorized = request.headers.authorization === 'Bearer good-key';
    if (request.url === '/v1/chat/completions' && request.method === 'POST') {
      request.on('data', () => {});
      request.on('end', () => {
        response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify(
            authorized
              ? {
                  id: 'cmpl',
                  object: 'chat.completion',
                  model: 'acme/model-1',
                  choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
                }
              : { error: 'unauthorized' },
          ),
        );
      });
      return;
    }
    if (request.url === '/v1/models') {
      response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
      response.end(JSON.stringify(authorized ? { data: [{ id: 'acme/model-1' }] } : { error: 'unauthorized' }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

after(() => {
  server.close();
});

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const registry = new ProviderRegistry();
  registry.register({
    id: 'nvidia',
    name: 'NVIDIA NIM',
    group: 'hosted',
    authType: 'api-key',
    baseUrl,
    probe: { mode: 'completion', model: 'acme/model-1' },
    capabilities: ['chat', 'streaming'],
    acceptsAnyModel: true,
    models: [],
  });
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, vault, registry, requireApiKey: false });
  return { db, vault, registry, app, key };
}

describe('provider model fetch, update, test and copy ids', () => {
  it('fetches real models on save, rebuilds routing, and serves the copied slug id', async () => {
    const { db, app } = setup();
    try {
      const before = await app.request('http://localhost/v1/models');
      assert.deepEqual(((await before.json()) as { data: unknown[] }).data, []);

      const saved = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nim', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(saved.status, 201);
      const connection = (await saved.json()) as { connection: { id: string; modelIds: string[] } };
      assert.deepEqual(connection.connection.modelIds, ['acme/model-1']);

      // The router is rebuilt in place: no restart, and the copied `nv/...` form resolves.
      const models = (await (await app.request('http://localhost/v1/models')).json()) as {
        data: Array<{ id: string }>;
      };
      assert.ok(models.data.some((model) => model.id === 'acme/model-1'));
      assert.ok(models.data.some((model) => model.id === 'nvidia/acme/model-1'));
      assert.equal(
        models.data.some((model) => model.id === 'nv/acme/model-1'),
        false,
      );

      for (const model of ['acme/model-1', 'nvidia/acme/model-1', 'nv/acme/model-1']) {
        const chat = await app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], stream: false }),
        });
        assert.equal(chat.status, 200, model);
        const body = (await chat.json()) as { object?: string; choices?: Array<{ message?: { content?: string } }> };
        assert.equal(body.object, 'chat.completion');
        assert.equal(body.choices?.[0]?.message?.content, 'pong');
      }
    } finally {
      closeDatabase(db);
    }
  });

  it('updates an existing connection when the save names its id', async () => {
    const { db, app, vault } = setup();
    try {
      const id = 'conn_edit_test';
      const first = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, name: 'first', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(first.status, 201);

      // The dashboard's Edit dialog names the row it is rewriting. This used to insert a second row
      // with the same id, so SQLite answered UNIQUE and the page showed the generic gateway error.
      const second = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, name: 'renamed', endpoint: 'http://127.0.0.1:9/v9', apiKey: 'good-key' }),
      });
      assert.equal(second.status, 200);
      const body = (await second.json()) as { connection: { id: string; name?: string; label?: string } };
      assert.equal(body.connection.id, id);
      assert.equal(body.connection.name ?? body.connection.label, 'renamed');

      const rows = listConnections(db).filter((connection) => connection.providerId === 'nvidia');
      assert.equal(rows.length, 1);
      const stored = rows[0] as unknown as { id: string; credential: string; endpoint: string };
      assert.equal(stored.endpoint, 'http://127.0.0.1:9/v9');
      assert.deepEqual(vault.open(id, stored.credential), { apiKey: 'good-key' });
    } finally {
      closeDatabase(db);
    }
  });

  it("answers a quota question with the gateway's measured use when the provider publishes none", async () => {
    const { db, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nim', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(saved.status, 201);
      const body = (await saved.json()) as { connection: { id: string } };
      const quota = await app.request(`http://localhost/v1/connections/${body.connection.id}/quota`);
      assert.equal(quota.status, 200);
      const reading = (await quota.json()) as {
        object: string;
        source?: string;
        resources: Record<string, { used: number; limit?: number }>;
      };
      assert.equal(reading.object, 'quota');
      assert.equal(reading.source, 'gateway');
      assert.ok(reading.resources['Requests (24h)']);
      assert.equal(typeof reading.resources['Requests (24h)']?.used, 'number');
    } finally {
      closeDatabase(db);
    }
  });

  it('tests every saved connection in parallel and reports each account', async () => {
    const { db, app } = setup();
    try {
      const first = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'good', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(first.status, 201);
      const second = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'bad', endpoint: baseUrl, apiKey: 'bad-key' }),
      });
      assert.equal(second.status, 201);

      const response = await app.request('http://localhost/v1/connections/probe-all', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        results: Array<{ connectionId: string; providerId: string; valid: boolean; models?: number }>;
      };
      assert.equal(body.results.length, 2);
      assert.equal(body.results.filter((result) => result.valid).length, 1);
      assert.equal(body.results.filter((result) => !result.valid).length, 1);
      assert.ok(body.results.every((result) => result.providerId === 'nvidia'));
    } finally {
      closeDatabase(db);
    }
  });

  it('checks the provider now, and reports a refused key as degraded', async () => {
    const { db, vault, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nim', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(saved.status, 201);
      const healthy = await app.request('http://localhost/v1/health/nvidia');
      const healthyBody = (await healthy.json()) as {
        provider: { status: string; message: string; latencyMs: number };
      };
      assert.equal(healthyBody.provider.status, 'healthy');
      assert.match(healthyBody.provider.message, /Credential accepted/);
      assert.equal(typeof healthyBody.provider.latencyMs, 'number');

      // A second account with a refused key: health must probe, not read the first account's result.
      // Disable the good account so the probe has only the refused one to try.
      const savedBody = (await saved.json()) as { connection: { id: string } };
      await app.request(`http://localhost/v1/connections/${savedBody.connection.id}/enabled`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      const id = 'conn_bad';
      const { createConnection } = await import('@omnihilbras/core');
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'bad', priority: 0 },
        { credential: vault.seal(id, { apiKey: 'bad-key' }) },
        id,
      );
      const degraded = await app.request('http://localhost/v1/health/nvidia');
      const degradedBody = (await degraded.json()) as { provider: { status: string; message: string } };
      assert.equal(degradedBody.provider.status, 'degraded');
      assert.ok(degradedBody.provider.message.length > 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('updates models and surfaces a provider refusal instead of the old list', async () => {
    const { db, vault, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nim', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      const connection = (await saved.json()) as { connection: { id: string } };
      const refreshed = await app.request(
        `http://localhost/v1/connections/${connection.connection.id}/models/refresh`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        },
      );
      assert.equal(refreshed.status, 200);
      assert.deepEqual(((await refreshed.json()) as { connection: { modelIds: string[] } }).connection.modelIds, [
        'acme/model-1',
      ]);

      const id = 'conn_bad';
      const { createConnection } = await import('@omnihilbras/core');
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'bad' },
        { credential: vault.seal(id, { apiKey: 'bad-key' }) },
        id,
      );
      const refused = await app.request(`http://localhost/v1/connections/${id}/models/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(refused.status, 502);
      const body = (await refused.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, 'PROVIDER_ERROR');
      assert.ok(body.error.message.length > 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses an endpoint change that would carry the stored credential to a new host', async () => {
    const { db, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nim', endpoint: baseUrl, apiKey: 'good-key' }),
      });
      assert.equal(saved.status, 201);
      const id = ((await saved.json()) as { connection: { id: string } }).connection.id;

      // Re-point the endpoint with no key: refused, the stored secret must not follow.
      const repointed = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, name: 'nim', endpoint: 'http://127.0.0.1:9/v9' }),
      });
      assert.equal(repointed.status, 400);
      const body = (await repointed.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, 'INVALID_REQUEST');
      assert.match(body.error.message, /Re-enter the API key/);

      // Supplying a new key accepts the new endpoint and rebinds the credential to it.
      const rekeyed = await app.request('http://localhost/v1/connections/nvidia', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, name: 'nim', endpoint: 'http://127.0.0.1:9/v9', apiKey: 'new-key' }),
      });
      assert.equal(rekeyed.status, 200);
      const rows = listConnections(db).filter((connection) => connection.providerId === 'nvidia');
      assert.equal((rows[0] as unknown as { endpoint: string }).endpoint, 'http://127.0.0.1:9/v9');
      assert.equal(
        (rows[0] as unknown as { credentialEndpointHash?: string }).credentialEndpointHash,
        (await import('@omnihilbras/core')).credentialEndpointHash('http://127.0.0.1:9/v9'),
      );
    } finally {
      closeDatabase(db);
    }
  });
});
