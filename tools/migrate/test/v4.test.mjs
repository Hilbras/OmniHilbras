import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadOrCreateKeyfile, open as openSealed } from '../../../packages/crypto/src/index.ts';
import { openDatabase } from '../../../packages/state/src/index.ts';
import { hashApiKey, importV4 } from '../v4.mjs';

const AAD = Buffer.from('omnihilbras-credentials-v1');
let root;
let sourceDir;
let targetDir;

function writeV4() {
  mkdirSync(sourceDir, { recursive: true });
  const masterKey = randomBytes(32);
  writeFileSync(join(sourceDir, 'secrets.key'), `${masterKey.toString('base64')}\n`, { mode: 0o600 });

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(masterKey, salt, 32), iv);
  cipher.setAAD(AAD);
  const credential = { type: 'api-key', value: 'sk-v4-test' };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ conn1: credential }), 'utf8'), cipher.final()]);
  writeFileSync(
    join(sourceDir, 'secrets.enc'),
    JSON.stringify({
      version: 1,
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    }),
  );

  const now = new Date().toISOString();
  writeFileSync(
    join(sourceDir, 'connections.json'),
    JSON.stringify({
      version: 1,
      connections: [
        {
          id: 'conn1',
          providerId: 'openai',
          name: 'primary',
          endpoint: 'https://api.openai.com/v1',
          priority: 2,
          enabled: true,
          credentialType: 'api-key',
          email: 'owner@example.com',
          modelIds: ['gpt-4o'],
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  );

  writeFileSync(
    join(sourceDir, 'api-keys.json'),
    JSON.stringify({
      version: 1,
      requireApiKey: true,
      keys: [
        {
          id: 'key1',
          name: 'owner',
          prefix: 'ohk_test',
          keyHash: hashApiKey('ohk_test_secret'),
          enabled: true,
          role: 'owner',
          createdAt: now,
          updatedAt: now,
          requests: 0,
          budget: { monthlyUsd: 5 },
        },
      ],
    }),
  );
  writeFileSync(join(sourceDir, 'settings.json'), JSON.stringify({ gatewayPort: 20138 }));
}

describe('v4 migration', () => {
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'oh-v4-migrate-'));
    sourceDir = join(root, 'v4');
    targetDir = join(root, 'v5');
    writeV4();
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('imports connections, decrypted credentials and keys', () => {
    const result = importV4({ sourceDir, targetDir });
    assert.equal(result.connections, 1);
    assert.equal(result.keys, 1);
    assert.equal(result.credentials, 1);
    assert.equal(result.requireApiKey, true);

    const db = openDatabase(join(targetDir, 'state.db'));
    try {
      const connection = db.prepare('SELECT * FROM connections WHERE id = ?').get('conn1');
      assert.equal(connection.provider_id, 'openai');
      assert.equal(connection.label, 'primary');
      assert.equal(connection.auth_type, 'api-key');
      assert.equal(connection.account, 'owner@example.com');
      assert.equal(connection.priority, 2);

      const data = JSON.parse(connection.data);
      const keyfile = loadOrCreateKeyfile(join(targetDir, 'kek'));
      const credential = JSON.parse(openSealed(JSON.parse(data.credential), keyfile.key, 'conn1').toString('utf8'));
      assert.deepEqual(credential, { type: 'api-key', value: 'sk-v4-test' });

      const key = db.prepare('SELECT * FROM api_keys WHERE id = ?').get('key1');
      assert.equal(key.key_hash, createHash('sha256').update('ohk_test_secret').digest('hex'));
      assert.equal(key.role, 'owner');
      assert.equal(key.budget_micro_usd, 5_000_000);

      const enforced = db.prepare("SELECT value FROM settings WHERE key = 'requireApiKey'").get();
      assert.equal(JSON.parse(enforced.value), true);
    } finally {
      db.close();
    }
  });

  it('supports a dry run without writing', () => {
    const dryTarget = join(root, 'v5-dry');
    const result = importV4({ sourceDir, targetDir: dryTarget, dryRun: true });
    assert.equal(result.connections, 1);
    assert.equal(result.keys, 1);
    assert.equal(existsSync(join(dryTarget, 'state.db')), false);
  });

  it('rejects a malformed master key', () => {
    const bad = join(root, 'v4-bad');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'secrets.key'), Buffer.from('short').toString('base64'));
    writeFileSync(join(bad, 'secrets.enc'), '{}');
    writeFileSync(join(bad, 'connections.json'), '{"connections":[]}');
    assert.throws(() => importV4({ sourceDir: bad, targetDir: join(root, 'v5-bad') }), /32-byte/);
  });
});
