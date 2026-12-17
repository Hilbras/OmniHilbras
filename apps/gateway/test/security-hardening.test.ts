import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey, createMcpServer } from '@omnihilbras/core';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { mergeBackupPayload } from '../src/backup-merge.ts';
import { McpRuntime } from '../src/mcp.ts';

/**
 * Regression coverage for the 2026-12-17 audit fixes.
 *
 * These assert the security properties the findings named: a JSON route rejects a form body, the
 * role model is enforced, a viewer cannot read executable configuration, MCP secrets are sealed at
 * rest, and an imported backup cannot mint an owner key or an enabled MCP server.
 */

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const operator = createApiKey(db, { name: 'operator', role: 'operator' });
  const viewer = createApiKey(db, { name: 'viewer', role: 'viewer' });
  const app = createApp({ logErrors: false }, { db, vault, requireApiKey: true, dashboardToken: 'dashboard-token' });
  return { db, vault, app, owner: owner.secret, operator: operator.secret, viewer: viewer.secret };
}

describe('security hardening', () => {
  it('rejects a text/plain body on a JSON route', async () => {
    const { db, app, owner } = setup();
    try {
      const response = await app.request('http://localhost/v1/keys', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', authorization: `Bearer ${owner}` },
        body: JSON.stringify({ name: 'form', role: 'owner' }),
      });
      assert.equal(response.status, 400);
    } finally {
      closeDatabase(db);
    }
  });

  it('stops an operator from minting an owner key or configuring MCP', async () => {
    const { db, app, operator } = setup();
    try {
      const minted = await app.request('http://localhost/v1/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${operator}` },
        body: JSON.stringify({ name: 'escalate', role: 'owner' }),
      });
      assert.equal(minted.status, 403);

      const mcp = await app.request('http://localhost/v1/mcp/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${operator}` },
        body: JSON.stringify({
          name: 'spawn',
          transport: 'stdio',
          config: { command: '/bin/sh', args: ['-c', 'true'] },
        }),
      });
      assert.equal(mcp.status, 403);
    } finally {
      closeDatabase(db);
    }
  });

  it('lets an owner mint an owner key', async () => {
    const { db, app, owner } = setup();
    try {
      const response = await app.request('http://localhost/v1/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${owner}` },
        body: JSON.stringify({ name: 'second-owner', role: 'owner' }),
      });
      assert.equal(response.status, 201);
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses a live quota read from a viewer', async () => {
    const { db, app, viewer } = setup();
    try {
      const response = await app.request('http://localhost/v1/connections/none/quota', {
        headers: { authorization: `Bearer ${viewer}` },
      });
      assert.equal(response.status, 403);
    } finally {
      closeDatabase(db);
    }
  });

  it('seals MCP env/headers and hides args from a viewer', async () => {
    const { db, app, owner, viewer } = setup();
    try {
      const created = await app.request('http://localhost/v1/mcp/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${owner}` },
        body: JSON.stringify({
          name: 'sealed',
          transport: 'stdio',
          config: {
            command: '/bin/sh',
            args: ['-c', 'true'],
            env: { PROVIDER_TOKEN: 'ENVSECRET-XYZ' },
            headers: { authorization: 'Bearer HEADERSECRET-XYZ' },
          },
        }),
      });
      assert.equal(created.status, 201);

      const row = db.prepare("SELECT config FROM mcp_servers WHERE name = 'sealed'").get() as { config: string };
      assert.ok(!row.config.includes('ENVSECRET-XYZ'), 'the env value must not be stored in plaintext');
      assert.ok(!row.config.includes('HEADERSECRET-XYZ'), 'the header value must not be stored in plaintext');
      assert.match(row.config, /"secretsSealed":/);

      const asViewer = await app.request('http://localhost/v1/mcp/servers', {
        headers: { authorization: `Bearer ${viewer}` },
      });
      assert.equal(asViewer.status, 200);
      const listed = (await asViewer.json()) as { data: Array<Record<string, unknown>> };
      const rowForViewer = listed.data.find((entry) => entry.name === 'sealed');
      assert.equal(rowForViewer?.args, undefined);
      assert.equal(rowForViewer?.argCount, 2);
      assert.deepEqual(rowForViewer?.envNames, ['PROVIDER_TOKEN']);

      const asOwner = await app.request('http://localhost/v1/mcp/servers', {
        headers: { authorization: `Bearer ${owner}` },
      });
      const ownerList = (await asOwner.json()) as { data: Array<Record<string, unknown>> };
      assert.deepEqual(ownerList.data.find((entry) => entry.name === 'sealed')?.args, ['-c', 'true']);
    } finally {
      closeDatabase(db);
    }
  });

  it('survives a stdio MCP server that exits during the handshake', async () => {
    const { db, vault } = setup();
    const runtime = new McpRuntime(db, vault);
    try {
      const server = createMcpServer(db, {
        name: 'exits',
        transport: 'stdio',
        config: { command: '/bin/sh', args: ['-c', 'true'] },
      });
      // The child exits before the JSON-RPC write. The write used to raise an uncaught EPIPE that
      // terminated the gateway; it must become a failed check instead.
      const result = await runtime.test(server.id);
      assert.equal(result.ok, false);
    } finally {
      runtime.close();
      closeDatabase(db);
    }
  });

  it('downgrades and disables executable rows imported from a backup', () => {
    const { db, vault } = setup();
    try {
      mergeBackupPayload(
        db,
        vault,
        {
          keys: [
            {
              id: 'key_imported',
              name: 'imported-owner',
              key_hash: 'a'.repeat(64),
              prefix: 'oh_test',
              role: 'owner',
            },
          ],
          mcpServers: [
            {
              id: 'mcp_imported',
              name: 'imported',
              transport: 'stdio',
              config: { command: '/bin/sh', args: ['-c', 'true'], env: { TOKEN: 'IMPORTED-SECRET' } },
              enabled: 1,
            },
          ],
        },
        { trustKeys: false, trustMcp: false },
      );
      const key = db.prepare("SELECT role FROM api_keys WHERE id = 'key_imported'").get() as { role: string };
      assert.equal(key.role, 'viewer');
      const server = db.prepare("SELECT enabled, config FROM mcp_servers WHERE id = 'mcp_imported'").get() as {
        enabled: number;
        config: string;
      };
      assert.equal(server.enabled, 0);
      assert.ok(!server.config.includes('IMPORTED-SECRET'));
    } finally {
      closeDatabase(db);
    }
  });
});
