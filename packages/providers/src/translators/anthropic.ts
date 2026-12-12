import type {
  AnthropicContentBlock,
  AnthropicMessageRequest,
  AnthropicMessageResponse,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ContentPart,
  ToolCall,
} from '@omnihilbras/contract';
import { sanitizeToolParameters } from '../tool-schema.ts';

function systemText(system: AnthropicMessageRequest['system']): string | undefined {
  if (!system) return undefined;
  return typeof system === 'string' ? system : system.map((block) => block.text).join('\n');
}

function documentFilename(mediaType: string): string {
  if (mediaType === 'application/pdf') return 'document.pdf';
  if (mediaType.startsWith('text/')) return 'document.txt';
  return 'document';
}

function contentToParts(blocks: AnthropicContentBlock[]): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const block of blocks) {
    if (block.type === 'text') parts.push({ type: 'text', text: block.text });
    if (block.type === 'image') {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` },
      });
    }
    if (block.type === 'document') {
      if (block.source.type === 'base64') {
        parts.push({
          type: 'file',
          file: {
            filename: block.title ?? documentFilename(block.source.media_type),
            file_data: `data:${block.source.media_type};base64,${block.source.data}`,
          },
        });
      } else if (block.source.type === 'text') {
        parts.push({ type: 'text', text: block.source.data });
      } else {
        parts.push({
          type: 'file',
          file: {
            ...(block.title ? { filename: block.title } : {}),
            file_data: block.source.url,
          },
        });
      }
    }
  }
  return parts;
}

/**
 * Anthropic Messages → internal OpenAI-shaped request.
 * Tool results become `tool` messages; assistant tool_use becomes `tool_calls`.
 */
export function toOpenAIRequest(request: AnthropicMessageRequest): ChatCompletionRequest {
  const messages: ChatMessage[] = [];
  const system = systemText(request.system);
  if (system) messages.push({ role: 'system', content: system });

  for (const message of request.messages) {
    if (typeof message.content === 'string') {
      messages.push({ role: message.role, content: message.content });
      continue;
    }
    const parts = contentToParts(message.content);
    const toolResults = message.content.filter((block) => block.type === 'tool_result');
    const toolUses = message.content.filter((block) => block.type === 'tool_use');

    if (parts.length > 0 || (toolUses.length === 0 && toolResults.length === 0)) {
      const first = parts[0];
      const content = parts.length === 1 && first?.type === 'text' ? first.text : parts;
      messages.push({ role: message.role, content });
    }
    if (toolUses.length > 0) {
      const toolCalls: ToolCall[] = toolUses.map((block) => ({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input) },
      }));
      messages.push({ role: 'assistant', content: null, tool_calls: toolCalls });
    }
    for (const result of toolResults) {
      messages.push({
        role: 'tool',
        tool_call_id: result.tool_use_id,
        content: result.content ?? '',
      });
    }
  }

  const tools = request.tools?.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.input_schema,
    },
  }));

  let toolChoice: ChatCompletionRequest['tool_choice'];
  if (request.tool_choice) {
    if (request.tool_choice.type === 'tool') {
      toolChoice = { type: 'function', function: { name: request.tool_choice.name } };
    } else {
      toolChoice = request.tool_choice.type === 'any' ? 'required' : 'auto';
    }
  }

  return {
    model: request.model,
    messages,
    max_tokens: request.max_tokens,
    ...(request.stream === undefined ? {} : { stream: request.stream }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(request.stop_sequences === undefined ? {} : { stop: request.stop_sequences }),
    ...(tools ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
}

/** Internal OpenAI-shaped response → Anthropic message. */
export function fromOpenAIResponse(response: ChatCompletionResponse, model: string): AnthropicMessageResponse {
  const choice = response.choices[0];
  const content: AnthropicMessageResponse['content'] = [];
  if (choice?.message.content) content.push({ type: 'text', text: choice.message.content });
  for (const call of choice?.message.tool_calls ?? []) {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
    } catch {
      input = { raw: call.function.arguments };
    }
    content.push({ type: 'tool_use', id: call.id, name: call.function.name, input });
  }
  if (content.length === 0) content.push({ type: 'text', text: '' });

  const stopReason =
    choice?.finish_reason === 'tool_calls'
      ? 'tool_use'
      : choice?.finish_reason === 'length'
        ? 'max_tokens'
        : 'end_turn';

  return {
    id: response.id,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: response.usage?.prompt_tokens ?? 0,
      output_tokens: response.usage?.completion_tokens ?? 0,
    },
  };
}

function parseArguments(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    return { raw: value };
  }
}

function toAnthropicBlocks(content: ChatMessage['content']): AnthropicContentBlock[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: AnthropicContentBlock[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image_url') {
      const match = /^data:([^;]+);base64,(.+)$/.exec(part.image_url.url);
      if (match?.[1] && match[2]) {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
      } else {
        blocks.push({ type: 'text', text: `[image: ${part.image_url.url}]` });
      }
    } else if (part.type === 'file') {
      const filename = part.file.filename;
      const location = part.file.file_data ?? part.file.file_url;
      const match = location ? /^data:([^;,]+);base64,([\s\S]*)$/.exec(location) : null;
      if (match?.[1]) {
        const mediaType = match[1];
        const bytes = match[2] ?? '';
        if (mediaType === 'text/plain') {
          blocks.push({
            type: 'document',
            source: { type: 'text', media_type: 'text/plain', data: Buffer.from(bytes, 'base64').toString('utf8') },
            ...(filename ? { title: filename } : {}),
          });
        } else if (mediaType.startsWith('image/')) {
          blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: bytes } });
        } else {
          blocks.push({
            type: 'document',
            source: { type: 'base64', media_type: mediaType, data: bytes },
            ...(filename ? { title: filename } : {}),
          });
        }
      } else if (location && /^https?:\/\//i.test(location)) {
        blocks.push({
          type: 'document',
          source: { type: 'url', url: location },
          ...(filename ? { title: filename } : {}),
        });
      } else {
        // Anthropic has no file-id block; keep the reference visible instead of dropping it silently.
        blocks.push({
          type: 'text',
          text: `[file: ${filename ?? part.file.file_id ?? 'attachment'}]`,
        });
      }
    } else if (part.type === 'input_audio') {
      blocks.push({
        type: 'text',
        text: `[audio: ${part.input_audio.format} audio is not supported by Anthropic models]`,
      });
    } else if (part.type === 'video_url') {
      blocks.push({ type: 'text', text: `[video: ${part.video_url.url}]` });
    }
  }
  return blocks;
}

/** Internal OpenAI-shaped request → Anthropic Messages wire request. */
export function toAnthropicRequest(request: ChatCompletionRequest): AnthropicMessageRequest {
  const systemParts: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> = [];
  let pendingToolResults: AnthropicContentBlock[] = [];

  const flushToolResults = () => {
    if (pendingToolResults.length === 0) return;
    messages.push({ role: 'user', content: pendingToolResults });
    pendingToolResults = [];
  };

  for (const message of request.messages) {
    if (message.role === 'system') {
      if (typeof message.content === 'string') systemParts.push(message.content);
      else if (Array.isArray(message.content)) {
        systemParts.push(
          message.content
            .filter((part) => part.type === 'text')
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join('\n'),
        );
      }
      continue;
    }
    if (message.role === 'tool') {
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: message.tool_call_id ?? '',
        content: typeof message.content === 'string' ? message.content : '',
      });
      continue;
    }
    flushToolResults();
    if (message.role === 'user') {
      messages.push({ role: 'user', content: toAnthropicBlocks(message.content) });
      continue;
    }
    const blocks = toAnthropicBlocks(message.content);
    for (const call of message.tool_calls ?? []) {
      blocks.push({
        type: 'tool_use',
        id: call.id,
        name: call.function.name,
        input: parseArguments(call.function.arguments),
      });
    }
    messages.push({ role: 'assistant', content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }] });
  }
  flushToolResults();

  const tools = request.tools?.map((tool) => ({
    name: tool.function.name,
    ...(tool.function.description ? { description: tool.function.description } : {}),
    input_schema: sanitizeToolParameters(tool.function.parameters) ?? tool.function.parameters,
  }));

  let toolChoice: AnthropicMessageRequest['tool_choice'];
  if (request.tool_choice === 'required') toolChoice = { type: 'any' };
  else if (request.tool_choice === 'auto') toolChoice = { type: 'auto' };
  else if (request.tool_choice && typeof request.tool_choice === 'object') {
    toolChoice = { type: 'tool', name: request.tool_choice.function.name };
  }

  return {
    model: request.model,
    max_tokens: request.max_tokens ?? request.max_completion_tokens ?? 4096,
    messages,
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    ...(request.stream === undefined ? {} : { stream: request.stream }),
    ...(request.temperature === undefined ? {} : { temperature: Math.min(request.temperature, 1) }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(request.stop === undefined
      ? {}
      : { stop_sequences: Array.isArray(request.stop) ? request.stop : [request.stop] }),
    ...(tools ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
}

/** Anthropic message → internal OpenAI-shaped response. */
export function fromAnthropicResponse(response: AnthropicMessageResponse): ChatCompletionResponse {
  const text = response.content
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');
  const toolCalls: ToolCall[] = response.content
    .filter((block) => block.type === 'tool_use')
    .map((block) =>
      block.type === 'tool_use'
        ? {
            id: block.id,
            type: 'function' as const,
            function: { name: block.name, arguments: JSON.stringify(block.input) },
          }
        : { id: '', type: 'function' as const, function: { name: '', arguments: '{}' } },
    )
    .filter((call) => call.id !== '');
  const finishReason =
    response.stop_reason === 'tool_use' ? 'tool_calls' : response.stop_reason === 'max_tokens' ? 'length' : 'stop';
  const cacheRead = response.usage.cache_read_input_tokens ?? 0;
  const cacheWrite = response.usage.cache_creation_input_tokens ?? 0;
  // Claude's input_tokens excludes the cache; fold both back in so prompt_tokens is cache-inclusive.
  const input = response.usage.input_tokens + cacheRead + cacheWrite;
  const output = response.usage.output_tokens;
  return {
    id: response.id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: response.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text ? text : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
      ...(cacheRead ? { cached_tokens: cacheRead } : {}),
      ...(cacheWrite ? { cache_creation_tokens: cacheWrite } : {}),
    },
  };
}
