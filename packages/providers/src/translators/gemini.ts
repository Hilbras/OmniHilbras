import type { ChatCompletionRequest, ChatCompletionResponse, ChatMessage, ToolCall } from '@omnihilbras/contract';
import { sanitizeToolParameters } from '../tool-schema.ts';

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType: string; fileUri: string };
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiRequest {
  contents: GeminiContent[];
  systemInstruction?: { parts: Array<{ text: string }> };
  generationConfig?: Record<string, unknown>;
  tools?: Array<{ functionDeclarations: Array<Record<string, unknown>> }>;
  toolConfig?: Record<string, unknown>;
}

export interface GeminiResponse {
  candidates?: Array<{
    content?: { role?: string; parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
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

function parseDataUrl(value: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,([\s\S]*)$/.exec(value);
  return match?.[1] ? { mimeType: match[1], data: match[2] ?? '' } : null;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  mpeg: 'video/mpeg',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

function mimeFromName(name: string, fallback: string): string {
  const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(name)?.[1]?.toLowerCase();
  return (extension && MIME_BY_EXTENSION[extension]) || fallback;
}

function messageParts(message: ChatMessage): GeminiPart[] {
  const parts: GeminiPart[] = [];
  if (typeof message.content === 'string') {
    if (message.content) parts.push({ text: message.content });
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type === 'text') parts.push({ text: part.text });
      else if (part.type === 'image_url') {
        const inline = parseDataUrl(part.image_url.url);
        if (inline) parts.push({ inlineData: inline });
        else parts.push({ text: `[image: ${part.image_url.url}]` });
      } else if (part.type === 'file') {
        const location = part.file.file_data ?? part.file.file_url;
        const inline = location ? parseDataUrl(location) : null;
        if (inline) {
          parts.push({ inlineData: inline });
        } else if (location && /^https?:\/\//i.test(location)) {
          // Gemini fetches only Google-hosted files/YouTube here; a public URL is passed through as-is.
          parts.push({
            fileData: {
              mimeType: mimeFromName(part.file.filename ?? location, 'application/octet-stream'),
              fileUri: location,
            },
          });
        } else {
          parts.push({ text: `[file: ${part.file.filename ?? part.file.file_id ?? 'attachment'}]` });
        }
      } else if (part.type === 'input_audio') {
        const mimeType = part.input_audio.format.includes('/')
          ? part.input_audio.format
          : `audio/${part.input_audio.format}`;
        parts.push({ inlineData: { mimeType, data: part.input_audio.data } });
      } else if (part.type === 'video_url') {
        const inline = parseDataUrl(part.video_url.url);
        if (inline) parts.push({ inlineData: inline });
        else
          parts.push({
            fileData: { mimeType: mimeFromName(part.video_url.url, 'video/mp4'), fileUri: part.video_url.url },
          });
      }
    }
  }
  return parts;
}

export function toGeminiRequest(request: ChatCompletionRequest): GeminiRequest {
  const contents: GeminiContent[] = [];
  const system: string[] = [];
  const toolNames = new Map<string, string>();

  for (const message of request.messages) {
    if (message.role === 'system') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : messageParts(message)
              .map((part) => part.text ?? '')
              .join('\n');
      if (text) system.push(text);
      continue;
    }
    if (message.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: toolNames.get(message.tool_call_id ?? '') ?? message.tool_call_id ?? 'tool',
              response: { result: typeof message.content === 'string' ? message.content : '' },
            },
          },
        ],
      });
      continue;
    }
    const parts = messageParts(message);
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) {
        toolNames.set(call.id, call.function.name);
        parts.push({ functionCall: { name: call.function.name, args: parseArguments(call.function.arguments) } });
      }
    }
    if (parts.length > 0) contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts });
  }

  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.top_p !== undefined) generationConfig.topP = request.top_p;
  if (request.max_tokens !== undefined) generationConfig.maxOutputTokens = request.max_tokens;
  if (request.max_completion_tokens !== undefined) generationConfig.maxOutputTokens = request.max_completion_tokens;
  if (request.stop !== undefined)
    generationConfig.stopSequences = Array.isArray(request.stop) ? request.stop : [request.stop];

  const tools = request.tools?.map((tool) => ({
    functionDeclarations: [
      {
        name: tool.function.name,
        ...(tool.function.description ? { description: tool.function.description } : {}),
        parameters: sanitizeToolParameters(tool.function.parameters) ?? tool.function.parameters,
      },
    ],
  }));

  let toolConfig: Record<string, unknown> | undefined;
  if (request.tool_choice === 'none') toolConfig = { functionCallingConfig: { mode: 'NONE' } };
  else if (request.tool_choice === 'required') toolConfig = { functionCallingConfig: { mode: 'ANY' } };
  else if (request.tool_choice === 'auto') toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
  else if (request.tool_choice && typeof request.tool_choice === 'object') {
    toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [request.tool_choice.function.name] } };
  }

  return {
    contents,
    ...(system.length > 0 ? { systemInstruction: { parts: [{ text: system.join('\n\n') }] } } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    ...(tools ? { tools } : {}),
    ...(toolConfig ? { toolConfig } : {}),
  };
}

export function fromGeminiResponse(response: GeminiResponse): ChatCompletionResponse {
  const candidate = response.candidates?.[0];
  const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  const toolCalls: ToolCall[] = (candidate?.content?.parts ?? [])
    .filter((part) => part.functionCall)
    .map((part, index) => ({
      id: `call_${Date.now()}_${index}`,
      type: 'function' as const,
      function: { name: part.functionCall?.name ?? '', arguments: JSON.stringify(part.functionCall?.args ?? {}) },
    }));
  const finishReason =
    candidate?.finishReason === 'MAX_TOKENS'
      ? 'length'
      : candidate?.finishReason === 'SAFETY'
        ? 'content_filter'
        : toolCalls.length > 0
          ? 'tool_calls'
          : 'stop';
  const prompt = response.usageMetadata?.promptTokenCount ?? 0;
  const completion = response.usageMetadata?.candidatesTokenCount ?? 0;
  const cached = response.usageMetadata?.cachedContentTokenCount ?? 0;
  return {
    id: `gemini_${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: '',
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
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: response.usageMetadata?.totalTokenCount ?? prompt + completion,
      ...(cached ? { cached_tokens: cached } : {}),
    },
  };
}
