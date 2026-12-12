import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { CredentialVault, createConnection } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { saveOperatorRecord } from '../src/operator-stores.ts';
import { buildRouterFromConnections } from '../src/router.ts';

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const registry = createProviderRegistry();
  return { db, vault, registry };
}

describe('routing from saved connections', () => {
  it('routes catalogued and unlisted models through the saved credential', () => {
    const { db, vault, registry } = setup();
    try {
      const id = 'conn_test_openai';
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'work', priority: 1 },
        {
          credential: vault.seal(id, { apiKey: 'sk-test' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
        },
        id,
      );
      const router = buildRouterFromConnections(db, vault, registry);
      const exact = router.resolve('openai/gpt-4o');
      assert.equal(exact?.providerId, 'openai');
      assert.equal(exact?.apiKey, 'sk-test');
      assert.equal(exact?.upstreamModel, 'gpt-4o');
      assert.equal(router.resolve('gpt-4o')?.providerId, 'openai');
      assert.equal(router.resolve('some-unlisted-model')?.providerId, 'openai');
    } finally {
      closeDatabase(db);
    }
  });

  it('skips disabled connections and unreadable credentials', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'groq', authType: 'api-key', label: 'off', enabled: false },
        { credential: vault.seal('conn_off', { apiKey: 'gsk' }) },
        'conn_off',
      );
      createConnection(
        db,
        { providerId: 'mistral', authType: 'api-key', label: 'corrupt' },
        { credential: 'not-a-sealed-value' },
        'conn_corrupt',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.models().length, 0);
      assert.equal(router.resolve('llama-3.3-70b-versatile'), undefined);
    } finally {
      closeDatabase(db);
    }
  });

  it('orders providers by priority', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'openrouter', authType: 'api-key', label: 'second', priority: 5 },
        { credential: vault.seal('conn_second', { apiKey: 'sk-or' }) },
        'conn_second',
      );
      createConnection(
        db,
        { providerId: 'deepseek', authType: 'api-key', label: 'first', priority: 1 },
        { credential: vault.seal('conn_first', { apiKey: 'sk-ds' }) },
        'conn_first',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      const fallback = router.resolve('anything');
      assert.ok(fallback);
      assert.equal(fallback.providerId, 'deepseek');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('proxy-pool routing', () => {
  function connection(db: ReturnType<typeof openDatabase>, vault: CredentialVault, id: string, proxyPool: string) {
    createConnection(
      db,
      { providerId: 'openai', authType: 'api-key', label: id, priority: 1 },
      {
        credential: vault.seal(id, { apiKey: 'sk-test' }),
        probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
        proxyPool,
      },
      id,
    );
  }

  it('resolves an HTTP proxy dispatcher for a connection that names a pool', () => {
    const { db, vault, registry } = setup();
    try {
      saveOperatorRecord(db, vault, 'proxyPools', {
        id: 'corp',
        proxies: ['http://proxy.example:8080'],
      });
      connection(db, vault, 'conn_pooled', 'corp');
      const router = buildRouterFromConnections(db, vault, registry);
      const target = router.resolve('openai/gpt-4o');
      assert.equal(target?.proxyPool, 'corp');
      assert.ok(target?.dispatcher, 'an HTTP proxy resolves to a dispatcher');
      assert.equal(target?.proxyError, undefined);
    } finally {
      closeDatabase(db);
    }
  });

  it('carries a clear error for a missing or SOCKS-only pool', () => {
    const missingCase = setup();
    try {
      connection(missingCase.db, missingCase.vault, 'conn_ghost', 'ghost');
      const missing = buildRouterFromConnections(missingCase.db, missingCase.vault, missingCase.registry).resolve(
        'openai/gpt-4o',
      );
      assert.match(missing?.proxyError ?? '', /does not exist/);
      assert.equal(missing?.dispatcher, undefined);
    } finally {
      closeDatabase(missingCase.db);
    }

    const socksCase = setup();
    try {
      saveOperatorRecord(socksCase.db, socksCase.vault, 'proxyPools', {
        id: 'socks',
        proxies: ['socks5://socks.example:1080'],
      });
      connection(socksCase.db, socksCase.vault, 'conn_socks', 'socks');
      const socks = buildRouterFromConnections(socksCase.db, socksCase.vault, socksCase.registry).resolve(
        'openai/gpt-4o',
      );
      assert.match(socks?.proxyError ?? '', /cannot be applied/);
      assert.equal(socks?.dispatcher, undefined);
    } finally {
      closeDatabase(socksCase.db);
    }
  });
});
