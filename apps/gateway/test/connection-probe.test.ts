import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CredentialVault, createApiKey, createConnection, listConnections } from '@omnihilbras/core';
import { ProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });
let server: ReturnType<typeof createServer>;
let baseUrl = '';

before(async () => {
  server = createServer((request, response) => {
    if (request.url === '/v1/chat/completions' && request.method === 'POST') {
      request.on('data', () => {});
      request.on('end', () => {
        if (request.headers.authorization === 'Bearer nvapi-completion') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ id: 'cmpl', choices: [{ message: { content: 'p' } }] }));
          return;
        }
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
      });
      return;
    }
    if (request.url === '/v1/models' && request.headers.authorization === 'Bearer nvapi-good') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'meta/llama-3.3-70b-instruct' }] }));
      return;
    }
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'unauthorized' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

after(() => {
  server.close();
});

function setup(probe?: { mode: 'models' | 'completion'; model?: string }) {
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
    capabilities: ['chat', 'streaming'],
    ...(probe ? { probe } : {}),
    models: [{ id: 'meta/llama-3.3-70b-instruct' }],
  });
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, vault, registry, requireApiKey: true });
  return { db, vault, app, key };
}

describe('connection credential probe route', () => {
  it('checks the key, returns the models and stores the result', async () => {
    const { db, vault, app, key } = setup();
    try {
      const id = 'conn_nvidia';
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'nim' },
        { credential: vault.seal(id, { apiKey: 'nvapi-good' }) },
        id,
      );
      const response = await app.request(`http://localhost/v1/connections/${id}/test`, {
        method: 'POST',
        headers: auth(key.secret),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        ok: boolean;
        models: string[];
        verifiedAt: string;
        latencyMs: number;
      };
      assert.equal(body.ok, true);
      assert.deepEqual(body.models, ['meta/llama-3.3-70b-instruct']);
      assert.ok(body.verifiedAt.length > 0);
      assert.ok(body.latencyMs >= 0);

      const stored = listConnections(db).find((connection) => connection.id === id) as
        | (Record<string, unknown> & { probe?: { models: string[] } })
        | undefined;
      assert.ok(stored);
      assert.deepEqual(stored.probe?.models, ['meta/llama-3.3-70b-instruct']);
    } finally {
      closeDatabase(db);
    }
  });

  it('uses the manifest probe mode and lists no models for a completion check', async () => {
    const { db, vault, app, key } = setup({ mode: 'completion', model: 'meta/llama-3.3-70b-instruct' });
    try {
      const id = 'conn_nvidia_completion';
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'nim' },
        { credential: vault.seal(id, { apiKey: 'nvapi-completion' }) },
        id,
      );
      const response = await app.request(`http://localhost/v1/connections/${id}/test`, {
        method: 'POST',
        headers: auth(key.secret),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { ok: boolean; models: string[]; error?: string };
      assert.ok(body.ok, body.error);
      assert.deepEqual(body.models, []);
    } finally {
      closeDatabase(db);
    }
  });

  it('fetches the model list when a key is saved', async () => {
    const { db, app, key } = setup();
    try {
      const response = await app.request('http://localhost/v1/connections', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          providerId: 'nvidia',
          authType: 'api-key',
          label: 'auto-fetch',
          credential: { apiKey: 'nvapi-good' },
        }),
      });
      assert.equal(response.status, 201);
      const body = (await response.json()) as { id: string; probe?: { models: string[] } };
      assert.deepEqual(body.probe?.models, ['meta/llama-3.3-70b-instruct']);
      const stored = listConnections(db).find((connection) => connection.id === body.id) as
        | (Record<string, unknown> & { probe?: { models: string[] } })
        | undefined;
      assert.deepEqual(stored?.probe?.models, ['meta/llama-3.3-70b-instruct']);
    } finally {
      closeDatabase(db);
    }
  });

  it('reports a refused key without failing the request', async () => {
    const { db, vault, app, key } = setup();
    try {
      const id = 'conn_nvidia_bad';
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'bad' },
        { credential: vault.seal(id, { apiKey: 'nvapi-bad' }) },
        id,
      );
      const response = await app.request(`http://localhost/v1/connections/${id}/test`, {
        method: 'POST',
        headers: auth(key.secret),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { ok: boolean; status: number };
      assert.equal(body.ok, false);
      assert.equal(body.status, 401);
    } finally {
      closeDatabase(db);
    }
  });

  it('404s an unknown connection and requires auth', async () => {
    const { db, app, key } = setup();
    try {
      const missing = await app.request('http://localhost/v1/connections/nope/test', {
        method: 'POST',
        headers: auth(key.secret),
      });
      assert.equal(missing.status, 404);
      const anonymous = await app.request('http://localhost/v1/connections/nope/test', { method: 'POST' });
      assert.equal(anonymous.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
