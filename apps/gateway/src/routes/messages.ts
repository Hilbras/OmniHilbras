import type { OpenAPIHono } from '@hono/zod-openapi';
import { anthropicMessageRequestSchema, type Usage } from '@omnihilbras/contract';
import { evaluateBudget, recordUsage } from '@omnihilbras/core';
import {
  classifyProviderError,
  fromOpenAIResponse,
  type ModelRouter,
  ProviderRequestError,
  toOpenAIRequest,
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

const ENDPOINT = '/v1/messages';

export function registerMessageRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  router: ModelRouter | undefined,
  mcp?: McpRuntime,
): void {
  /**
   * Anthropic's token-count endpoint. Claude Code and the Anthropic SDK call it before a turn.
   *
   * No tokenizer is bundled, so this is the same byte/4 estimate v4 published and the response says
   * `estimated: true`; claiming an exact count would be false.
   */
  app.post('/v1/messages/count_tokens', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 'INVALID_REQUEST', 'A JSON body is required.');
    }
    const record = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const counted = JSON.stringify({
      model: record.model,
      system: record.system,
      messages: record.messages,
      tools: record.tools,
    });
    return c.json({ input_tokens: Math.ceil(Buffer.byteLength(counted, 'utf8') / 4), estimated: true });
  });

  app.post('/v1/messages', async (c) => {
    const parsed = await readJson(c, anthropicMessageRequestSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const openai = toOpenAIRequest(body);
    const { target, providerId: requestedProvider } = resolveRequestedTarget(c, router, openai.model);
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
          ? await completeWithMcp(mcp, executor, openai, target, target.upstreamModel, signal)
          : await executor.chat(openai, target, target.upstreamModel, signal);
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
        return c.json(fromOpenAIResponse(response, body.model), 200);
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
      ? streamWithMcp(mcp, executor, openai, target, target.upstreamModel, signal)
      : executor.streamChat(openai, target, target.upstreamModel, signal);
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
        let status = 200;
        let failureMeta: Record<string, unknown> | undefined;
        let finishReason: string | null = null;
        const id = `msg_${requestId.replaceAll('-', '').slice(0, 24)}`;
        send(controller, 'message_start', {
          type: 'message_start',
          message: {
            id,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        });

        let nextIndex = 0;
        let textIndex = -1;
        let thinkingIndex = -1;
        let textOpen = false;
        let thinkingOpen = false;
        const tools = new Map<number, { index: number; id: string; name: string }>();
        const closeText = (): void => {
          if (!textOpen) return;
          textOpen = false;
          send(controller, 'content_block_stop', { type: 'content_block_stop', index: textIndex });
        };
        const closeThinking = (): void => {
          if (!thinkingOpen) return;
          thinkingOpen = false;
          send(controller, 'content_block_stop', { type: 'content_block_stop', index: thinkingIndex });
        };
        const startThinking = (): void => {
          if (thinkingOpen) return;
          closeText();
          thinkingIndex = nextIndex++;
          thinkingOpen = true;
          send(controller, 'content_block_start', {
            type: 'content_block_start',
            index: thinkingIndex,
            content_block: { type: 'thinking', thinking: '' },
          });
        };
        const startText = (): void => {
          if (textOpen) return;
          closeThinking();
          textIndex = nextIndex++;
          textOpen = true;
          send(controller, 'content_block_start', {
            type: 'content_block_start',
            index: textIndex,
            content_block: { type: 'text', text: '' },
          });
        };
        const startTool = (key: number, call: { id?: string; function?: { name?: string } }): void => {
          if (tools.has(key)) return;
          closeText();
          closeThinking();
          const block = { index: nextIndex++, id: call.id ?? '', name: call.function?.name ?? '' };
          tools.set(key, block);
          send(controller, 'content_block_start', {
            type: 'content_block_start',
            index: block.index,
            content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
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
            const choice = chunk.choices[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;
            const delta = choice.delta;
            if (delta.reasoning_content) {
              startThinking();
              send(controller, 'content_block_delta', {
                type: 'content_block_delta',
                index: thinkingIndex,
                delta: { type: 'thinking_delta', thinking: delta.reasoning_content },
              });
            }
            if (delta.content) {
              startText();
              send(controller, 'content_block_delta', {
                type: 'content_block_delta',
                index: textIndex,
                delta: { type: 'text_delta', text: delta.content },
              });
            }
            for (const call of delta.tool_calls ?? []) {
              const key = call.index ?? tools.size;
              startTool(key, call);
              const block = tools.get(key);
              if (!block) continue;
              if (call.id) block.id = call.id;
              if (call.function?.name) block.name = call.function.name;
              if (call.function?.arguments) {
                send(controller, 'content_block_delta', {
                  type: 'content_block_delta',
                  index: block.index,
                  delta: { type: 'input_json_delta', partial_json: call.function.arguments },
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
          send(controller, 'error', {
            type: 'error',
            error: {
              type: 'api_error',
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
          closeThinking();
          closeText();
          for (const block of [...tools.values()].sort((a, b) => a.index - b.index)) {
            send(controller, 'content_block_stop', { type: 'content_block_stop', index: block.index });
          }
          const stopReason = tools.size > 0 ? 'tool_use' : finishReason === 'length' ? 'max_tokens' : 'end_turn';
          send(controller, 'message_delta', {
            type: 'message_delta',
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage: { output_tokens: usage?.completion_tokens ?? 0 },
          });
          send(controller, 'message_stop', { type: 'message_stop' });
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
