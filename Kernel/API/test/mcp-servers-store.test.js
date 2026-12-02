import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalMcpServerStore, publicMcpServer } from '../dist/src/core/mcp-servers.js';

function directory() {
  return mkdtempSync(join(tmpdir(), 'oh-mcp-servers-'));
}

test('a server record survives a restart, with its environment intact', async () => {
  const dir = directory();
  const store = new LocalMcpServerStore({ directory: dir });
  await store.save({
    id: 'fixture',
    name: 'Fixture',
    transport: 'stdio',
    command: process.execPath,
    args: ['server.mjs', '--stdio'],
    env: { FIXTURE_TOKEN: 'stored-value' },
    cwd: '/tmp',
    timeoutMs: 15_000,
  });

  const reopened = new LocalMcpServerStore({ directory: dir });
  const server = await reopened.get('fixture');
  assert.equal(server.name, 'Fixture');
  assert.deepEqual(server.args, ['server.mjs', '--stdio']);
  assert.equal(server.env.FIXTURE_TOKEN, 'stored-value');
  assert.equal(server.timeoutMs, 15_000);
  assert.equal(server.enabled, true);
});

test('PUT without headers keeps stored values, and an empty object clears them', async () => {
  const dir = directory();
  const store = new LocalMcpServerStore({ directory: dir });
  await store.save({ id: 'remote', transport: 'http', url: 'https://mcp.example.invalid/mcp', headers: { Authorization: 'Bearer stored' } });

  // An edit that changes only the timeout must not require the operator to re-enter a secret they cannot see.
  await store.save({ id: 'remote', timeoutMs: 9_000 });
  assert.deepEqual((await store.get('remote')).headers, { Authorization: 'Bearer stored' });

  await store.save({ id: 'remote', headers: {} });
  assert.equal((await store.get('remote')).headers, undefined, 'an empty headers object did not clear the stored values');
});

test('the public projection reports names and never values', async () => {
  const dir = directory();
  const store = new LocalMcpServerStore({ directory: dir });
  await store.save({ id: 'remote', transport: 'http', url: 'https://mcp.example.invalid/mcp', headers: { Authorization: 'Bearer secret', 'X-Tenant': 't' }, env: undefined });
  const projected = publicMcpServer(await store.get('remote'));
  assert.deepEqual(projected.headerNames, ['Authorization', 'X-Tenant']);
  const text = JSON.stringify(projected);
  assert.ok(!text.includes('Bearer secret'), 'a header value reached the public projection');
  assert.equal(projected.headers, undefined);
  assert.equal(projected.toolPolicy !== undefined, true, 'the tool policy is missing from the projection');
});

test('a malformed record is skipped on load instead of hiding the rest', async () => {
  const dir = directory();
  writeFileSync(join(dir, 'mcp-servers.json'), JSON.stringify({
    version: 1,
    servers: [
      { id: 'good', transport: 'stdio', command: process.execPath, args: [], enabled: true, timeoutMs: 20_000, createdAt: 'x', updatedAt: 'x' },
      { id: 'BAD ID', transport: 'nope' },
      { id: 'broken' },
    ],
  }));
  const store = new LocalMcpServerStore({ directory: dir });
  const servers = await store.list();
  assert.deepEqual(servers.map((server) => server.id), ['good']);

  // The next write replaces the file with what this store could read.
  await store.save({ id: 'second', transport: 'stdio', command: process.execPath, args: [] });
  const file = JSON.parse(readFileSync(join(dir, 'mcp-servers.json'), 'utf8'));
  assert.deepEqual(file.servers.map((server) => server.id).sort(), ['good', 'second']);
});

test('an unreadable backup section is refused rather than half-imported', async () => {
  const store = new LocalMcpServerStore({ directory: directory() });
  await store.save({ id: 'keep', transport: 'stdio', command: process.execPath, args: [] });
  await assert.rejects(() => store.importState({ version: 1, servers: [{ id: 'BAD', transport: 'stdio' }] }), /unreadable MCP server/);
  assert.deepEqual((await store.list()).map((server) => server.id), ['keep'], 'a refused import changed the registry');
});

test('the registry travels in a backup, with its header credentials', async () => {
  const source = new LocalMcpServerStore({ directory: directory() });
  await source.save({ id: 'remote', transport: 'http', url: 'https://mcp.example.invalid/mcp', headers: { Authorization: 'Bearer travels' } });
  const state = await source.exportState();
  const target = new LocalMcpServerStore({ directory: directory() });
  await target.importState(state);
  const restored = await target.get('remote');
  assert.deepEqual(restored.headers, { Authorization: 'Bearer travels' }, 'the backup dropped a stored header value');
});
