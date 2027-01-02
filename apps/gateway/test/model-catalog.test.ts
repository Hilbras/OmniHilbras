import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey, createConnection } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { normalizeModelCatalog, readModelCatalog, writeModelCatalog } from '../src/model-catalog.ts';
import { buildRouterFromConnections } from '../src/router.ts';
import { writeJsonSetting } from '../src/v4.ts';

const auth = (secret: string) => ({ authorization: `Bearer ${secret}` });

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const registry = createProviderRegistry();
  const owner = createApiKey(db, { name: 'owner', role: 'owner' });
  const operator = createApiKey(db, { name: 'operator', role: 'operator' });
  const id = 'conn_cat_openai';
  createConnection(
    db,
    { providerId: 'openai', authType: 'api-key', label: 'work', priority: 1 },
    {
      credential: vault.seal(id, { apiKey: 'sk-test' }),
      probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o', 'gpt-4o-mini', 'gpt-3.5'], latencyMs: 1 },
    },
    id,
  );
  const router = buildRouterFromConnections(db, vault, registry);
  const app = createApp({ logErrors: false }, { db, requireApiKey: true, router, registry });
  return { db, app, owner, operator, router, vault, registry };
}

describe('model catalog store', () => {
  it('accepts a valid catalog and refuses malformed documents', () => {
    const valid = normalizeModelCatalog({
      aliases: [{ alias: 'fast', target: 'openai/gpt-4o-mini', name: 'Fast' }],
      custom: [
        {
          id: 'my/model',
          target: 'openai/gpt-4o',
          name: 'My Model',
          capabilities: ['chat', 'streaming', 'tools'],
          contextLength: 42000,
          inputModalities: ['text', 'image'],
        },
      ],
      disabled: ['gpt-3.5', 'gpt-3.5'],
    });
    assert.equal(valid.ok, true);
    if (!valid.ok) return;
    assert.deepEqual(valid.catalog.disabled, ['gpt-3.5']);

    assert.equal(normalizeModelCatalog(null).ok, false);
    assert.equal(normalizeModelCatalog({ aliases: 'nope' }).ok, false);
    assert.equal(normalizeModelCatalog({ aliases: [{ alias: 'x', target: '' }] }).ok, false);
    assert.equal(normalizeModelCatalog({ aliases: [{ alias: 'x', target: 'x' }] }).ok, false);
    assert.equal(
      normalizeModelCatalog({ aliases: [{ alias: 'x', target: 'a' }], custom: [{ id: 'x', target: 'b' }] }).ok,
      false,
    );
    assert.equal(normalizeModelCatalog({ custom: [{ id: 'x', target: 'a', capabilities: ['telepathy'] }] }).ok, false);
    assert.equal(normalizeModelCatalog({ custom: [{ id: 'x', target: 'a', contextLength: -1 }] }).ok, false);
    assert.equal(normalizeModelCatalog({ disabled: [''] }).ok, false);
  });

  it('drops malformed entries already stored instead of failing every read', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    try {
      writeJsonSetting(db, 'v4.model-catalog', {
        aliases: [
          { alias: 'ok', target: 'a' },
          { alias: '', target: 'b' },
          { alias: 'same', target: 'same' },
        ],
        custom: [{ id: 'ok', target: 'a' }],
        disabled: ['a', 42, 'a'],
      });
      const catalog = readModelCatalog(db);
      assert.deepEqual(catalog.aliases, [{ alias: 'ok', target: 'a' }]);
      assert.deepEqual(catalog.custom, [{ id: 'ok', target: 'a' }]);
      assert.deepEqual(catalog.disabled, ['a']);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('model catalog routing and endpoints', () => {
  it('resolves aliases and custom ids and hides disabled routes', () => {
    const { db, vault, registry } = setup();
    try {
      writeModelCatalog(db, {
        aliases: [{ alias: 'fast', target: 'openai/gpt-4o-mini', name: 'Fast' }],
        custom: [{ id: 'my/model', target: 'openai/gpt-4o', name: 'My Model', capabilities: ['chat', 'tools'] }],
        disabled: ['gpt-3.5'],
      });
      const router = buildRouterFromConnections(db, vault, registry);
      assert.equal(router.resolve('fast')?.upstreamModel, 'gpt-4o-mini');
      assert.equal(router.resolve('fast')?.providerId, 'openai');
      assert.equal(router.resolve('my/model')?.upstreamModel, 'gpt-4o');
      // Disabled ids resolve to nothing even though the provider is a wildcard pass-through.
      assert.equal(router.resolve('gpt-3.5'), undefined);
      assert.equal(router.resolve('openai/gpt-3.5'), undefined);
      assert.equal(router.models().includes('gpt-3.5'), false);
      // A healthy model and its route are untouched.
      assert.equal(router.resolve('gpt-4o')?.upstreamModel, 'gpt-4o');
    } finally {
      closeDatabase(db);
    }
  });

  it('lists aliases and custom models with their overlay in /v1/models', async () => {
    const { db, owner, vault, registry } = setup();
    try {
      writeModelCatalog(db, {
        aliases: [{ alias: 'fast', target: 'openai/gpt-4o-mini', name: 'Fast' }],
        custom: [
          {
            id: 'my/model',
            target: 'openai/gpt-4o',
            name: 'My Model',
            capabilities: ['chat', 'streaming', 'tools', 'reasoning'],
            contextLength: 42000,
            inputModalities: ['text', 'image'],
          },
        ],
        disabled: ['gpt-3.5'],
      });
      const router = buildRouterFromConnections(db, vault, registry);
      const fresh = createApp({ logErrors: false }, { db, requireApiKey: true, router, registry });
      const response = await fresh.request('http://localhost/v1/models', { headers: auth(owner.secret) });
      assert.equal(response.status, 200);
      const json = (await response.json()) as { data: Array<Record<string, unknown>> };
      const ids = json.data.map((entry) => entry.id);
      assert.equal(ids.includes('fast'), true);
      assert.equal(ids.includes('my/model'), true);
      assert.equal(ids.includes('gpt-3.5'), false);

      const fast = json.data.find((entry) => entry.id === 'fast');
      assert.equal(fast?.name, 'Fast');
      assert.equal(fast?.alias_of, 'openai/gpt-4o-mini');

      const custom = json.data.find((entry) => entry.id === 'my/model');
      assert.ok(custom);
      assert.equal(custom.name, 'My Model');
      assert.equal(custom.custom, true);
      assert.equal(custom.context_length, 42000);
      assert.deepEqual(custom.capabilities, ['chat', 'streaming', 'tools', 'reasoning']);
      assert.deepEqual((custom.architecture as { input_modalities: string[] }).input_modalities, ['text', 'image']);
    } finally {
      closeDatabase(db);
    }
  });

  it('serves rich model info for the list and one id', async () => {
    const { db, owner, vault, registry } = setup();
    try {
      writeModelCatalog(db, {
        aliases: [{ alias: 'fast', target: 'openai/gpt-4o-mini' }],
        custom: [],
        disabled: ['gpt-3.5'],
      });
      const router = buildRouterFromConnections(db, vault, registry);
      const fresh = createApp({ logErrors: false }, { db, requireApiKey: true, router, registry });

      const list = await fresh.request('http://localhost/v1/models/info', { headers: auth(owner.secret) });
      assert.equal(list.status, 200);
      const listJson = (await list.json()) as { object: string; data: Array<Record<string, unknown>> };
      assert.equal(listJson.object, 'list');
      const info = listJson.data.find((entry) => entry.id === 'fast');
      assert.equal(info?.provider, 'openai');
      assert.equal(info?.connection, 'conn_cat_openai');
      assert.deepEqual(info?.availability, { cooling: false });

      const one = await fresh.request('http://localhost/v1/models/info/openai/gpt-4o', {
        headers: auth(owner.secret),
      });
      assert.equal(one.status, 200);
      const oneJson = (await one.json()) as { id: string; provider: string; object: string };
      assert.equal(oneJson.id, 'openai/gpt-4o');
      assert.equal(oneJson.provider, 'openai');
      assert.equal(oneJson.object, 'model');

      const missing = await fresh.request('http://localhost/v1/models/info/ghost/model', {
        headers: auth(owner.secret),
      });
      assert.equal(missing.status, 404);
    } finally {
      closeDatabase(db);
    }
  });

  it('reads and replaces the catalog over HTTP with owner-only access', async () => {
    const { db, app, owner, operator } = setup();
    try {
      const denied = await app.request('http://localhost/v1/models/catalog', { headers: auth(operator.secret) });
      assert.equal(denied.status, 403);

      const empty = await app.request('http://localhost/v1/models/catalog', { headers: auth(owner.secret) });
      assert.equal(empty.status, 200);
      assert.deepEqual(await empty.json(), { object: 'catalog', aliases: [], custom: [], disabled: [] });

      const put = await app.request('http://localhost/v1/models/catalog', {
        method: 'PUT',
        headers: { ...auth(owner.secret), 'content-type': 'application/json' },
        body: JSON.stringify({
          aliases: [{ alias: 'fast', target: 'openai/gpt-4o-mini' }],
          custom: [],
          disabled: ['gpt-3.5'],
        }),
      });
      assert.equal(put.status, 200);
      const saved = readModelCatalog(db);
      assert.equal(saved.aliases[0]?.alias, 'fast');
      assert.deepEqual(saved.disabled, ['gpt-3.5']);

      const invalid = await app.request('http://localhost/v1/models/catalog', {
        method: 'PUT',
        headers: { ...auth(owner.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ aliases: [{ alias: 'x', target: '' }] }),
      });
      assert.equal(invalid.status, 400);
      assert.equal(readModelCatalog(db).aliases[0]?.alias, 'fast');
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses a chat request for a disabled model', async () => {
    const { db, owner, vault, registry } = setup();
    try {
      writeModelCatalog(db, {
        aliases: [],
        custom: [],
        disabled: ['gpt-3.5'],
      });
      const router = buildRouterFromConnections(db, vault, registry);
      const app = createApp({ logErrors: false }, { db, requireApiKey: true, router, registry });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { ...auth(owner.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-3.5', messages: [{ role: 'user', content: 'hi' }] }),
      });
      assert.equal(response.status, 404);
    } finally {
      closeDatabase(db);
    }
  });
});
