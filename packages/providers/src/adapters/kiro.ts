import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ToolCall,
} from '@omnihilbras/contract';
import { streamKiro } from '../kiro/executor.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';

/**
 * Kiro's wire adapter.
 *
 * The upstream only streams, so `chat()` consumes the stream and assembles a completion. The
 * integrity gate is always on for a non-streaming call: there is nothing to release early, and a
 * half-answer must not be presented as a finished one.
 */
export function createKiroAdapter(): ProviderAdapter {
  return {
    id: 'kiro',

    async chat(
      request: ChatCompletionRequest,
      target: ProviderTarget,
      upstreamModel: string,
      signal?: AbortSignal,
    ): Promise<ChatCompletionResponse> {
      let content = '';
      let reasoning = '';
      const tools = new Map<number, { id: string; name: string; arguments: string }>();
      let finish: ChatCompletionResponse['choices'][number]['finish_reason'] = null;
      let usage: ChatCompletionResponse['usage'];
      let id = `chatcmpl-${randomUUID()}`;
      let created = Math.floor(Date.now() / 1000);

      for await (const chunk of streamKiro(request, target, upstreamModel, {
        ...(signal ? { signal } : {}),
        integrityGate: true,
      })) {
        id = chunk.id;
        created = chunk.created;
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices[0];
        if (!choice) continue;
        if (choice.finish_reason) finish = choice.finish_reason;
        if (choice.delta.content) content += choice.delta.content;
        if (choice.delta.reasoning_content) reasoning += choice.delta.reasoning_content;
        for (const delta of choice.delta.tool_calls ?? []) {
          const index = delta.index ?? 0;
          const entry = tools.get(index) ?? { id: '', name: '', arguments: '' };
          if (delta.id) entry.id = delta.id;
          if (delta.function?.name) entry.name = delta.function.name;
          if (delta.function?.arguments) entry.arguments += delta.function.arguments;
          tools.set(index, entry);
        }
      }

      const toolCalls: ToolCall[] = [...tools.values()]
        .filter((tool) => tool.name)
        .map((tool) => ({
          id: tool.id || `call_${randomUUID()}`,
          type: 'function' as const,
          function: { name: tool.name, arguments: tool.arguments || '{}' },
        }));

      return {
        id,
        object: 'chat.completion',
        created,
        model: request.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: content || null,
              ...(reasoning ? { reasoning_content: reasoning } : {}),
              ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: finish ?? (toolCalls.length ? 'tool_calls' : 'stop'),
          },
        ],
        ...(usage ? { usage } : {}),
      };
    },

    streamChat(
      request: ChatCompletionRequest,
      target: ProviderTarget,
      upstreamModel: string,
      signal?: AbortSignal,
    ): AsyncIterable<ChatCompletionChunk> {
      // Every Kiro turn goes through the gate: it is what turns an ellipsis-only final, a malformed
      // tool wrapper or a refusal into a named failure instead of a plausible-looking answer. The
      // gateway emits `: keep-alive` comments while the turn is buffered, so silence is not a timeout.
      return streamKiro(request, target, upstreamModel, {
        ...(signal ? { signal } : {}),
        integrityGate: true,
      });
    },
  };
}
