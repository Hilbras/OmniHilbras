import { createHash } from 'node:crypto';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ToolCall,
} from '@omnihilbras/contract';
import type { ProviderAdapter, ProviderTarget } from '@omnihilbras/providers';
import type { McpRuntime } from './runtime.ts';
import { MAX_ROUNDS } from './types.ts';

export function qualify(serverId: string, toolName: string, taken: ReadonlySet<string>): string {
  const budget = 64 - 'mcp__'.length - serverId.length - '__'.length;
  const sanitized = toolName.replace(/[^A-Za-z0-9_-]/g, '_') || 'tool';
  const hash = createHash('sha256').update(`${serverId}\u0000${toolName}`).digest('hex').slice(0, 6);
  let candidate = `mcp__${serverId}__${sanitized}`.slice(0, 64);
  if (taken.has(candidate))
    candidate = `mcp__${serverId}__${sanitized.slice(0, Math.max(1, budget - 7))}_${hash}`.slice(0, 64);
  let counter = 2;
  while (taken.has(candidate)) {
    const suffix = `_${hash.slice(0, 4)}_${counter++}`;
    candidate = `mcp__${serverId}__${sanitized.slice(0, Math.max(1, budget - suffix.length))}${suffix}`.slice(0, 64);
  }
  return candidate;
}

export function addUsage(
  a: ChatCompletionResponse['usage'],
  b: ChatCompletionResponse['usage'],
): ChatCompletionResponse['usage'] {
  if (!a) return b;
  if (!b) return a;
  return {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    ...(a.reasoning_tokens || b.reasoning_tokens
      ? { reasoning_tokens: (a.reasoning_tokens ?? 0) + (b.reasoning_tokens ?? 0) }
      : {}),
    ...(a.cached_tokens || b.cached_tokens ? { cached_tokens: (a.cached_tokens ?? 0) + (b.cached_tokens ?? 0) } : {}),
  };
}

export function toolResultMessage(
  call: ToolCall,
  content: string,
): { role: 'tool'; tool_call_id: string; content: string } {
  return { role: 'tool', tool_call_id: call.id, content };
}

/** A non-streaming completion with gateway MCP tools executed until the model answers. */
export async function completeWithMcp(
  runtime: McpRuntime,
  adapter: ProviderAdapter,
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): Promise<ChatCompletionResponse> {
  let current = await runtime.augment(request);
  let usage: ChatCompletionResponse['usage'];
  let last: ChatCompletionResponse | undefined;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const response = await adapter.chat(current, target, upstreamModel, signal);
    last = response;
    usage = addUsage(usage, response.usage);
    const message = response.choices[0]?.message;
    const calls = message?.tool_calls ?? [];
    const mcpCalls = calls.filter((call) => runtime.has(call.function.name));
    if (mcpCalls.length === 0) {
      return usage ? { ...response, usage } : response;
    }
    if (mcpCalls.length !== calls.length) {
      // The client owns its own tools; executing only some and dropping the rest would corrupt the
      // turn, so the provider's answer is returned unchanged.
      return usage ? { ...response, usage } : response;
    }
    const results = await Promise.all(
      mcpCalls.map(async (call) => {
        try {
          return toolResultMessage(call, (await runtime.execute(call.function.name, call.function.arguments)).content);
        } catch (error) {
          return toolResultMessage(call, `MCP error: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
    current = {
      ...current,
      messages: [
        ...current.messages,
        {
          role: 'assistant',
          content: message?.content ?? null,
          ...(calls.length ? { tool_calls: calls } : {}),
        },
        ...results,
      ],
    };
  }
  if (!last) throw new Error('The provider returned no response.');
  return usage ? { ...last, usage } : last;
}

export function chunksToCalls(chunks: ChatCompletionChunk[]): ToolCall[] {
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  for (const chunk of chunks) {
    for (const delta of chunk.choices[0]?.delta.tool_calls ?? []) {
      const index = delta.index ?? calls.size;
      const entry = calls.get(index) ?? { id: '', name: '', arguments: '' };
      if (delta.id) entry.id = delta.id;
      if (delta.function?.name) entry.name = delta.function.name;
      if (delta.function?.arguments) entry.arguments += delta.function.arguments;
      calls.set(index, entry);
    }
  }
  return [...calls.values()]
    .filter((call) => call.name)
    .map((call) => ({
      id: call.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      type: 'function' as const,
      function: { name: call.name, arguments: call.arguments || '{}' },
    }));
}

/** A streaming completion with gateway MCP tools executed before the final answer is released. */
export async function* streamWithMcp(
  runtime: McpRuntime,
  adapter: ProviderAdapter,
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): AsyncIterable<ChatCompletionChunk> {
  let current = await runtime.augment(request);
  const { tools } = await runtime.surface();
  if (tools.length === 0) {
    yield* adapter.streamChat(current, target, upstreamModel, signal);
    return;
  }
  let priorPrompt = 0;
  let priorCompletion = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const chunks: ChatCompletionChunk[] = [];
    let usage: ChatCompletionChunk['usage'];
    for await (const chunk of adapter.streamChat(current, target, upstreamModel, signal)) {
      chunks.push(chunk);
      if (chunk.usage) usage = chunk.usage;
    }
    const calls = chunksToCalls(chunks);
    const mcpCalls = calls.filter((call) => runtime.has(call.function.name));
    if (mcpCalls.length === 0 || mcpCalls.length !== calls.length) {
      if (priorPrompt || priorCompletion) {
        const final = chunks[chunks.length - 1];
        if (final?.usage) {
          chunks[chunks.length - 1] = {
            ...final,
            usage: {
              ...final.usage,
              prompt_tokens: final.usage.prompt_tokens + priorPrompt,
              completion_tokens: final.usage.completion_tokens + priorCompletion,
              total_tokens: final.usage.total_tokens + priorPrompt + priorCompletion,
            },
          };
        }
      }
      for (const chunk of chunks) yield chunk;
      return;
    }
    priorPrompt += usage?.prompt_tokens ?? 0;
    priorCompletion += usage?.completion_tokens ?? 0;
    const results = await Promise.all(
      mcpCalls.map(async (call) => {
        try {
          return toolResultMessage(call, (await runtime.execute(call.function.name, call.function.arguments)).content);
        } catch (error) {
          return toolResultMessage(call, `MCP error: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
    current = {
      ...current,
      messages: [...current.messages, { role: 'assistant', content: null, tool_calls: calls }, ...results],
    };
  }
  // Out of rounds: release the last round rather than a silent empty stream.
  const final = await adapter.chat(current, target, upstreamModel, signal);
  for (const choice of final.choices) {
    yield {
      id: final.id,
      object: 'chat.completion.chunk',
      created: final.created,
      model: final.model,
      choices: [
        {
          index: choice.index,
          delta: {
            role: 'assistant',
            ...(choice.message.content ? { content: choice.message.content } : {}),
            ...(choice.message.tool_calls ? { tool_calls: choice.message.tool_calls } : {}),
          },
          finish_reason: choice.finish_reason,
        },
      ],
      ...(final.usage ? { usage: final.usage } : {}),
    };
  }
}
