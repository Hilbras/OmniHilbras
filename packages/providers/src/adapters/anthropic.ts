import { randomUUID } from 'node:crypto';
import type { AnthropicMessageResponse, ChatCompletionChunk, Usage } from '@omnihilbras/contract';
import { providerFetch } from '../http.ts';
import { fromAnthropicResponse, toAnthropicRequest } from '../translators/anthropic.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { buildZcodeSignedHeaders, parseZcodeSigningCredential, zcodeRequiresSigning } from '../zcode/signing.ts';
import { ProviderRequestError } from './openai-compatible.ts';

interface StreamEvent {
  type?: string;
  index?: number;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
      output_tokens?: number;
    };
  };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
  usage?: { output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/messages`;
}

/** A provider's JSON envelope with `code`/`msg` and nothing Anthropic-shaped is a business error. */
function anthropicEnvelopeError(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.content)) return undefined;
  if (record.type === 'error' && record.error && typeof record.error === 'object') {
    const error = record.error as Record<string, unknown>;
    return typeof error.message === 'string' ? error.message : JSON.stringify(record.error);
  }
  // ZCode's non-4.0 endpoint answers `{"code":0,"msg":"","logid":…}` — a success envelope with no
  // message at all, which used to reach fromAnthropicResponse and throw a TypeError.
  if (record.code !== undefined || record.logid !== undefined || record.msg !== undefined) {
    const msg = typeof record.msg === 'string' && record.msg.trim();
    return msg || `provider returned an empty envelope (code ${String(record.code ?? 'unknown')})`;
  }
  return undefined;
}

function headers(target: ProviderTarget): Record<string, string> {
  const oauth = target.credential?.accessToken;
  return {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    ...(oauth ? { authorization: `Bearer ${oauth}` } : target.apiKey ? { 'x-api-key': target.apiKey } : {}),
    ...target.headers,
  };
}

/**
 * ZCode coding-plan API keys sign each request (client-signing v4 — docs/zcode-4-protocol.md).
 *
 * The Start Plan account JWT does not sign; only the API-key shape `<apiKeyId>.<secret>` or a
 * chatglm.site host does. Signing adds per-request headers, so it runs before each request rather
 * than being baked into the static header set.
 */
async function requestHeaders(target: ProviderTarget): Promise<Record<string, string>> {
  const base = headers(target);
  if (target.providerId !== 'zcode') return base;
  const raw = target.apiKey ?? target.credential?.accessToken;
  if (!zcodeRequiresSigning(raw, target.baseUrl)) return base;
  const credential = parseZcodeSigningCredential(raw ?? '');
  if (!credential) return base;
  try {
    const origin = new URL(target.baseUrl).origin;
    const clientVersion = base['x-zcode-app-version'] ?? base['X-ZCode-App-Version'] ?? '4.2.1';
    const signed = await buildZcodeSignedHeaders(credential, origin, { clientVersion });
    return { ...base, ...signed };
  } catch {
    // A handshake failure must not turn a provider refusal into a gateway crash; send the request
    // unsigned and let the provider answer (it reports SERVICE_AUTHENTICATION_INVALID clearly).
    return base;
  }
}

async function* parseStream(body: ReadableStream<Uint8Array>, model: string) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let id: string = randomUUID();
  let responseModel = model;
  let finish: 'stop' | 'length' | 'tool_calls' = 'stop';
  let usage: Usage | undefined;
  const toolBlocks = new Map<number, { id: string; name: string; json: string }>();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event = '';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (data) {
          let parsed: StreamEvent;
          try {
            parsed = JSON.parse(data) as StreamEvent;
          } catch {
            parsed = {};
          }
          const type = event || parsed.type;
          if (type === 'message_start') {
            id = parsed.message?.id ?? id;
            responseModel = parsed.message?.model ?? responseModel;
            const start = parsed.message?.usage;
            if (start?.input_tokens !== undefined) {
              const cacheRead = start.cache_read_input_tokens ?? 0;
              const cacheWrite = start.cache_creation_input_tokens ?? 0;
              const input = start.input_tokens + cacheRead + cacheWrite;
              usage = {
                prompt_tokens: input,
                completion_tokens: 0,
                total_tokens: input,
                ...(cacheRead ? { cached_tokens: cacheRead } : {}),
                ...(cacheWrite ? { cache_creation_tokens: cacheWrite } : {}),
              };
            }
          } else if (type === 'content_block_start') {
            if (parsed.content_block?.type === 'tool_use' && parsed.index !== undefined) {
              toolBlocks.set(parsed.index, {
                id: parsed.content_block.id ?? randomUUID(),
                name: parsed.content_block.name ?? '',
                json: '',
              });
            }
          } else if (type === 'content_block_delta') {
            if (parsed.delta?.type === 'text_delta' && parsed.delta.text) {
              yield {
                id,
                object: 'chat.completion.chunk' as const,
                created: Math.floor(Date.now() / 1000),
                model: responseModel,
                choices: [{ index: 0, delta: { content: parsed.delta.text }, finish_reason: null }],
              } satisfies ChatCompletionChunk;
            } else if (parsed.delta?.type === 'input_json_delta' && parsed.index !== undefined) {
              const tool = toolBlocks.get(parsed.index);
              if (tool) tool.json += parsed.delta.partial_json ?? '';
            }
          } else if (type === 'content_block_stop' && parsed.index !== undefined) {
            const tool = toolBlocks.get(parsed.index);
            if (tool) {
              toolBlocks.delete(parsed.index);
              yield {
                id,
                object: 'chat.completion.chunk' as const,
                created: Math.floor(Date.now() / 1000),
                model: responseModel,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          id: tool.id,
                          type: 'function' as const,
                          function: { name: tool.name, arguments: tool.json || '{}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              } satisfies ChatCompletionChunk;
            }
          } else if (type === 'message_delta') {
            if (parsed.delta?.stop_reason) {
              finish =
                parsed.delta.stop_reason === 'tool_use'
                  ? 'tool_calls'
                  : parsed.delta.stop_reason === 'max_tokens'
                    ? 'length'
                    : 'stop';
            }
            const output = parsed.usage?.output_tokens;
            if (output !== undefined) {
              const prompt = usage?.prompt_tokens ?? 0;
              usage = {
                prompt_tokens: prompt,
                completion_tokens: output,
                total_tokens: prompt + output,
                ...(usage?.cached_tokens ? { cached_tokens: usage.cached_tokens } : {}),
                ...(usage?.cache_creation_tokens ? { cache_creation_tokens: usage.cache_creation_tokens } : {}),
              };
            }
          } else if (type === 'message_stop') {
            yield {
              id,
              object: 'chat.completion.chunk' as const,
              created: Math.floor(Date.now() / 1000),
              model: responseModel,
              choices: [{ index: 0, delta: {}, finish_reason: finish }],
              ...(usage ? { usage } : {}),
            } satisfies ChatCompletionChunk;
            return;
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }

  yield {
    id,
    object: 'chat.completion.chunk' as const,
    created: Math.floor(Date.now() / 1000),
    model: responseModel,
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  } satisfies ChatCompletionChunk;
}

export function createAnthropicAdapter(id = 'anthropic'): ProviderAdapter {
  return {
    id,

    async chat(request, target, upstreamModel, signal) {
      const wire = toAnthropicRequest({ ...request, model: upstreamModel, stream: false });
      const response = await providerFetch(endpoint(target.baseUrl), {
        method: 'POST',
        headers: await requestHeaders(target),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        dispatcher: target.dispatcher,
      });
      if (!response.ok) {
        throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
      }
      const raw: unknown = await response.json();
      const envelope = anthropicEnvelopeError(raw);
      if (envelope !== undefined) {
        throw new ProviderRequestError(target.providerId, 502, envelope);
      }
      const json = raw as AnthropicMessageResponse;
      return { ...fromAnthropicResponse(json), model: request.model };
    },

    async *streamChat(request, target, upstreamModel, signal) {
      const wire = toAnthropicRequest({ ...request, model: upstreamModel, stream: true });
      const response = await providerFetch(endpoint(target.baseUrl), {
        method: 'POST',
        headers: await requestHeaders(target),
        body: JSON.stringify(wire),
        ...(signal ? { signal } : {}),
        dispatcher: target.dispatcher,
      });
      if (!response.ok) {
        throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        // A provider (ZCode's old endpoint) answers a business envelope instead of an SSE stream.
        let raw: unknown;
        try {
          raw = await response.json();
        } catch {
          throw new ProviderRequestError(target.providerId, 502, 'provider returned a malformed JSON body');
        }
        const envelope = anthropicEnvelopeError(raw);
        throw new ProviderRequestError(
          target.providerId,
          502,
          envelope ?? 'provider returned JSON instead of a stream',
        );
      }
      if (!response.body) throw new ProviderRequestError(target.providerId, 502, 'provider returned an empty stream');
      yield* parseStream(response.body, request.model);
    },
  };
}
