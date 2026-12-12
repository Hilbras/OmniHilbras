import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse } from '@omnihilbras/contract';
import { createMcpServer } from '@omnihilbras/core';
import type { ProviderAdapter } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { completeWithMcp, McpRuntime, streamWithMcp } from '../src/mcp.ts';

/**
 * Outbound MCP tools: a real stdio child speaks the protocol, and the gateway executes the call the
 * model returns before asking again for the final answer.
 */
const fixture = fileURLToPath(new URL('./fixtures/mcp-echo.mjs', import.meta.url));
let db: Database;
let runtime: McpRuntime;
let toolName = '';

before(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  createMcpServer(db, {
    name: 'echo',
    transport: 'stdio',
    config: { command: process.execPath, args: [fixture], timeoutMs: 10_000 },
  });
  runtime = new McpRuntime(db);
  const surface = await runtime.surface();
  assert.equal(surface.errors.length, 0, JSON.stringify(surface.errors));
  toolName = surface.tools.find((tool) => tool.toolName === 'echo')?.name ?? '';
  assert.match(toolName, /^mcp__.+__echo$/);
});

after(() => {
  runtime.close();
  closeDatabase(db);
});

function request(): ChatCompletionRequest {
  return { model: 'test-model', messages: [{ role: 'user', content: 'go' }] };
}

const target = { providerId: 'fake', baseUrl: 'http://127.0.0.1:1' };

function adapter(rounds: { calls?: boolean; content: string }): ProviderAdapter {
  let round = 0;
  const response = (current: ChatCompletionRequest): ChatCompletionResponse => {
    round++;
    const spec = rounds;
    if (spec.calls && round === 1) {
      return {
        id: 'r1',
        object: 'chat.completion',
        created: 1,
        model: 'test-model',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: toolName, arguments: '{"text":"hi"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
    }
    // The second round must carry the MCP result back to the model.
    const toolMessage = [...current.messages].reverse().find((message) => message.role === 'tool');
    if (spec.calls) assert.equal(toolMessage?.content, 'echo:hi');
    return {
      id: `r${round}`,
      object: 'chat.completion',
      created: 2,
      model: 'test-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: spec.content },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    };
  };
  return {
    id: 'fake',
    async chat(current) {
      return response(current);
    },
    async *streamChat(current) {
      const result = response(current);
      const message = result.choices[0]?.message;
      if (message?.tool_calls) {
        yield {
          id: result.id,
          object: 'chat.completion.chunk',
          created: result.created,
          model: 'test-model',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: message.tool_calls.map((call, index) => ({
                  index,
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.function.name, arguments: call.function.arguments },
                })),
              },
              finish_reason: null,
            },
          ],
        };
        yield {
          id: result.id,
          object: 'chat.completion.chunk',
          created: result.created,
          model: 'test-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        };
        return;
      }
      yield {
        id: result.id,
        object: 'chat.completion.chunk',
        created: result.created,
        model: 'test-model',
        choices: [
          {
            index: 0,
            delta: { content: message?.content ?? '' },
            finish_reason: 'stop',
          },
        ],
        usage: result.usage,
      };
    },
  };
}

describe('outbound MCP tools', () => {
  it('discovers and executes a stdio tool', async () => {
    const result = await runtime.execute(toolName, '{"text":"hi"}');
    assert.equal(result.isError, false);
    assert.equal(result.content, 'echo:hi');
  });

  it('executes a returned MCP call and asks the model again', async () => {
    const response = await completeWithMcp(
      runtime,
      adapter({ calls: true, content: 'done' }),
      request(),
      target,
      'test-model',
    );
    assert.equal(response.choices[0]?.message.content, 'done');
    assert.equal(response.usage?.prompt_tokens, 3);
    assert.equal(response.usage?.completion_tokens, 2);
  });

  it('streams only the final answer after executing the tool call', async () => {
    const chunks: ChatCompletionChunk[] = [];
    for await (const chunk of streamWithMcp(
      runtime,
      adapter({ calls: true, content: 'done' }),
      request(),
      target,
      'test-model',
    )) {
      chunks.push(chunk);
    }
    const content = chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join('');
    assert.equal(content, 'done');
    assert.equal(
      chunks.some((chunk) => (chunk.choices[0]?.delta.tool_calls?.length ?? 0) > 0),
      false,
    );
    assert.equal(chunks.at(-1)?.choices[0]?.finish_reason, 'stop');
  });

  it('reports a disabled server instead of an empty surface', async () => {
    const other = new McpRuntime(db);
    const result = await other.test('missing');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /not found|disabled/);
    other.close();
  });
});
