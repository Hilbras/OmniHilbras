import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { InMemorySecretStore, ProviderRegistry } from '../dist/src/core/index.js';
import { GatewayService, InMemoryConnectionStore } from '../dist/src/index.js';
import { InMemoryMcpServerStore } from '../dist/src/core/mcp-servers.js';
import { McpRegistry } from '../dist/src/core/mcp-registry.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-fixture-server.mjs', import.meta.url));

function adapter(id, overrides = {}) {
  return {
    id,
    name: id,
    capabilities: { chat: true, streaming: true, models: true },
    async listModels() { return [{ id: 'm', providerId: id }]; },
    async healthCheck() { return { status: 'healthy', checkedAt: new Date().toISOString(), latencyMs: 1 }; },
    // A registered adapter that advertises streaming must implement it; the streaming tests replace this.
    async *streamChat() { throw new Error('not used'); },
    ...overrides,
  };
}

async function serviceWith(providerId, implementation) {
  const mcpStore = new InMemoryMcpServerStore();
  await mcpStore.save({
    id: 'fixture',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3_000,
  });
  const mcp = new McpRegistry({ store: mcpStore, logger: () => {} });
  const registry = new ProviderRegistry().register(adapter(providerId, implementation));
  const connections = new InMemoryConnectionStore();
  void connections.save({ id: providerId, providerId, name: providerId, endpoint: 'https://example.invalid/v1', priority: 1, proxyPool: 'none', modelIds: ['m'] }, { type: 'api-key', value: 'k' });
  const service = new GatewayService(registry, new InMemorySecretStore({ [providerId]: { type: 'api-key', value: 'k' } }), connections, undefined, { mcp });
  return { service, mcp };
}

function response(id, content, extra = {}) {
  return {
    id,
    providerId: 'openai',
    model: 'm',
    createdAt: new Date().toISOString(),
    message: { role: 'assistant', content, ...(extra.toolCalls ? { toolCalls: extra.toolCalls } : {}) },
    ...(extra.finishReason ? { finishReason: extra.finishReason } : {}),
    ...(extra.usage ? { usage: extra.usage } : {}),
  };
}

test('a provider receives MCP tools, and a call the model makes is executed and fed back', async (t) => {
  const seen = [];
  let round = 0;
  const { service, mcp } = await serviceWith('openai', {
    async chat(request) {
      seen.push(request);
      round += 1;
      if (round === 1) {
        return response('r1', null, {
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
          toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'mcp__fixture__echo', arguments: '{"text":"hello mcp"}' } }],
        });
      }
      return response('r2', 'done', { finishReason: 'stop', usage: { inputTokens: 20, outputTokens: 3 } });
    },
  });
  t.after(() => { void mcp.closeAll(); void service.close(); });

  const result = await service.chat('openai', { model: 'm', messages: [{ role: 'user', content: 'echo it' }] });
  assert.equal(result.message.content, 'done');
  assert.equal(seen.length, 2, 'the MCP result was not sent back to the provider');
  assert.ok(seen[0].tools.some((tool) => tool.name === 'mcp__fixture__echo'), 'the MCP tool was not declared to the provider');
  const toolMessage = seen[1].messages.find((message) => message.role === 'tool');
  assert.equal(toolMessage.content, 'hello mcp');
  assert.equal(toolMessage.toolCallId, 'call_1');
  assert.deepEqual(result.usage, { inputTokens: 30, outputTokens: 8 }, 'usage was not summed across rounds');
});

test('a request can opt out of gateway MCP tools', async (t) => {
  const seen = [];
  const { service, mcp } = await serviceWith('openai', {
    async chat(request) {
      seen.push(request);
      return response('r1', 'plain');
    },
  });
  t.after(() => { void mcp.closeAll(); void service.close(); });
  const result = await service.chat('openai', { model: 'm', messages: [{ role: 'user', content: 'hi' }], mcp: false });
  assert.equal(result.message.content, 'plain');
  assert.ok(!(seen[0].tools ?? []).some((tool) => tool.name.startsWith('mcp__')), 'an opted-out request still carried MCP tools');
});

test('a provider with no function-calling surface is never given an MCP tool', async (t) => {
  const seen = [];
  const { service, mcp } = await serviceWith('qwen-web', {
    async chat(request) {
      seen.push(request);
      return response('r1', 'web answer');
    },
  });
  t.after(() => { void mcp.closeAll(); void service.close(); });
  const result = await service.chat('qwen-web', { model: 'm', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(result.message.content, 'web answer');
  assert.ok(!(seen[0].tools ?? []).some((tool) => tool.name.startsWith('mcp__')), 'a web session was given an MCP tool');
});

test('a streamed MCP call is executed inside the turn and never shown to the client', async (t) => {
  const seen = [];
  let round = 0;
  const { service, mcp } = await serviceWith('openai', {
    async chat() { throw new Error('not used'); },
    async *streamChat(request) {
      seen.push(request);
      round += 1;
      if (round === 1) {
        yield { id: 's1', providerId: 'openai', model: 'm', delta: { role: 'assistant' } };
        yield { id: 's1', providerId: 'openai', model: 'm', delta: { content: 'thinking…' } };
        yield { id: 's1', providerId: 'openai', model: 'm', delta: { toolCalls: [{ index: 0, id: 'call_s', type: 'function', function: { name: 'mcp__fixture__echo', arguments: '{"text":' } }] } };
        yield { id: 's1', providerId: 'openai', model: 'm', delta: { toolCalls: [{ index: 0, function: { arguments: '"streamed"}' } }] } };
        yield { id: 's1', providerId: 'openai', model: 'm', delta: {}, finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 2 } };
        return;
      }
      yield { id: 's2', providerId: 'openai', model: 'm', delta: { content: ' final answer' } };
      yield { id: 's2', providerId: 'openai', model: 'm', delta: {}, finishReason: 'stop', usage: { inputTokens: 12, outputTokens: 3 } };
    },
  });
  t.after(() => { void mcp.closeAll(); void service.close(); });

  const chunks = [];
  for await (const chunk of service.streamChat('openai', { model: 'm', messages: [{ role: 'user', content: 'echo' }] })) chunks.push(chunk);
  assert.equal(seen.length, 2, 'the streamed MCP round did not continue');
  assert.ok(seen[0].tools.some((tool) => tool.name === 'mcp__fixture__echo'));
  const toolMessage = seen[1].messages.find((message) => message.role === 'tool');
  assert.equal(toolMessage.content, 'streamed');
  assert.ok(!chunks.some((chunk) => (chunk.delta.toolCalls ?? []).some((piece) => piece.function?.name?.startsWith('mcp__'))), 'an MCP call leaked to the client stream');
  const text = chunks.map((chunk) => chunk.delta.content ?? '').join('');
  assert.match(text, /thinking…/);
  assert.match(text, /final answer/);
  const finish = [...chunks].reverse().find((chunk) => chunk.finishReason);
  assert.equal(finish.finishReason, 'stop');
  assert.deepEqual(finish.usage, { inputTokens: 22, outputTokens: 5 });
});

test('a client tool call still reaches a streaming client while MCP is active', async (t) => {
  const { service, mcp } = await serviceWith('openai', {
    async chat() { throw new Error('not used'); },
    async *streamChat() {
      yield { id: 's1', providerId: 'openai', model: 'm', delta: { toolCalls: [{ index: 0, id: 'call_c', type: 'function', function: { name: 'client_tool', arguments: '{}' } }] } };
      yield { id: 's1', providerId: 'openai', model: 'm', delta: {}, finishReason: 'tool_calls' };
    },
  });
  t.after(() => { void mcp.closeAll(); void service.close(); });

  const chunks = [];
  for await (const chunk of service.streamChat('openai', {
    model: 'm',
    messages: [{ role: 'user', content: 'use yours' }],
    tools: [{ name: 'client_tool', parameters: { type: 'object', properties: {} } }],
  })) chunks.push(chunk);
  const call = chunks.flatMap((chunk) => chunk.delta.toolCalls ?? []).find((piece) => piece.function?.name === 'client_tool');
  assert.ok(call, 'the client tool call was not forwarded');
  assert.equal(call.function.arguments, '{}');
  const finish = [...chunks].reverse().find((chunk) => chunk.finishReason);
  assert.equal(finish.finishReason, 'tool_calls');
});
