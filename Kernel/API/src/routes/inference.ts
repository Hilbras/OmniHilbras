import { requestIdOf } from '../core/http.js';
/**
 * `/v1/models` and `/v1/chat/completions` in OpenAI's shape.
 *
 * The authentication gate lives here rather than in the dispatcher, because it protects exactly
 * this module's routes and nothing else. A gate in the dispatcher is one edit away from guarding
 * the wrong thing.
 */

import { estimatePromptTokens, estimateTokens } from '../core/token-estimate.js';
import { evaluateRequest, evaluateResponse } from '../core/guardrails.js';
import { currentPrincipal } from '../core/principal.js';
import { anthropicMessageId, anthropicMessagesToChat, anthropicUsage, chatToMessagesBody, translatorFor } from '../core/format-translation.js';
import { ProviderError, canonicalizeUsage, isLoopbackHostname, isPrivateHostname, isProviderError, type ChatChunk, type ChatChunkAnnotation, type ChatChunkCodeInterpreterCall, type ChatChunkFileSearchCall, type ChatMessage, type ChatRequest, type ChatResponse, type EmbeddingRequest, type EmbeddingResponse, type ImageRequest, type ImageResponse, type MessageContent, type Model, type ProviderId, type ToolCall, type ToolDefinition } from '../core/index.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from './route-context.js';
import { toolCaps } from '@omnihilbras/tools';
import { attachRequestId, type RequestScope } from '../core/request-context.js';
import { isTrustedDashboard } from '../core/runtime.js';
import type { GatewayServerOptions } from '../server.js';
import type { GatewayService } from '../core/service.js';
import type { UsageAttempt, UsageOutcome } from '../core/usage-store.js';
import type { GatewayFailoverAttempt } from '../core/request-executor.js';
import {
  invalidRequest,
  isRecord,
  maxInferenceBodyBytes,
  maxPresentedKeyLength,
  readJsonBody,
  sendJson,
  toErrorEnvelope,
} from '../core/http.js';

export async function handleInferenceRoute(ctx: RouteContext): Promise<boolean> {
  const { request, response, url, service, origin, options, signal, auth } = ctx;

    // The LLM surface is the only authenticated part of the gateway. Requests
    // from the allowlisted dashboard origin are local administration traffic
    // and stay reachable so the dashboard can keep testing models.
    if (isPublicLlmRoute(request.method, url.pathname) && !isTrustedDashboard(auth) && auth.kind !== 'api-key') {
      // The server authenticates the public LLM surface before dispatch so the usage record can be
      // attributed; this remains for a caller that invokes the handler directly.
      await service.authorizePublicRequest(extractApiKey(request));
    }

    if (request.method === 'GET' && url.pathname === '/v1/models') {
      /**
       * A validator before the projection.
       *
       * The catalogue is 1.77 MB at 10k models, and a client that polls it (or a dashboard that
       * reloads after a state event) already has the previous copy. The tag costs two integers — the
       * connection revision and the virtual-model epoch — so a matching `If-None-Match` answers 304
       * without reading or serializing anything.
       */
      const tag = service.modelCatalogTag();
      const conditional = request.headers['if-none-match'];
      if (typeof conditional === 'string' && conditional === tag) {
        if (origin) response.setHeader('access-control-allow-origin', origin);
        response.writeHead(304, { etag: tag });
        response.end();
        return true;
      }
      const result = await service.listAllModels(signal);
      response.setHeader('etag', tag);
      sendJson(response, 200, {
        object: 'list',
        data: result.models.map(toOpenAIModel),
        unavailable: result.unavailable,
      }, origin);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
      const counted = isRecord(body) ? JSON.stringify({ model: body.model, system: body.system, messages: body.messages, tools: body.tools }) : '';
      sendJson(response, 200, {
        // Anthropic-shaped count endpoint. It is an estimate, and the field says so; no tokenizer is
        // bundled, so claiming an exact count would be false.
        input_tokens: Math.ceil(Buffer.byteLength(counted, 'utf8') / 4),
        estimated: true,
      }, origin);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
      await handleChat(request, response, service, options, origin, signal);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/responses') {
      await handleResponses(request, response, service, options, origin, signal);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/messages') {
      await handleMessages(request, response, service, options, origin, signal);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/embeddings') {
      await handleEmbeddings(request, response, service, options, origin, signal);
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/rerank') {
      const { handleRerankRoute } = await import('./rerank.js');
      await handleRerankRoute({ ...ctx, url });
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/v1/images/generations') {
      await handleImages(request, response, service, options, origin, signal);
      return true;
    }

  return false;
}

/**
 * Refuses a request that its key's budget or quota has already spent, and reserves the worst-case
 * cost when it may proceed. Returns true when the response has been sent.
 *
 * The gate lives at the handler boundary because that is the first point where the model and the
 * requested output size are known; a check at the route table would have to guess both.
 */
export async function enforceBudget(
  service: GatewayService,
  response: ServerResponse,
  origin: string | undefined,
  input: { requestId: string; model: string; route?: string; messages?: unknown; maxOutputTokens?: number; inputTokens?: number },
): Promise<boolean> {
  const refusal = await service.reserveBudget(input);
  if (!refusal) return false;
  for (const [name, value] of Object.entries(refusal.headers)) response.setHeader(name, value);
  sendJson(response, refusal.status, {
    error: {
      code: refusal.code,
      message: refusal.message,
      ...(refusal.headers['x-omnihilbras-budget-reset'] ? { resetAt: refusal.headers['x-omnihilbras-budget-reset'] } : {}),
      ...(refusal.headers['x-omnihilbras-budget-remaining-usd'] ? { remainingUsd: Number(refusal.headers['x-omnihilbras-budget-remaining-usd']) } : {}),
      ...(refusal.headers['x-omnihilbras-budget-remaining-tokens'] ? { remainingTokens: Number(refusal.headers['x-omnihilbras-budget-remaining-tokens']) } : {}),
    },
  }, origin);
  return true;
}

/**
 * Evaluates a key's guardrail policy on the request half. Returns true when the response was sent.
 *
 * A dry-run adds a header and never refuses; a flag never refuses either. Only a rule whose action is
 * `block` stops the request, and the refusal names the rule so an operator can find it.
 */
async function enforceGuardrails(
  service: GatewayService,
  response: ServerResponse,
  origin: string | undefined,
  input: { text: string; messages?: number; tools?: readonly string[]; maxOutputTokens?: number },
): Promise<boolean> {
  const store = service.guardrails;
  if (!store) return false;
  const policy = await store.get();
  if (!policy.enabled) return false;
  const decision = evaluateRequest(policy, { ...input, keyId: currentPrincipal()?.apiKeyId });
  if (decision.findings.length > 0) {
    response.setHeader('x-omnihilbras-guardrail', policy.dryRun ? 'dry-run' : 'triggered');
    response.setHeader('x-omnihilbras-guardrail-rules', decision.findings.map((finding) => finding.ruleId).join(','));
  }
  if (!decision.blocked) return false;
  sendJson(response, 422, {
    error: {
      code: 'GUARDRAIL_BLOCKED',
      message: 'A guardrail rule refused this request.',
      rules: decision.findings.filter((finding) => finding.action !== 'flag' && finding.action !== 'injection').map((finding) => ({ id: finding.ruleId, detail: finding.detail })),
    },
  }, origin);
  return true;
}

/** Scans a completed answer; a redact rule returns replacement text, a block rule refuses. */
async function guardResponse(service: GatewayService, response: ServerResponse, text: string): Promise<{ blocked: boolean; text?: string }> {
  const store = service.guardrails;
  if (!store) return { blocked: false };
  const policy = await store.get();
  if (!policy.enabled) return { blocked: false };
  const decision = evaluateResponse(policy, text, currentPrincipal()?.apiKeyId);
  if (decision.findings.length > 0) response.setHeader('x-omnihilbras-guardrail', policy.dryRun ? 'dry-run' : 'triggered');
  return { blocked: decision.blocked, ...(decision.text === undefined ? {} : { text: decision.text }) };
}

/**
 * `POST /v1/embeddings`, in OpenAI's shape.
 *
 * Deliberately a sibling of `handleChat` and not a call into it: the two share the auth gate, the
 * request scope, the attempt ledger and the usage vocabulary, and nothing else. Embeddings has no
 * stream, no tools, no temperature and no continuation, and modelling it as "chat with fewer fields"
 * would put four branches in the chat path that can never be true for an embeddings request.
 */
export async function handleEmbeddings(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, signal: AbortSignal) {
  const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
  const parsedEmbedding = parseEmbeddingRequest(body);
  const explicitConnectionId = getExplicitConnectionId(request, body);
  const embeddingRequest = explicitConnectionId === undefined ? parsedEmbedding : { ...parsedEmbedding, connectionId: explicitConnectionId };
  const explicitProviderId = getExplicitProviderId(request, body);
  const scope = service.startScope(embeddingRequest.model, explicitProviderId, undefined, requestIdOf(request));
  if (await enforceBudget(service, response, origin, { requestId: scope.id, model: embeddingRequest.model, route: request.url, inputTokens: estimateTokens(JSON.stringify(embeddingRequest.input ?? '')) })) return;
  if (service.guardrails && await enforceGuardrails(service, response, origin, { text: JSON.stringify(embeddingRequest.input ?? ''), maxOutputTokens: 0 })) return;

  const startedAt = Date.now();
  let responseBody: { response: EmbeddingResponse; attempts: GatewayFailoverAttempt[] };
  try {
    responseBody = await service.embedWithFailover(embeddingRequest, explicitProviderId, signal, scope);
  } catch (error) {
    // The same ledger read as chat's failure path, and for the same reason: `attachAttempts` rebuilds
    // the error, so `details.attempts` is the only place the list survives.
    const details = isProviderError(error) ? error.details : undefined;
    const ledger: GatewayFailoverAttempt[] =
      typeof details === 'object' && details !== null && Array.isArray((details as { attempts?: unknown }).attempts)
        ? ((details as { attempts: GatewayFailoverAttempt[] }).attempts)
        : [];
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model: embeddingRequest.model,
      providerId: ledger[ledger.length - 1]?.providerId,
      connectionId: ledger[ledger.length - 1]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: ledger.length,
      latencyMs: Date.now() - startedAt,
      ...(isProviderError(error) ? { errorCode: error.code } : {}),
      requestId: scope.id,
      ledger,
    });
    throw attachRequestId(error, scope);
  }

  const serving = responseBody.attempts.find((attempt) => attempt.ok);
  recordUsage(service, {
    model: responseBody.response.model,
    providerId: responseBody.response.providerId,
    connectionId: serving?.connectionId,
    outcome: 'success',
    attempts: responseBody.attempts.length,
    latencyMs: Date.now() - startedAt,
    usage: responseBody.response.usage,
    requestId: scope.id,
  });

  sendJson(response, 200, {
    object: 'list',
    data: responseBody.response.data.map((vector) => ({
      object: 'embedding',
      index: vector.index,
      embedding: [...vector.embedding],
      // **Only when the adapter measured it.** OpenAI omits this field entirely, and a client that
      // reads it needs to be able to tell "the provider did not say" from "it is zero". The value comes
      // from the vector's own length, so it cannot disagree with the vector.
      ...(vector.dimensions === undefined ? {} : { dimensions: vector.dimensions }),
    })),
    model: responseBody.response.model,
    provider: responseBody.response.providerId,
    usage: responseBody.response.usage
      ? {
          prompt_tokens: responseBody.response.usage.inputTokens,
          total_tokens: responseBody.response.usage.totalTokens,
        }
      : undefined,
    gateway: { requestId: scope.id, ...(responseBody.attempts.length > 1 ? { attempts: responseBody.attempts.map(toPublicAttempt) } : {}) },
  }, origin);
}

/**
 * `POST /v1/images/generations`, in OpenAI's shape.
 */
export async function handleImages(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, signal: AbortSignal) {
  const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
  const parsedImage = parseImageRequest(body);
  const explicitConnectionId = getExplicitConnectionId(request, body);
  const imageRequest = explicitConnectionId === undefined ? parsedImage : { ...parsedImage, connectionId: explicitConnectionId };
  const explicitProviderId = getExplicitProviderId(request, body);
  const scope = service.startScope(imageRequest.model, explicitProviderId, undefined, requestIdOf(request));
  if (await enforceBudget(service, response, origin, { requestId: scope.id, model: imageRequest.model, route: request.url })) return;
  if (service.guardrails && await enforceGuardrails(service, response, origin, { text: String((imageRequest as { prompt?: unknown }).prompt ?? '') })) return;

  const startedAt = Date.now();
  let responseBody: { response: ImageResponse; attempts: GatewayFailoverAttempt[] };
  try {
    responseBody = await service.imageWithFailover(imageRequest, explicitProviderId, signal, scope);
  } catch (error) {
    const details = isProviderError(error) ? error.details : undefined;
    const ledger: GatewayFailoverAttempt[] =
      typeof details === 'object' && details !== null && Array.isArray((details as { attempts?: unknown }).attempts)
        ? ((details as { attempts: GatewayFailoverAttempt[] }).attempts)
        : [];
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model: imageRequest.model,
      providerId: ledger[ledger.length - 1]?.providerId,
      connectionId: ledger[ledger.length - 1]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: ledger.length,
      latencyMs: Date.now() - startedAt,
      ...(isProviderError(error) ? { errorCode: error.code } : {}),
      requestId: scope.id,
      ledger,
    });
    throw attachRequestId(error, scope);
  }

  const serving = responseBody.attempts.find((attempt) => attempt.ok);
  recordUsage(service, {
    model: responseBody.response.model,
    providerId: responseBody.response.providerId,
    connectionId: serving?.connectionId,
    outcome: 'success',
    attempts: responseBody.attempts.length,
    latencyMs: Date.now() - startedAt,
    requestId: scope.id,
  });

  sendJson(response, 200, {
    created: Math.floor(new Date(responseBody.response.createdAt).getTime() / 1000),
    data: responseBody.response.data.map((item) => ({
      ...(item.url !== undefined ? { url: item.url } : {}),
      ...(item.b64Json !== undefined ? { b64_json: item.b64Json } : {}),
      ...(item.revisedPrompt !== undefined ? { revised_prompt: item.revisedPrompt } : {}),
    })),
    provider: responseBody.response.providerId,
    gateway: { requestId: scope.id, ...(responseBody.attempts.length > 1 ? { attempts: responseBody.attempts.map(toPublicAttempt) } : {}) },
  }, origin);
}

/**
 * Parses an OpenAI `/v1/images/generations` body.
 */
export function parseImageRequest(body: unknown): ImageRequest {
  if (typeof body !== 'object' || body === null) throw invalidRequest('Request body must be a JSON object.');
  const record = body as Record<string, unknown>;
  const model = record.model;
  if (typeof model !== 'string' || !model.trim()) throw invalidRequest('model must be a non-empty string.');
  const prompt = record.prompt;
  if (typeof prompt !== 'string' || !prompt.trim()) throw invalidRequest('prompt must be a non-empty string.');
  const request: ImageRequest = { model: model.trim(), prompt: prompt.trim() };
  if (record.n !== undefined) {
    if (typeof record.n !== 'number' || !Number.isInteger(record.n) || record.n < 1) throw invalidRequest('n must be a positive integer.');
    if (record.n > 10) throw invalidRequest('n must be at most 10.');
    (request as { n?: number }).n = record.n;
  }
  if (record.size !== undefined) {
    if (typeof record.size !== 'string') throw invalidRequest('size must be a string.');
    (request as { size?: string }).size = record.size;
  }
  if (record.quality !== undefined) {
    if (typeof record.quality !== 'string') throw invalidRequest('quality must be a string.');
    (request as { quality?: string }).quality = record.quality;
  }
  if (record.response_format !== undefined) {
    if (record.response_format !== 'url' && record.response_format !== 'b64_json') throw invalidRequest('response_format must be url or b64_json.');
    (request as { responseFormat?: 'url' | 'b64_json' }).responseFormat = record.response_format as 'url' | 'b64_json';
  }
  if (record.user !== undefined) {
    if (typeof record.user !== 'string') throw invalidRequest('user must be a string.');
    (request as { user?: string }).user = record.user;
  }
  return request;
}

/**
 * Parses an OpenAI `/v1/embeddings` body.
 *
 * `input` is required and must be a non-empty string or a non-empty array of them, mirroring the
 * adapter's own check. Two reasons to be strict at the edge rather than to forward and let the
 * provider answer: a request naming no input would otherwise be routed, rate-limited and paid for
 * before anything refused it, and `[]` is not "no input", it is a request for zero vectors — which a
 * caller receiving `data: []` cannot distinguish from a provider that silently did nothing.
 */
export function parseEmbeddingRequest(body: unknown): EmbeddingRequest {
  if (!isRecord(body)) throw invalidRequest('Request body must be a JSON object.');
  if (typeof body.model !== 'string' || !body.model.trim()) throw invalidRequest('model is required.');

  // Narrowed here rather than re-checked in the helper: `body.model` is `unknown` until the guard
  // above runs, and a type predicate does not survive being passed to another function.
  const model = body.model.trim();
  const input = body.input;
  if (typeof input === 'string' && input.length > 0) {
    return finishEmbeddingRequest(body, model, input);
  }
  if (Array.isArray(input) && input.length > 0 && input.every((value) => typeof value === 'string' && value.length > 0)) {
    return finishEmbeddingRequest(body, model, input as readonly string[]);
  }
  throw invalidRequest('input must be a non-empty string or a non-empty array of non-empty strings.');
}

function finishEmbeddingRequest(body: Record<string, unknown>, model: string, input: string | readonly string[]): EmbeddingRequest {
  const dimensions = body.dimensions === undefined ? undefined : parseOptionalNumber(body.dimensions, 'dimensions', 1, 1_000_000);
  if (body.encoding_format !== undefined && body.encoding_format !== 'float') {
    // Base64 embeddings are a different wire format, and decoding them here would mean this gateway
    // holds a vector it cannot use. Refusing is honest; silently returning floats under a `base64`
    // request is a lie the client cannot detect.
    throw invalidRequest('encoding_format must be float; base64 embeddings are not supported.');
  }
  if (body.user !== undefined && typeof body.user !== 'string') throw invalidRequest('user must be a string.');
  if (body.connection !== undefined && (typeof body.connection !== 'string' || !body.connection.trim())) {
    throw invalidRequest('connection must be a non-empty string.');
  }
  return {
    model,
    input,
    ...(dimensions === undefined ? {} : { dimensions }),
    ...(body.user === undefined ? {} : { user: body.user as string }),
    ...(body.connection === undefined ? {} : { connectionId: (body.connection as string).trim() }),
  };
}

/**
 * `POST /v1/responses`: the Responses API a Codex-style client speaks. It is served by the chat path, so routing,
 * failover, usage and the key gate are the same; only the request is translated in and the reply translated out.
 * Streaming is served as Responses events, not as chat chunks.
 */
export async function handleResponses(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, signal: AbortSignal) {
  const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
  const chatRequest = parseChatRequest(responsesToChatBody(body));
  const mcp = mcpPreference(request);
  if (mcp === false) chatRequest.mcp = false;
  const explicitConnectionId = getExplicitConnectionId(request, body);
  if (explicitConnectionId !== undefined) chatRequest.connectionId = explicitConnectionId;
  const explicitProviderId = getExplicitProviderId(request, body);
  const scope = service.startScope(chatRequest.model, explicitProviderId, tokenSaverEnabled(request), requestIdOf(request));
  if (await enforceBudget(service, response, origin, { requestId: scope.id, model: chatRequest.model, route: request.url, messages: chatRequest.messages, maxOutputTokens: chatRequest.maxOutputTokens })) return;
  // Serialise the conversation only when a policy can evaluate it. The expression used to be an argument, so
  // a gateway with no guardrail store still ran a full JSON.stringify of the prompt on every request (measured
  // ~6 ms per 1 MB). `enforceGuardrails` also checks the store; this guard is the one that saves the work.
  if (service.guardrails && await enforceGuardrails(service, response, origin, { text: JSON.stringify(chatRequest.messages), messages: chatRequest.messages.length, tools: chatRequest.tools?.map((tool) => tool.name), ...(chatRequest.maxOutputTokens === undefined ? {} : { maxOutputTokens: chatRequest.maxOutputTokens }) })) return;
  if (chatRequest.stream) {
    await streamResponses({ response, service, origin, signal, scope, chatRequest, explicitProviderId });
    return;
  }
  const startedAt = Date.now();
  let completion: ChatResponse;
  let attempts: GatewayFailoverAttempt[];
  try {
    ({ response: completion, attempts } = await service.chatWithFailover(chatRequest, explicitProviderId, signal, scope));
  } catch (error) {
    const details = isProviderError(error) ? error.details : undefined;
    const ledger: GatewayFailoverAttempt[] =
      typeof details === 'object' && details !== null && Array.isArray((details as { attempts?: unknown }).attempts)
        ? ((details as { attempts: GatewayFailoverAttempt[] }).attempts)
        : [];
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model: chatRequest.model,
      providerId: ledger[ledger.length - 1]?.providerId,
      connectionId: ledger[ledger.length - 1]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: ledger.length,
      latencyMs: Date.now() - startedAt,
      ...(isProviderError(error) ? { errorCode: error.code, errorText: toErrorEnvelope(error).error.message } : { errorText: 'The gateway encountered an unexpected error.' }),
      ...(chatRequest.tools?.length ? { toolNames: chatRequest.tools.map((tool) => tool.name) } : {}),
      requestId: scope.id,
      ledger,
    });
    throw attachRequestId(error, scope);
  }
  const serving = attempts.find((attempt) => attempt.ok);
  const blockedCalls = service.blockedCallsFor(scope.id);
  recordUsage(service, {
    // A call the gateway refused to forward ends the client's tool loop as an ordinary `stop`. Say so in the
    // record instead of counting a truncated turn as a completed one.
    ...(blockedCalls > 0 ? { incomplete: true } : {}),
    // The client's id, not the provider's echo. A capacity pool or a virtual target changes the wire
    // model, and streaming and failure paths already label with `chatRequest.model`; a success that
    // named `completion.model` made one request carry two different model names in its own ledger.
    model: chatRequest.model,
    providerId: completion.providerId,
    connectionId: serving?.connectionId,
    outcome: 'success',
    attempts: attempts.length,
    latencyMs: Date.now() - startedAt,
    ...(completion.usage ? { usage: completion.usage } : {}),
    requestId: scope.id,
    ledger: attempts,
  });
  const text = typeof completion.message.content === 'string' ? completion.message.content : '';
  const responsesBody = chatToResponsesBody({
    id: completion.id,
    model: completion.model,
    createdAt: completion.createdAt,
    content: text,
    ...(completion.message.toolCalls ? { toolCalls: completion.message.toolCalls } : {}),
    ...(completion.usage ? { usage: completion.usage } : {}),
  }, { status: completion.finishReason === 'length' ? 'incomplete' : 'completed' });
  sendJson(response, 200, {
    ...responsesBody,
    gateway: {
      requestId: scope.id,
      ...(attempts.length > 1 ? { attempts: attempts.map(toPublicAttempt) } : {}),
      ...toolSupportNote(chatRequest.tools, completion.providerId),
      ...(blockedCalls > 0 ? { tools: 'call-dropped' } : {}),
    },
  }, origin);
}

/**
 * `stream: true` on `/v1/messages`: the chat stream re-framed as Anthropic's SSE event protocol.
 *
 * This is not a cosmetic rename of the chat stream. Anthropic SDK clients hold the stream open until they
 * see `message_stop`, build `content` from `content_block_start`/`stop` pairs with contiguous indices, and
 * feed `input_json_delta` fragments back as tool inputs. Emitting OpenAI `data: {...}` frames used to make
 * the client report a malformed answer even though the provider had answered; refusing the stream made it
 * a 400. Failover is still decided before the first byte is written, so a stream that cannot start stays a
 * normal JSON error rather than a truncated SSE body.
 */
async function streamMessages(input: {
  response: ServerResponse;
  service: GatewayService;
  origin: string | undefined;
  signal: AbortSignal;
  scope: RequestScope;
  chatRequest: ChatRequest;
  explicitProviderId: string | undefined;
}) {
  const { response, service, origin, signal, scope, chatRequest, explicitProviderId } = input;
  const streamStartedAt = Date.now();
  const outcome = await service.streamChatWithFailover(chatRequest, explicitProviderId, signal, scope);
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    ...(origin ? { 'access-control-allow-origin': origin } : {}),
  });
  response.flushHeaders();

  const id = anthropicMessageId(`resp_${scope.id}`);
  let model = chatRequest.model;
  let text = '';
  let usage: ChatChunk['usage'];
  let textBlockIndex: number | undefined;
  let thinkingBlockIndex: number | undefined;
  let nextBlockIndex = 0;
  type PendingTool = { id: string; name: string; arguments: string; blockIndex: number; started: boolean };
  const toolBlocks = new Map<number, PendingTool>();
  const servingOf = () => outcome.attempts.find((attempt) => attempt.ok);
  const send = (event: string, data: unknown) => writeStreamData(response, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`, signal);

  try {
    await send('message_start', {
      type: 'message_start',
      message: {
        id, type: 'message', role: 'assistant', model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });

    let providerFinish: string | undefined;
    for await (const chunk of outcome.chunks) {
      model = chunk.model || model;
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) providerFinish = chunk.finishReason;
      // A thinking model's reasoning is a content block of its own, not prose. A Nous free model can
      // spend most of a turn here, and agent clients build the reply from these blocks — dropping them
      // made a successful reasoning turn look like an empty answer.
      if (chunk.delta.reasoning) {
        if (thinkingBlockIndex === undefined) {
          thinkingBlockIndex = nextBlockIndex++;
          await send('content_block_start', { type: 'content_block_start', index: thinkingBlockIndex, content_block: { type: 'thinking', thinking: '' } });
        }
        await send('content_block_delta', { type: 'content_block_delta', index: thinkingBlockIndex, delta: { type: 'thinking_delta', thinking: chunk.delta.reasoning } });
      }
      if (chunk.delta.content) {
        text += chunk.delta.content;
        if (textBlockIndex === undefined) {
          textBlockIndex = nextBlockIndex++;
          await send('content_block_start', { type: 'content_block_start', index: textBlockIndex, content_block: { type: 'text', text: '' } });
        }
        await send('content_block_delta', { type: 'content_block_delta', index: textBlockIndex, delta: { type: 'text_delta', text: chunk.delta.content } });
      }
      for (const delta of chunk.delta.toolCalls ?? []) {
        let call = toolBlocks.get(delta.index);
        if (!call) {
          // Reserve the block index on first sight so blocks stay in provider order even if a name
          // arrives in a later chunk than another tool's.
          call = { id: delta.id ?? `toolu_${scope.id}_${delta.index}`, name: '', arguments: '', blockIndex: nextBlockIndex++, started: false };
          toolBlocks.set(delta.index, call);
        }
        if (delta.id) call.id = delta.id;
        if (delta.function?.name) call.name = delta.function.name;
        if (delta.function?.arguments) call.arguments += delta.function.arguments;
        if (!call.started && call.name) {
          call.started = true;
          await send('content_block_start', { type: 'content_block_start', index: call.blockIndex, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
          if (call.arguments) {
            await send('content_block_delta', { type: 'content_block_delta', index: call.blockIndex, delta: { type: 'input_json_delta', partial_json: call.arguments } });
            call.arguments = '';
          }
        } else if (call.started && delta.function?.arguments) {
          await send('content_block_delta', { type: 'content_block_delta', index: call.blockIndex, delta: { type: 'input_json_delta', partial_json: delta.function.arguments } });
          call.arguments = '';
        }
      }
    }

    if (signal.aborted) {
      recordUsage(service, {
        model, providerId: servingOf()?.providerId, connectionId: servingOf()?.connectionId,
        outcome: 'cancelled', attempts: outcome.attempts.length, latencyMs: Date.now() - streamStartedAt, requestId: scope.id,
      });
      if (!response.destroyed && !response.writableEnded) response.end();
      return;
    }

    if (thinkingBlockIndex !== undefined) {
      await send('content_block_stop', { type: 'content_block_stop', index: thinkingBlockIndex });
    }
    if (textBlockIndex !== undefined) {
      await send('content_block_stop', { type: 'content_block_stop', index: textBlockIndex });
    }
    // A call with no name cannot be executed. Emitting one as `name: 'tool'` used to send the agent after a tool
    // nobody declared; skip it and close only complete blocks.
    const completeCalls = [...toolBlocks.values()].filter((call) => call.name);
    for (const call of completeCalls) {
      if (!call.started) {
        await send('content_block_start', { type: 'content_block_start', index: call.blockIndex, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
        if (call.arguments) await send('content_block_delta', { type: 'content_block_delta', index: call.blockIndex, delta: { type: 'input_json_delta', partial_json: call.arguments } });
      }
      await send('content_block_stop', { type: 'content_block_stop', index: call.blockIndex });
    }
    const blockedCalls = service.blockedCallsFor(scope.id);
    await send('message_delta', {
      type: 'message_delta',
      delta: {
        stop_reason: completeCalls.length ? 'tool_use' : providerFinish === 'length' ? 'max_tokens' : 'end_turn',
        stop_sequence: null,
      },
      usage: anthropicUsage(usage),
      // A rejected call ends the client's loop at `end_turn`. Name the truncation in the terminal event.
      ...(blockedCalls > 0 ? { gateway: { tools: 'call-dropped' } } : {}),
    });
    await send('message_stop', { type: 'message_stop' });

    recordUsage(service, {
      model, providerId: servingOf()?.providerId, connectionId: servingOf()?.connectionId,
      outcome: 'success', attempts: outcome.attempts.length, latencyMs: Date.now() - streamStartedAt,
      incomplete: providerFinish === undefined || blockedCalls > 0,
      ...(usage ? { usage } : {}), requestId: scope.id,
    });
    response.end();
  } catch (error) {
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model, providerId: servingOf()?.providerId ?? outcome.attempts[0]?.providerId,
      connectionId: servingOf()?.connectionId ?? outcome.attempts[0]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure', attempts: outcome.attempts.length,
      latencyMs: Date.now() - streamStartedAt,
      ...(isProviderError(error) ? { errorCode: error.code } : {}), requestId: scope.id, ledger: outcome.attempts,
    });
    if (!response.destroyed && !signal.aborted) {
      const envelope = toErrorEnvelope(error);
      const message = typeof (envelope as { error?: { message?: unknown } }).error?.message === 'string'
        ? (envelope as { error: { message: string } }).error.message : 'The provider request failed.';
      await writeStreamData(response, `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message } })}\n\n`, signal).catch(() => undefined);
      response.end();
    }
  }
}

/**
 * `POST /v1/messages`: the Anthropic Messages shape, translated directly to the chat request the adapters
 * accept and the reply reframed back. Same chat path for routing, failover, usage and the key gate.
 *
 * Agent clients (Claude Code, ZCode, the Anthropic SDK) send `stream: true` on every turn and replay tool
 * results in the history. Refusing either used to answer `400 INVALID_REQUEST` before a provider was ever
 * reached — which is exactly the "The request is invalid." users saw in every agent, on every provider.
 * Both are now handled: streaming is emitted in Anthropic's SSE event protocol, and tool results are
 * translated to chat `role: tool` messages by the translator.
 */
export async function handleMessages(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, signal: AbortSignal) {
  const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
  const translator = translatorFor('messages-api');
  if (!translator) throw invalidRequest('No direct Anthropic Messages translator is registered.');
  const chatRequest = parseChatRequest(translator.translate(body));
  const mcp = mcpPreference(request);
  if (mcp === false) chatRequest.mcp = false;
  const explicitConnectionId = getExplicitConnectionId(request, body);
  if (explicitConnectionId !== undefined) chatRequest.connectionId = explicitConnectionId;
  const explicitProviderId = getExplicitProviderId(request, body);
  const scope = service.startScope(chatRequest.model, explicitProviderId, tokenSaverEnabled(request), requestIdOf(request));
  if (await enforceBudget(service, response, origin, { requestId: scope.id, model: chatRequest.model, route: request.url, messages: chatRequest.messages, maxOutputTokens: chatRequest.maxOutputTokens })) return;
  // Serialise the conversation only when a policy can evaluate it. The expression used to be an argument, so
  // a gateway with no guardrail store still ran a full JSON.stringify of the prompt on every request (measured
  // ~6 ms per 1 MB). `enforceGuardrails` also checks the store; this guard is the one that saves the work.
  if (service.guardrails && await enforceGuardrails(service, response, origin, { text: JSON.stringify(chatRequest.messages), messages: chatRequest.messages.length, tools: chatRequest.tools?.map((tool) => tool.name), ...(chatRequest.maxOutputTokens === undefined ? {} : { maxOutputTokens: chatRequest.maxOutputTokens }) })) return;
  const startedAt = Date.now();
  if (chatRequest.stream) {
    return await streamMessages({ response, service, origin, signal, scope, chatRequest, explicitProviderId });
  }
  let completion: ChatResponse;
  let attempts: GatewayFailoverAttempt[];
  try {
    ({ response: completion, attempts } = await service.chatWithFailover(chatRequest, explicitProviderId, signal, scope));
  } catch (error) {
    const details = isProviderError(error) ? error.details : undefined;
    const ledger: GatewayFailoverAttempt[] =
      typeof details === 'object' && details !== null && Array.isArray((details as { attempts?: unknown }).attempts)
        ? ((details as { attempts?: unknown[] }).attempts as GatewayFailoverAttempt[]) : [];
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model: chatRequest.model,
      providerId: ledger[ledger.length - 1]?.providerId,
      connectionId: servingConnection(ledger),
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: ledger.length,
      latencyMs: Date.now() - startedAt,
      ...(isProviderError(error) ? { errorCode: error.code, errorText: toErrorEnvelope(error).error.message } : { errorText: 'The gateway encountered an unexpected error.' }),
      ...(chatRequest.tools?.length ? { toolNames: chatRequest.tools.map((tool) => tool.name) } : {}),
      requestId: scope.id,
      ledger,
    });
    throw attachRequestId(error, scope);
  }
  const serving = attempts.find((attempt) => attempt.ok);
  const blockedCalls = service.blockedCallsFor(scope.id);
  recordUsage(service, {
    // A call the gateway refused to forward ends the client's tool loop as an ordinary `stop`. Say so in the
    // record instead of counting a truncated turn as a completed one.
    ...(blockedCalls > 0 ? { incomplete: true } : {}),
    // The client's id, not the provider's echo. A capacity pool or a virtual target changes the wire
    // model, and streaming and failure paths already label with `chatRequest.model`; a success that
    // named `completion.model` made one request carry two different model names in its own ledger.
    model: chatRequest.model,
    providerId: completion.providerId,
    connectionId: serving?.connectionId,
    outcome: 'success',
    attempts: attempts.length,
    latencyMs: Date.now() - startedAt,
    ...(completion.usage ? { usage: completion.usage } : {}),
    requestId: scope.id,
    ledger: attempts,
  });
  const text = typeof completion.message.content === 'string' ? completion.message.content : '';
  sendJson(response, 200, {
    ...chatToMessagesBody({
      id: completion.id,
      model: completion.model,
      createdAt: completion.createdAt,
      content: text,
      finishReason: completion.finishReason,
      ...(completion.message.reasoning ? { reasoning: completion.message.reasoning } : {}),
      ...(completion.message.toolCalls ? { toolCalls: completion.message.toolCalls } : {}),
      ...(completion.usage ? { usage: completion.usage } : {}),
    }),
    gateway: {
      requestId: scope.id,
      ...(attempts.length > 1 ? { attempts: attempts.map(toPublicAttempt) } : {}),
      ...toolSupportNote(chatRequest.tools, completion.providerId),
      ...(blockedCalls > 0 ? { tools: 'call-dropped' } : {}),
    },
  }, origin);
}

/** Last serving connection id from a ledger, or undefined — shared by the translated routes' failure paths. */
function servingConnection(ledger: readonly GatewayFailoverAttempt[]): string | undefined {
  return ledger[ledger.length - 1]?.connectionId;
}

/**
 * `stream: true` on `/v1/responses`: the chat stream, re-framed as Responses events.
 *
 * Failover is decided before the first byte is written, as on the chat path, so a stream that cannot
 * start is a normal JSON error. `response.created` and `response.in_progress` open the stream before
 * any work, reasoning arrives as its own summary part, text deltas end with `response.output_text.done`,
 * and the terminal event is either `response.completed` (with the same body a non-streaming call returns)
 * or `response.failed`. A stream that ends with no output at all is a stall, not a success — no
 * `response.completed` is fabricated for it. Usage and cancellation are recorded as on the chat stream.
 */
async function streamResponses(input: {
  response: ServerResponse;
  service: GatewayService;
  origin: string | undefined;
  signal: AbortSignal;
  scope: RequestScope;
  chatRequest: ChatRequest;
  explicitProviderId: string | undefined;
}) {
  const { response, service, origin, signal, scope, chatRequest, explicitProviderId } = input;
  const streamStartedAt = Date.now();
  const outcome = await service.streamChatWithFailover(chatRequest, explicitProviderId, signal, scope);
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    ...(origin ? { 'access-control-allow-origin': origin } : {}),
  });
  response.flushHeaders();

  let id = `resp_${scope.id}`;
  let model = chatRequest.model;
  let createdAt = new Date(streamStartedAt).toISOString();
  let text = '';
  let sawText = false;
  let textOpen = false;
  let reasoningText = '';
  let reasoningOpen = false;
  let usage: ChatChunk['usage'];
  const toolCalls = new Map<number, { id: string; name: string; arguments: string; announced: boolean }>();
  const servingOf = () => outcome.attempts.find((attempt) => attempt.ok);
  const reasoningItemId = `rs_${id}`;
  const textItemId = `msg_${id}`;
  const refusalItemId = `refusal_${id}`;

  // Contract extension for the event families an upstream can actually supply. Every value below is
  // read from a chunk; none of it is inferred from prose or invented when an upstream stays silent.
  let refusalText = '';
  let refusalOpen = false;
  let refusalOutputIndex: number | undefined;
  let annotationsSeen = 0;
  const contentParts = new Map<number, { type: string; text: string; annotations: readonly ChatChunkAnnotation[] }>();
  const fileSearchCalls = new Map<string, { call: ChatChunkFileSearchCall; outputIndex: number; announced: boolean; closed: boolean; lastStatus?: string }>();
  const codeInterpreterCalls = new Map<string, { call: ChatChunkCodeInterpreterCall; outputIndex: number; announced: boolean; closed: boolean; lastStatus?: string; inProgressEmitted: boolean }>();
  const usedExtraIndices = new Set<number>();
  /** Tool calls use the upstream's own `delta.index`; extras take the next index that is not taken yet. */
  const nextExtraOutputIndex = () => {
    let candidate = 1000;
    while (usedExtraIndices.has(candidate)) candidate += 1;
    usedExtraIndices.add(candidate);
    return candidate;
  };
  /** The message/reasoning item owns index 0; tools start after it. */
  const toolOutputIndex = (upstreamIndex: number) => upstreamIndex + 1;
  const write = (event: string, payload: Record<string, unknown>) => writeStreamData(response, `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`, signal);
  const initial = { id, object: 'response', created_at: Math.floor(streamStartedAt / 1000), model, status: 'in_progress', output: [] };
  // Open the stream before the first provider byte: a Responses client waits for `created` before it
  // will accept any delta, and a client that only sees deltas treats the turn as malformed.
  await write('response.created', { type: 'response.created', response: initial });
  await write('response.in_progress', { type: 'response.in_progress', response: initial });

  /** Reasoning is a summary part that must be closed before any other output block begins. */
  const closeReasoning = async () => {
    if (!reasoningOpen) return;
    reasoningOpen = false;
    await write('response.reasoning_summary_text.done', { type: 'response.reasoning_summary_text.done', response_id: id, item_id: reasoningItemId, output_index: 0, summary_index: 0, text: reasoningText });
    await write('response.reasoning_summary_part.done', { type: 'response.reasoning_summary_part.done', response_id: id, item_id: reasoningItemId, output_index: 0, summary_index: 0, part: { type: 'summary_text', text: reasoningText } });
  };
  /** The text item closes when another output item starts, not only at the end of the stream. */
  const closeText = async () => {
    if (!textOpen) return;
    textOpen = false;
    await write('response.output_text.done', { type: 'response.output_text.done', output_index: 0, item_id: textItemId, text });
  };

  /** An upstream annotation is forwarded, not rewritten: a citation is a claim about a source. */
  const annotationPayload = (annotation: ChatChunkAnnotation) => ({
    ...(annotation.extra ?? {}),
    type: annotation.type,
    ...(annotation.url !== undefined ? { url: annotation.url } : {}),
    ...(annotation.title !== undefined ? { title: annotation.title } : {}),
    ...(annotation.snippet !== undefined ? { snippet: annotation.snippet } : {}),
    ...(annotation.startIndex !== undefined ? { start_index: annotation.startIndex } : {}),
    ...(annotation.endIndex !== undefined ? { end_index: annotation.endIndex } : {}),
  });
  const emitAnnotation = async (annotation: ChatChunkAnnotation) => {
    const annotationIndex = annotationsSeen++;
    await write('response.output_text.annotation.added', {
      type: 'response.output_text.annotation.added',
      response_id: id,
      item_id: textItemId,
      output_index: 0,
      content_index: 0,
      annotation_index: annotationIndex,
      annotation: annotationPayload(annotation),
    });
  };

  try {
    let providerFinish: string | undefined;
    for await (const chunk of outcome.chunks) {
      id = chunk.id || id;
      model = chunk.model || model;
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) providerFinish = chunk.finishReason;
      if (chunk.delta.reasoning) {
        if (!reasoningOpen) {
          reasoningOpen = true;
          await write('response.reasoning_summary_part.added', { type: 'response.reasoning_summary_part.added', response_id: id, item_id: reasoningItemId, output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } });
        }
        reasoningText += chunk.delta.reasoning;
        await write('response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', response_id: id, item_id: reasoningItemId, output_index: 0, summary_index: 0, delta: chunk.delta.reasoning });
      }
      if (chunk.delta.content) {
        await closeReasoning();
        sawText = true;
        textOpen = true;
        text += chunk.delta.content;
        await write('response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, item_id: textItemId, delta: chunk.delta.content });
      }
      for (const delta of chunk.delta.toolCalls ?? []) {
        await closeText();
        await closeReasoning();
        const call = toolCalls.get(delta.index) ?? { id: delta.id ?? `call_${delta.index}`, name: '', arguments: '', announced: false };
        if (delta.id) call.id = delta.id;
        if (delta.function?.name) call.name = delta.function.name;
        if (!call.announced) {
          call.announced = true;
          await writeStreamData(response, `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: toolOutputIndex(delta.index), item: { type: 'function_call', id: `fc_${id}_${toolOutputIndex(delta.index)}`, call_id: call.id, name: call.name, arguments: '', status: 'in_progress' } })}\n\n`, signal);
        }
        if (delta.function?.arguments) {
          call.arguments += delta.function.arguments;
          await writeStreamData(response, `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', output_index: toolOutputIndex(delta.index), delta: delta.function.arguments })}\n\n`, signal);
        }
        toolCalls.set(delta.index, call);
      }

      // The rest of the union is upstream-only. A chunk that carries none of these fields produces
      // exactly the events it always did; nothing here is derived from text that merely looks like a
      // citation, a refusal or a tool result.
      if (chunk.delta.refusal) {
        refusalText += chunk.delta.refusal;
        if (!refusalOpen) {
          refusalOpen = true;
          refusalOutputIndex = nextExtraOutputIndex();
          await write('response.output_item.added', { type: 'response.output_item.added', output_index: refusalOutputIndex, item: { type: 'message', id: refusalItemId, status: 'in_progress', content: [] } });
        }
        await write('response.refusal.delta', { type: 'response.refusal.delta', response_id: id, item_id: refusalItemId, output_index: refusalOutputIndex, content_index: 0, delta: chunk.delta.refusal });
      }
      for (const part of chunk.delta.contentParts ?? []) {
        const partIndex = part.index ?? 0;
        let tracked = contentParts.get(partIndex);
        if (!tracked) {
          tracked = { type: part.type, text: part.text ?? '', annotations: part.annotations ?? [] };
          contentParts.set(partIndex, tracked);
          await write('response.content_part.added', { type: 'response.content_part.added', response_id: id, item_id: textItemId, output_index: 0, content_index: partIndex, part: { type: part.type, text: part.text ?? '' } });
        } else if (part.text) {
          tracked.text += part.text;
        }
        for (const annotation of part.annotations ?? []) await emitAnnotation(annotation);
      }
      for (const annotation of chunk.delta.annotations ?? []) await emitAnnotation(annotation);

      const fsCall = chunk.delta.fileSearchCall;
      if (fsCall) {
        let entry = fileSearchCalls.get(fsCall.id);
        if (!entry) {
          entry = { call: fsCall, outputIndex: nextExtraOutputIndex(), announced: false, closed: false };
          fileSearchCalls.set(fsCall.id, entry);
        } else {
          entry.call = { ...entry.call, ...fsCall };
        }
        if (!entry.announced) {
          entry.announced = true;
          const item = { type: 'file_search_call', id: fsCall.id, status: entry.call.status ?? 'in_progress', queries: [...(entry.call.queries ?? [])] };
          await write('response.output_item.added', { type: 'response.output_item.added', output_index: entry.outputIndex, item });
          await write('response.file_search_call.added', { type: 'response.file_search_call.added', output_index: entry.outputIndex, item });
        }
        const status = entry.call.status;
        // One event per upstream status transition: an upstream that repeats a status in several
        // deltas has not started the call twice, so the gateway must not emit it twice either.
        const statusChanged = status !== undefined && status !== entry.lastStatus;
        if (statusChanged) entry.lastStatus = status;
        if (statusChanged && status === 'in_progress') await write('response.file_search_call.in_progress', { type: 'response.file_search_call.in_progress', output_index: entry.outputIndex, item_id: fsCall.id });
        if (statusChanged && status === 'searching') {
          await write('response.file_search_call.searching', { type: 'response.file_search_call.searching', output_index: entry.outputIndex, item_id: fsCall.id, ...(entry.call.queries ? { queries: [...entry.call.queries] } : {}) });
        }
        if (statusChanged && (status === 'completed' || status === 'failed')) {
          const result = { ...(entry.call.results ? { results: entry.call.results } : {}) };
          await write(`response.file_search_call.${status}`, { type: `response.file_search_call.${status}`, output_index: entry.outputIndex, item_id: fsCall.id, ...result });
          await write('response.output_item.done', { type: 'response.output_item.done', output_index: entry.outputIndex, item: { type: 'file_search_call', id: fsCall.id, status, ...result } });
          entry.closed = true;
        }
      }

      const ciCall = chunk.delta.codeInterpreterCall;
      if (ciCall) {
        let entry = codeInterpreterCalls.get(ciCall.id);
        if (!entry) {
          entry = { call: ciCall, outputIndex: nextExtraOutputIndex(), announced: false, closed: false, inProgressEmitted: false };
          codeInterpreterCalls.set(ciCall.id, entry);
        } else {
          entry.call = { ...entry.call, ...ciCall };
        }
        if (!entry.announced) {
          entry.announced = true;
          const item = { type: 'code_interpreter_call', id: ciCall.id, status: entry.call.status ?? 'in_progress', code: '' };
          await write('response.output_item.added', { type: 'response.output_item.added', output_index: entry.outputIndex, item });
          await write('response.code_interpreter_call.added', { type: 'response.code_interpreter_call.added', output_index: entry.outputIndex, item });
        }
        const status = entry.call.status;
        const statusChanged = status !== undefined && status !== entry.lastStatus;
        if (statusChanged) entry.lastStatus = status;
        // `in_progress` and `running` are the same start announcement at two upstreams; emit it once.
        if (!entry.inProgressEmitted && (status === 'in_progress' || status === 'running')) {
          entry.inProgressEmitted = true;
          await write('response.code_interpreter_call.in_progress', { type: 'response.code_interpreter_call.in_progress', output_index: entry.outputIndex, item_id: ciCall.id });
        }
        if (ciCall.codeDelta) await write('response.code_interpreter_call.code.delta', { type: 'response.code_interpreter_call.code.delta', output_index: entry.outputIndex, item_id: ciCall.id, delta: ciCall.codeDelta });
        if (ciCall.code) await write('response.code_interpreter_call.code.done', { type: 'response.code_interpreter_call.code.done', output_index: entry.outputIndex, item_id: ciCall.id, code: ciCall.code });
        if (ciCall.outputDelta) await write('response.code_interpreter_call.output.delta', { type: 'response.code_interpreter_call.output.delta', output_index: entry.outputIndex, item_id: ciCall.id, delta: ciCall.outputDelta });
        if (ciCall.output) await write('response.code_interpreter_call.output.done', { type: 'response.code_interpreter_call.output.done', output_index: entry.outputIndex, item_id: ciCall.id, output: ciCall.output });
        if (statusChanged && (status === 'completed' || status === 'incomplete' || status === 'failed')) {
          await write(`response.code_interpreter_call.${status}`, { type: `response.code_interpreter_call.${status}`, output_index: entry.outputIndex, item_id: ciCall.id });
          await write('response.output_item.done', { type: 'response.output_item.done', output_index: entry.outputIndex, item: { type: 'code_interpreter_call', id: ciCall.id, status } });
          entry.closed = true;
        }
      }
    }
    await closeReasoning();
    await closeText();
    if (signal.aborted) {
      recordUsage(service, {
        model,
        providerId: servingOf()?.providerId,
        connectionId: servingOf()?.connectionId,
        outcome: 'cancelled',
        attempts: outcome.attempts.length,
        latencyMs: Date.now() - streamStartedAt,
        requestId: scope.id,
      });
      if (!response.destroyed && !response.writableEnded) response.end();
      return;
    }
    // Close only what the upstream opened. A tool call whose upstream never sent a terminal status
    // stays open rather than being declared complete here: the gateway does not invent endings.
    if (refusalOpen) {
      refusalOpen = false;
      await write('response.refusal.done', { type: 'response.refusal.done', response_id: id, item_id: refusalItemId, output_index: refusalOutputIndex, content_index: 0, refusal: refusalText });
      await write('response.output_item.done', { type: 'response.output_item.done', output_index: refusalOutputIndex, item: { type: 'message', id: refusalItemId, status: 'completed', content: [{ type: 'refusal', refusal: refusalText }] } });
    }
    for (const [partIndex, part] of [...contentParts.entries()].sort((left, right) => left[0] - right[0])) {
      await write('response.content_part.done', { type: 'response.content_part.done', response_id: id, item_id: textItemId, output_index: 0, content_index: partIndex, part: { type: part.type, text: part.text } });
    }
    // A stream that produced none of the supported output kinds and no finish reason ended without
    // an answer. Calling that `completed` is the fabricated success this contract exists to refuse.
    if (providerFinish === undefined && !sawText && !reasoningText && toolCalls.size === 0
      && !refusalText && contentParts.size === 0 && annotationsSeen === 0
      && fileSearchCalls.size === 0 && codeInterpreterCalls.size === 0) {
      await write('response.failed', { type: 'response.failed', response: { ...initial, status: 'failed', error: { type: 'failed', code: 'STREAM_INCOMPLETE', message: 'The provider stream ended without any output.' } } });
      recordUsage(service, {
        model,
        providerId: servingOf()?.providerId,
        connectionId: servingOf()?.connectionId,
        outcome: 'failure',
        errorCode: 'STREAM_INCOMPLETE',
        attempts: outcome.attempts.length,
        latencyMs: Date.now() - streamStartedAt,
        requestId: scope.id,
        ledger: outcome.attempts,
      });
      response.end();
      return;
    }
    const completedCalls: ToolCall[] = [...toolCalls.values()].map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } }));
    // A strict Responses client waits for `output_item.done` before it runs a function. Announcing an item and
    // ending the stream without ever completing it made the agent abandon the tool round and answer prose.
    const outputItems: Array<{ index: number; item: Record<string, unknown> }> = [];
    if (textOpen || text || contentParts.size > 0) {
      const content = contentParts.size > 0
        ? [...contentParts.entries()].sort((left, right) => left[0] - right[0]).map(([, part]) => ({ type: part.type, text: part.text, annotations: part.annotations }))
        : [{ type: 'output_text', text, annotations: [] }];
      outputItems.push({ index: 0, item: { type: 'message', id: textItemId, role: 'assistant', status: 'completed', content } });
    }
    if (refusalText) {
      outputItems.push({ index: refusalOutputIndex ?? nextExtraOutputIndex(), item: { type: 'message', id: refusalItemId, status: 'completed', content: [{ type: 'refusal', refusal: refusalText }] } });
    }
    for (const [index, call] of [...toolCalls.entries()]) {
      const outputIndex = toolOutputIndex(index);
      const itemId = `fc_${id}_${outputIndex}`;
      const item = { type: 'function_call', id: itemId, call_id: call.id, name: call.name, arguments: call.arguments || '{}', status: 'completed' };
      outputItems.push({ index: outputIndex, item });
      await writeStreamData(response, `event: response.function_call_arguments.done\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.done', output_index: outputIndex, item_id: itemId, arguments: call.arguments || '{}' })}\n\n`, signal);
      await writeStreamData(response, `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: outputIndex, item })}\n\n`, signal);
    }
    for (const entry of fileSearchCalls.values()) {
      outputItems.push({ index: entry.outputIndex, item: { type: 'file_search_call', id: entry.call.id, status: entry.call.status ?? 'completed', ...(entry.call.queries ? { queries: [...entry.call.queries] } : {}), ...(entry.call.results ? { results: entry.call.results } : {}) } });
    }
    for (const entry of codeInterpreterCalls.values()) {
      outputItems.push({ index: entry.outputIndex, item: { type: 'code_interpreter_call', id: entry.call.id, status: entry.call.status ?? 'completed', ...(entry.call.code ? { code: entry.call.code } : {}), ...(entry.call.output ? { outputs: [{ type: 'logs', logs: entry.call.output }] } : {}) } });
    }
    const blockedCalls = service.blockedCallsFor(scope.id);
    const incomplete = providerFinish === 'length' || providerFinish === undefined || blockedCalls > 0;
    const completed = chatToResponsesBody({
      id,
      model,
      createdAt,
      content: text,
      ...(completedCalls.length ? { toolCalls: completedCalls } : {}),
      ...(usage ? { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens } } : {}),
    }, {
      status: incomplete ? 'incomplete' : 'completed',
      output: outputItems.sort((left, right) => left.index - right.index).map((entry) => entry.item),
    });
    await write(incomplete ? 'response.incomplete' : 'response.completed', { type: incomplete ? 'response.incomplete' : 'response.completed', response: { ...completed, status: incomplete ? 'incomplete' : completed.status, gateway: { requestId: scope.id, ...toolSupportNote(chatRequest.tools, servingOf()?.providerId), ...(blockedCalls > 0 ? { tools: 'call-dropped' } : {}) } } });
    recordUsage(service, {
      model,
      providerId: servingOf()?.providerId,
      connectionId: servingOf()?.connectionId,
      outcome: 'success',
      attempts: outcome.attempts.length,
      latencyMs: Date.now() - streamStartedAt,
      incomplete: providerFinish === undefined || blockedCalls > 0,
      ...(usage ? { usage } : {}),
      requestId: scope.id,
    });
    response.end();
  } catch (error) {
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model,
      providerId: servingOf()?.providerId ?? outcome.attempts[0]?.providerId,
      connectionId: servingOf()?.connectionId ?? outcome.attempts[0]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: outcome.attempts.length,
      latencyMs: Date.now() - streamStartedAt,
      ...(isProviderError(error) ? { errorCode: error.code, errorText: toErrorEnvelope(error).error.message } : { errorText: 'The gateway encountered an unexpected error.' }),
      ...(chatRequest.tools?.length ? { toolNames: chatRequest.tools.map((tool) => tool.name) } : {}),
      requestId: scope.id,
      ledger: outcome.attempts,
    });
    if (!response.destroyed && !signal.aborted) {
      await closeReasoning().catch(() => undefined);
      await closeText().catch(() => undefined);
      const envelope = toErrorEnvelope(error);
      // A failure ends with `response.failed`, never a `response.completed`: a client reading the
      // terminal Responses event must be able to tell a broken turn from a finished one.
      await write('response.failed', { type: 'response.failed', response: { ...initial, status: 'failed', error: { type: 'failed', ...envelope.error } } }).catch(() => undefined);
      await writeStreamData(response, `event: error\ndata: ${JSON.stringify(envelope)}\n\n`, signal).catch(() => undefined);
      response.end();
    }
  }
}

export async function handleChat(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, signal: AbortSignal) {
  const body = await readJsonBody(request, options.maxBodyBytes ?? maxInferenceBodyBytes);
  const chatRequest = parseChatRequest(body);
  const mcp = mcpPreference(request);
  if (mcp === false) chatRequest.mcp = false;
  const explicitConnectionId = getExplicitConnectionId(request, body);
  if (explicitConnectionId !== undefined) chatRequest.connectionId = explicitConnectionId;
  const explicitProviderId = getExplicitProviderId(request, body);

  // Created once, here, where a request has been accepted. Everywhere else it is passed down, so
  // the id is per *request* rather than per provider — which is the only way a client can quote it
  // and an operator can find it.
  const scope = service.startScope(chatRequest.model, explicitProviderId, tokenSaverEnabled(request), requestIdOf(request));
  if (await enforceBudget(service, response, origin, { requestId: scope.id, model: chatRequest.model, route: request.url, messages: chatRequest.messages, maxOutputTokens: chatRequest.maxOutputTokens })) return;
  // Serialise the conversation only when a policy can evaluate it. The expression used to be an argument, so
  // a gateway with no guardrail store still ran a full JSON.stringify of the prompt on every request (measured
  // ~6 ms per 1 MB). `enforceGuardrails` also checks the store; this guard is the one that saves the work.
  if (service.guardrails && await enforceGuardrails(service, response, origin, { text: JSON.stringify(chatRequest.messages), messages: chatRequest.messages.length, tools: chatRequest.tools?.map((tool) => tool.name), ...(chatRequest.maxOutputTokens === undefined ? {} : { maxOutputTokens: chatRequest.maxOutputTokens }) })) return;

  // A refusal is where the id matters most — it is the case where the user needs to quote
  // something — so the error is given the id on its way out rather than only on the success path.
  try {
    return await handleChatRequest({ response, service, origin, signal, scope, chatRequest, explicitProviderId });
  } catch (error) {
    throw attachRequestId(error, scope);
  }
}

/** The two response shapes, split out so the id can be attached to a failure from either. */
/**
 * Records one request, or explains why it was not recorded.
 *
 * **Failures here are swallowed on purpose.** Usage is a report; a gateway that cannot write its report must
 * still answer the request that produced it. An `await` on a store write inside the response path would also
 * add latency to every request for a number nobody is watching at that moment, so the write is deliberately
 * not awaited — a dropped record under a hard exit is a better outcome than a failed request.
 *
 * The three outcomes are kept distinct, and `cancelled` is neither success nor failure: see the v1.52.0 note
 * in `request-executor.ts`. A client that closed its connection did not make the provider slow.
 */
export function recordUsage(
  service: GatewayService,
  input: {
    model: string;
    providerId?: string;
    connectionId?: string;
    outcome: UsageOutcome;
    attempts: number;
    latencyMs: number;
    errorCode?: string;
    /** The stream ended without a terminal finish reason — a success record that may still be a halted agent turn. */
    incomplete?: boolean;
    usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; estimated?: boolean };
    /** The prompt, for a provider that reports nothing. Used only when `usage` is absent. */
    messages?: readonly unknown[];
    /** The answer text, for the same reason. */
    responseText?: string;
    requestId?: string;
    ledger?: readonly GatewayFailoverAttempt[];
    /** Sanitised public error line, for the opt-in detail store. Never a raw provider message. */
    errorText?: string;
    toolNames?: string[];
    schemaBytes?: { declared: number; forwarded: number };
  },
): void {
  const store = service.usage;
  if (!store) return;
  // One convention at the recording boundary: input includes cache, cache read/write are subsets. Adapters
  // report their provider's own shape; the store must not.
  /**
   * Measured if the provider said so; estimated if it said nothing and we have text to count.
   *
   * A provider's own number always wins — the estimate only fills a hole, because `—` for every request through a
   * provider that reports nothing tells an operator nothing at all. The record carries `tokensEstimated` either way,
   * so the page can print "measured" or "estimated from text" and mean it.
   */
  const measured = canonicalizeUsage(input.usage);
  const estimated = measured === undefined
    ? (() => {
      const inputTokens = estimatePromptTokens(input.messages);
      const outputTokens = estimateTokens(input.responseText);
      if (inputTokens === undefined && outputTokens === undefined) return undefined;
      return { inputTokens, outputTokens, estimated: true } as const;
    })()
    : undefined;
  const usage = measured ?? (estimated ? { ...estimated } : undefined);
  const compression = service.takeCompressionTelemetry(input.requestId);
  const toolContract = service.toolContractFor(input.requestId);
  // **No requirement that a provider was reached.** The first version returned early when `providerId` was
  // missing, which silently dropped every request that ended before a route was tried — a client that
  // disconnected during startup, or a request nothing could serve. Measured: 30 such requests produced **zero**
  // records, so the page's request count was lower than the number of requests made, with no way to tell.
  //
  // The alternative — refusing to record an unattributable request — was the wrong instinct. The request
  // happened and cost time; the record just says so with no provider on it.
  void Promise.resolve(
    store.record({
      at: new Date().toISOString(),
      model: input.model,
      ...(input.providerId ? { providerId: input.providerId as ProviderId } : {}),
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      outcome: input.outcome,
      attempts: input.attempts,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.incomplete ? { incomplete: true } : {}),
      ...(toolContract ? { toolContract } : {}),
      ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
      ...(usage?.cacheReadTokens !== undefined ? { cacheReadTokens: usage.cacheReadTokens } : {}),
      ...(usage?.cacheWriteTokens !== undefined ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
      ...(usage?.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
      ...(usage?.estimated === true ? { tokensEstimated: true } : {}),
      ...(compression ? { compression } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(input.ledger && input.ledger.length > 0 ? { path: input.ledger.map(toUsageAttempt) } : {}),
    }),
  ).catch(() => undefined);

  // The opt-in detail store is deliberately a second write with a smaller whitelist. It never widens
  // UsageRecord; a gateway configured without it records nothing here.
  if (service.requestDetailStore && input.requestId) {
    void service.recordRequestDetail({
      requestId: input.requestId,
      model: input.model,
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.errorText ? { errorText: input.errorText } : {}),
      ...(input.toolNames ? { toolNames: input.toolNames } : {}),
      ...(input.schemaBytes ? { schemaBytes: input.schemaBytes } : {}),
    });
  }
}

/**
 * One executor attempt, as the usage record stores it. Every attempt in the executor's ledger was sent,
 * so `dispatched` is true; a hedge that never started is not in the ledger at all.
 */
function toUsageAttempt(attempt: GatewayFailoverAttempt): UsageAttempt {
  return {
    dispatched: true,
    outcome: attempt.ok ? 'success' : 'failure',
    ...(attempt.connectionId ? { connectionId: attempt.connectionId } : {}),
    providerId: attempt.providerId,
    ...(attempt.errorCode ? { errorCode: attempt.errorCode } : {}),
  };
}

async function handleChatRequest(input: {
  response: ServerResponse;
  service: GatewayService;
  origin: string | undefined;
  signal: AbortSignal;
  scope: RequestScope;
  chatRequest: ChatRequest;
  explicitProviderId: string | undefined;
}) {
  const { response, service, origin, signal, scope, chatRequest, explicitProviderId } = input;

  if (!chatRequest.stream) {
    const startedAt = Date.now();
    // The failure path needs its own catch: `chatWithFailover` **throws**, so the success branch below is
    // never reached for a request that failed — and a usage page that only counts successes is a page whose
    // total is wrong in the direction that hides the problem. `error.attempts` carries the ledger, because
    // `attachAttempts` puts it there precisely so a caller can read what was tried.
    let completion: ChatResponse;
    let attempts: GatewayFailoverAttempt[];
    try {
      ({ response: completion, attempts } = await service.chatWithFailover(chatRequest, explicitProviderId, signal, scope));
    } catch (error) {
      // Read from `details.attempts`, which is where `attachAttempts` puts it (1.60.0). My first version read
      // `error.attempts`, which does not exist — the error is rebuilt by `attachAttempts` and the ledger was
      // dropped. A wrong-property read here produced *no record at all* rather than a wrong one, which is a
      // better failure mode but still a silent one.
      const details = isProviderError(error) ? error.details : undefined;
      const ledger: GatewayFailoverAttempt[] =
        typeof details === 'object' && details !== null && Array.isArray((details as { attempts?: unknown }).attempts)
          ? ((details as { attempts: GatewayFailoverAttempt[] }).attempts)
          : [];
      const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
      recordUsage(service, {
        model: chatRequest.model,
        providerId: ledger[ledger.length - 1]?.providerId,
        connectionId: ledger[ledger.length - 1]?.connectionId,
        // The v1.52.0 rule, on usage as well as health: a cancellation is not a provider failure.
        outcome: cancelled ? 'cancelled' : 'failure',
        attempts: ledger.length,
        latencyMs: Date.now() - startedAt,
        ...(isProviderError(error) ? { errorCode: error.code } : {}),
        requestId: scope.id,
        ledger,
      });
      throw error;
    }
    const serving = attempts.find((attempt) => attempt.ok);
    recordUsage(service, {
      // The requested id, matching the streaming and failure paths on this same surface. A capacity
      // pool changes only the wire model; the ledger keeps the name the client used.
      model: chatRequest.model,
      providerId: completion.providerId,
      connectionId: serving?.connectionId,
      outcome: 'success',
      attempts: attempts.length,
      latencyMs: Date.now() - startedAt,
      usage: completion.usage,
      // The text, so a provider that reports nothing still produces a labelled estimate instead of a dash.
      messages: chatRequest.messages,
      responseText: typeof completion.message.content === 'string' ? completion.message.content : undefined,
      requestId: scope.id,
      ledger: attempts,
    });
    sendJson(response, 200, {
      ...toOpenAICompletion(completion, serving?.connectionId),
      // Always present, even on a success with one attempt. A client that was refused gets it from
      // the error; a client that succeeded and wants to quote a conversation gets it from here.
      gateway: {
        requestId: scope.id,
        ...(attempts.length > 1 ? { attempts: attempts.map(toPublicAttempt) } : {}),
        ...toolSupportNote(chatRequest.tools, completion.providerId),
      },
    }, origin);
    return;
  }

  // The failover decision is made before any byte is written, so a stream that
  // cannot start returns a normal JSON error instead of a truncated SSE body.
  const streamStartedAt = Date.now();
  const outcome = await service.streamChatWithFailover(chatRequest, explicitProviderId, signal, scope);
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    ...(origin ? { 'access-control-allow-origin': origin } : {}),
  });
  response.flushHeaders();

  try {
    /**
     * Two things the streaming path used to throw away, and both were invisible until the usage page was read closely.
     *
     * `streamUsage` is the provider's own count, when it sends one (Anthropic sends it on `message_delta`, OpenAI only
     * when `stream_options.include_usage` is asked for). The record below never received it, so a **streamed** request
     * reported nothing even from a provider that had answered with exact numbers.
     *
     * `text` is what lets a provider that reports nothing still produce a labelled estimate instead of a dash.
     */
    let streamUsage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | undefined;
    let text = '';
    /**
     * The streaming answer says it in the stream, because a header cannot.
     *
     * The head is written before the first chunk arrives, and `outcome.attempts` is empty at that point — measured: the
     * header simply never appeared. By the first chunk the serving provider is known, so the note goes out as an
     * empty-delta chunk carrying `gateway.tools`, which is a shape every OpenAI client already tolerates (it is how a
     * role announcement is sent) and which a client that does not care about it ignores.
     */
    let toolsNoteSent = false;
    let providerFinish: string | undefined;
    let lastChunkId: string | undefined;
    let lastChunkModel: string | undefined;
    for await (const chunk of outcome.chunks) {
      lastChunkId = chunk.id;
      lastChunkModel = chunk.model;
      if (!toolsNoteSent) {
        toolsNoteSent = true;
        // A failed attempt still carries a providerId, so `find` with a truthy predicate named the provider that
        // refused the turn rather than the one that answered it — on failover the client was told the wrong story.
        const servingId = outcome.attempts.find((attempt) => attempt.ok)?.providerId;
        if (chatRequest.tools?.length && servingId && !toolCaps(servingId).tools) {
          await writeStreamData(response, `data: ${JSON.stringify({ id: chunk.id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: chunk.model, choices: [{ index: 0, delta: {}, finish_reason: null }], gateway: { tools: 'unsupported' } })}\n\n`, signal);
        }
      }
      if (chunk.usage) streamUsage = chunk.usage;
      if (chunk.finishReason) providerFinish = chunk.finishReason;
      // `delta` is an object (`{ content, reasoning, toolCalls }`); a `typeof === 'string'` test here was
      // dead, so every streamed turn recorded an empty answer and a usage-less provider looked unmetered.
      if (typeof chunk.delta.content === 'string' && chunk.delta.content) text += chunk.delta.content;
      await writeStreamData(response, `data: ${JSON.stringify(toOpenAIChunk(chunk))}\n\n`, signal);
    }
    // **The signal is checked before success is claimed** (1.60.0).
    //
    // A client that disconnects does not make the iterator throw — the generator is *disposed*, so the
    // `for await` above exits normally and this line is reached. Measured at four abort delays, every one
    // recorded:
    //
    // ```
    // abort@ 2ms -> 1 record(s): success/p
    // abort@ 4ms -> 1 record(s): success/p
    // abort@ 8ms -> 1 record(s): success/p
    // abort@20ms -> 1 record(s): success/p
    // ```
    //
    // So a tab closing mid-answer was recorded as a completed request nobody read. Health already got this
    // right in 1.52.0; usage had the same shape of bug in the same place, because the two were fixed a year
    // and eight releases apart and only one of them was looked for.
    if (signal.aborted) {
      recordUsage(service, {
        model: chatRequest.model,
        providerId: outcome.attempts.find((attempt) => attempt.ok)?.providerId,
        connectionId: outcome.attempts.find((attempt) => attempt.ok)?.connectionId,
        outcome: 'cancelled',
        attempts: outcome.attempts.length,
        latencyMs: Date.now() - streamStartedAt,
        requestId: scope.id,
      });
      if (!response.destroyed && !response.writableEnded) response.end();
      return;
    }
    const blockedCalls = service.blockedCallsFor(scope.id);
    if (blockedCalls > 0) {
      // The terminal chunk was already sent with `finish_reason: stop`. An empty-delta note in the same shape
      // as the tools-unsupported note is the one way a chat client still sees that its tool loop was cut short.
      await writeStreamData(response, `data: ${JSON.stringify({ id: lastChunkId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: lastChunkModel, choices: [{ index: 0, delta: {}, finish_reason: null }], gateway: { tools: 'call-dropped' } })}\n\n`, signal);
    }
    await writeStreamData(response, 'data: [DONE]\n\n', signal);
    recordUsage(service, {
      model: chatRequest.model,
      providerId: outcome.attempts.find((attempt) => attempt.ok)?.providerId,
      connectionId: outcome.attempts.find((attempt) => attempt.ok)?.connectionId,
      outcome: 'success',
      attempts: outcome.attempts.length,
      latencyMs: Date.now() - streamStartedAt,
      incomplete: providerFinish === undefined || blockedCalls > 0,
      ...(streamUsage ? { usage: streamUsage } : {}),
      messages: chatRequest.messages,
      responseText: text,
      requestId: scope.id,
    });
    response.end();
  } catch (error) {
    // A client disconnect is the user's decision, not a provider outcome, and the v1.52.0 rule applies to
    // usage exactly as it does to health: a cancellation is neither a success nor a failure.
    const cancelled = signal.aborted || (isProviderError(error) && error.code === 'CANCELLED');
    recordUsage(service, {
      model: chatRequest.model,
      providerId: outcome.attempts.find((attempt) => attempt.ok)?.providerId ?? outcome.attempts[0]?.providerId,
      connectionId: outcome.attempts.find((attempt) => attempt.ok)?.connectionId ?? outcome.attempts[0]?.connectionId,
      outcome: cancelled ? 'cancelled' : 'failure',
      attempts: outcome.attempts.length,
      latencyMs: Date.now() - streamStartedAt,
      ...(isProviderError(error) ? { errorCode: error.code, errorText: toErrorEnvelope(error).error.message } : { errorText: 'The gateway encountered an unexpected error.' }),
      ...(chatRequest.tools?.length ? { toolNames: chatRequest.tools.map((tool) => tool.name) } : {}),
      requestId: scope.id,
    });
    if (!response.destroyed && !signal.aborted) {
      await writeStreamData(response, `event: error\ndata: ${JSON.stringify(toErrorEnvelope(error))}\n\n`, signal).catch(() => undefined);
      response.end();
    }
  }
}


export function toPublicAttempt(attempt: { providerId: string; connectionId?: string; attempt: number; ok: boolean; latencyMs: number; errorCode?: string }) {
  return { provider: attempt.providerId, ...(attempt.connectionId ? { connection: attempt.connectionId } : {}), attempt: attempt.attempt, ok: attempt.ok, latencyMs: attempt.latencyMs, ...(attempt.errorCode ? { error: attempt.errorCode } : {}) };
}


/**
 * Turns a Responses API request into the chat request the gateway already serves.
 *
 * The Responses wire shape is not chat with different field names: message history uses
 * `input_text` / `output_text` / `input_image` parts, assistant tool calls arrive as `function_call`
 * items, tool results as `function_call_output`, tools are flat (`{type:'function', name, parameters}`)
 * rather than nested under `function`, and the role `developer` is a system message. Passing the
 * items through to `parseChatRequest` rejected every one of those with a 400, so the route only
 * worked for a single plain string — the one shape Codex does not send.
 */
export function responsesToChatBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) throw invalidRequest('Request body must be a JSON object.');
  const messages: Array<Record<string, unknown>> = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) messages.push({ role: 'system', content: body.instructions });
  if (typeof body.input === 'string') {
    messages.push({ role: 'user', content: body.input });
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (!isRecord(item)) throw invalidRequest('Each input item must be an object.');
      if (item.type === 'function_call_output') {
        const callId = typeof item.call_id === 'string' ? item.call_id : '';
        if (!callId) throw invalidRequest('function_call_output items need call_id.');
        const output = typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '');
        messages.push({ role: 'tool', tool_call_id: callId, content: output });
        continue;
      }
      if (item.type === 'function_call') {
        const callId = typeof item.call_id === 'string' ? item.call_id : typeof item.id === 'string' ? item.id : '';
        const name = typeof item.name === 'string' ? item.name : '';
        if (!callId || !name) throw invalidRequest('function_call items need call_id and name.');
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [{ id: callId, type: 'function', function: { name, arguments: typeof item.arguments === 'string' ? item.arguments : '{}' } }],
        });
        continue;
      }
      // `developer` is the Responses spelling of a system instruction. Anything else keeps its role
      // and is validated by the chat parser.
      const role = item.role === 'developer' ? 'system' : item.role;
      if (typeof role !== 'string') throw invalidRequest('Each input item must have a role.');
      messages.push({ role, content: responsesContentToChat(item.content) });
    }
  } else {
    throw invalidRequest('input must be a string or a list of messages.');
  }

  if (isRecord(body.text) && body.text.format !== undefined) {
    throw invalidRequest('text.format is not supported by the chat path; send the schema as a prompt instruction instead.');
  }
  const tools = responsesToolsToChat(body.tools);
  const toolChoice = body.tool_choice;
  if (isRecord(toolChoice)) throw invalidRequest('tool_choice must be auto, none or required on this route.');
  const reasoning = isRecord(body.reasoning) ? body.reasoning.effort : undefined;

  return {
    model: body.model,
    messages,
    ...(body.stream === undefined ? {} : { stream: body.stream }),
    ...(body.temperature === undefined ? {} : { temperature: body.temperature }),
    ...(body.top_p === undefined ? {} : { top_p: body.top_p }),
    ...(body.max_output_tokens === undefined ? {} : { max_tokens: body.max_output_tokens }),
    ...(tools === undefined ? {} : { tools }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    ...(reasoning === undefined ? {} : { reasoning_effort: reasoning }),
  };
}

/** Responses content parts to the chat content parts the adapters understand. */
function responsesContentToChat(content: unknown): unknown {
  if (typeof content === 'string' || content === null || content === undefined) return content;
  if (!Array.isArray(content)) throw invalidRequest('Message content must be a string or a content-part array.');
  return content.map((part) => {
    if (!isRecord(part)) throw invalidRequest('Message content parts must be objects.');
    if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') {
      if (typeof part.text !== 'string') throw invalidRequest(`${String(part.type)} parts need text.`);
      return { type: 'text', text: part.text };
    }
    if (part.type === 'input_image') {
      const url = typeof part.image_url === 'string'
        ? part.image_url
        : isRecord(part.image_url) && typeof part.image_url.url === 'string' ? part.image_url.url : undefined;
      if (!url) throw invalidRequest('input_image parts need image_url.');
      return { type: 'image_url', image_url: { url } };
    }
    throw invalidRequest(`Responses content part ${String(part.type)} is not supported on this route.`);
  });
}

/** Responses tools are flat; chat tools nest name/description/parameters under `function`. */
function responsesToolsToChat(value: unknown): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw invalidRequest('tools must be a non-empty array.');
  return value.map((tool) => {
    if (!isRecord(tool)) throw invalidRequest('Each tool must be an object.');
    if (isRecord(tool.function)) return tool;
    if (tool.type !== undefined && tool.type !== 'function') {
      throw invalidRequest(`Responses tool ${String(tool.type)} is not supported by the chat path.`);
    }
    if (typeof tool.name !== 'string' || !tool.name.trim() || !isRecord(tool.parameters)) {
      throw invalidRequest('Each function tool needs a name and parameters.');
    }
    return {
      type: 'function',
      function: {
        name: tool.name,
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        parameters: tool.parameters,
      },
    };
  });
}

/** The Responses shape a client reads: an output list, plus `output_text` for the common single-text case. */
export function chatToResponsesBody(chat: { id: string; model: string; createdAt: string; content: string; toolCalls?: readonly ToolCall[]; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }, options: { status?: string; output?: readonly Record<string, unknown>[] } = {}) {
  const output: Array<Record<string, unknown>> = [...(options.output ?? [])];
  if (output.length === 0) {
    // An empty message is meaningful only when the turn produced no tool call; otherwise it is noise the
    // client would render as an empty assistant bubble beside the call it actually needs.
    if (chat.content || !chat.toolCalls?.length) {
      output.push({ type: 'message', id: `msg_${chat.id}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: chat.content, annotations: [] }] });
    }
    for (const [index, call] of (chat.toolCalls ?? []).entries()) {
      output.push({ type: 'function_call', id: `fc_${chat.id}_${index + 1}`, call_id: call.id, name: call.function.name, arguments: call.function.arguments, status: 'completed' });
    }
  }
  return {
    id: chat.id,
    object: 'response',
    created_at: Math.floor(Date.parse(chat.createdAt) / 1000),
    model: chat.model,
    status: options.status ?? 'completed',
    output,
    output_text: chat.content,
    usage: {
      input_tokens: chat.usage?.inputTokens ?? 0,
      output_tokens: chat.usage?.outputTokens ?? 0,
      total_tokens: chat.usage?.totalTokens ?? (chat.usage?.inputTokens ?? 0) + (chat.usage?.outputTokens ?? 0),
    },
  };
}

export function parseChatRequest(body: unknown): ChatRequest {
  if (!isRecord(body)) throw invalidRequest('Request body must be a JSON object.');
  if (typeof body.model !== 'string' || !body.model.trim()) throw invalidRequest('model is required.');
  if (!Array.isArray(body.messages) || body.messages.length === 0) throw invalidRequest('messages must be a non-empty array.');

  const messages = body.messages.map((message) => parseMessage(message));
  const stream = parseOptionalBoolean(body.stream, 'stream');
  const temperature = parseOptionalNumber(body.temperature, 'temperature', 0, 2);
  const topP = parseOptionalNumber(body.top_p, 'top_p', 0, 1);
  const maxOutputTokens = parseMaxTokens(body);
  const stop = parseStop(body);
  const tools = parseTools(body.tools);
  const toolChoice = parseToolChoice(body.tool_choice);
  const reasoningEffort = parseReasoningEffort(body.reasoning_effort);
  const providerOptions = body.provider_options === undefined ? undefined : parseProviderOptions(body.provider_options);
  const connectionId = body.connection === undefined ? undefined : (() => {
    if (typeof body.connection !== 'string' || !body.connection.trim()) throw invalidRequest('connection must be a non-empty string.');
    return body.connection.trim();
  })();

  return {
    model: body.model.trim(),
    messages,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(stream !== undefined ? { stream } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(stop !== undefined ? { stop } : {}),
    ...(tools ? { tools } : {}),
    ...(toolChoice ? { toolChoice } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(providerOptions ? { providerOptions } : {}),
  };
}


export function parseMessage(value: unknown): ChatMessage {
  if (!isRecord(value) || (value.role !== 'system' && value.role !== 'user' && value.role !== 'assistant' && value.role !== 'tool')) {
    throw invalidRequest('Each message must have a valid role.');
  }

  const toolCalls = value.tool_calls === undefined ? undefined : parseToolCalls(value.tool_calls);
  if (toolCalls && value.role !== 'assistant') throw invalidRequest('Only assistant messages may contain tool calls.');
  if (value.name !== undefined && typeof value.name !== 'string') throw invalidRequest('Message name must be a string.');
  if (value.tool_call_id !== undefined && typeof value.tool_call_id !== 'string') throw invalidRequest('tool_call_id must be a string.');
  if (value.role === 'tool' && (typeof value.tool_call_id !== 'string' || !value.tool_call_id.trim())) {
    throw invalidRequest('Tool messages must include tool_call_id.');
  }
  const content = value.content === undefined && value.role === 'assistant' && toolCalls?.length
    ? null
    : parseContent(value.content);

  return {
    role: value.role,
    content,
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(typeof value.tool_call_id === 'string' ? { toolCallId: value.tool_call_id } : {}),
    ...(value.is_error === true ? { isError: true } : {}),
    ...(typeof value.reasoning_content === 'string' && value.reasoning_content.length > 0 ? { reasoning: value.reasoning_content } : {}),
    ...(toolCalls ? { toolCalls } : {}),
  };
}


export function parseContent(value: unknown): MessageContent {
  if (value === null || typeof value === 'string') return value;
  if (!Array.isArray(value)) throw invalidRequest('Message content must be a string, null, or content-part array.');
  return value.map((part) => {
    if (!isRecord(part)) throw invalidRequest('Message content parts must be objects.');
    if (part.type === 'text' && typeof part.text === 'string') return { type: 'text' as const, text: part.text };
    if (part.type === 'image_url' && isRecord(part.image_url) && typeof part.image_url.url === 'string') {
      const url = parseImageUrl(part.image_url.url);
      const detail = part.image_url.detail;
      if (detail !== undefined && detail !== 'auto' && detail !== 'low' && detail !== 'high') {
        throw invalidRequest('Image detail must be auto, low, or high.');
      }
      return { type: 'image_url' as const, imageUrl: { url, ...(detail ? { detail } : {}) } };
    }
    throw invalidRequest('Message content contains an unsupported part.');
  });
}


export function parseToolCalls(value: unknown): NonNullable<ChatMessage['toolCalls']> {
  if (!Array.isArray(value) || value.length === 0) throw invalidRequest('tool_calls must be a non-empty array.');
  return value.map((call) => {
    if (!isRecord(call) || call.type !== 'function' || typeof call.id !== 'string' || !call.id.trim() || !isRecord(call.function) || typeof call.function.name !== 'string' || !call.function.name.trim() || typeof call.function.arguments !== 'string') {
      throw invalidRequest('Each tool call must include an id, function name, and arguments.');
    }
    try {
      JSON.parse(call.function.arguments);
    } catch {
      throw invalidRequest('Tool call arguments must contain valid JSON.');
    }
    return {
      id: call.id,
      type: 'function' as const,
      function: { name: call.function.name, arguments: call.function.arguments },
    };
  });
}


export function parseTool(value: unknown): ToolDefinition {
  if (!isRecord(value) || value.type !== 'function' || !isRecord(value.function) || typeof value.function.name !== 'string' || !value.function.name.trim() || !isRecord(value.function.parameters)) {
    throw invalidRequest('Each tool must contain a function name and parameters.');
  }
  if (value.function.description !== undefined && typeof value.function.description !== 'string') {
    throw invalidRequest('Tool descriptions must be strings.');
  }
  return {
    name: value.function.name,
    ...(typeof value.function.description === 'string' ? { description: value.function.description } : {}),
    parameters: value.function.parameters,
  };
}


/**
 * The reasoning effort a client may ask for.
 *
 * **The vocabulary is the shared one, not three words.** The first version accepted only the exact
 * lowercase strings `low`, `medium`, `high` and answered `400` for anything else — so a client
 * sending `minimal` (a real OpenAI level), `none`, `auto`, or `HIGH` was refused before the provider
 * was ever reached. The reference implementation normalizes instead: it lowercases the value, treats
 * `none`/`off` as "no thinking", and maps the full level set (`minimal`, `low`, `medium`, `high`,
 * `xhigh`, `max`). This does the same, folding the wider set onto the three levels the adapters
 * understand, and refuses only a value from outside the vocabulary.
 */
export function parseReasoningEffort(value: unknown): 'low' | 'medium' | 'high' | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidRequest('reasoning_effort must be one of NONE, MINIMAL, LOW, MEDIUM, HIGH, XHIGH, MAX.');
  const level = value.trim().toLowerCase();
  // "No thinking" and "let the provider decide" are not levels: the field is omitted so the
  // provider's own default applies, rather than being sent a value it may not know.
  if (level === '' || level === 'none' || level === 'off' || level === 'auto' || level === 'default') return undefined;
  if (level === 'minimal' || level === 'low') return 'low';
  if (level === 'medium') return 'medium';
  if (level === 'high' || level === 'xhigh' || level === 'max' || level === 'ultra') return 'high';
  throw invalidRequest('reasoning_effort must be one of NONE, MINIMAL, LOW, MEDIUM, HIGH, XHIGH, MAX.');
}

/**
 * The tool-use policy a client may send.
 *
 * Agent clients send the object form on the OpenAI-compatible surface —
 * `{ type: 'function', function: { name: 'Read' } }` — and the Anthropic form
 * `{ type: 'tool', name: 'Read' }` on `/v1/messages`. Both mean "call a tool", which the shared chat request
 * expresses as `required`. Refusing them answered `400 INVALID_REQUEST` before any provider was reached,
 * so a client that merely forced a tool call could not use the gateway at all.
 */
export function parseToolChoice(value: unknown): 'auto' | 'none' | 'required' | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === 'auto' || value === 'none' || value === 'required') return value;
  if (isRecord(value)) {
    if (value.type === 'auto') return 'auto';
    if (value.type === 'none') return 'none';
    if (value.type === 'any' || value.type === 'required' || value.type === 'tool' || value.type === 'function') return 'required';
  }
  throw invalidRequest('tool_choice must be auto, none or required.');
}

export function parseTools(value: unknown): ToolDefinition[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw invalidRequest('tools must be a non-empty array.');
  return value.map(parseTool);
}


export function parseProviderOptions(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidRequest('provider_options must be an object.');
  return value;
}


export function parseMaxTokens(body: Record<string, unknown>) {
  const hasCompletionTokens = body.max_completion_tokens !== undefined;
  const hasLegacyTokens = body.max_tokens !== undefined;
  if (hasCompletionTokens && hasLegacyTokens) throw invalidRequest('Use only one of max_tokens or max_completion_tokens.');
  const value = hasCompletionTokens ? body.max_completion_tokens : body.max_tokens;
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw invalidRequest('max_tokens must be a positive integer.');
  // `Number.isInteger(1e300)` is true. Without a ceiling the value is forwarded to the provider and enters
  // the budget hold as a worst-case cost, so a typo can refuse a request that would otherwise proceed.
  if (value > 1_000_000) throw invalidRequest('max_tokens must be at most 1000000.');
  return value;
}


export function parseStop(body: Record<string, unknown>) {
  if (body.stop === undefined) return undefined;
  if (typeof body.stop === 'string') {
    if (!body.stop) throw invalidRequest('stop must not be empty.');
    return [body.stop];
  }
  if (!Array.isArray(body.stop) || body.stop.length === 0 || !body.stop.every((value) => typeof value === 'string' && value.length > 0)) {
    throw invalidRequest('stop must be a string or a non-empty array of strings.');
  }
  return body.stop;
}


export function parseOptionalBoolean(value: unknown, name: string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalidRequest(`${name} must be a boolean.`);
  return value;
}


export function parseOptionalNumber(value: unknown, name: string, minimum: number, maximum: number) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidRequest(`${name} must be a finite number between ${minimum} and ${maximum}.`);
  }
  return value;
}


export function parseImageUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'data:') {
      if (!/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(value)) throw new Error('Only base64 image data URLs are supported.');
      return value;
    }
    if (url.protocol !== 'https:' || url.username || url.password || isLoopbackHostname(url.hostname) || isPrivateHostname(url.hostname)) {
      throw new Error('Unsafe image URL.');
    }
    return value;
  } catch {
    throw invalidRequest('Image URLs must be HTTPS image URLs or base64 image data URLs.');
  }
}


/** On unless the client sends `x-omnihilbras-token-saver: off` for this request. Any other value leaves it on. */
export function tokenSaverEnabled(request: IncomingMessage): boolean {
  const header = request.headers['x-omnihilbras-token-saver'];
  return !(typeof header === 'string' && header.trim().toLowerCase() === 'off');
}

/**
 * `x-omnihilbras-mcp: off` opts one request out of gateway-declared MCP tools.
 *
 * Off is the only value that changes anything: absent follows the operator's enabled servers, and `on` is
 * accepted as an explicit way to say what absence already means. A client that runs its own MCP client
 * sends `off` so the same tools are not declared twice.
 */
export function mcpPreference(request: IncomingMessage): boolean | undefined {
  const header = request.headers['x-omnihilbras-mcp'];
  if (Array.isArray(header)) throw invalidRequest('x-omnihilbras-mcp must be a single value.');
  if (typeof header !== 'string') return undefined;
  return header.trim().toLowerCase() === 'off' ? false : undefined;
}

export function getExplicitProviderId(request: IncomingMessage, body: unknown) {
  const header = request.headers['x-omnihilbras-provider'];
  if (Array.isArray(header)) throw invalidRequest('x-omnihilbras-provider must be a single value.');
  if (typeof header === 'string' && header.trim()) return header.trim();
  if (isRecord(body) && body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !body.provider.trim()) throw invalidRequest('provider must be a non-empty string.');
    return body.provider.trim();
  }
  return undefined;
}

/** A saved account/connection named by the caller; the header wins over the body field. */
export function getExplicitConnectionId(request: IncomingMessage, body: unknown): string | undefined {
  const header = request.headers['x-omnihilbras-connection'];
  if (Array.isArray(header)) throw invalidRequest('x-omnihilbras-connection must be a single value.');
  if (typeof header === 'string' && header.trim()) return header.trim();
  if (isRecord(body) && body.connection !== undefined) {
    if (typeof body.connection !== 'string' || !body.connection.trim()) throw invalidRequest('connection must be a non-empty string.');
    return body.connection.trim();
  }
  return undefined;
}

/** A pasted secret, bounded, and rejected rather than coerced when it is absent. */

/**
 * The OpenAI-shaped body, plus the two facts about who answered.
 *
 * `provider` was already here. `connection` — the *account* — is added because a provider can hold several
 * accounts and, for a virtual model whose targets are accounts, naming the provider alone cannot say which
 * member served: two targets of one provider are indistinguishable. Taken from the failover ledger, so it is
 * the account that actually answered rather than the one that was planned.
 */
export function toOpenAICompletion(response: ChatResponse, servingConnectionId?: string) {
  return {
    id: response.id,
    object: 'chat.completion',
    created: Math.floor(Date.parse(response.createdAt) / 1000),
    model: response.model,
    provider: response.providerId,
    ...(servingConnectionId ? { connection: servingConnectionId } : {}),
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: response.message.content,
        ...(response.message.reasoning ? { reasoning_content: response.message.reasoning } : {}),
        ...(response.message.toolCalls?.length ? { tool_calls: response.message.toolCalls.map((toolCall) => ({ id: toolCall.id, type: 'function', function: toolCall.function })) } : {}),
      },
      finish_reason: response.finishReason,
    }],
    ...(response.usage ? { usage: { prompt_tokens: response.usage.inputTokens, completion_tokens: response.usage.outputTokens, total_tokens: response.usage.totalTokens } } : {}),
    // Kiro meters credits and publishes no token counts. Carried through as its own field
    // so a metered call is never reported as a free one, and never as zero tokens.
    ...(response.meters ? { meters: response.meters } : {}),
    ...(response.contextUsagePercent === undefined ? {} : { context_usage_percent: response.contextUsagePercent }),
  };
}


export function toOpenAIChunk(chunk: ChatChunk) {
  return {
    id: chunk.id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: chunk.model,
    provider: chunk.providerId,
    choices: [{
      index: 0,
      delta: {
        ...(chunk.delta.role ? { role: chunk.delta.role } : {}),
        ...(chunk.delta.content !== undefined ? { content: chunk.delta.content } : {}),
        ...(chunk.delta.reasoning ? { reasoning_content: chunk.delta.reasoning } : {}),
        ...(chunk.delta.toolCalls?.length ? { tool_calls: chunk.delta.toolCalls.map((toolCall) => ({ index: toolCall.index, ...(toolCall.id ? { id: toolCall.id } : {}), type: 'function', function: { ...(toolCall.function?.name ? { name: toolCall.function.name } : {}), arguments: toolCall.function?.arguments ?? '' } })) } : {}),
      },
      finish_reason: chunk.finishReason ?? null,
    }],
    ...(chunk.usage ? { usage: { prompt_tokens: chunk.usage.inputTokens, completion_tokens: chunk.usage.outputTokens, total_tokens: chunk.usage.totalTokens } } : {}),
  };
}


export function toOpenAIModel(model: Model) {
  return {
    id: model.id,
    object: 'model',
    /**
     * `name` carries the **qualified** id, not the vendor's label.
     *
     * A client that shows ids is fine without it, but the ones that show a name field showed
     * "Gemini 2.5 Flash" for three different providers — the provider's own words, with the short
     * provider prefix gone, so the same model under two accounts was indistinguishable in a picker.
     * OpenRouter's own catalog puts the display label in `name`; ours puts the id a request must
     * carry, because that is the thing a user has to be able to tell apart.
     */
    name: model.id,
    owned_by: model.providerId,
    ...(model.displayName ? { display_name: model.displayName } : {}),
    ...(model.contextWindow ? { context_window: model.contextWindow } : {}),
    ...(model.virtual ? { virtual: true } : {}),
    ...(model.providers?.length ? { providers: model.providers } : {}),
    /**
     * Present only when this model's provider does **not** serve tools.
     *
     * An extension field, like `display_name`. It is omitted rather than set to `true` because supporting tools is the
     * norm and saying so on every model is noise a client has to filter; the negative is the one worth a sentence, and
     * it is what lets an agent be told "this model cannot call tools" before spending a turn discovering it.
     */
    ...((model.capabilities?.tools === false ? false : toolCaps(model.providerId).tools) ? {} : { tools: false as const }),
  };
}


/**
 * Whether the client asked for tools and the provider that served it cannot use them.
 *
 * The failure this answers is silence: an agent sends `tools`, a web session ignores them, the model writes prose and
 * the agent concludes the model is confused. The request is still served — that is not the change — but the answer says
 * what happened, and `/v1/models` says it before the first token.
 */
export function toolSupportNote(requested: readonly ToolDefinition[] | undefined, providerId: string | undefined): { tools?: 'unsupported' } {
  if (!requested?.length || !providerId) return {};
  return toolCaps(providerId).tools ? {} : { tools: 'unsupported' };
}

export async function writeStreamData(response: ServerResponse, data: string, signal: AbortSignal) {
  if (signal.aborted || response.destroyed || response.writableEnded) {
    throw new ProviderError('CANCELLED', 'The client closed the response stream.', { cause: signal.reason });
  }
  if (response.write(data)) return;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.off('drain', onDrain);
      response.off('close', onClose);
      response.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new ProviderError('CANCELLED', 'The client closed the response stream.'));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      reject(new ProviderError('CANCELLED', 'The response stream was cancelled.', { cause: signal.reason }));
    };
    response.once('drain', onDrain);
    response.once('close', onClose);
    response.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
    // The state can change between the guard above and these registrations. Without this re-check the
    // promise has no listener for an abort/close that already happened, and the stream hangs until the
    // socket is torn down.
    if (signal.aborted) onAbort();
    else if (response.destroyed || response.writableEnded) onClose();
  });
}


export const VIDEO_GENERATIONS_PATH = '/v1/videos/generations';
export const VIDEO_EDITS_PATH = '/v1/videos/edits';
export const VIDEO_EXTENSIONS_PATH = '/v1/videos/extensions';
export const VIDEO_POLL_PREFIX = '/v1/videos/';

/**
 * The video surface is declared here, beside the other billable paths, so the key gate, the rate limiter
 * and `tests/gateway-routes.test.js` see one table. The dispatcher in `server.ts` excludes these paths
 * from the inference fast path and lets `handleVideoRoute` consume them; the answer to a request that
 * reaches either place is the same named refusal until a provider declares video generation.
 */
export function isVideoRoute(method: string | undefined, pathname: string) {
  if (method === 'POST') {
    return pathname === VIDEO_GENERATIONS_PATH || pathname === VIDEO_EDITS_PATH || pathname === VIDEO_EXTENSIONS_PATH;
  }
  return method === 'GET' && pathname.startsWith(VIDEO_POLL_PREFIX) && pathname.length > VIDEO_POLL_PREFIX.length;
}

/**
 * The LLM surface: everything that can cost money or return model output, and therefore everything
 * that needs a key unless the caller is the allowlisted dashboard.
 *
 * **This function is the authentication boundary for the public surface, and a path missing from it is
 * an unauthenticated endpoint.** `handleInferenceRoute` asks it before dispatching, so a route added
 * to the dispatcher but not here is reachable with no credential at all — which is exactly the shape of
 * bug that a route test written against the handler would miss, because the handler is not where the
 * decision is made.
 *
 * So the route list and this list are the same fact stated twice, and the guard in
 * `Kernel/API/test/embeddings-route.test.js` asserts they agree in both directions. `/v1/embeddings`
 * was added here in the same commit that added the route below; that is the whole point of stating it
 * as one rule rather than two places to remember.
 */
export function isPublicLlmRoute(method: string | undefined, pathname: string) {
  return (method === 'GET' && pathname === '/v1/models')
    || (method === 'POST' && pathname === '/v1/chat/completions')
    || (method === 'POST' && pathname === '/v1/responses')
    || (method === 'POST' && pathname === '/v1/messages')
    || (method === 'POST' && pathname === '/v1/embeddings')
    || (method === 'POST' && pathname === '/v1/images/generations')
    || (method === 'POST' && pathname === '/v1/messages/count_tokens')
    || (method === 'POST' && pathname === '/v1/rerank')
    || isVideoRoute(method, pathname);
}

/** Accepts the same headers OpenAI, Anthropic, and Gemini clients already send. */

export function extractApiKey(request: IncomingMessage) {
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string') {
    const bearer = /^Bearer[ ]+(.+)$/i.exec(authorization.trim());
    const value = bearer?.[1]?.trim();
    return value && value.length <= maxPresentedKeyLength ? value : undefined;
  }
  for (const header of ['x-api-key', 'x-goog-api-key']) {
    const value = request.headers[header];
    if (typeof value === 'string' && value.trim() && value.trim().length <= maxPresentedKeyLength) return value.trim();
  }
  return undefined;
}

