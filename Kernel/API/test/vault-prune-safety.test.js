import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalConnectionStore } from '../dist/src/core/connections.js';
import { atomicCreateExclusive } from '../dist/src/core/secure-store.js';

/**
 * A read must never write the vault.
 *
 * `load()` pruned credentials that the metadata did not list and then **persisted** the pruned map — from
 * every read path, without the vault lock. Two gateways on one vault (the desktop app and the CLI) then had
 * a window in which the writer had saved a credential and not yet the metadata describing it: the reader
 * classified it as an orphan and rewrote the file. The credential was gone permanently.
 */

async function tempDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'omni-vault-prune-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const save = (store, id) => store.save(
  { id, providerId: id, name: id, endpoint: `https://${id}.example/v1`, priority: 1, proxyPool: 'none' },
  { type: 'api-key', value: `key-${id}` },
);

test('a read with missing metadata leaves the credential file byte-for-byte intact', async (t) => {
  const directory = await tempDir(t);
  const store = new LocalConnectionStore({ directory });
  await save(store, 'alpha');
  await save(store, 'beta');

  const secretsPath = join(directory, 'secrets.enc.json');
  const before = await readFile(secretsPath);
  // The writer's window: the secrets are durable, the metadata describing them is not yet (or was lost).
  const metadataPath = join(directory, 'connections.json');
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  metadata.connections = [];
  await writeFile(metadataPath, JSON.stringify(metadata), 'utf8');

  const reopened = new LocalConnectionStore({ directory });
  assert.deepEqual(await reopened.list(), [], 'the empty metadata is read as no connections');
  const after = await readFile(secretsPath);
  assert.deepEqual(after, before, 'a read rewrote the credential file and destroyed the secrets');
});

test('a record that holds its own credential never carries a credential link, even from the file', async (t) => {
  const directory = await tempDir(t);
  const store = new LocalConnectionStore({ directory });
  await save(store, 'clinepass');
  const metadataPath = join(directory, 'connections.json');
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  // A pre-fix backup (or an edited file) with both fields: the card's own credential and a link to another
  // account. Trusting the link made requests leave with the linked account's token.
  metadata.connections[0].credentialConnectionId = 'cline';
  metadata.connections[0].hasCredential = true;
  await writeFile(metadataPath, JSON.stringify(metadata), 'utf8');

  const reopened = new LocalConnectionStore({ directory });
  const [record] = await reopened.list();
  assert.equal(record.id, 'clinepass');
  assert.equal(record.credentialConnectionId, undefined, 'the store trusted a link beside an own credential');
});

test('the master key is created whole, once, and owner-only', async (t) => {
  const directory = await tempDir(t);
  const keyPath = join(directory, 'secrets.key');
  const first = `${'A'.repeat(43)}=\n`;
  const second = `${'B'.repeat(43)}=\n`;
  await Promise.all([atomicCreateExclusive(keyPath, first), atomicCreateExclusive(keyPath, second)]);
  const created = await readFile(keyPath, 'utf8');
  assert.ok(created === first || created === second, 'the key file is neither writer\'s whole value');
  assert.equal((await stat(keyPath)).mode & 0o777, 0o600, 'the key is readable beyond its owner');
  const leftovers = (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'a temporary key file was left behind');
});
