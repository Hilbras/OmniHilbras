import { randomUUID } from 'node:crypto';
import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse, Usage } from '@omnihilbras/contract';
import { classifyProviderError } from '../errors.ts';
import { pinProviderOriginToHttp1, providerFetch, providerFetchOverHttp1 } from '../http.ts';
import { adaptProviderRequestBody, isStreamOnlyProvider, providerRequestHeaders } from '../quirks.ts';
import { sanitizeChatTools } from '../tool-schema.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';

export class ProviderRequestError extends Error {
  readonly providerId: string;
  readonly status: number;
  readonly body: string;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly retryAfterExplicit: boolean;

  constructor(providerId: string, status: number, body: string, headers?: Headers) {
    super(`provider ${providerId} responded ${status}`);
    this.name = 'ProviderRequestError';
    this.providerId = providerId;
    this.status = status;
    this.body = body.slice(0, 500);
    const classification = classifyProviderError(status, body, headers);
    this.retryable = classification.retryable || status === 408 || status === 429 || status >= 500;
    this.retryAfterMs = classification.retryAfterMs;
    this.retryAfterExplicit = classification.retryAfterExplicit === true;
  }
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
}

function causeOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) return `${error.message}: ${cause.message}`;
  if (typeof cause === 'string' && cause) return `${error.message}: ${cause}`;
  return error.message;
}

function headers(target: ProviderTarget, stream: boolean): Record<string, string> {
  const token = target.credential?.accessToken ?? target.apiKey;
  return {
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    // Request-scoped channel/session ids some providers require (fresh per request).
    ...providerRequestHeaders(target.providerId),
    ...target.headers,
  };
}

/** Renew an OAuth credential that is at/near expiry before the first request. */
async function refreshIfExpiring(target: ProviderTarget): Promise<void> {
  if (!target.refresh || !target.credential?.expiresAt) return;
  const expiresAt = Date.parse(target.credential.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt - Date.now() < 5 * 60_000) {
    const next = await target.refresh(target.credential).catch(() => undefined);
    if (next) target.credential = next;
  }
}

interface RawUsage extends Partial<Usage> {
  prompt_tokens_details?: { cached_tokens?: number; cache_creation_tokens?: number };
  input_tokens_details?: { cached_tokens?: number };
  prompt_cache_hit_tokens?: number;
  cache_creation_input_tokens?: number;
}

/**
 * Canonical usage: `prompt_tokens` stays cache-inclusive; `cached_tokens` is the cache-read subset
 * and `cache_creation_tokens` the cache-write subset. Providers disagree on where they put them —
 * OpenAI nests `prompt_tokens_details.cached_tokens`, Responses uses `input_tokens_details`,
 * DeepSeek names it `prompt_cache_hit_tokens`, Anthropic sends the two `cache_*_input_tokens`.
 */
function normalizeUsage(usage: RawUsage | undefined): Usage | undefined {
  if (!usage || typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number') {
    return undefined;
  }
  const details = usage.prompt_tokens_details;
  const cached =
    usage.cached_tokens ??
    details?.cached_tokens ??
    usage.input_tokens_details?.cached_tokens ??
    usage.prompt_cache_hit_tokens;
  const cacheCreation =
    usage.cache_creation_tokens ?? usage.cache_creation_input_tokens ?? details?.cache_creation_tokens;
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens ?? usage.prompt_tokens + usage.completion_tokens,
    ...(usage.reasoning_tokens === undefined ? {} : { reasoning_tokens: usage.reasoning_tokens }),
    ...(cached === undefined ? {} : { cached_tokens: cached }),
    ...(cacheCreation === undefined ? {} : { cache_creation_tokens: cacheCreation }),
  };
}

/**
 * Cline (and any OpenRouter-style gateway) wraps a completion in `{"data": {...}}`. The inner
 * object is the ordinary shape, so unwrap it instead of failing with "provider returned no
 * choices" — that was a real model Test failure and a non-stream client failure.
 */
function unwrapCompletion<T>(json: unknown): T {
  const outer = json as Record<string, unknown> | null;
  if (!outer || Array.isArray(outer.choices)) return json as T;
  const inner = outer.data as Record<string, unknown> | undefined;
  if (inner && Array.isArray(inner.choices)) return inner as T;
  return json as T;
}

/**
 * Some providers report a failure inside a 200 response — a JSON body with `error`, or an SSE
 * `data: {"error": …}` event (OpenRouter and Cline both do this). Yielding nothing made the client
 * see an empty stream and print "the provider stream failed" with no cause.
 */
function envelopeError(json: unknown): Record<string, unknown> | undefined {
  const outer = json as Record<string, unknown> | null;
  if (!outer) return undefined;
  const error = outer.error;
  if (error && (!Array.isArray(outer.choices) || outer.choices.length === 0)) {
    return typeof error === 'object' && error !== null
      ? (error as Record<string, unknown>)
      : { message: String(error) };
  }
  const inner = outer.data as Record<string, unknown> | undefined;
  if (inner?.error && (!Array.isArray(inner.choices) || inner.choices.length === 0)) {
    return typeof inner.error === 'object' && inner.error !== null
      ? (inner.error as Record<string, unknown>)
      : { message: String(inner.error) };
  }
  return undefined;
}

function errorStatus(error: Record<string, unknown>): number {
  for (const candidate of [error.status, error.code]) {
    const status = typeof candidate === 'number' ? candidate : Number(candidate);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  return 502;
}

function normalizeChunk(chunk: ChatCompletionChunk, upstreamModel: string): ChatCompletionChunk {
  return {
    id: chunk.id ?? randomUUID(),
    object: 'chat.completion.chunk',
    created: chunk.created ?? Math.floor(Date.now() / 1000),
    model: chunk.model ?? upstreamModel,
    choices: Array.isArray(chunk.choices) ? chunk.choices : [],
    ...(chunk.usage ? { usage: normalizeUsage(chunk.usage) ?? chunk.usage } : {}),
  };
}

/**
 * Some subscription lanes (CodeBuddy among them) refuse `stream: false` outright. A non-stream
 * client still has to get a completion, so the stream is consumed and assembled into the ordinary
 * response body. Tool calls are collected by index, which is how the OpenAI stream carries them.
 */
export async function collectChatStream(source: AsyncIterable<ChatCompletionChunk>): Promise<ChatCompletionResponse> {
  let id = `chatcmpl-${randomUUID()}`;
  let model = '';
  let content = '';
  let reasoning = '';
  let finish: ChatCompletionResponse['choices'][number]['finish_reason'] = 'stop';
  let usage: Usage | undefined;
  const tools = new Map<number, { id: string; name: string; arguments: string }>();
  for await (const chunk of source) {
    id = chunk.id || id;
    model = chunk.model || model;
    if (chunk.usage) usage = chunk.usage;
    for (const choice of chunk.choices) {
      if (choice.delta.content) content += choice.delta.content;
      const delta = choice.delta as { reasoning_content?: string; reasoning?: string };
      reasoning += delta.reasoning_content ?? delta.reasoning ?? '';
      for (const call of choice.delta.tool_calls ?? []) {
        const index = call.index ?? tools.size;
        const current = tools.get(index) ?? { id: call.id ?? `call_${index}`, name: '', arguments: '' };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name = call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        tools.set(index, current);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
  }
  const calls = [...tools.values()].map((call) => ({
    id: call.id,
    type: 'function' as const,
    function: { name: call.name, arguments: call.arguments || '{}' },
  }));
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: content || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(calls.length > 0 ? { tool_calls: calls } : {}),
        },
        finish_reason: calls.length > 0 ? 'tool_calls' : finish,
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

/**
 * A refusal that means "retry this as a stream": the lane does not implement non-streaming turns
 * rather than rejecting the request itself. Kept narrow so an ordinary 400 is not retried.
 */
function isStreamOnlyRefusal(error: unknown): boolean {
  if (!(error instanceof ProviderRequestError)) return false;
  if (error.status !== 400 && error.status !== 405 && error.status !== 422) return false;
  return /non-?stream|stream(?:ing)? (?:is )?(?:required|not supported)|only .{0,20}stream/i.test(error.body);
}

async function request(
  requestBody: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  stream: boolean,
  signal?: AbortSignal,
  forceHttp1 = false,
): Promise<Response> {
  await refreshIfExpiring(target);
  let refreshed = false;
  while (true) {
    let response: Response;
    const body = adaptProviderRequestBody(target.providerId, requestBody, upstreamModel, stream);
    const options = {
      method: 'POST',
      headers: headers(target, stream),
      body: JSON.stringify({
        ...body,
        // Schema constraints some upstream validators cannot compile (lone surrogate ranges).
        ...(Array.isArray(requestBody.tools) && requestBody.tools.length > 0
          ? { tools: sanitizeChatTools(requestBody.tools) }
          : {}),
      }),
      ...(signal ? { signal } : {}),
      dispatcher: target.dispatcher,
    };
    try {
      // A retry that never reached the client goes over the HTTP/1.1 pool: the HTTP/2 session that
      // just died is the thing being avoided.
      response = forceHttp1
        ? await providerFetchOverHttp1(endpoint(target.baseUrl), options)
        : await providerFetch(endpoint(target.baseUrl), options);
    } catch (error) {
      // A fetch failure is a provider failure with a cause, not an internal gateway crash.
      // Without the cause the client only saw "fetch failed".
      throw new ProviderRequestError(target.providerId, 0, `fetch failed: ${causeOf(error)}`);
    }
    if (response.status === 401 && !refreshed && target.refresh && target.credential) {
      const next = await target.refresh(target.credential).catch(() => undefined);
      if (next) {
        await response.body?.cancel().catch(() => undefined);
        target.credential = next;
        refreshed = true;
        continue;
      }
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new ProviderRequestError(target.providerId, response.status, body, response.headers);
    }
    return response;
  }
}

/** One non-streaming turn; the shared body `chat` and its stream-only retry both end in. */
async function chatOnce(
  requestBody: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): Promise<ChatCompletionResponse> {
  const response = await request(requestBody, target, upstreamModel, false, signal);
  const raw = await response.json();
  const failure = envelopeError(raw);
  if (failure) {
    throw new ProviderRequestError(
      target.providerId,
      errorStatus(failure),
      typeof failure.message === 'string' ? failure.message : JSON.stringify(failure),
    );
  }
  const json = unwrapCompletion<ChatCompletionResponse>(raw);
  if (!json || !Array.isArray(json.choices)) {
    throw new ProviderRequestError(target.providerId, 502, 'provider returned no choices');
  }
  return {
    id: json.id ?? randomUUID(),
    object: 'chat.completion',
    created: json.created ?? Math.floor(Date.now() / 1000),
    model: json.model ?? upstreamModel,
    choices: json.choices,
    ...(json.usage ? { usage: normalizeUsage(json.usage) ?? json.usage } : {}),
  };
}

export function createOpenAICompatibleAdapter(id = 'openai-compatible'): ProviderAdapter {
  const adapter: ProviderAdapter = {
    id,

    async chat(requestBody, target, upstreamModel, signal) {
      // CodeBuddy (CN + Global) only implements streaming turns; asking for a single body first
      // would just spend a round-trip on its 11101 refusal.
      if (isStreamOnlyProvider(target.providerId)) {
        return collectChatStream(adapter.streamChat(requestBody, target, upstreamModel, signal));
      }
      try {
        return await chatOnce(requestBody, target, upstreamModel, signal);
      } catch (error) {
        /*
         * CodeBuddy's subscription lane answers 400 "Non-stream chat request is currently not
         * supported" — the request is valid, only the mode is not. Retry once as a stream and
         * assemble the reply so a client that asked for a single body still gets one.
         */
        if (!isStreamOnlyRefusal(error)) throw error;
        return collectChatStream(adapter.streamChat(requestBody, target, upstreamModel, signal));
      }
    },

    async *streamChat(requestBody, target, upstreamModel, signal) {
      /** True once a chunk reached the route; a retry is safe only before that. */
      let emitted = false;
      const streamOnce = async function* (forceHttp1: boolean): AsyncGenerator<ChatCompletionChunk, void, unknown> {
        const response = await request(requestBody, target, upstreamModel, true, signal, forceHttp1);
        const contentType = response.headers.get('content-type') ?? '';

        // Some compatible providers ignore stream=true and return one JSON body.
        if (contentType.includes('application/json')) {
          let raw: unknown;
          try {
            raw = await response.json();
          } catch (error) {
            // A body read can fail the same way a stream read does; classify it so the wrapper above
            // can pin (and, before anything was emitted, replay over HTTP/1.1).
            throw new ProviderRequestError(target.providerId, 0, `stream failed: ${causeOf(error)}`);
          }
          const failure = envelopeError(raw);
          if (failure) {
            throw new ProviderRequestError(
              target.providerId,
              errorStatus(failure),
              typeof failure.message === 'string' ? failure.message : JSON.stringify(failure),
            );
          }
          const json = unwrapCompletion<ChatCompletionResponse>(raw);
          emitted = true;
          yield {
            id: json.id ?? randomUUID(),
            object: 'chat.completion.chunk',
            created: json.created ?? Math.floor(Date.now() / 1000),
            model: json.model ?? upstreamModel,
            choices: (json.choices ?? []).map((choice) => ({
              index: choice.index,
              delta: {
                role: 'assistant' as const,
                ...(choice.message.content === null ? {} : { content: choice.message.content }),
                ...(choice.message.reasoning_content ? { reasoning_content: choice.message.reasoning_content } : {}),
                ...(choice.message.tool_calls ? { tool_calls: choice.message.tool_calls } : {}),
              },
              finish_reason: choice.finish_reason,
            })),
            ...(json.usage ? { usage: normalizeUsage(json.usage) ?? json.usage } : {}),
          };
          return;
        }

        if (!response.body) throw new ProviderRequestError(target.providerId, 502, 'provider returned an empty stream');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let match = buffer.match(/\r?\n\r?\n/);
            while (match) {
              const index = match.index ?? 0;
              const block = buffer.slice(0, index);
              buffer = buffer.slice(index + match[0].length);
              for (const line of block.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const data = trimmed.slice(5).trim();
                if (data === '[DONE]') return;
                try {
                  const parsed: unknown = JSON.parse(data);
                  const failure = envelopeError(parsed);
                  if (failure) {
                    throw new ProviderRequestError(
                      target.providerId,
                      errorStatus(failure),
                      typeof failure.message === 'string' ? failure.message : JSON.stringify(failure),
                    );
                  }
                  emitted = true;
                  yield normalizeChunk(unwrapCompletion<ChatCompletionChunk>(parsed), upstreamModel);
                } catch (error) {
                  // A real provider error must reach the route; only malformed JSON is skipped.
                  if (error instanceof ProviderRequestError) throw error;
                }
              }
              match = buffer.match(/\r?\n\r?\n/);
            }
          }
        } catch (error) {
          if (error instanceof ProviderRequestError) throw error;
          throw new ProviderRequestError(target.providerId, 0, `stream failed: ${causeOf(error)}`);
        } finally {
          // A thrown provider error (or an early [DONE]) must not leave the socket half-read.
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      };
      try {
        yield* streamOnce(false);
      } catch (error) {
        const transport = error instanceof ProviderRequestError && error.status === 0;
        const direct = target.dispatcher === undefined;
        if (transport && direct) pinProviderOriginToHttp1(endpoint(target.baseUrl));
        /**
         * The edge closed a reused HTTP/2 session mid-stream, and no pre-header retry can see that.
         * Pin the origin so the next turn avoids it. If nothing reached the client yet, the same
         * request is safe to replay once over HTTP/1.1; after a byte was emitted the error envelope
         * is the only honest answer.
         */
        if (!transport || emitted || signal?.aborted || !direct) throw error;
        yield* streamOnce(true);
      }
    },
  };
  return adapter;
}
