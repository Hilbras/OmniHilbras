import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiKey } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'agent', role: 'owner' });
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, dashboardToken: 'dashboard-token' });
  return { db, app, key: key.secret };
}

function rpc(app: ReturnType<typeof setup>['app'], key: string, body: unknown) {
  return app.request('http://localhost/v1/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
}

describe('inbound MCP server', () => {
  it('initializes and lists the built-in tools', async () => {
    const { db, app, key } = setup();
    try {
      const initialized = await rpc(app, key, { jsonrpc: '2.0', id: 1, method: 'initialize' });
      assert.equal(initialized.status, 200);
      const hello = (await initialized.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
      assert.equal(hello.result.protocolVersion, '2025-06-18');
      assert.equal(hello.result.serverInfo.name, 'omnihilbras-gateway');

      const listed = await rpc(app, key, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const tools = ((await listed.json()) as { result: { tools: Array<{ name: string }> } }).result.tools;
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ['skills_list', 'skills_get', 'gateway_models', 'gateway_connections', 'gateway_usage'],
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('reads a built-in skill and usage totals through tools/call', async () => {
    const { db, app, key } = setup();
    try {
      const skill = await rpc(app, key, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'skills_get', arguments: { id: 'gateway/usage-audit' } },
      });
      const body = (await skill.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
      assert.equal(body.result.isError, undefined);
      assert.match(body.result.content[0]?.text ?? '', /token-saver|usage ledger/i);

      const usage = await rpc(app, key, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'gateway_usage', arguments: { period: '24h' } },
      });
      const usageBody = (await usage.json()) as { result: { content: Array<{ text: string }> } };
      assert.match(usageBody.result.content[0]?.text ?? '', /"period": "24h"/);
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses an unauthenticated MCP call', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      assert.equal(response.status, 401);
    } finally {
      closeDatabase(db);
    }
  });
});
