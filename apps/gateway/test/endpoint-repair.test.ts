import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createConnection, listConnections } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { repairConnectionEndpoints } from '../src/endpoint-repair.ts';

describe('legacy endpoint repair', () => {
  it('rewrites a v4 site origin, keeps a custom endpoint, and is idempotent', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    try {
      const registry = createProviderRegistry();
      createConnection(
        db,
        { providerId: 'kilocode', authType: 'oauth', label: 'kilo' },
        { endpoint: 'https://api.kilo.ai' },
        'conn_kilo',
      );
      createConnection(
        db,
        { providerId: 'openrouter', authType: 'api-key', label: 'proxy' },
        { endpoint: 'https://proxy.example.com/v1' },
        'conn_proxy',
      );

      assert.equal(repairConnectionEndpoints(db, registry), 1);
      const rows = listConnections(db) as unknown as Array<{ id: string; endpoint?: string }>;
      assert.equal(rows.find((row) => row.id === 'conn_kilo')?.endpoint, 'https://api.kilo.ai/api/openrouter');
      assert.equal(rows.find((row) => row.id === 'conn_proxy')?.endpoint, 'https://proxy.example.com/v1');

      // Second boot: nothing left to rewrite.
      assert.equal(repairConnectionEndpoints(db, registry), 0);
    } finally {
      closeDatabase(db);
    }
  });
});
