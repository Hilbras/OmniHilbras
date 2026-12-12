import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true });
  return { db, app, key };
}

describe('resource routes', () => {
  it('creates, lists, activates and deletes a prompt', async () => {
    const { db, app, key } = setup();
    try {
      const created = await app.request('http://localhost/v1/prompts', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'system', body: 'hello', activate: true }),
      });
      assert.equal(created.status, 201);
      const prompt = (await created.json()) as { id: string; active: boolean };
      assert.equal(prompt.active, true);

      const listed = await app.request('http://localhost/v1/prompts', { headers: auth(key.secret) });
      const list = (await listed.json()) as { data: Array<{ id: string }> };
      assert.equal(list.data.length, 1);

      const activated = await app.request(`http://localhost/v1/prompts/${prompt.id}/activate`, {
        method: 'POST',
        headers: auth(key.secret),
      });
      assert.equal(activated.status, 200);

      const deleted = await app.request(`http://localhost/v1/prompts/${prompt.id}`, {
        method: 'DELETE',
        headers: auth(key.secret),
      });
      assert.equal(deleted.status, 204);
    } finally {
      closeDatabase(db);
    }
  });

  it('creates, lists and toggles an MCP server', async () => {
    const { db, app, key } = setup();
    try {
      const created = await app.request('http://localhost/v1/mcp/servers', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'fs', transport: 'stdio', config: { command: 'npx' } }),
      });
      assert.equal(created.status, 201);
      const server = (await created.json()) as { id: string };

      const patched = await app.request(`http://localhost/v1/mcp/servers/${server.id}`, {
        method: 'PATCH',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(patched.status, 200);

      const listed = await app.request('http://localhost/v1/mcp/servers', { headers: auth(key.secret) });
      const list = (await listed.json()) as { data: Array<{ enabled: boolean }> };
      assert.equal(list.data[0]?.enabled, false);
    } finally {
      closeDatabase(db);
    }
  });

  it('creates a guardrail', async () => {
    const { db, app, key } = setup();
    try {
      const created = await app.request('http://localhost/v1/guardrails', {
        method: 'POST',
        headers: { ...auth(key.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'redact', policy: { redact: ['email'] } }),
      });
      assert.equal(created.status, 201);
      const listed = await app.request('http://localhost/v1/guardrails', { headers: auth(key.secret) });
      const list = (await listed.json()) as { data: Array<{ name: string }> };
      assert.equal(list.data[0]?.name, 'redact');
    } finally {
      closeDatabase(db);
    }
  });

  it('requires auth on resource routes', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/prompts');
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
