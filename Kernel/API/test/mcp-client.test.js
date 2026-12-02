import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { McpClient, flattenToolResult } from '../dist/src/core/mcp-client.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-fixture-server.mjs', import.meta.url));

function stdioClient(overrides = {}) {
  return new McpClient({
    id: 'fixture',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3_000,
    ...overrides,
  });
}

test('a stdio MCP server initializes, lists tools and answers a call', async (t) => {
  const client = stdioClient();
  t.after(() => client.close());
  await client.connect();
  assert.equal(client.connected, true);
  const tools = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'echo'), 'the fixture tools were not listed');
  assert.equal(tools.find((tool) => tool.name === 'echo').inputSchema.type, 'object');

  const echoed = await client.callTool('echo', { text: 'hello' });
  assert.deepEqual(echoed, { content: 'hello', isError: false });

  const sum = await client.callTool('add', { a: 2, b: 40 });
  assert.equal(sum.content, '42');

  const failed = await client.callTool('fail', {});
  assert.equal(failed.isError, true, 'a tool that reports an error result looked successful');
  assert.match(failed.content, /fixture refused/);
});

test('a call that never answers is refused by the client timeout, not left hanging', async (t) => {
  // An HTTP peer that answers the handshake and the list, then leaves `tools/call` open. This measures the
  // call timeout without also measuring how long a child process takes to boot — the first version used the
  // stdio fixture with a 250 ms budget for *all* methods and failed under load while `initialize` was still
  // starting the process, which is a flaky test rather than a client defect.
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const message = JSON.parse(body);
      if (message.method === 'initialize') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'slow', version: '1' } } }));
        return;
      }
      if (message.method === 'notifications/initialized') {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === 'tools/list') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'slow', inputSchema: { type: 'object', properties: {} } }] } }));
        return;
      }
      // tools/call: deliberately no response, and the socket stays open.
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }));

  const client = new McpClient({ id: 'slow', transport: 'http', url: `http://127.0.0.1:${server.address().port}/mcp`, timeoutMs: 1_000 });
  t.after(() => client.close());
  await client.connect();
  await client.listTools();
  await assert.rejects(() => client.callTool('slow', {}), /did not answer tools\/call within 1000 ms/);
});

test('a transport that cannot start is a stated error', async () => {
  const client = stdioClient({ command: '/nonexistent/mcp-server-binary' });
  await assert.rejects(() => client.connect(), /Could not start the MCP server|exited|ENOENT/);
});

test('Streamable HTTP answers JSON, carries the session id and accepts an SSE tool result', async (t) => {
  const seen = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const message = JSON.parse(body);
      seen.push({ method: message.method, session: request.headers['mcp-session-id'], version: request.headers['mcp-protocol-version'] });
      if (message.method === 'initialize') {
        response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } } }));
        return;
      }
      if (message.method === 'notifications/initialized') {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === 'tools/list') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'remote_echo', inputSchema: { type: 'object', properties: {} } }] } }));
        return;
      }
      if (message.method === 'tools/call') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'from sse' }] } })}\n\n`);
        return;
      }
      response.writeHead(400);
      response.end(JSON.stringify({ error: 'unexpected method' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;

  const client = new McpClient({ id: 'remote', transport: 'http', url, timeoutMs: 2_000 });
  t.after(() => client.close());
  await client.connect();
  const tools = await client.listTools();
  assert.equal(tools[0].name, 'remote_echo');
  const result = await client.callTool('remote_echo', {});
  assert.deepEqual(result, { content: 'from sse', isError: false });

  const list = seen.find((entry) => entry.method === 'tools/list');
  assert.equal(list.session, 'sess-1', 'the session id from initialize was not echoed');
  assert.equal(list.version, '2025-06-18', 'the negotiated protocol version was not sent');
});

test('an HTTP error is reported with the server status and body', async (t) => {
  const server = createServer((request, response) => {
    response.writeHead(500, { 'content-type': 'text/plain' });
    response.end('boom');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = new McpClient({ id: 'broken', transport: 'http', url: `http://127.0.0.1:${server.address().port}/mcp`, timeoutMs: 1_000 });
  t.after(() => client.close());
  await assert.rejects(() => client.connect(), /answered 500 .*boom/);
});

test('flattenToolResult names media instead of inlining it and bounds text', () => {
  const flattened = flattenToolResult({
    content: [
      { type: 'text', text: 'line' },
      { type: 'image', mimeType: 'image/png', data: 'x'.repeat(500) },
      { type: 'resource', resource: { uri: 'file:///a.txt', text: 'body' } },
    ],
  });
  assert.match(flattened.content, /line/);
  assert.match(flattened.content, /\[image: image\/png, 500 base64 characters, not inlined\]/);
  assert.match(flattened.content, /\[resource: file:\/\/\/a.txt\]\nbody/);
  assert.equal(flattened.isError, false);

  const bounded = flattenToolResult({ content: [{ type: 'text', text: 'x'.repeat(100_000) }] }, 1_000);
  assert.ok(Buffer.byteLength(bounded.content, 'utf8') <= 1_000, 'a tool result was not bounded');
  assert.match(bounded.content, /truncated at 1000 bytes/);
});
