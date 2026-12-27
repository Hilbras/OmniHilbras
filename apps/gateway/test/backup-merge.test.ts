import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CredentialVault,
  createApiKey,
  createConnection,
  findApiKeyBySecret,
  listConnections,
  recordUsage,
} from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { mergeBackupPayload } from '../src/backup-merge.ts';
import { saveOperatorRecord } from '../src/operator-stores.ts';

/**
 * One portable backup, merged into a workspace that already has data.
 *
 * These tests exist because the first implementation replaced every table it carried. The user's
 * requirement is the opposite: export from any build, import into any other, and never lose the
 * destination's connections, keys, settings, history or operator records.
 */
function setup(label: string) {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(Buffer.alloc(32, label === 'source' ? 1 : 2), `key-${label}`);
  const app = createApp(
    { logErrors: false },
    {
      db,
      vault,
      registry: createProviderRegistry(),
      requireApiKey: false,
      dataDir: `/tmp/${label}-workspace`,
    },
  );
  return { db, vault, app };
}

async function post(app: ReturnType<typeof createApp>, path: string, body: unknown): Promise<Response> {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function exportBackup(app: ReturnType<typeof createApp>, passphrase: string): Promise<unknown> {
  const response = await post(app, '/v1/backup/export', { passphrase });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { backup: unknown };
  return body.backup;
}

type ImportBody = {
  mode: string;
  connections: number;
  apiKeys: number;
  applied: number;
  skipped: number;
  updated: number;
  removed: number;
  sections: Record<string, number>;
  merged: Record<string, { added: number; skipped: number; updated: number }>;
};

async function importBackup(
  app: ReturnType<typeof createApp>,
  passphrase: string,
  backup: unknown,
): Promise<ImportBody> {
  const response = await post(app, '/v1/backup/import', { passphrase, backup });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as ImportBody;
}

describe('portable backup merge', () => {
  const passphrase = 'correct horse battery staple';

  it('exports once and merges into a workspace without deleting either side', async () => {
    const source = setup('source');
    const destination = setup('destination');
    try {
      // Source workspace: one OAuth-shaped account, one key, settings, prompt, MCP server, operator
      // record and history rows.
      createConnection(
        source.db,
        { providerId: 'openai', authType: 'api-key', label: 'shared', account: 'shared@example.com' },
        {
          endpoint: 'https://api.example.com/v1',
          credential: source.vault.seal('conn-shared', { type: 'api-key', apiKey: 'sk-shared' }),
        },
        'conn-shared',
      );
      const sharedKey = createApiKey(source.db, {
        name: 'shared-key',
        role: 'operator',
        allowlist: ['203.0.113.7'],
        budgetMicroUsd: 500_000,
      });
      source.db
        .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('shared.setting', JSON.stringify({ from: 'source' }), new Date().toISOString());
      source.db
        .prepare('INSERT INTO prompts (id, name, body, version, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('prompt-shared', 'shared prompt', 'Hello {{name}}', 1, 1, new Date().toISOString());
      source.db
        .prepare('INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          'mcp-shared',
          'shared-mcp',
          'stdio',
          JSON.stringify({ command: 'node', args: [] }),
          1,
          new Date().toISOString(),
        );
      saveOperatorRecord(source.db, source.vault, 'proxyPools', {
        id: 'pool-shared',
        name: 'shared pool',
        proxies: ['http://user:pass@proxy.example.com:8080'],
      });
      saveOperatorRecord(source.db, source.vault, 'proxyPools', {
        id: 'pool-source-only',
        name: 'source only',
        proxies: ['http://proxy2.example.com:8080'],
      });
      recordUsage(source.db, {
        requestId: 'usage-shared-1',
        at: new Date().toISOString(),
        providerId: 'openai',
        model: 'gpt-4o',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
      });
      recordUsage(source.db, {
        requestId: 'usage-shared-2',
        at: new Date().toISOString(),
        providerId: 'openai',
        model: 'gpt-4o',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 1,
        completionTokens: 2,
        totalTokens: 3,
      });

      // Destination workspace: its own account, key, setting, prompt and history.
      createConnection(
        destination.db,
        { providerId: 'openai', authType: 'api-key', label: 'local', account: 'local@example.com' },
        {
          endpoint: 'https://local.example.com/v1',
          credential: destination.vault.seal('conn-local', { type: 'api-key', apiKey: 'sk-local' }),
        },
        'conn-local',
      );
      const localKey = createApiKey(destination.db, { name: 'local-key', role: 'owner' });
      destination.db
        .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('shared.setting', JSON.stringify({ from: 'destination' }), new Date().toISOString());
      destination.db
        .prepare('INSERT INTO prompts (id, name, body, version, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('prompt-local', 'local prompt', 'local', 1, 1, new Date().toISOString());
      saveOperatorRecord(destination.db, destination.vault, 'proxyPools', {
        id: 'pool-shared',
        name: 'destination pool',
        proxies: ['http://local-proxy.example.com:8080'],
      });
      recordUsage(destination.db, {
        requestId: 'usage-local',
        at: new Date().toISOString(),
        providerId: 'openai',
        model: 'gpt-4o',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 5,
        completionTokens: 5,
        totalTokens: 10,
      });

      const backup = await exportBackup(source.app, passphrase);
      const first = await importBackup(destination.app, passphrase, backup);
      assert.equal(first.mode, 'merge');
      assert.equal(first.removed, 0);
      assert.equal(first.connections, 1);
      assert.equal(first.apiKeys, 1);

      // Both accounts and both API keys survive.
      assert.deepEqual(
        listConnections(destination.db)
          .map((connection) => connection.id)
          .sort(),
        ['conn-local', 'conn-shared'],
      );
      assert.ok(findApiKeyBySecret(destination.db, localKey.secret));
      assert.ok(findApiKeyBySecret(destination.db, sharedKey.secret));
      const importedKeyRow = destination.db
        .prepare('SELECT allowlist, budget_micro_usd FROM api_keys WHERE key_hash IS NOT NULL AND name = ?')
        .get('shared-key') as { allowlist: string | null; budget_micro_usd: number | null };
      assert.deepEqual(JSON.parse(importedKeyRow.allowlist ?? '[]'), ['203.0.113.7']);
      assert.equal(importedKeyRow.budget_micro_usd, 500_000);

      // The local setting wins; the imported one is not silently overwritten.
      const setting = destination.db.prepare('SELECT value FROM settings WHERE key = ?').get('shared.setting') as {
        value: string;
      };
      assert.deepEqual(JSON.parse(setting.value), { from: 'destination' });

      // Prompt, MCP server and both history rows were added.
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM prompts').get() as { n: number }).n, 2);
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM mcp_servers').get() as { n: number }).n, 1);
      assert.equal(
        (
          destination.db
            .prepare('SELECT COUNT(*) AS n FROM usage WHERE request_id IN (?, ?, ?)')
            .get('usage-local', 'usage-shared-1', 'usage-shared-2') as { n: number }
        ).n,
        3,
      );

      // The imported credential opens under the destination's own master key.
      const importedRow = destination.db.prepare('SELECT data FROM connections WHERE id = ?').get('conn-shared') as {
        data: string;
      };
      const importedData = JSON.parse(importedRow.data) as { credential?: string };
      assert.ok(importedData.credential);
      assert.deepEqual(destination.vault.open('conn-shared', importedData.credential), {
        type: 'api-key',
        apiKey: 'sk-shared',
      });

      // Operator stores merge by id: the local record with a colliding id is kept, the source-only
      // record is added.
      const pools = JSON.parse(
        (
          destination.db.prepare('SELECT value FROM settings WHERE key = ?').get('v5.proxyPools') as {
            value: string;
          }
        ).value,
      ) as { records: Array<{ id: string; sealed?: string }> };
      assert.deepEqual(pools.records.map((record) => record.id).sort(), ['pool-shared', 'pool-source-only']);
      const keptPool = destination.vault.open<{ name: string }>(
        'v5.proxyPools:pool-shared',
        pools.records.find((record) => record.id === 'pool-shared')?.sealed ?? '',
      );
      assert.equal(keptPool.name, 'destination pool');

      // Importing the same file again is a no-op, not a duplicate set.
      const second = await importBackup(destination.app, passphrase, backup);
      assert.equal(second.removed, 0);
      assert.equal(second.applied, 0);
      assert.equal(second.connections, 0);
      assert.equal(second.apiKeys, 0);
      assert.deepEqual(
        listConnections(destination.db)
          .map((connection) => connection.id)
          .sort(),
        ['conn-local', 'conn-shared'],
      );
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM prompts').get() as { n: number }).n, 2);
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM mcp_servers').get() as { n: number }).n, 1);
      const usageCount = (destination.db.prepare('SELECT COUNT(*) AS n FROM usage').get() as { n: number }).n;
      assert.equal(usageCount, 3);
    } finally {
      closeDatabase(source.db);
      closeDatabase(destination.db);
    }
  });

  it('matches an account by identity and fills a missing credential instead of duplicating it', async () => {
    const source = setup('source');
    const destination = setup('destination');
    try {
      createConnection(
        source.db,
        { providerId: 'openai', authType: 'api-key', label: 'source', account: 'same@example.com' },
        {
          endpoint: 'https://api.example.com/v1',
          models: ['gpt-4o'],
          credential: source.vault.seal('conn-source', { type: 'api-key', apiKey: 'sk-same' }),
        },
        'conn-source',
      );
      createConnection(
        destination.db,
        { providerId: 'openai', authType: 'api-key', label: 'destination', account: 'same@example.com' },
        { endpoint: 'https://destination.example.com/v1' },
        'conn-destination',
      );

      const backup = await exportBackup(source.app, passphrase);
      const first = await importBackup(destination.app, passphrase, backup);
      assert.equal(first.connections, 0);
      assert.equal(first.updated, 1);
      assert.equal(listConnections(destination.db).length, 1);
      const row = destination.db.prepare('SELECT id, data FROM connections').get() as { id: string; data: string };
      assert.equal(row.id, 'conn-destination');
      const data = JSON.parse(row.data) as { credential?: string; endpoint?: string; models?: string[] };
      // The local endpoint survives; missing fields from the file were filled in.
      assert.equal(data.endpoint, 'https://destination.example.com/v1');
      assert.deepEqual(data.models, ['gpt-4o']);
      assert.deepEqual(destination.vault.open('conn-destination', data.credential ?? ''), {
        type: 'api-key',
        apiKey: 'sk-same',
      });
    } finally {
      closeDatabase(source.db);
      closeDatabase(destination.db);
    }
  });

  it('keeps imported API keys as viewers and MCP servers disabled unless the owner trusts the file', async () => {
    const source = setup('source');
    const untrusted = setup('destination');
    const trusted = setup('destination');
    try {
      const ownerKey = createApiKey(source.db, { name: 'owner-key', role: 'owner' });
      const operatorKey = createApiKey(source.db, { name: 'operator-key', role: 'operator' });
      source.db
        .prepare('INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          'mcp-role-test',
          'role-test-mcp',
          'stdio',
          JSON.stringify({ command: 'node', args: [] }),
          1,
          new Date().toISOString(),
        );
      const backup = await exportBackup(source.app, passphrase);

      const untrustedResponse = await post(untrusted.app, '/v1/backup/import', { passphrase, backup });
      assert.equal(untrustedResponse.status, 200);
      const untrustedBody = (await untrustedResponse.json()) as {
        safety: { importedKeysAreViewers: boolean; importedMcpDisabled: boolean };
      };
      assert.deepEqual(untrustedBody.safety, { importedKeysAreViewers: true, importedMcpDisabled: true });
      const roleIn = (db: typeof untrusted.db, id: string): string =>
        (db.prepare('SELECT role FROM api_keys WHERE id = ?').get(id) as { role: string }).role;
      const mcpEnabled = (db: typeof untrusted.db): number =>
        (db.prepare("SELECT enabled FROM mcp_servers WHERE name = 'role-test-mcp'").get() as { enabled: number })
          .enabled;
      assert.equal(roleIn(untrusted.db, ownerKey.key.id), 'viewer');
      assert.equal(roleIn(untrusted.db, operatorKey.key.id), 'viewer');
      assert.equal(mcpEnabled(untrusted.db), 0);

      const trustedResponse = await post(trusted.app, '/v1/backup/import', {
        passphrase,
        backup,
        trustKeys: true,
        trustMcp: true,
      });
      assert.equal(trustedResponse.status, 200);
      const trustedBody = (await trustedResponse.json()) as {
        safety: { importedKeysAreViewers: boolean; importedMcpDisabled: boolean };
      };
      assert.deepEqual(trustedBody.safety, { importedKeysAreViewers: false, importedMcpDisabled: false });
      assert.equal(roleIn(trusted.db, ownerKey.key.id), 'owner');
      assert.equal(roleIn(trusted.db, operatorKey.key.id), 'operator');
      assert.equal(mcpEnabled(trusted.db), 1);
    } finally {
      closeDatabase(source.db);
      closeDatabase(untrusted.db);
      closeDatabase(trusted.db);
    }
  });

  it('never stores a trusted key role it does not recognise', () => {
    const destination = setup('destination');
    try {
      const report = mergeBackupPayload(
        destination.db,
        destination.vault,
        {
          keys: [
            {
              id: 'key_unknown_role',
              name: 'unknown-role',
              key_hash: 'hash-unknown-role',
              prefix: 'oh_x',
              role: 'superuser',
              enabled: 1,
              created_at: new Date().toISOString(),
            },
          ],
        },
        { trustKeys: true },
      );
      assert.equal(report.apiKeys.added, 1);
      const row = destination.db.prepare('SELECT role FROM api_keys WHERE id = ?').get('key_unknown_role') as {
        role: string;
      };
      assert.equal(row.role, 'viewer');
    } finally {
      closeDatabase(destination.db);
    }
  });
});
