import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { InMemoryApiKeyStore, InMemoryConnectionStore, GatewayService, createGatewayServer } from '../dist/src/index.js';
import { InMemorySecretStore, ProviderRegistry } from '../dist/src/core/index.js';
import { InMemoryMcpServerStore } from '../dist/src/core/mcp-servers.js';
import { McpRegistry } from '../dist/src/core/mcp-registry.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-fixture-server.mjs', import.meta.url));

async function harness() {
  const mcpStore = new InMemoryMcpServerStore();
  const mcp = new McpRegistry({ store: mcpStore, logger: () => {} });
  const keys = new InMemoryApiKeyStore();
  const { key } = await keys.create('mcp-servers');
  const service = new GatewayService(
    new ProviderRegistry(),
    new InMemorySecretStore({}),
    new InMemoryConnectionStore(),
    keys,
    { mcp },
  );
  const server = createGatewayServer(service, { corsOrigin: 'http://localhost:5173' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, path, body) => fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      // A POST/PUT is a JSON request even when it carries no body, which is what the test route is.
      ...(body !== undefined || ['POST', 'PUT', 'PATCH'].includes(method) ? { 'content-type': 'application/json' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    base,
    call,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await mcp.closeAll();
    },
  };
}

test('an MCP server is registered, tested, listed and deleted through the route', async (t) => {
  const gw = await harness();
  t.after(gw.close);

  const empty = await gw.call('GET', '/v1/mcp/servers');
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).data, []);

  const saved = await gw.call('PUT', '/v1/mcp/servers/fixture', {
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3_000,
    name: 'Fixture',
  });
  assert.equal(saved.status, 201);
  const savedBody = await saved.json();
  assert.equal(savedBody.id, 'fixture');
  assert.equal(savedBody.enabled, true);

  const tested = await gw.call('POST', '/v1/mcp/servers/fixture/test');
  assert.equal(tested.status, 200);
  const testBody = await tested.json();
  assert.equal(testBody.ok, true);
  assert.ok(testBody.tools.some((tool) => tool.name === 'echo'), 'the test did not report the server tools');

  const listed = await gw.call('GET', '/v1/mcp/servers');
  const listBody = await listed.json();
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.data[0].connected, true);
  assert.ok(listBody.data[0].toolCount >= 1);

  const removed = await gw.call('DELETE', '/v1/mcp/servers/fixture');
  assert.equal(removed.status, 200);
  assert.deepEqual((await (await gw.call('GET', '/v1/mcp/servers')).json()).data, []);
});

test('a stored header value is never returned, only its name', async (t) => {
  const gw = await harness();
  t.after(gw.close);
  await gw.call('PUT', '/v1/mcp/servers/remote', {
    transport: 'http',
    url: 'https://mcp.example.invalid/mcp',
    headers: { Authorization: 'Bearer super-secret-value', 'X-Tenant': 'a' },
  });
  const list = await (await gw.call('GET', '/v1/mcp/servers')).json();
  const record = list.data.find((entry) => entry.id === 'remote');
  assert.deepEqual(record.headerNames.sort(), ['Authorization', 'X-Tenant']);
  const text = JSON.stringify(list);
  assert.ok(!text.includes('super-secret-value'), 'a header value was returned by a route');
  assert.equal(record.headers, undefined, 'the header map was returned instead of its names');
});

test('invalid records are refused with the reason, not stored', async (t) => {
  const gw = await harness();
  t.after(gw.close);

  const relative = await gw.call('PUT', '/v1/mcp/servers/bad', { transport: 'stdio', command: 'node' });
  assert.equal(relative.status, 400);
  assert.match((await relative.json()).error.message, /absolute command/);

  const mismatch = await gw.call('PUT', '/v1/mcp/servers/bad', { id: 'other', transport: 'stdio', command: process.execPath });
  assert.equal(mismatch.status, 400);
  assert.match((await mismatch.json()).error.message, /must match the path/);

  const missing = await gw.call('GET', '/v1/mcp/servers/nope');
  assert.equal(missing.status, 404);

  const unknown = await gw.call('DELETE', '/v1/mcp/servers/nope');
  assert.equal(unknown.status, 404);

  assert.deepEqual((await (await gw.call('GET', '/v1/mcp/servers')).json()).data, [], 'a refused record was stored');
});

test('a test that fails is reported as a measurement, not an HTTP error', async (t) => {
  const gw = await harness();
  t.after(gw.close);
  await gw.call('PUT', '/v1/mcp/servers/broken', { transport: 'stdio', command: '/nonexistent/mcp-binary' });
  const tested = await gw.call('POST', '/v1/mcp/servers/broken/test');
  assert.equal(tested.status, 200, 'a failed connection was turned into a transport failure');
  const body = await tested.json();
  assert.equal(body.ok, false);
  assert.ok(body.error, 'the failure carried no reason');
});

test('the registry routes require a gateway key', async (t) => {
  const gw = await harness();
  t.after(gw.close);
  const response = await fetch(`${gw.base}/v1/mcp/servers`);
  assert.equal(response.status, 401);
});
