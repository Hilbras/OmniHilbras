import type { OpenAPIHono } from '@hono/zod-openapi';
import { responsesRequestSchema, type Usage } from '@omnihilbras/contract';
import { evaluateBudget, recordUsage } from '@omnihilbras/core';
import {
  classifyProviderError,
  fromChatResponse,
  type ModelRouter,
  ProviderRequestError,
  toChatRequest,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { applyAutoDecision } from '../auto-router.ts';
import type { AppEnv } from '../context.ts';
import { fail, readJson } from '../http.ts';
import { checkKeyScope, recordKeyTokens } from '../key-scope.ts';
import { completeWithMcp, type McpRuntime, streamWithMcp } from '../mcp.ts';
import { usageCostFor } from '../model-cost.ts';
import { proxyPoolFailure } from '../operator-stores.ts';
import { noRouteMessage, resolveRequestedTarget } from '../route-target.ts';
import { openProviderStream } from '../stream-open.ts';
import {
  conversationIdFrom,
  newCompressionTelemetry,
  observeTokenSaver,
  resolveTokenSaverConfig,
  wrapAdapter,
} from '../token-saver.ts';
import {
  attemptMeta,
  cancelledMeta,
  internalFailureMeta,
  providerFailure,
  providerFailureMessage,
  providerFailureMeta,
  providerStreamFailureStatus,
} from '../upstream-error.ts';

const ENDPOINT = '/v1/responses';

export function registerResponseRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  router: ModelRouter | undefined,
  mcp?: McpRuntime,
): void {
  app.post('/v1/responses', async (c) => {
    const parsed = await readJson(c, responsesRequestSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const chat = toChatRequest(body);
    if (chat.messages.length === 0) return fail(c, 'INVALID_REQUEST', 'The request has no input.');
    const { target, providerId: requestedProvider } = resolveRequestedTarget(c, router, chat.model);
    if (!target) return fail(c, 'NOT_FOUND', noRouteMessage(body.model, requestedProvider));
    const poolRefusal = proxyPoolFailure(target);
    if (poolRefusal) return fail(c, 'POLICY_DENIED', poolRefusal);

    const principal = c.get('principal');
    const apiKeyId = principal?.kind === 'api-key' ? principal.apiKeyId : undefined;
    const scopeDenied = checkKeyScope(c, db, {
      route: ENDPOINT,
      model: body.model,
      providerId: target.providerId,
      ...(target.upstreamModel ? { upstreamModel: target.upstreamModel } : {}),
    });
    if (scopeDenied) return scopeDenied;
    if (apiKeyId) {
      const decision = evaluateBudget(db, apiKeyId);
      if (!decision.allowed) return fail(c, 'BUDGET_EXCEEDED', 'The API key budget is exhausted.');
    }

    const requestId = c.get('requestId');
    const internalRequestId = c.get('internalRequestId');
    const startedAt = Date.now();
    const signal = c.req.raw.signal;
    const saverConfig = resolveTokenSaverConfig(db);
    const saverTelemetry = newCompressionTelemetry();
    const conversationId = conversationIdFrom(c.req.header('x-omnihilbras-conversation-id'));
    target.requestId = internalRequestId;
    target.endpoint = ENDPOINT;
    if (apiKeyId) target.apiKeyId = apiKeyId;
    if (conversationId) target.conversationId = conversationId;
    const requestedPhase = c.req.header('x-omnihilbras-phase')?.trim().toLowerCase();
    if (requestedPhase === 'plan' || requestedPhase === 'execute') target.phase = requestedPhase;
    const executor = wrapAdapter(
      target.adapter,
      {
        enabled: saverConfig.enabled && c.req.header('x-omnihilbras-token-saver')?.toLowerCase() !== 'off',
        config: saverConfig,
        requestId: internalRequestId,
        providerId: target.providerId,
        model: body.model,
        ...(conversationId ? { conversationId } : {}),
      },
      saverTelemetry,
    );
    const record = (status: number, usage?: Usage, meta?: Record<string, unknown>): void => {
      observeTokenSaver(saverTelemetry);
      const prompt = usage?.prompt_tokens ?? 0;
      const completion = usage?.completion_tokens ?? 0;
      const priced = usage ? usageCostFor(target, body.model, usage) : undefined;
      const cost = priced?.cost;
      recordUsage(db, {
        requestId: internalRequestId,
        at: new Date().toISOString(),
        providerId: target.providerId,
        model: body.model,
        ...(target.upstreamModel ? { upstreamModel: target.upstreamModel } : {}),
        ...(target.connectionId ? { connectionId: target.connectionId } : {}),
        ...(apiKeyId ? { apiKeyId } : {}),
        endpoint: ENDPOINT,
        status,
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: prompt + completion,
        ...(usage?.reasoning_tokens === undefined ? {} : { reasoningTokens: usage.reasoning_tokens }),
        ...(usage?.cached_tokens === undefined ? {} : { cachedTokens: usage.cached_tokens }),
        ...(usage?.cache_creation_tokens === undefined ? {} : { cacheWriteTokens: usage.cache_creation_tokens }),
        ...(cost?.priced ? { costMicroUsd: cost.costMicroUsd } : {}),
        ...(priced?.source ? { costSource: priced.source } : {}),
        latencyMs: Date.now() - startedAt,
        // Savings are only realised when the provider answered. A refused turn still compressed the
        // prompt, but billing nothing for it would let the stats claim a discount that never happened.
        ...(status >= 200 && status < 400 && saverTelemetry.totalTokensSaved > 0
          ? { savedTokens: saverTelemetry.totalTokensSaved }
          : {}),
        ...(status >= 200 && status < 400 && saverTelemetry.totalBytesSaved > 0
          ? { savedBytes: saverTelemetry.totalBytesSaved }
          : {}),
        ...(status >= 200 && status < 400 && Object.keys(saverTelemetry.savers).length > 0
          ? { compression: { ...saverTelemetry } }
          : {}),
        meta: { ...attemptMeta(target), ...(meta ?? {}), correlationId: requestId },
      });
      recordKeyTokens(apiKeyId, prompt + completion);
    };

    if (!body.stream) {
      try {
        const response = mcp
          ? await completeWithMcp(mcp, executor, chat, target, target.upstreamModel, signal)
          : await executor.chat(chat, target, target.upstreamModel, signal);
        applyAutoDecision(target);
        record(
          200,
          response.usage,
          target.virtualModel
            ? {
                virtualModel: target.virtualModel,
                ...(target.role ? { role: target.role } : {}),
                ...(target.phase ? { phase: target.phase } : {}),
              }
            : undefined,
        );
        return c.json(fromChatResponse(response, body.model), 200);
      } catch (error) {
        const status = signal?.aborted ? 499 : error instanceof ProviderRequestError ? error.status : 502;
        applyAutoDecision(target);
        record(
          status,
          undefined,
          signal?.aborted
            ? cancelledMeta()
            : error instanceof ProviderRequestError
              ? providerFailureMeta(error)
              : internalFailureMeta(error, status),
        );
        if (error instanceof ProviderRequestError) {
          return c.json(
            providerFailure('The provider request failed.', error, { requestId, provider: target.providerId }),
            502,
          );
        }
        return fail(c, 'INTERNAL_ERROR', 'The provider request failed.');
      }
    }

    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) => {
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    };

    const source = mcp
      ? streamWithMcp(mcp, executor, chat, target, target.upstreamModel, signal)
      : executor.streamChat(chat, target, target.upstreamModel, signal);
    const opened = await openProviderStream(source, { signal });
    if (!opened.ok) {
      const status = providerStreamFailureStatus(opened.error, signal?.aborted === true);
      applyAutoDecision(target);
      record(
        status,
        undefined,
        signal?.aborted
          ? cancelledMeta()
          : opened.error instanceof ProviderRequestError
            ? providerFailureMeta(opened.error)
            : internalFailureMeta(opened.error, status),
      );
      if (opened.error instanceof ProviderRequestError) {
        return c.json(
          providerFailure('The provider stream failed.', opened.error, { requestId, provider: target.providerId }),
          status as 400,
        );
      }
      return fail(
        c,
        'STREAM_ERROR',
        `The provider stream failed: ${opened.error instanceof Error ? opened.error.message : 'unknown error'}.`,
        { provider: target.providerId },
      );
    }
    const streamSource = opened.stream;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let usage: Usage | undefined;
        let text = '';
        let status = 200;
        let failureMeta: Record<string, unknown> | undefined;
        const responseId = `resp_${requestId.replaceAll('-', '').slice(0, 24)}`;
        const itemId = `msg_${requestId.replaceAll('-', '').slice(0, 24)}`;
        const baseResponse = {
          id: responseId,
          object: 'response',
          created_at: Math.floor(Date.now() / 1000),
          model: body.model,
          output: [],
        };
        send(controller, 'response.created', {
          type: 'response.created',
          response: { ...baseResponse, status: 'in_progress', usage: null },
        });

        let nextIndex = 0;
        let messageIndex = -1;
        let messageOpen = false;
        const tools = new Map<number, { index: number; id: string; name: string; arguments: string }>();
        const startMessage = (): void => {
          if (messageOpen) return;
          messageIndex = nextIndex++;
          messageOpen = true;
          send(controller, 'response.output_item.added', {
            type: 'response.output_item.added',
            output_index: messageIndex,
            item: { id: itemId, type: 'message', role: 'assistant', status: 'in_progress', content: [] },
          });
          send(controller, 'response.content_part.added', {
            type: 'response.content_part.added',
            item_id: itemId,
            output_index: messageIndex,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
          });
        };
        const startTool = (key: number, call: { id?: string; function?: { name?: string } }): void => {
          if (tools.has(key)) return;
          const id = call.id || `call_${requestId.slice(0, 8)}_${key}`;
          const tool = { index: nextIndex++, id, name: call.function?.name ?? '', arguments: '' };
          tools.set(key, tool);
          send(controller, 'response.output_item.added', {
            type: 'response.output_item.added',
            output_index: tool.index,
            item: {
              id: `fc_${id}`,
              type: 'function_call',
              call_id: id,
              name: tool.name,
              arguments: '',
              status: 'in_progress',
            },
          });
        };
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': keep-alive\n\n'));
          } catch {
            clearInterval(heartbeat);
          }
        }, 10_000);
        try {
          for await (const chunk of streamSource) {
            if (chunk.usage) usage = chunk.usage;
            const delta = chunk.choices[0]?.delta;
            if (!delta) continue;
            if (delta.content) {
              startMessage();
              text += delta.content;
              send(controller, 'response.output_text.delta', {
                type: 'response.output_text.delta',
                item_id: itemId,
                output_index: messageIndex,
                content_index: 0,
                delta: delta.content,
              });
            }
            for (const call of delta.tool_calls ?? []) {
              const key = call.index ?? tools.size;
              startTool(key, call);
              const tool = tools.get(key);
              if (!tool) continue;
              if (call.id) tool.id = call.id;
              if (call.function?.name) tool.name = call.function.name;
              if (call.function?.arguments) {
                tool.arguments += call.function.arguments;
                send(controller, 'response.function_call_arguments.delta', {
                  type: 'response.function_call_arguments.delta',
                  item_id: `fc_${tool.id}`,
                  output_index: tool.index,
                  delta: call.function.arguments,
                });
              }
            }
          }
        } catch (error) {
          status = signal?.aborted ? 499 : error instanceof ProviderRequestError ? error.status : 502;
          failureMeta = signal?.aborted
            ? cancelledMeta()
            : error instanceof ProviderRequestError
              ? providerFailureMeta(error)
              : internalFailureMeta(error, status);
          const failure =
            error instanceof ProviderRequestError ? classifyProviderError(error.status, error.body) : undefined;
          send(controller, 'response.failed', {
            type: 'response.failed',
            response: {
              ...baseResponse,
              status: 'failed',
              error: {
                code: 'provider_error',
                message:
                  error instanceof ProviderRequestError
                    ? providerFailureMessage('The provider stream failed.', error)
                    : `The provider stream failed: ${error instanceof Error ? error.message : 'unknown error'}.`,
                ...(failure
                  ? {
                      providerCode: failure.code,
                      hint: failure.hint,
                      ...(failure.detail ? { providerDetail: failure.detail } : {}),
                      ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
                    }
                  : {}),
              },
            },
          });
        } finally {
          clearInterval(heartbeat);
          applyAutoDecision(target);
          const merged = {
            ...(failureMeta ?? {}),
            ...(target.virtualModel
              ? {
                  virtualModel: target.virtualModel,
                  ...(target.role ? { role: target.role } : {}),
                  ...(target.phase ? { phase: target.phase } : {}),
                }
              : {}),
          };
          record(status, usage, Object.keys(merged).length > 0 ? merged : undefined);
          const input = usage?.prompt_tokens ?? 0;
          const output = usage?.completion_tokens ?? 0;
          const outputItems: Array<Record<string, unknown>> = [];
          if (status === 200 && messageOpen) {
            send(controller, 'response.output_text.done', {
              type: 'response.output_text.done',
              item_id: itemId,
              output_index: messageIndex,
              content_index: 0,
              text,
            });
            send(controller, 'response.content_part.done', {
              type: 'response.content_part.done',
              item_id: itemId,
              output_index: messageIndex,
              content_index: 0,
              part: { type: 'output_text', text, annotations: [] },
            });
            const item = {
              id: itemId,
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text, annotations: [] }],
            };
            send(controller, 'response.output_item.done', {
              type: 'response.output_item.done',
              output_index: messageIndex,
              item,
            });
            outputItems.push(item);
          }
          if (status === 200) {
            for (const tool of [...tools.values()].sort((a, b) => a.index - b.index)) {
              send(controller, 'response.function_call_arguments.done', {
                type: 'response.function_call_arguments.done',
                item_id: `fc_${tool.id}`,
                output_index: tool.index,
                arguments: tool.arguments,
              });
              const item = {
                id: `fc_${tool.id}`,
                type: 'function_call',
                call_id: tool.id,
                name: tool.name,
                arguments: tool.arguments,
                status: 'completed',
              };
              send(controller, 'response.output_item.done', {
                type: 'response.output_item.done',
                output_index: tool.index,
                item,
              });
              outputItems.push(item);
            }
          }
          const completed = {
            ...baseResponse,
            status: status === 200 ? 'completed' : 'failed',
            output: status === 200 ? outputItems : [],
            usage: status === 200 ? { input_tokens: input, output_tokens: output, total_tokens: input + output } : null,
          };
          if (status === 200) {
            send(controller, 'response.completed', { type: 'response.completed', response: completed });
          }
          controller.close();
        }
      },
    });

    return c.body(stream, 200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });
  });
}
