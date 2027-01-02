import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { CredentialVault, createConnection } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { saveOperatorRecord } from '../src/operator-stores.ts';
import { buildRouterFromConnections } from '../src/router.ts';
import { writeJsonSetting } from '../src/v4.ts';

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

  it('registers an enabled router virtual model against its brain and roles', () => {
    const { db, vault, registry } = setup();
    try {
      const id = 'conn_virtual';
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'work' },
        {
          credential: vault.seal(id, { apiKey: 'sk-test' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
        },
        id,
      );
      const target = { connectionId: id, upstreamModelId: 'gpt-4o', priority: 0, enabled: true };
      writeJsonSetting(db, 'v4.virtual-models', [
        {
          id: 'oh/auto',
          name: 'Auto',
          enabled: true,
          strategy: 'router',
          targets: [],
          brain: { targets: [target], maxTokens: 256 },
          roles: [
            { id: 'main', label: 'Main', description: 'General.', enabled: true, targets: [target] },
            { id: 'coder', label: 'Coder', description: 'Code.', enabled: false, targets: [target] },
          ],
          defaultRole: 'main',
          digestMaxChars: 6000,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('oh/auto')?.providerId, 'auto');
      assert.ok(router.models().includes('oh/auto'));

      // Disabled or brain-less models stay out of `/v1/models` and cannot be called.
      writeJsonSetting(db, 'v4.virtual-models', [
        {
          id: 'oh/auto',
          name: 'Auto',
          enabled: false,
          strategy: 'router',
          targets: [],
          brain: { targets: [target], maxTokens: 256 },
          roles: [{ id: 'main', label: 'Main', description: '', enabled: true, targets: [target] }],
        },
      ]);
      const disabled = buildRouterFromConnections(db, vault, registry);
      // A disabled virtual model is not registered; the global `*` fallback may still claim the id,
      // but it must not resolve as the auto router.
      assert.notEqual(disabled.resolve('oh/auto')?.providerId, 'auto');
    } finally {
      closeDatabase(db);
    }
  });

  it('registers a phase virtual model with hidden plan/execute aliases', () => {
    const { db, vault, registry } = setup();
    try {
      const id = 'conn_phase';
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'work' },
        {
          credential: vault.seal(id, { apiKey: 'sk-test' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
        },
        id,
      );
      const target = { connectionId: id, upstreamModelId: 'gpt-4o', priority: 0, enabled: true };
      writeJsonSetting(db, 'v4.virtual-models', [
        {
          id: 'oh/planexec',
          name: 'Plan / execute',
          enabled: true,
          strategy: 'phase',
          targets: [],
          phases: { plan: [target], execute: [target] },
          defaultPhase: 'execute',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('oh/planexec')?.providerId, 'phase');
      assert.equal(router.resolve('oh/planexec:plan')?.providerId, 'phase');
      assert.equal(router.resolve('oh/planexec:execute')?.providerId, 'phase');
      // Suffixes are public aliases, not extra model rows.
      assert.ok(router.models().includes('oh/planexec'));
      assert.equal(router.models().includes('oh/planexec:plan'), false);
    } finally {
      closeDatabase(db);
    }
  });

  it('repairs a v4 site origin against the manifest API base', () => {
    const { db, vault, registry } = setup();
    try {
      // These are the endpoints the 4.x import copied verbatim. v5 appends only the wire path, so
      // using them reached `/chat/completions` on the site host: APISIX 404 JSON or a Vercel HTML page.
      createConnection(
        db,
        { providerId: 'kilocode', authType: 'oauth', label: 'kilo', priority: 1 },
        {
          endpoint: 'https://api.kilo.ai',
          credential: vault.seal('conn_kilo', { type: 'oauth', accessToken: 'kilo-token' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['kilo-test-model'], latencyMs: 1 },
        },
        'conn_kilo',
      );
      createConnection(
        db,
        { providerId: 'zcode', authType: 'oauth', label: 'zcode', priority: 2 },
        {
          endpoint: 'https://zcode.z.ai',
          credential: vault.seal('conn_zcode', { type: 'oauth', accessToken: 'zcode-token' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['zcode-test-model'], latencyMs: 1 },
        },
        'conn_zcode',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('kilocode/kilo-test-model')?.baseUrl, 'https://api.kilo.ai/api/openrouter');
      assert.equal(
        router.resolve('zcode/zcode-test-model')?.baseUrl,
        'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1',
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps a custom endpoint on another origin', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'openrouter', authType: 'api-key', label: 'proxy' },
        {
          endpoint: 'https://proxy.example.com/v1',
          credential: vault.seal('conn_proxy_or', { apiKey: 'sk-or' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['openai/gpt-4o'], latencyMs: 1 },
        },
        'conn_proxy_or',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('openrouter/openai/gpt-4o')?.baseUrl, 'https://proxy.example.com/v1');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('bare id ownership by provider prefix', () => {
  it('gives `nvidia/nemotron-…` to the nvidia connection, not to a relay that listed it first', () => {
    const { db, vault, registry } = setup();
    try {
      // A relay connection created first (lower priority, earlier row) lists the upstream id too.
      createConnection(
        db,
        { providerId: 'anyrouter', authType: 'api-key', label: 'relay', priority: 0 },
        {
          credential: vault.seal('conn_relay', { apiKey: 'sk-relay' }),
          probe: {
            verifiedAt: new Date().toISOString(),
            models: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
            latencyMs: 1,
          },
        },
        'conn_relay',
      );
      createConnection(
        db,
        { providerId: 'nvidia', authType: 'api-key', label: 'main', priority: 1 },
        {
          credential: vault.seal('conn_nv', { apiKey: 'nvapi-test' }),
          probe: {
            verifiedAt: new Date().toISOString(),
            models: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
            latencyMs: 1,
          },
        },
        'conn_nv',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      const bare = router.resolve('nvidia/nemotron-3.5-lightning-30b-a3b');
      assert.equal(bare?.providerId, 'nvidia');
      assert.equal(bare?.connectionId, 'conn_nv');
      // The relay's own qualified route is untouched and still reachable by its provider prefix.
      const relay = router.resolve('anyrouter/nvidia/nemotron-3.5-lightning-30b-a3b');
      assert.equal(relay?.providerId, 'anyrouter');
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps the relay claim when the prefix provider is not connected', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'anyrouter', authType: 'api-key', label: 'relay', priority: 0 },
        {
          credential: vault.seal('conn_relay', { apiKey: 'sk-relay' }),
          probe: {
            verifiedAt: new Date().toISOString(),
            models: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
            latencyMs: 1,
          },
        },
        'conn_relay',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('nvidia/nemotron-3.5-lightning-30b-a3b')?.providerId, 'anyrouter');
    } finally {
      closeDatabase(db);
    }
  });

  it('applies the same rule to any provider prefix (qwen/… goes to the qwen connection)', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'kilocode', authType: 'api-key', label: 'relay', priority: 0 },
        {
          credential: vault.seal('conn_kilo', { apiKey: 'sk-kilo' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['qwen/qwen4-35b-a3b'], latencyMs: 1 },
        },
        'conn_kilo',
      );
      createConnection(
        db,
        { providerId: 'qwen', authType: 'api-key', label: 'main', priority: 1 },
        {
          credential: vault.seal('conn_qwen', { apiKey: 'sk-qwen' }),
          probe: { verifiedAt: new Date().toISOString(), models: ['qwen/qwen4-35b-a3b'], latencyMs: 1 },
        },
        'conn_qwen',
      );
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('qwen/qwen4-35b-a3b')?.providerId, 'qwen');
      assert.equal(router.resolve('kilocode/qwen/qwen4-35b-a3b')?.providerId, 'kilocode');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('account strategy from saved settings', () => {
  function twoAccounts(db: ReturnType<typeof openDatabase>, vault: CredentialVault) {
    createConnection(
      db,
      { providerId: 'openai', authType: 'api-key', label: 'first', priority: 1 },
      {
        credential: vault.seal('conn_a', { apiKey: 'sk-a' }),
        probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
      },
      'conn_a',
    );
    createConnection(
      db,
      { providerId: 'openai', authType: 'api-key', label: 'second', priority: 1 },
      {
        credential: vault.seal('conn_b', { apiKey: 'sk-b' }),
        probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 1 },
      },
      'conn_b',
    );
  }

  it('keeps the first account by priority when no strategy is saved', () => {
    const { db, vault, registry } = setup();
    try {
      twoAccounts(db, vault);
      const router = buildRouterFromConnections(db, vault, registry);
      assert.deepEqual(
        [0, 1, 2].map(() => router.resolve('gpt-4o')?.connectionId),
        ['conn_a', 'conn_a', 'conn_a'],
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('reads the saved round-robin strategy and takes turns across equal-priority accounts', () => {
    const { db, vault, registry } = setup();
    try {
      twoAccounts(db, vault);
      writeJsonSetting(db, 'v4.strategy.openai', 'round-robin');
      const router = buildRouterFromConnections(db, vault, registry);
      const picks = [0, 1, 2, 3].map(() => router.resolve('gpt-4o')?.connectionId);
      assert.deepEqual(picks, ['conn_a', 'conn_b', 'conn_a', 'conn_b']);
    } finally {
      closeDatabase(db);
    }
  });

  it('prefers the lower priority number regardless of the strategy', () => {
    const { db, vault, registry } = setup();
    try {
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'later', priority: 5 },
        { credential: vault.seal('conn_late', { apiKey: 'sk-a' }) },
        'conn_late',
      );
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'leader', priority: 1 },
        { credential: vault.seal('conn_lead', { apiKey: 'sk-b' }) },
        'conn_lead',
      );
      writeJsonSetting(db, 'v4.strategy.openai', 'round-robin');
      const router = buildRouterFromConnections(db, vault, registry);
      assert.deepEqual(
        [0, 1, 2].map(() => router.resolve('gpt-4o')?.connectionId),
        ['conn_lead', 'conn_lead', 'conn_lead'],
      );
    } finally {
      closeDatabase(db);
    }
  });
});
