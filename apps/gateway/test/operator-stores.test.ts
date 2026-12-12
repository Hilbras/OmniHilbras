import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CredentialVault, recordUsage } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { proxyPoolFailure, readProxyPool, saveOperatorRecord } from '../src/operator-stores.ts';

/**
 * The three operator stores v4 kept in encrypted files, now on the settings table.
 *
 * The point of these tests is the split the routes must keep: the record holds the proxy credential
 * and the tunnel token, the caller only ever sees them redacted or omitted, and the SQLite row does
 * not contain either in clear.
 */
function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(Buffer.alloc(32, 7), 'test');
  const app = createApp({ logErrors: false }, { db, vault, registry: createProviderRegistry(), requireApiKey: false });
  return { db, app, vault };
}

async function json(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function post(app: ReturnType<typeof setup>['app'], path: string, body: unknown) {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('operator stores', () => {
  it('stores proxy pools with credentials sealed and redacted', async () => {
    const { db, app } = setup();
    try {
      const created = await post(app, '/v1/proxy-pools', {
        id: 'corp',
        name: 'Corporate egress',
        proxies: ['http://user:secret-password@proxy.example:8080', 'socks5://socks.example:1080'],
        strategy: 'failover',
      });
      assert.equal(created.status, 201);
      const body = await json(created);
      const pool = body.record as { id: string; proxies: string[]; proxy: string; size: number; enabled: boolean };
      assert.equal(pool.id, 'corp');
      assert.deepEqual(pool.proxies, ['http://***:***@proxy.example:8080', 'socks5://socks.example:1080']);
      assert.equal(pool.proxy, 'http://***:***@proxy.example:8080');
      assert.equal(pool.size, 2);
      assert.equal(pool.enabled, true);

      // The credential is not in SQLite in clear: the collection is one sealed envelope.
      const row = db.prepare("SELECT value FROM settings WHERE key = 'v5.proxyPools'").get() as { value: string };
      assert.equal(row.value.includes('secret-password'), false);

      const listed = await json(await app.request('http://localhost/v1/proxy-pools'));
      const rows = listed.data as Array<{ id: string; proxies: string[]; strategy: string }>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.strategy, 'failover');
      assert.equal(rows[0]?.proxies[0], 'http://***:***@proxy.example:8080');

      // Renaming without sending proxies keeps the stored members.
      const renamed = await app.request('http://localhost/v1/proxy-pools/corp', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      assert.equal(renamed.status, 200);
      const after = (await json(renamed)).record as { name: string; proxies: string[] };
      assert.equal(after.name, 'Renamed');
      assert.equal(after.proxies.length, 2);

      const refused = await post(app, '/v1/proxy-pools', { id: 'bad', proxies: ['ftp://proxy.example'] });
      assert.equal(refused.status, 400);

      const removed = await app.request('http://localhost/v1/proxy-pools/corp', { method: 'DELETE' });
      assert.equal(removed.status, 200);
      const missing = await app.request('http://localhost/v1/proxy-pools/corp');
      assert.equal(missing.status, 404);
    } finally {
      closeDatabase(db);
    }
  });

  it('stores tunnels without returning the token', async () => {
    const { db, app } = setup();
    try {
      const created = await post(app, '/v1/tunnels', {
        id: 'edge',
        name: 'Public edge',
        provider: 'cloudflare',
        token: 'cf-tunnel-token',
        publicUrl: 'https://edge.example',
      });
      assert.equal(created.status, 201);
      const record = (await json(created)).record as Record<string, unknown>;
      assert.equal(record.hasToken, true);
      assert.equal('token' in record, false);

      const listed = await json(await app.request('http://localhost/v1/tunnels'));
      const rows = listed.data as Array<Record<string, unknown>>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.hasToken, true);
      assert.equal('token' in (rows[0] ?? {}), false);
      assert.equal(rows[0]?.publicUrl, 'https://edge.example');

      // Editing the name does not clear the token.
      const edited = await app.request('http://localhost/v1/tunnels/edge', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Edge 2' }),
      });
      const editedRecord = (await json(edited)).record as { name: string; hasToken: boolean };
      assert.equal(editedRecord.name, 'Edge 2');
      assert.equal(editedRecord.hasToken, true);
    } finally {
      closeDatabase(db);
    }
  });

  it('validates MITM ports and lists stored profiles', async () => {
    const { db, app } = setup();
    try {
      const bad = await post(app, '/v1/mitm', { id: 'proxy', port: 70000 });
      assert.equal(bad.status, 400);
      const badType = await post(app, '/v1/mitm', { id: 'proxy', port: '8080' });
      assert.equal(badType.status, 400);

      const created = await post(app, '/v1/mitm', { id: 'proxy', certPath: '/tmp/ca.pem' });
      assert.equal(created.status, 201);
      const record = (await json(created)).record as { port: number; enabled: boolean; certPath: string };
      assert.equal(record.port, 8080);
      assert.equal(record.enabled, false);
      assert.equal(record.certPath, '/tmp/ca.pem');

      const listed = await json(await app.request('http://localhost/v1/mitm'));
      assert.equal((listed.data as unknown[]).length, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('resolves a named proxy pool and reports why a route cannot dispatch', () => {
    const { db, vault } = setup();
    try {
      saveOperatorRecord(db, vault, 'proxyPools', {
        id: 'corp',
        proxies: ['http://proxy.example:8080', 'socks5://socks.example:1080'],
      });
      const pool = readProxyPool(db, vault, 'corp');
      assert.deepEqual(pool?.proxies, ['http://proxy.example:8080', 'socks5://socks.example:1080']);
      assert.equal(pool?.enabled, true);

      // A resolved dispatcher is the permission to dispatch; a pool error or no dispatcher refuses.
      assert.equal(proxyPoolFailure({ proxyPool: 'corp', dispatcher: {} }), undefined);
      assert.equal(proxyPoolFailure({}), undefined);
      assert.match(
        proxyPoolFailure({ proxyPool: 'corp', proxyError: 'Proxy pool "corp" cannot be applied: no http entry.' }) ??
          '',
        /cannot be applied/,
      );
      assert.match(proxyPoolFailure({ proxyPool: 'corp' }) ?? '', /no usable proxy was resolved/);
    } finally {
      closeDatabase(db);
    }
  });

  it('carries operator records through backup into a fresh installation', async () => {
    const first = setup();
    let backup: unknown;
    try {
      await post(first.app, '/v1/proxy-pools', {
        id: 'corp',
        proxies: ['http://user:secret-password@proxy.example:8080'],
      });
      await post(first.app, '/v1/tunnels', { id: 'edge', token: 'cf-tunnel-token' });
      recordUsage(first.db, {
        requestId: 'backup-usage',
        at: new Date().toISOString(),
        providerId: 'test',
        model: 'test-model',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 3,
        completionTokens: 2,
        totalTokens: 5,
      });
      first.db
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('custom.backup-setting', JSON.stringify({ kept: true }), new Date().toISOString());
      const exported = await post(first.app, '/v1/backup/export', { passphrase: 'long-passphrase' });
      assert.equal(exported.status, 200);
      const body = await json(exported);
      backup = body.backup;
      const sections = body.sections as { operatorRecords: number; usage: number };
      assert.equal(sections.operatorRecords, 2);
      assert.equal(sections.usage, 1);
    } finally {
      closeDatabase(first.db);
    }

    // A different installation key: the payload must still restore, so the backup carries records
    // opened rather than the first installation's seals.
    const db = openDatabase(':memory:');
    migrate(db);
    const vault = new CredentialVault(Buffer.alloc(32, 9), 'other');
    const app = createApp(
      { logErrors: false },
      { db, vault, registry: createProviderRegistry(), requireApiKey: false },
    );
    try {
      const imported = await post(app, '/v1/backup/import', { passphrase: 'long-passphrase', backup });
      assert.equal(imported.status, 200);
      const result = await json(imported);
      const restoredSections = result.sections as { operatorRecords: number; usage: number };
      assert.equal(restoredSections.operatorRecords, 2);
      assert.equal(restoredSections.usage, 1);
      const restoredUsage = db.prepare('SELECT COUNT(*) AS n FROM usage WHERE request_id = ?').get('backup-usage') as {
        n: number;
      };
      assert.equal(restoredUsage.n, 1);
      const restoredSetting = db.prepare('SELECT value FROM settings WHERE key = ?').get('custom.backup-setting') as {
        value: string;
      };
      assert.deepEqual(JSON.parse(restoredSetting.value), { kept: true });

      const pools = (await json(await app.request('http://localhost/v1/proxy-pools'))).data as Array<{
        proxies: string[];
      }>;
      assert.equal(pools.length, 1);
      assert.deepEqual(pools[0]?.proxies, ['http://***:***@proxy.example:8080']);
      const tunnels = (await json(await app.request('http://localhost/v1/tunnels'))).data as Array<{
        hasToken: boolean;
      }>;
      assert.equal(tunnels.length, 1);
      assert.equal(tunnels[0]?.hasToken, true);
    } finally {
      closeDatabase(db);
    }
  });
});
