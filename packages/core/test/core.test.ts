import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createKek } from '@omnihilbras/crypto';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import {
  appendSpend,
  boundCredentialFields,
  CredentialVault,
  connectionNameTaken,
  createApiKey,
  createConnection,
  credentialEndpointHash,
  deleteConnection,
  evaluateBudget,
  findApiKeyBySecret,
  hashApiKey,
  listApiKeys,
  listConnections,
  listUsage,
  openConnectionCredential,
  recordUsage,
  revokeApiKey,
  setConnectionEnabled,
  spendSince,
  uniqueConnectionName,
  usageTotal,
} from '../src/index.ts';

function database() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

describe('api keys', () => {
  it('creates, finds, lists and revokes a key', () => {
    const db = database();
    try {
      const created = createApiKey(db, { name: 'test', budgetMicroUsd: 500 });
      assert.ok(created.secret.startsWith('oh_'));
      assert.equal(created.key.prefix, created.secret.slice(0, 8));
      assert.notEqual(hashApiKey(created.secret), created.secret);

      const found = findApiKeyBySecret(db, created.secret);
      assert.equal(found?.id, created.key.id);
      assert.equal(findApiKeyBySecret(db, 'oh_wrong'), undefined);
      assert.equal(listApiKeys(db).length, 1);

      assert.equal(revokeApiKey(db, created.key.id), true);
      assert.equal(findApiKeyBySecret(db, created.secret), undefined);
      assert.equal(revokeApiKey(db, created.key.id), false);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('connections', () => {
  it('stores opaque data and toggles/deletes', () => {
    const db = database();
    try {
      const connection = createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'primary' },
        { credential: 'sealed-blob' },
      );
      assert.equal(connection.providerId, 'openai');
      assert.equal(connection.enabled, true);
      assert.equal((connection as { credential?: string }).credential, 'sealed-blob');
      assert.equal(listConnections(db).length, 1);
      assert.equal(setConnectionEnabled(db, connection.id, false), true);
      assert.equal(listConnections(db)[0]?.enabled, false);
      assert.equal(deleteConnection(db, connection.id), true);
      assert.equal(listConnections(db).length, 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('tells duplicate account names apart, per provider and ignoring case', () => {
    const db = database();
    try {
      const first = createConnection(db, { providerId: 'openai', authType: 'api-key', label: 'work' }, {}, 'acct-1');
      createConnection(db, { providerId: 'groq', authType: 'api-key', label: 'work' }, {}, 'acct-2');

      assert.equal(connectionNameTaken(db, 'openai', 'work'), true);
      assert.equal(connectionNameTaken(db, 'openai', 'WORK'), true);
      assert.equal(connectionNameTaken(db, 'openai', '  work  '), true, 'surrounding space is not a different name');
      assert.equal(connectionNameTaken(db, 'openai', 'work', first.id), false, 'an edit keeps its own name');
      assert.equal(connectionNameTaken(db, 'openai', 'personal'), false);
      assert.equal(connectionNameTaken(db, 'groq', 'work'), true, 'another provider is checked on its own rows');
      assert.equal(connectionNameTaken(db, 'groq', 'work', 'acct-2'), false);

      assert.equal(uniqueConnectionName(db, 'openai', 'work', first.id), 'work');
      assert.equal(uniqueConnectionName(db, 'openai', 'work'), 'work (2)');
      createConnection(db, { providerId: 'openai', authType: 'api-key', label: 'work (2)' }, {}, 'acct-3');
      assert.equal(uniqueConnectionName(db, 'openai', 'work'), 'work (3)');
      assert.equal(uniqueConnectionName(db, 'groq', 'work'), 'work (2)');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('usage', () => {
  it('records one row per request id and lists/totals it', () => {
    const db = database();
    try {
      const at = new Date().toISOString();
      const base = {
        at,
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      };
      recordUsage(db, { ...base, requestId: 'r1', costMicroUsd: 100 });
      recordUsage(db, { ...base, requestId: 'r1', costMicroUsd: 100 });
      recordUsage(db, { ...base, requestId: 'r2', costMicroUsd: 50 });
      assert.equal(listUsage(db, { limit: 10 }).length, 2);
      assert.equal(usageTotal(db, {}).requests, 2);
      assert.equal(usageTotal(db, {}).tokens, 30);
      assert.equal(usageTotal(db, {}).costMicroUsd, 150);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('spend and budgets', () => {
  it('refuses a key at its monthly budget and allows below it', () => {
    const db = database();
    try {
      const created = createApiKey(db, { name: 'budgeted', budgetMicroUsd: 1000 });
      const at = new Date();
      appendSpend(db, { apiKeyId: created.key.id, amountMicroUsd: 600, kind: 'settle' });
      appendSpend(db, { apiKeyId: created.key.id, amountMicroUsd: 100, kind: 'settle' });
      assert.equal(spendSince(db, `${at.toISOString().slice(0, 7)}-01`, created.key.id), 700);
      const allowed = evaluateBudget(db, created.key.id, at);
      assert.equal(allowed.allowed, true);
      assert.equal(allowed.limitMicroUsd, 1000);

      appendSpend(db, { apiKeyId: created.key.id, amountMicroUsd: 400, kind: 'settle' });
      const denied = evaluateBudget(db, created.key.id, at);
      assert.equal(denied.allowed, false);
      assert.equal(denied.spentMicroUsd, 1100);
    } finally {
      closeDatabase(db);
    }
  });

  it('rejects a negative spend amount', () => {
    const db = database();
    try {
      assert.throws(() => appendSpend(db, { amountMicroUsd: -1, kind: 'settle' }));
    } finally {
      closeDatabase(db);
    }
  });

  it('settles a priced usage row into the spend ledger exactly once', () => {
    const db = database();
    try {
      const created = createApiKey(db, { name: 'settled', budgetMicroUsd: 1_000 });
      const at = new Date().toISOString();
      const base = {
        at,
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      };
      recordUsage(db, { ...base, requestId: 'settle-1', apiKeyId: created.key.id, costMicroUsd: 600 });
      // Replaying the same request id neither duplicates usage nor charges twice.
      recordUsage(db, { ...base, requestId: 'settle-1', apiKeyId: created.key.id, costMicroUsd: 600 });
      recordUsage(db, { ...base, requestId: 'settle-2', apiKeyId: created.key.id, costMicroUsd: 500 });
      const rows = db
        .prepare('SELECT amount_micro_usd, kind, ref FROM spend_entries ORDER BY id')
        .all() as unknown as Array<{ amount_micro_usd: number; kind: string; ref: string }>;
      assert.equal(rows.length, 2);
      assert.deepEqual(
        rows.map((row) => [row.ref, row.kind, row.amount_micro_usd]),
        [
          ['settle-1', 'usage', 600],
          ['settle-2', 'usage', 500],
        ],
      );
      const denied = evaluateBudget(db, created.key.id, new Date());
      assert.equal(denied.allowed, false);
      assert.equal(denied.spentMicroUsd, 1100);
    } finally {
      closeDatabase(db);
    }
  });

  it('honors the stored budget period', () => {
    const db = database();
    try {
      const created = createApiKey(db, { name: 'periodic', budgetMicroUsd: 1_000 });
      const at = new Date();
      appendSpend(db, { apiKeyId: created.key.id, amountMicroUsd: 2_000, kind: 'settle' });
      db.prepare('UPDATE api_keys SET budget_period = ? WHERE id = ?').run('day', created.key.id);
      assert.equal(evaluateBudget(db, created.key.id, at).allowed, false);
      db.prepare('UPDATE api_keys SET budget_period = ? WHERE id = ?').run('total', created.key.id);
      assert.equal(evaluateBudget(db, created.key.id, at).allowed, false);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('credential vault', () => {
  it('seals and opens a credential bound to its record id', async () => {
    const kek = await createKek('vault-passphrase', { algorithm: 'scrypt' });
    const vault = new CredentialVault(kek.key, 'kek-1');
    const sealed = vault.seal('conn-1', { apiKey: 'sk-test' });
    assert.ok(!sealed.includes('sk-test'));
    assert.deepEqual(vault.open('conn-1', sealed), { apiKey: 'sk-test' });
    assert.throws(() => vault.open('conn-2', sealed));
  });

  it('binds a sealed connection credential to its endpoint', async () => {
    const kek = await createKek('vault-passphrase', { algorithm: 'scrypt' });
    const vault = new CredentialVault(kek.key, 'kek-1');
    const bound = boundCredentialFields(vault, 'conn-1', 'https://api.example/v1', { apiKey: 'sk-test' });
    assert.equal(bound.credentialEndpointHash, credentialEndpointHash('https://api.example/v1'));
    assert.equal(credentialEndpointHash('https://api.example/v1/'), credentialEndpointHash('https://api.example/v1'));

    // Opens for the endpoint it was saved for.
    assert.deepEqual(
      openConnectionCredential(vault, 'conn-1', bound.credential, {
        endpoint: 'https://api.example/v1',
        endpointHash: bound.credentialEndpointHash,
      }),
      { apiKey: 'sk-test' },
    );
    // Re-pointing the endpoint without re-sealing makes the credential unavailable.
    assert.equal(
      openConnectionCredential(vault, 'conn-1', bound.credential, {
        endpoint: 'https://evil.example/v1',
        endpointHash: bound.credentialEndpointHash,
      }),
      undefined,
    );
    // Legacy rows without a hash still open (the binding is written on the next save).
    assert.deepEqual(
      openConnectionCredential(vault, 'conn-1', bound.credential, { endpoint: 'https://evil.example/v1' }),
      { apiKey: 'sk-test' },
    );
  });
});
