import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ContentPart,
  ResponsesOutputItem,
  ResponsesRequest,
  ResponsesResponse,
} from '@omnihilbras/contract';
import { sanitizeToolParameters } from '../tool-schema.ts';

function inputContentToChat(content: unknown): ChatMessage['content'] {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: ContentPart[] = [];
  for (const raw of content) {
    const part = raw as Record<string, unknown>;
    if (part.type === 'input_text' || part.type === 'output_text') {
      if (typeof part.text === 'string') parts.push({ type: 'text', text: part.text });
    } else if (part.type === 'input_image') {
      const image = part.image_url;
      const imageObject =
        image && typeof image === 'object' ? (image as { url?: unknown; detail?: unknown }) : undefined;
      const url =
        typeof image === 'string' ? image : typeof imageObject?.url === 'string' ? imageObject.url : undefined;
      const rawDetail = part.detail ?? imageObject?.detail;
      const detail = rawDetail === 'auto' || rawDetail === 'low' || rawDetail === 'high' ? rawDetail : undefined;
      if (url) parts.push({ type: 'image_url', image_url: { url, ...(detail ? { detail } : {}) } });
    } else if (part.type === 'input_file') {
      parts.push({
        type: 'file',
        file: {
          ...(typeof part.filename === 'string' ? { filename: part.filename } : {}),
          ...(typeof part.file_data === 'string' ? { file_data: part.file_data } : {}),
          ...(typeof part.file_id === 'string' ? { file_id: part.file_id } : {}),
          ...(typeof part.file_url === 'string' ? { file_url: part.file_url } : {}),
        },
      });
    } else if (part.type === 'input_audio') {
      const audio = part.input_audio as { data?: unknown; format?: unknown } | undefined;
      if (typeof audio?.data === 'string' && typeof audio.format === 'string') {
        parts.push({ type: 'input_audio', input_audio: { data: audio.data, format: audio.format } });
      }
    } else if (part.type === 'input_video') {
      if (typeof part.video_url === 'string') {
        parts.push({
          type: 'video_url',
          video_url: {
            url: part.video_url,
            ...(part.processing === 'agentic' || part.processing === 'static' ? { processing: part.processing } : {}),
          },
        });
      }
    }
  }
  if (parts.length === 1 && parts[0]?.type === 'text') return parts[0].text;
  return parts;
}

/** OpenAI Responses request → internal chat request. */
export function toChatRequest(request: ResponsesRequest): ChatCompletionRequest {
  const messages: ChatMessage[] = [];
  if (request.instructions) messages.push({ role: 'system', content: request.instructions });

  if (typeof request.input === 'string') {
    messages.push({ role: 'user', content: request.input });
  } else if (Array.isArray(request.input)) {
    for (const item of request.input) {
      if (item.type === 'function_call') {
        const call = {
          id: item.call_id,
          type: 'function' as const,
          function: { name: item.name, arguments: item.arguments ?? '{}' },
        };
        // Consecutive calls from one assistant turn belong to a single assistant message so the
        // provider sees the same shape it emitted. A text-only assistant message immediately
        // before them is the same turn, so its calls attach to that message.
        const previous = messages[messages.length - 1];
        if (previous && previous.role === 'assistant') {
          previous.tool_calls = [...(previous.tool_calls ?? []), call];
        } else {
          messages.push({ role: 'assistant', content: null, tool_calls: [call] });
        }
        continue;
      }
      if (item.type === 'function_call_output') {
        messages.push({
          role: 'tool',
          tool_call_id: item.call_id,
          content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output),
        });
        continue;
      }
      // A message item; `type: 'message'` is optional on the wire.
      messages.push({
        role: item.role === 'developer' ? 'system' : item.role,
        content: inputContentToChat(item.content),
      });
    }
  }

  const tools = request.tools?.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.parameters,
    },
  }));

  let toolChoice: ChatCompletionRequest['tool_choice'];
  if (request.tool_choice === 'auto' || request.tool_choice === 'none' || request.tool_choice === 'required') {
    toolChoice = request.tool_choice;
  } else if (request.tool_choice) {
    toolChoice = { type: 'function', function: { name: request.tool_choice.name } };
  }

  return {
    model: request.model,
    messages,
    ...(request.stream === undefined ? {} : { stream: request.stream }),
    ...(request.max_output_tokens === undefined ? {} : { max_tokens: request.max_output_tokens }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(tools ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
}

/** Internal chat response → OpenAI Responses response. */
export function fromChatResponse(response: ChatCompletionResponse, model: string): ResponsesResponse {
  const choice = response.choices[0];
  const output: ResponsesOutputItem[] = [];
  const text = choice?.message.content ?? '';
  if (text || (choice?.message.tool_calls?.length ?? 0) === 0) {
    output.push({
      id: `msg_${response.id}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    });
  }
  for (const call of choice?.message.tool_calls ?? []) {
    output.push({
      id: `fc_${call.id}`,
      type: 'function_call',
      call_id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
      status: 'completed',
    });
  }
  const input = response.usage?.prompt_tokens ?? 0;
  const completion = response.usage?.completion_tokens ?? 0;
  return {
    id: `resp_${response.id}`,
    object: 'response',
    created_at: response.created,
    status: 'completed',
    model,
    output,
    usage: { input_tokens: input, output_tokens: completion, total_tokens: input + completion },
  };
}

interface ResponsesWireItem {
  type?: string;
  role?: string;
  content?: Array<Record<string, unknown>>;
  call_id?: string;
  name?: string;
  arguments?: string;
  output?: string;
}

export interface ResponsesWireRequest {
  model: string;
  input: ResponsesWireItem[];
  instructions?: string;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  tools?: Array<Record<string, unknown>>;
  tool_choice?: unknown;
  stream?: boolean;
}

export interface ResponsesWireResponse {
  id: string;
  created_at?: number;
  model?: string;
  status?: string;
  output?: Array<{
    type?: string;
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
    call_id?: string;
    name?: string;
    arguments?: string;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
  };
}

function messageText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'image_url') return `[image: ${part.image_url.url}]`;
      if (part.type === 'file') return `[file: ${part.file.filename ?? part.file.file_id ?? 'attachment'}]`;
      if (part.type === 'input_audio') return `[audio: ${part.input_audio.format}]`;
      return `[video: ${part.video_url.url}]`;
    })
    .join('');
}

/** OpenAI Responses user content parts, in the exact shapes its input array uses. */
function userWireContent(content: ChatMessage['content']): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content ? [{ type: 'input_text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.map((part) => {
    if (part.type === 'text') return { type: 'input_text', text: part.text };
    if (part.type === 'image_url') {
      return {
        type: 'input_image',
        image_url: part.image_url.url,
        ...(part.image_url.detail ? { detail: part.image_url.detail } : {}),
      };
    }
    if (part.type === 'file') {
      return {
        type: 'input_file',
        ...(part.file.filename ? { filename: part.file.filename } : {}),
        ...(part.file.file_data ? { file_data: part.file.file_data } : {}),
        ...(part.file.file_id ? { file_id: part.file.file_id } : {}),
        ...(part.file.file_url ? { file_url: part.file.file_url } : {}),
      };
    }
    if (part.type === 'input_audio') {
      return { type: 'input_audio', input_audio: part.input_audio };
    }
    return {
      type: 'input_video',
      video_url: part.video_url.url,
      ...(part.video_url.processing ? { processing: part.video_url.processing } : {}),
    };
  });
}

/** Internal chat request → upstream Responses wire request. */
export function toResponsesWireRequest(request: ChatCompletionRequest): ResponsesWireRequest {
  const input: ResponsesWireItem[] = [];
  const instructions: string[] = [];

  for (const message of request.messages) {
    if (message.role === 'system') {
      const text = messageText(message.content);
      if (text) instructions.push(text);
      continue;
    }
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id ?? '',
        output: typeof message.content === 'string' ? message.content : '',
      });
      continue;
    }
    if (message.role === 'assistant') {
      const text = messageText(message.content);
      if (text) input.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const call of message.tool_calls ?? []) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
      continue;
    }
    input.push({ role: 'user', content: userWireContent(message.content) });
  }

  const tools = request.tools?.map((tool) => ({
    type: 'function',
    name: tool.function.name,
    ...(tool.function.description ? { description: tool.function.description } : {}),
    parameters: sanitizeToolParameters(tool.function.parameters) ?? tool.function.parameters,
  }));

  let toolChoice: unknown;
  if (request.tool_choice === 'auto' || request.tool_choice === 'none' || request.tool_choice === 'required') {
    toolChoice = request.tool_choice;
  } else if (request.tool_choice) {
    toolChoice = { type: 'function', name: request.tool_choice.function.name };
  }

  return {
    model: request.model,
    input,
    ...(instructions.length > 0 ? { instructions: instructions.join('\n\n') } : {}),
    ...(request.max_tokens === undefined ? {} : { max_output_tokens: request.max_tokens }),
    ...(request.max_completion_tokens === undefined ? {} : { max_output_tokens: request.max_completion_tokens }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(tools ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    ...(request.stream === undefined ? {} : { stream: request.stream }),
  };
}

/** Upstream Responses wire response → internal chat response. */
export function fromResponsesWireResponse(response: ResponsesWireResponse): ChatCompletionResponse {
  const output = response.output ?? [];
  const text = output
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? '')
    .join('');
  const toolCalls = output
    .filter((item) => item.type === 'function_call')
    .map((item) => ({
      id: item.call_id ?? '',
      type: 'function' as const,
      function: { name: item.name ?? '', arguments: item.arguments ?? '{}' },
    }))
    .filter((call) => call.id !== '');
  const input = response.usage?.input_tokens ?? 0;
  const completion = response.usage?.output_tokens ?? 0;
  const cached = response.usage?.input_tokens_details?.cached_tokens ?? 0;
  return {
    id: response.id,
    object: 'chat.completion',
    created: response.created_at ?? Math.floor(Date.now() / 1000),
    model: response.model ?? '',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text ? text : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      },
    ],
    usage: {
      prompt_tokens: input,
      completion_tokens: completion,
      total_tokens: response.usage?.total_tokens ?? input + completion,
      ...(cached ? { cached_tokens: cached } : {}),
    },
  };
}
