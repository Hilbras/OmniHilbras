import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const viewer = createApiKey(db, { name: 'viewer', role: 'viewer' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, dashboardToken: 'dashboard-token' });
  return { db, app, owner: owner.secret, viewer: viewer.secret };
}

function post(app: ReturnType<typeof setup>['app'], path: string, key: string, body: unknown) {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(body),
  });
}

describe('Anthropic/Claude Code client headers', () => {
  it('accepts x-api-key and answers count_tokens', async () => {
    const { db, app, owner } = setup();
    try {
      const counted = await post(app, '/v1/messages/count_tokens', owner, {
        model: 'anthropic/claude-haiku-4.5',
        system: 'be brief',
        messages: [{ role: 'user', content: 'hello' }],
        tools: [{ name: 'lookup', input_schema: { type: 'object', properties: {} } }],
      });
      assert.equal(counted.status, 200);
      const body = (await counted.json()) as { input_tokens: number; estimated: boolean };
      assert.equal(body.estimated, true);
      assert.ok(body.input_tokens > 0);

      // The Anthropic wire authenticates with x-api-key; a bearer-only check would return 401 here.
      const messages = await post(app, '/v1/messages', owner, {
        model: 'no-such-model',
        max_tokens: 8,
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.notEqual(messages.status, 401);
    } finally {
      closeDatabase(db);
    }
  });

  it('accepts x-goog-api-key too', async () => {
    const { db, app, owner } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': owner },
        body: JSON.stringify({
          model: 'no-such-model',
          max_tokens: 8,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      assert.notEqual(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });

  it('lets a viewer count tokens but not start a turn', async () => {
    const { db, app, viewer } = setup();
    try {
      const counted = await post(app, '/v1/messages/count_tokens', viewer, {
        model: 'x',
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(counted.status, 200);

      const turn = await post(app, '/v1/messages', viewer, {
        model: 'no-such-model',
        max_tokens: 8,
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(turn.status, 403);
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses an invalid key presented as x-api-key', async () => {
    const { db, app } = setup();
    try {
      const response = await post(app, '/v1/messages/count_tokens', 'not-a-key', {
        model: 'x',
        messages: [],
      });
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
