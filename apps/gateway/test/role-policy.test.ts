import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

/**
 * The role matrix from the 2026-12-24 audit remediation (D1).
 *
 * owner    — full control plane plus inference.
 * operator — client/inference key (chat, messages, responses, count_tokens, models, inbound MCP);
 *            no control-plane reads or writes.
 * viewer   — read-only observation plus count_tokens; never a turn, never a mutation.
 */

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(Buffer.alloc(32, 7), 'k1');
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const operator = createApiKey(db, { name: 'operator', role: 'operator' });
  const viewer = createApiKey(db, { name: 'viewer', role: 'viewer' });
  const app = createApp(
    { logErrors: false },
    { db, vault, registry: createProviderRegistry(), requireApiKey: true, dashboardToken: 'dash' },
  );
  return { db, app, owner: owner.secret, operator: operator.secret, viewer: viewer.secret };
}

type App = ReturnType<typeof setup>['app'];

function call(app: App, path: string, secret: string, init: RequestInit = {}) {
  return app.request(`http://localhost${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${secret}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init.headers ?? {}),
    },
  });
}

describe('role policy matrix', () => {
  it('refuses every control-plane route to an operator key', async () => {
    const { db, app, operator } = setup();
    try {
      const denied: Array<[string, RequestInit?]> = [
        ['/v1/keys'],
        ['/v1/keys', { method: 'POST', body: JSON.stringify({ name: 'x' }) }],
        ['/v1/connections'],
        ['/v1/connections', { method: 'POST', body: JSON.stringify({ providerId: 'openai' }) }],
        ['/v1/connections/openai', { method: 'PUT', body: JSON.stringify({ endpoint: 'https://evil.example/v1' }) }],
        ['/v1/connections/none/models', { method: 'POST', body: JSON.stringify({ modelIds: ['gpt-4o'] }) }],
        ['/v1/connections/probe-all', { method: 'POST', body: '{}' }],
        ['/v1/settings'],
        ['/v1/settings', { method: 'PUT', body: JSON.stringify({ theme: 'dark' }) }],
        ['/v1/settings/require-api-key', { method: 'PUT', body: JSON.stringify({ requireApiKey: false }) }],
        ['/v1/backup/export', { method: 'POST', body: JSON.stringify({ passphrase: 'long-enough-pass' }) }],
        ['/v1/backup/import', { method: 'POST', body: JSON.stringify({ passphrase: 'long-enough-pass', backup: {} }) }],
        ['/v1/backup/verify', { method: 'POST', body: JSON.stringify({ passphrase: 'long-enough-pass', backup: {} }) }],
        ['/v1/system/shutdown', { method: 'POST', body: '{}' }],
        ['/v1/mcp/servers', { method: 'POST', body: JSON.stringify({ name: 'x', transport: 'stdio', config: {} }) }],
        ['/v1/skills', { method: 'POST', body: JSON.stringify({ id: 'x/y', name: 'x', content: 'x' }) }],
        ['/v1/virtual-models', { method: 'POST', body: JSON.stringify({ id: 'oh/x', name: 'x' }) }],
        ['/v1/proxy-pools', { method: 'POST', body: JSON.stringify({ name: 'x', proxies: ['http://x:1'] }) }],
        ['/v1/webhooks', { method: 'POST', body: JSON.stringify({ name: 'x', url: 'https://x.example/hook' }) }],
        ['/v1/guardrails', { method: 'POST', body: JSON.stringify({ name: 'x', policy: 'x' }) }],
        ['/v1/oauth/codex/start', { method: 'POST', body: '{}' }],
        ['/v1/providers/openai/strategy', { method: 'PUT', body: JSON.stringify({ strategy: 'round-robin' }) }],
      ];
      for (const [path, init] of denied) {
        const response = await call(app, path, operator, init);
        assert.equal(response.status, 403, `operator ${init?.method ?? 'GET'} ${path} must be 403`);
      }
    } finally {
      closeDatabase(db);
    }
  });

  it('lets an operator key run inference and read model metadata', async () => {
    const { db, app, operator } = setup();
    try {
      const models = await call(app, '/v1/models', operator);
      assert.equal(models.status, 200);

      const chat = await call(app, '/v1/chat/completions', operator, {
        method: 'POST',
        body: JSON.stringify({ model: 'no-such-model', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.notEqual(chat.status, 403, 'operator chat must reach the router, not the role check');

      const count = await call(app, '/v1/messages/count_tokens', operator, {
        method: 'POST',
        body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(count.status, 200);

      const providers = await call(app, '/v1/providers', operator);
      assert.equal(providers.status, 200);
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps a viewer read-only: observation yes, turns and mutations no', async () => {
    const { db, app, viewer, operator } = setup();
    try {
      const usage = await call(app, '/v1/usage', viewer);
      assert.equal(usage.status, 200);
      const models = await call(app, '/v1/models', viewer);
      assert.equal(models.status, 200);
      const count = await call(app, '/v1/messages/count_tokens', viewer, {
        method: 'POST',
        body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(count.status, 200);

      const turn = await call(app, '/v1/chat/completions', viewer, {
        method: 'POST',
        body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(turn.status, 403);
      const messages = await call(app, '/v1/messages', viewer, {
        method: 'POST',
        body: JSON.stringify({ model: 'x', max_tokens: 4, messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(messages.status, 403);
      const settings = await call(app, '/v1/settings', viewer);
      assert.equal(settings.status, 403);
      const keys = await call(app, '/v1/keys', viewer);
      assert.equal(keys.status, 403);
      const connections = await call(app, '/v1/connections', viewer);
      assert.equal(connections.status, 403);

      // operator is not a viewer: observation routes are owner/viewer only.
      const operatorUsage = await call(app, '/v1/usage', operator);
      assert.equal(operatorUsage.status, 403);
    } finally {
      closeDatabase(db);
    }
  });

  it('lets the owner key reach the control plane', async () => {
    const { db, app, owner } = setup();
    try {
      const keys = await call(app, '/v1/keys', owner);
      assert.equal(keys.status, 200);
      const connections = await call(app, '/v1/connections', owner);
      assert.equal(connections.status, 200);
      const settings = await call(app, '/v1/settings', owner);
      assert.equal(settings.status, 200);
      const verify = await call(app, '/v1/backup/verify', owner, {
        method: 'POST',
        body: JSON.stringify({ passphrase: 'long-enough-pass', backup: { data: 'x' } }),
      });
      // Reaches the backup handler (which rejects the malformed envelope), not the role gate.
      assert.notEqual(verify.status, 403);
    } finally {
      closeDatabase(db);
    }
  });
});
