import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createKek, deriveKek, loadOrCreateKeyfile, open, openText, rewrap, seal } from '../src/index.ts';

describe('KDF', () => {
  it('derives a stable key from the recorded descriptor', async () => {
    const kek = await createKek('correct horse battery staple', { algorithm: 'scrypt' });
    assert.equal(kek.key.length, 32);
    assert.equal(kek.descriptor.algorithm, 'scrypt');
    const again = await deriveKek('correct horse battery staple', kek.descriptor);
    assert.deepEqual(again, kek.key);
  });

  it('rejects a wrong passphrase', async () => {
    const kek = await createKek('right', { algorithm: 'scrypt' });
    const wrong = await deriveKek('wrong', kek.descriptor);
    assert.notDeepEqual(wrong, kek.key);
  });

  it('uses the preferred KDF and re-derives it from the descriptor', async () => {
    const kek = await createKek('preferred');
    assert.ok(kek.descriptor.algorithm === 'argon2id' || kek.descriptor.algorithm === 'scrypt');
    const again = await deriveKek('preferred', kek.descriptor);
    assert.deepEqual(again, kek.key);
  });
});

describe('envelope', () => {
  it('round-trips a string and binds the record id', async () => {
    const kek = await createKek('pw', { algorithm: 'scrypt' });
    const sealed = seal('secret-value', kek.key, 'conn-1');
    assert.equal(openText(sealed, kek.key, 'conn-1'), 'secret-value');
    assert.throws(() => openText(sealed, kek.key, 'conn-2'));
  });

  it('rejects a wrong KEK and tampered ciphertext', async () => {
    const kek = await createKek('pw', { algorithm: 'scrypt' });
    const other = await createKek('other', { algorithm: 'scrypt' });
    const sealed = seal('x', kek.key, 'r1');
    assert.throws(() => open(sealed, other.key, 'r1'));
    const tampered = {
      ...sealed,
      payload: { ...sealed.payload, ciphertext: Buffer.from('tampered').toString('base64') },
    };
    assert.throws(() => open(tampered, kek.key, 'r1'));
  });

  it('re-wraps the DEK without changing the payload', async () => {
    const oldKek = await createKek('old', { algorithm: 'scrypt' });
    const newKek = await createKek('new', { algorithm: 'scrypt' });
    const sealed = seal('rotate-me', oldKek.key, 'r2', 'kek-1');
    const rotated = rewrap(sealed, oldKek.key, newKek.key, 'r2', 'kek-2');
    assert.equal(openText(rotated, newKek.key, 'r2'), 'rotate-me');
    assert.equal(rotated.keyId, 'kek-2');
    assert.throws(() => openText(rotated, oldKek.key, 'r2'));
  });
});

describe('keyfile', () => {
  let dir = '';

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'omnihilbras-keyfile-'));
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates a 0600 keyfile and reloads it', () => {
    const path = join(dir, 'kek');
    const created = loadOrCreateKeyfile(path);
    assert.equal(created.created, true);
    assert.equal(created.key.length, 32);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const loaded = loadOrCreateKeyfile(path);
    assert.equal(loaded.created, false);
    assert.deepEqual(loaded.key, created.key);
  });

  it('refuses a malformed keyfile', () => {
    const path = join(dir, 'bad-kek');
    writeFileSync(path, Buffer.from('short').toString('base64'));
    assert.throws(() => loadOrCreateKeyfile(path), /32-byte/);
  });
});
