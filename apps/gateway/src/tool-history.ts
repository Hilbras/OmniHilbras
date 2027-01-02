import type { ChatCompletionRequest, ChatMessage } from '@omnihilbras/contract';

/**
 * Tool-history flattening for combos.
 *
 * A combo can hold a text-only member (a model whose catalog states no tool support) next to
 * tool-capable models. Sending it the request's `tools` and `tool` turns fails or confuses it, so
 * the turn is rewritten as prose: assistant tool calls are inlined by name and tool results become
 * assistant text, while the request's tool definitions are dropped. The transcript keeps its
 * context; only the structured tool protocol is removed.
 */

const TOOL_CALL_PREFIX = '[Called tools: ';
const TOOL_RESULT_PREFIX = '[Tool result: ';

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content) {
    const part = record(raw);
    if (!part) continue;
    if (typeof part.text === 'string') parts.push(part.text);
    else if (part.type === 'tool_use' && typeof part.name === 'string') parts.push(`${TOOL_CALL_PREFIX}${part.name}]`);
    else if (part.type === 'tool_result') parts.push(`${TOOL_RESULT_PREFIX}${textOf(part.content)}]`);
    else if (part.type === 'image_url' || part.type === 'image') parts.push('[image]');
    else if (part.type === 'file' || part.type === 'document') parts.push('[file]');
    else if (part.type === 'input_audio' || part.type === 'audio') parts.push('[audio]');
    else if (part.type === 'video_url' || part.type === 'video') parts.push('[video]');
  }
  return parts.join('\n');
}

/** Rewrite one message into plain text, removing the structured tool fields. */
export function flattenToolMessage(message: ChatMessage): ChatMessage {
  const raw = message as ChatMessage & Record<string, unknown>;
  if (raw.role === 'tool') {
    return { role: 'assistant', content: `${TOOL_RESULT_PREFIX}${textOf(raw.content)}]` };
  }
  if (raw.role === 'assistant' && Array.isArray(raw.tool_calls) && raw.tool_calls.length > 0) {
    const names = raw.tool_calls
      .map((call) => {
        const entry = record(call);
        const fn = record(entry?.function);
        return String(fn?.name ?? entry?.name ?? 'tool');
      })
      .join(', ');
    const base = textOf(raw.content);
    const content = `${base}${base ? '\n' : ''}${TOOL_CALL_PREFIX}${names}]`;
    const { tool_calls: _toolCalls, ...rest } = raw;
    return { ...rest, content } as ChatMessage;
  }
  if (Array.isArray(raw.content)) {
    const hasToolBlock = raw.content.some((block) => {
      const part = record(block);
      return part?.type === 'tool_use' || part?.type === 'tool_result';
    });
    if (hasToolBlock) return { ...raw, content: textOf(raw.content) } as ChatMessage;
  }
  return message;
}

export function flattenToolHistory(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) => flattenToolMessage(message));
}

/** Whether the request carries tool definitions or tool turns that a tool-less member cannot take. */
export function carriesToolProtocol(request: ChatCompletionRequest): boolean {
  if (Array.isArray(request.tools) && request.tools.length > 0) return true;
  return request.messages.some((message) => {
    const raw = message as ChatMessage & Record<string, unknown>;
    if (raw.role === 'tool') return true;
    return Array.isArray(raw.tool_calls) && raw.tool_calls.length > 0;
  });
}

/** The same request with its tool protocol flattened into prose and its tool definitions removed. */
export function flattenToolRequest(request: ChatCompletionRequest): ChatCompletionRequest {
  const { tools: _tools, tool_choice: _toolChoice, ...rest } = request;
  return { ...rest, messages: flattenToolHistory(request.messages) };
}
