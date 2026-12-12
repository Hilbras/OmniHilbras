import { randomUUID } from 'node:crypto';
import type { ChatCompletionChunk, Usage } from '@omnihilbras/contract';
import { providerFetch } from '../http.ts';
import { fromGeminiResponse, type GeminiResponse, toGeminiRequest } from '../translators/gemini.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { ProviderRequestError } from './openai-compatible.ts';

function endpoint(baseUrl: string, model: string, stream: boolean): string {
  const base = baseUrl.replace(/\/+$/, '');
  const name = encodeURIComponent(model);
  return stream ? `${base}/models/${name}:streamGenerateContent?alt=sse` : `${base}/models/${name}:generateContent`;
}

function headers(target: ProviderTarget): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(target.apiKey ? { 'x-goog-api-key': target.apiKey } : {}),
    ...target.headers,
  };
}

async function* parseGeminiStream(body: ReadableStream<Uint8Array>, model: string) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const id = randomUUID();
  let usage: Usage | undefined;
  let finish: 'stop' | 'length' | 'tool_calls' | 'content_filter' = 'stop';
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
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let parsed: GeminiResponse;
          try {
            parsed = JSON.parse(data) as GeminiResponse;
          } catch {
            continue;
          }
          const candidate = parsed.candidates?.[0];
          const parts = candidate?.content?.parts ?? [];
          for (const part of parts) {
            if (part.text) {
              yield {
                id,
                object: 'chat.completion.chunk' as const,
                created: Math.floor(Date.now() / 1000),
                model,
                choices: [{ index: 0, delta: { content: part.text }, finish_reason: null }],
              } satisfies ChatCompletionChunk;
            } else if (part.functionCall) {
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
                          id: `call_${Date.now()}`,
                          type: 'function' as const,
                          function: {
                            name: part.functionCall.name,
                            arguments: JSON.stringify(part.functionCall.args ?? {}),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              } satisfies ChatCompletionChunk;
            }
          }
          if (candidate?.finishReason) {
            finish =
              candidate.finishReason === 'MAX_TOKENS'
                ? 'length'
                : candidate.finishReason === 'SAFETY'
                  ? 'content_filter'
                  : 'stop';
          }
          const metadata = parsed.usageMetadata;
          if (metadata) {
            const prompt = metadata.promptTokenCount ?? 0;
            const completion = metadata.candidatesTokenCount ?? 0;
            usage = {
              prompt_tokens: prompt,
              completion_tokens: completion,
              total_tokens: metadata.totalTokenCount ?? prompt + completion,
            };
          }
          if (candidate?.finishReason && usage) {
            yield {
              id,
              object: 'chat.completion.chunk' as const,
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [{ index: 0, delta: {}, finish_reason: finish }],
              usage,
            } satisfies ChatCompletionChunk;
            finalized = true;
            return;
          }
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
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    } satisfies ChatCompletionChunk;
  }
}

export function createGeminiAdapter(id = 'gemini'): ProviderAdapter {
  return {
    id,

    async chat(request, target, upstreamModel, signal) {
      const wire = toGeminiRequest(request);
      const response = await providerFetch(endpoint(target.baseUrl, upstreamModel, false), {
        method: 'POST',
        headers: headers(target),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        dispatcher: target.dispatcher,
      });
      if (!response.ok) {
        throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
      }
      const json = (await response.json()) as GeminiResponse;
      return { ...fromGeminiResponse(json), model: request.model };
    },

    async *streamChat(request, target, upstreamModel, signal) {
      const wire = toGeminiRequest(request);
      const response = await providerFetch(endpoint(target.baseUrl, upstreamModel, true), {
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
      yield* parseGeminiStream(response.body, request.model);
    },
  };
}
