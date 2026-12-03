import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalTunnelStore } from '../dist/src/core/tunnels.js';
import { LocalWebhookStore, webhookSignature } from '../dist/src/core/webhooks.js';
import { LocalProxyPoolStore } from '../dist/src/core/proxy-pools.js';
import { loadOrCreateMasterKey } from '../dist/src/core/master-key.js';
import { isSealedSecret, openSecret, sealSecret } from '../dist/src/core/secret-box.js';

/**
 * The small credential-bearing stores are encrypted at rest with the installation key.
 *
 * A tunnel token, a webhook signing secret and a proxy URL with `user:pass@` were plain JSON: a file
 * copy, a backup of the directory, or a screen-share of `cat tunnels.json` was the credential. They
 * now use the same `secrets.key` as the connection vault, under a separate HKDF label; a legacy
 * plaintext record still loads and is sealed on its next save.
 */

function sandbox() {
  return mkdtempSync(join(tmpdir(), 'omni-secret-stores-'));
}

test('sealed values round-trip and a different key cannot open them', async () => {
  const dir = sandbox();
  try {
    const key = await loadOrCreateMasterKey(dir, {});
    const sealed = sealSecret('token-value', key);
    assert.ok(isSealedSecret(sealed));
    assert.equal(openSecret(sealed, key), 'token-value');
    const other = Buffer.alloc(32, 7);
    assert.throws(() => openSecret(sealed, other));
    assert.equal(sealSecret('', key), '', 'an empty field stays empty rather than becoming an envelope');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tunnel token is encrypted on disk and readable after a restart', async (t) => {
  const dir = sandbox();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new LocalTunnelStore({ directory: dir, env: {} });
  await store.save({ id: 'edge', name: 'edge', token: 'cf-secret-token', publicUrl: 'https://edge.example', enabled: true });
  const raw = readFileSync(join(dir, 'tunnels.json'), 'utf8');
  assert.ok(!raw.includes('cf-secret-token'), 'the tunnel token is in plaintext on disk');
  assert.match(raw, /obx1:/, 'no sealed envelope was written');

  const reopened = new LocalTunnelStore({ directory: dir, env: {} });
  assert.equal((await reopened.get('edge'))?.token, 'cf-secret-token');
});

test('a webhook signing secret is encrypted and still signs after a restart', async (t) => {
  const dir = sandbox();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new LocalWebhookStore({ directory: dir, env: {} });
  const hook = await store.save({ url: 'https://receiver.example/hook', events: ['test'] });
  const raw = readFileSync(join(dir, 'webhooks.json'), 'utf8');
  assert.ok(!raw.includes(hook.secret), 'the webhook secret is in plaintext on disk');
  assert.match(raw, /obx1:/);

  const reopened = new LocalWebhookStore({ directory: dir, env: {} });
  const [loaded] = await reopened.list();
  assert.equal(loaded.secret, hook.secret);
  assert.equal(webhookSignature(loaded.secret, '1700000000', '{"a":1}'), webhookSignature(hook.secret, '1700000000', '{"a":1}'));
});

test('a proxy entry with credentials is encrypted and returns usable after a restart', async (t) => {
  const dir = sandbox();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new LocalProxyPoolStore({ directory: dir, env: {} });
  await store.save({ id: 'pool', name: 'pool', proxies: ['http://user:pass@proxy.example:8080'], enabled: true });
  const raw = readFileSync(join(dir, 'proxy-pools.json'), 'utf8');
  assert.ok(!raw.includes('user:pass'), 'a proxy credential is in plaintext on disk');
  assert.match(raw, /obx1:/);

  const reopened = new LocalProxyPoolStore({ directory: dir, env: {} });
  assert.deepEqual((await reopened.get('pool'))?.proxies, ['http://user:pass@proxy.example:8080']);
});

test('a legacy plaintext tunnel still loads and is sealed on the next save', async (t) => {
  const dir = sandbox();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await loadOrCreateMasterKey(dir, {});
  writeFileSync(join(dir, 'tunnels.json'), JSON.stringify({
    version: 1,
    tunnels: [{
      id: 'old', name: 'old', provider: 'cloudflare', token: 'legacy-token', publicUrl: '', enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  }));
  const store = new LocalTunnelStore({ directory: dir, env: {} });
  assert.equal((await store.get('old'))?.token, 'legacy-token', 'a plaintext record was not readable');
  await store.save({ id: 'other', name: 'other', token: 'new-token' });
  const raw = readFileSync(join(dir, 'tunnels.json'), 'utf8');
  assert.ok(!raw.includes('legacy-token'), 'the legacy token was not sealed by the next save');
  assert.ok(!raw.includes('new-token'));
});
