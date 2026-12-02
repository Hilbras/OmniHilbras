import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { InMemoryMcpServerStore } from '../dist/src/core/mcp-servers.js';
import { McpRegistry } from '../dist/src/core/mcp-registry.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-fixture-server.mjs', import.meta.url));

function server(id, overrides = {}) {
  return {
    id,
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3_000,
    ...overrides,
  };
}

async function registry(servers = [server('fixture')]) {
  const store = new InMemoryMcpServerStore();
  for (const entry of servers) await store.save(entry);
  const mcp = new McpRegistry({ store, logger: () => {} });
  return { store, mcp };
}

test('the surface is namespaced, sanitised and collision-free', async (t) => {
  const { mcp } = await registry();
  t.after(() => mcp.closeAll());

  const surface = await mcp.surface();
  const names = surface.map((tool) => tool.name);
  assert.ok(names.includes('mcp__fixture__echo'));
  assert.ok(names.every((name) => /^[A-Za-z0-9_-]{1,64}$/.test(name)), 'a qualified name is not provider-safe');
  assert.equal(new Set(names).size, names.length, 'two tools received the same qualified name');

  // `get-user` and `get_user` sanitise to the same characters; the registry must keep them apart and still execute
  // each one against the server's own name.
  const dashed = surface.find((tool) => tool.toolName === 'get-user');
  const underscored = surface.find((tool) => tool.toolName === 'get_user');
  assert.ok(dashed && underscored, 'the colliding tools are not both present');
  assert.notEqual(dashed.name, underscored.name, 'the colliding tool names were not disambiguated');
  assert.deepEqual(await mcp.execute(dashed.name, '{"id":"a"}'), { content: 'get-user:a', isError: false });
  assert.deepEqual(await mcp.execute(underscored.name, '{"id":"b"}'), { content: 'get_user:b', isError: false });
});

test('allow and deny filter what a model may see, and a denied call cannot run', async (t) => {
  const { mcp } = await registry([server('fixture', { tools: { deny: ['fail'], allow: ['echo', 'add', 'get-user', 'get_user', 'hang', 'fail'] } })]);
  t.after(() => mcp.closeAll());
  const names = (await mcp.surface()).map((tool) => tool.toolName);
  assert.ok(!names.includes('fail'), 'a denied tool was offered');

  // The name is not on the surface, so execution answers as an error rather than reaching the server.
  const missing = await mcp.execute('mcp__fixture__fail', '{}');
  assert.equal(missing.isError, true);
});

test('a disabled server contributes nothing and starts no process', async (t) => {
  const { mcp } = await registry([server('fixture', { enabled: false })]);
  t.after(() => mcp.closeAll());
  assert.deepEqual(await mcp.surface(), []);
  const status = await mcp.status();
  assert.equal(status[0].enabled, false);
  assert.equal(status[0].connected, false);
});

test('invalidate forgets a server so a deleted record stops being executable', async (t) => {
  const { store, mcp } = await registry();
  t.after(() => mcp.closeAll());
  await mcp.surface();
  assert.ok((await mcp.surface()).length > 0);

  await store.remove('fixture');
  await mcp.invalidate('fixture');
  assert.deepEqual(await mcp.surface(), []);
  assert.equal((await mcp.execute('mcp__fixture__echo', '{"text":"x"}')).isError, true);
});

test('test() measures a real connection and reports the tools it found', async (t) => {
  const { mcp } = await registry([server('fixture')]);
  t.after(() => mcp.closeAll());
  const result = await mcp.test('fixture');
  assert.equal(result.ok, true);
  assert.ok(result.tools.some((tool) => tool.name === 'echo'));
  assert.ok(result.latencyMs >= 0);
});

test('test() reports a refused connection instead of pretending it worked', async (t) => {
  const { mcp } = await registry([server('broken', { command: '/nonexistent/mcp-binary' })]);
  t.after(() => mcp.closeAll());
  const result = await mcp.test('broken');
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.deepEqual(result.tools, []);
});

test('a failed server is not retried on every surface read', async (t) => {
  let spawned = 0;
  const store = new InMemoryMcpServerStore();
  // A command that exists but exits immediately: the failure is real and cheap to observe.
  await store.save({ id: 'dead', transport: 'stdio', command: process.execPath, args: ['-e', 'process.exit(3)'], timeoutMs: 1_000 });
  const mcp = new McpRegistry({ store, logger: () => {} });
  t.after(() => mcp.closeAll());
  const first = await mcp.surface();
  assert.deepEqual(first, []);
  const status = (await mcp.status()).find((entry) => entry.id === 'dead');
  assert.ok(status?.lastError, 'the failure was not recorded');
  // A second read within the cooldown answers from the recorded status and does not wait on a new process.
  const started = Date.now();
  await mcp.surface();
  assert.ok(Date.now() - started < 500, 'the failed server was retried instead of using the recorded cooldown');
  void spawned;
});
