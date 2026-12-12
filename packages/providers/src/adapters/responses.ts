import { randomUUID } from 'node:crypto';
import type { ChatCompletionChunk, Usage } from '@omnihilbras/contract';
import { providerFetch } from '../http.ts';
import {
  fromResponsesWireResponse,
  type ResponsesWireResponse,
  toResponsesWireRequest,
} from '../translators/responses.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { ProviderRequestError } from './openai-compatible.ts';

interface ResponsesEvent {
  type?: string;
  delta?: string;
  item?: { type?: string; call_id?: string; name?: string; arguments?: string };
  response?: ResponsesWireResponse & { error?: { message?: string } };
  error?: { message?: string } | string;
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/responses`;
}

function headers(target: ProviderTarget): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
    ...target.headers,
  };
}

export async function* parseResponsesStream(body: ReadableStream<Uint8Array>, model: string) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const id = randomUUID();
  let usage: Usage | undefined;
  let toolEmitted = false;
  let finalized = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data || data === '[DONE]') {
          boundary = buffer.indexOf('\n\n');
          continue;
        }
        let parsed: ResponsesEvent;
        try {
          parsed = JSON.parse(data) as ResponsesEvent;
        } catch {
          boundary = buffer.indexOf('\n\n');
          continue;
        }
        const failure =
          parsed.type === 'error'
            ? typeof parsed.error === 'string'
              ? parsed.error
              : parsed.error?.message
            : parsed.type === 'response.failed'
              ? parsed.response?.error?.message
              : undefined;
        if (failure) throw new Error(failure);
        if (
          (parsed.type === 'response.reasoning_summary_text.delta' ||
            parsed.type === 'response.reasoning_text.delta') &&
          parsed.delta
        ) {
          yield {
            id,
            object: 'chat.completion.chunk' as const,
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { reasoning_content: parsed.delta }, finish_reason: null }],
          } satisfies ChatCompletionChunk;
        } else if (parsed.type === 'response.output_text.delta' && parsed.delta) {
          yield {
            id,
            object: 'chat.completion.chunk' as const,
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { content: parsed.delta }, finish_reason: null }],
          } satisfies ChatCompletionChunk;
        } else if (parsed.type === 'response.output_item.done' && parsed.item?.type === 'function_call') {
          toolEmitted = true;
          yield {
            id,
            object: 'chat.completion.chunk' as const,
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      id: parsed.item.call_id ?? randomUUID(),
                      type: 'function' as const,
                      function: { name: parsed.item.name ?? '', arguments: parsed.item.arguments ?? '{}' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          } satisfies ChatCompletionChunk;
        } else if (parsed.type === 'response.completed') {
          const metadata = parsed.response?.usage;
          if (metadata) {
            const prompt = metadata.input_tokens ?? 0;
            const completion = metadata.output_tokens ?? 0;
            const cached = metadata.input_tokens_details?.cached_tokens ?? 0;
            usage = {
              prompt_tokens: prompt,
              completion_tokens: completion,
              total_tokens: metadata.total_tokens ?? prompt + completion,
              ...(cached ? { cached_tokens: cached } : {}),
            };
          }
          yield {
            id,
            object: 'chat.completion.chunk' as const,
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: {}, finish_reason: toolEmitted ? 'tool_calls' : 'stop' }],
            ...(usage ? { usage } : {}),
          } satisfies ChatCompletionChunk;
          finalized = true;
          return;
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!finalized) {
    yield {
      id,
      object: 'chat.completion.chunk' as const,
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: {}, finish_reason: toolEmitted ? 'tool_calls' : 'stop' }],
      ...(usage ? { usage } : {}),
    } satisfies ChatCompletionChunk;
  }
}

export function createResponsesAdapter(id = 'responses'): ProviderAdapter {
  return {
    id,

    async chat(request, target, upstreamModel, signal) {
      const wire = toResponsesWireRequest({ ...request, model: upstreamModel, stream: false });
      const response = await providerFetch(endpoint(target.baseUrl), {
        method: 'POST',
        headers: headers(target),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        dispatcher: target.dispatcher,
      });
      if (!response.ok) {
        throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
      }
      const json = (await response.json()) as ResponsesWireResponse;
      return { ...fromResponsesWireResponse(json), model: request.model };
    },

    async *streamChat(request, target, upstreamModel, signal) {
      const wire = toResponsesWireRequest({ ...request, model: upstreamModel, stream: true });
      const response = await providerFetch(endpoint(target.baseUrl), {
        method: 'POST',
        headers: headers(target),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        dispatcher: target.dispatcher,
      });
      if (!response.ok) {
        throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
      }
      if (!response.body) throw new ProviderRequestError(target.providerId, 502, 'provider returned an empty stream');
      yield* parseResponsesStream(response.body, request.model);
    },
  };
}
