import type { OpenAPIHono } from '@hono/zod-openapi';
import { chatCompletionRequestSchema, errorEnvelope, type Usage } from '@omnihilbras/contract';
import { evaluateBudget, recordUsage } from '@omnihilbras/core';
import {
  applyModelOverride,
  catalogPricingFromPrice,
  type ModelRouter,
  modelsDevPriceFor,
  type ProviderManifest,
  type ProviderRegistry,
  ProviderRequestError,
  priceForModel,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { applyAutoDecision } from '../auto-router.ts';
import type { AppEnv } from '../context.ts';
import { fail, readJson } from '../http.ts';
import { checkKeyScope, recordKeyTokens } from '../key-scope.ts';
import { completeWithMcp, type McpRuntime, streamWithMcp } from '../mcp.ts';
import { applyCatalogOverlay, type ModelCatalog, readModelCatalog } from '../model-catalog.ts';
import { usageCostFor } from '../model-cost.ts';
import { modelsDevCatalog } from '../model-prices.ts';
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
  describeError,
  internalFailureMeta,
  providerFailure,
  providerFailureMeta,
  providerStreamFailureStatus,
} from '../upstream-error.ts';
import { readVirtualModels } from '../virtual-models.ts';

const ENDPOINT = '/v1/chat/completions';

/**
 * The modalities a wire can carry when the catalog says nothing.
 *
 * A client decides whether to attach a PDF from the model's `architecture`, so a bare
 * `{id, capabilities:['chat']}` makes every model look text-only. These defaults follow the wire the
 * provider speaks; a catalog that publishes `input_modalities` overrides them per model.
 */
function wireInputModalities(wire: string | undefined, providerId: string): string[] {
  // Defaults are per provider, not merely per wire: MiniMax and Kimi Code speak the Anthropic wire
  // but do not accept Claude documents, so the wire alone would over-claim PDF support.
  if (providerId === 'anthropic' || providerId === 'claude-code') return ['text', 'image', 'file'];
  if (providerId === 'gemini' || wire === 'gemini') return ['text', 'image', 'file', 'audio', 'video'];
  if (providerId === 'openai' || providerId === 'codex') return ['text', 'image', 'file'];
  // Console routes Claude-lane models to the Anthropic wire, so documents are possible.
  if (providerId === 'opencode-console') return ['text', 'image', 'file'];
  if (wire === 'kiro') return ['text', 'image'];
  return ['text', 'image'];
}

function modelDescriptor(
  id: string,
  router: ModelRouter | undefined,
  registry: ProviderRegistry | undefined,
  catalog?: ModelCatalog,
): Record<string, unknown> {
  // A metadata read: never advance the round-robin rotation between real requests.
  const target = router?.resolve(id, { preview: true });
  const manifest: ProviderManifest | undefined = target ? registry?.get(target.providerId) : undefined;
  const rawMeta =
    target?.modelMeta && typeof target.modelMeta === 'object'
      ? ((target.modelMeta[target.upstreamModel ?? id] ?? target.modelMeta[id]) as Record<string, unknown> | undefined)
      : undefined;
  const meta = applyModelOverride(target?.providerId, target?.upstreamModel ?? id, rawMeta);
  const fromMeta = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  const declaredInputs = fromMeta(meta?.inputModalities);
  const inputs =
    declaredInputs.length > 0 ? declaredInputs : wireInputModalities(manifest?.wire, target?.providerId ?? '');
  const declaredOutputs = fromMeta(meta?.outputModalities);
  const outputs = declaredOutputs.length > 0 ? declaredOutputs : ['text'];
  const contextLength = typeof meta?.contextLength === 'number' ? meta.contextLength : undefined;
  const maxCompletion = typeof meta?.maxCompletionTokens === 'number' ? meta.maxCompletionTokens : undefined;
  const declaredPricing =
    meta?.pricing && typeof meta.pricing === 'object' ? (meta.pricing as Record<string, unknown>) : undefined;
  /*
   * A client that plans spend reads `pricing`; an unstated price is not free. This falls back to the
   * gateway's list table only when the catalog stated nothing, and the figure is still an estimate —
   * `pricing_source` tells a caller which kind it is looking at.
   */
  const publicPrice =
    declaredPricing || !target
      ? undefined
      : (() => {
          const catalog = modelsDevCatalog();
          if (!catalog) return undefined;
          return (
            modelsDevPriceFor(catalog, target.providerId, target.upstreamModel ?? id) ??
            modelsDevPriceFor(catalog, target.providerId, id)
          );
        })();
  const listPrice = declaredPricing || publicPrice ? undefined : priceForModel(id);
  const pricing = declaredPricing
    ? declaredPricing
    : publicPrice
      ? catalogPricingFromPrice(publicPrice.price)
      : listPrice
        ? {
            prompt: String(listPrice.input / 1_000_000),
            completion: String(listPrice.output / 1_000_000),
          }
        : undefined;
  const pricingSource = publicPrice ? 'models.dev' : listPrice ? 'list-price' : undefined;
  const supported = fromMeta(meta?.supportedParameters);
  /**
   * Capability set a client filters on: chat and streaming always, then tools / vision / reasoning
   * when the (overridden) catalog states them. The hardcoded `['chat','streaming']` made every
   * model look text-only to a client that reads `capabilities`.
   */
  const capabilities = ['chat', 'streaming'];
  if (supported.includes('tools')) capabilities.push('tools');
  if (inputs.includes('image')) capabilities.push('vision');
  const reasoningMeta = meta?.reasoning;
  if (
    reasoningMeta &&
    typeof reasoningMeta === 'object' &&
    (reasoningMeta as { supported?: unknown }).supported === true
  ) {
    capabilities.push('reasoning');
  }
  const descriptor = {
    object: 'model' as const,
    owned_by: 'omnihilbras',
    name: id,
    capabilities,
    // OpenRouter-shaped metadata: this is what Cline and Roo read before deciding a PDF can be attached.
    architecture: {
      input_modalities: inputs,
      output_modalities: outputs,
      modality: `${inputs.join('+')}->${outputs.join('+')}`,
      tokenizer: 'other',
      instruct_type: null,
    },
    ...(contextLength === undefined ? {} : { context_length: contextLength }),
    ...(contextLength === undefined && maxCompletion === undefined
      ? {}
      : {
          top_provider: {
            ...(contextLength === undefined ? {} : { context_length: contextLength }),
            ...(maxCompletion === undefined ? {} : { max_completion_tokens: maxCompletion }),
          },
        }),
    ...(pricing
      ? {
          pricing: Object.fromEntries(
            Object.entries(pricing).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
          ),
          ...(pricingSource ? { pricing_source: pricingSource } : {}),
        }
      : {}),
    supported_parameters:
      supported.length > 0 ? supported : ['tools', 'tool_choice', 'temperature', 'top_p', 'max_tokens', 'stream'],
  };
  return catalog ? applyCatalogOverlay(descriptor, id, catalog) : descriptor;
}

/** Public model ids: routed models, phase suffixes, and the operator's alias/custom entries. */
function visibleModelIds(db: Database, router: ModelRouter | undefined, catalog: ModelCatalog): string[] {
  const disabled = new Set(catalog.disabled);
  const phaseVariants = readVirtualModels(db)
    .filter(
      (model) =>
        model.enabled &&
        model.strategy === 'phase' &&
        ((model.phases?.plan?.length ?? 0) > 0 || (model.phases?.execute?.length ?? 0) > 0),
    )
    .flatMap((model) => [`${model.id}:plan`, `${model.id}:execute`]);
  const extras = [
    ...catalog.aliases.filter((entry) => !disabled.has(entry.target)).map((entry) => entry.alias),
    ...catalog.custom.filter((entry) => !disabled.has(entry.target)).map((entry) => entry.id),
  ];
  return [...new Set([...(router?.models() ?? []), ...phaseVariants, ...extras])].filter((id) => !disabled.has(id));
}

function coolingByModel(router: ModelRouter | undefined): Map<string, { reason: string; until: string }> {
  const map = new Map<string, { reason: string; until: string }>();
  for (const entry of router?.availability?.() ?? []) {
    if (!map.has(entry.model)) map.set(entry.model, { reason: entry.reason, until: entry.until });
  }
  return map;
}

/** The richer per-model descriptor `/v1/models/info` returns. */
function modelInfoEntry(
  id: string,
  router: ModelRouter | undefined,
  registry: ProviderRegistry | undefined,
  catalog: ModelCatalog,
  cooling: Map<string, { reason: string; until: string }>,
): Record<string, unknown> {
  const descriptor = modelDescriptor(id, router, registry, catalog);
  const target = router?.resolve(id, { preview: true });
  const aliasTarget = catalog.aliases.find((entry) => entry.alias === id)?.target;
  const customTarget = catalog.custom.find((entry) => entry.id === id)?.target;
  const coolingEntry = [id, aliasTarget, customTarget]
    .filter((value): value is string => typeof value === 'string')
    .map((key) => cooling.get(key))
    .find((value) => value !== undefined);
  return {
    id,
    ...descriptor,
    ...(target ? { provider: target.providerId } : {}),
    ...(target?.connectionId ? { connection: target.connectionId } : {}),
    availability: coolingEntry
      ? { cooling: true, reason: coolingEntry.reason, until: coolingEntry.until }
      : { cooling: false },
  };
}

export function registerChatRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  router: ModelRouter | undefined,
  mcp?: McpRuntime,
  registry?: ProviderRegistry,
): void {
  app.get('/v1/models', (c) => {
    const catalog = readModelCatalog(db);
    const ids = visibleModelIds(db, router, catalog);
    return c.json({
      object: 'list' as const,
      data: ids.map((id) => ({ id, ...modelDescriptor(id, router, registry, catalog) })),
    });
  });

  /**
   * Which models are cooling down right now (a degraded model cluster or an account cooldown), so a
   * client or the dashboard can skip them instead of spending a turn on a known-bad route.
   */
  app.get('/v1/models/availability', (c) => {
    const cooling = router?.availability?.() ?? [];
    return c.json({ object: 'availability' as const, cooling });
  });

  /**
   * The richer per-model view: the `/v1/models` descriptor plus the serving provider/connection and
   * live availability. `GET /v1/models/info/*` returns one entry for an id that may contain slashes.
   */
  app.get('/v1/models/info', (c) => {
    const catalog = readModelCatalog(db);
    const cooling = coolingByModel(router);
    const ids = visibleModelIds(db, router, catalog);
    return c.json({
      object: 'list' as const,
      data: ids.map((id) => modelInfoEntry(id, router, registry, catalog, cooling)),
    });
  });

  app.get('/v1/models/info/*', (c) => {
    const prefix = '/v1/models/info/';
    const path = c.req.path;
    const raw = path.startsWith(prefix) ? path.slice(prefix.length) : '';
    let id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch {
      // Keep the raw path when it is not valid percent-encoding.
    }
    const catalog = readModelCatalog(db);
    const ids = visibleModelIds(db, router, catalog);
    if (!ids.includes(id)) return fail(c, 'NOT_FOUND', `No model named ${id}.`);
    return c.json(modelInfoEntry(id, router, registry, catalog, coolingByModel(router)));
  });

  app.post('/v1/chat/completions', async (c) => {
    const parsed = await readJson(c, chatCompletionRequestSchema);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const { target, providerId: requestedProvider } = resolveRequestedTarget(c, router, body.model);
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
    /*
     * A virtual-model adapter (`oh/auto`) needs the client-facing request id, endpoint and key to
     * attribute its brain call, and the conversation key to pin a specialist across a tool loop.
     * These are metadata on the target; the provider itself never sees them.
     */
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
    /** Which virtual model and role produced this row, once an oh/auto adapter has chosen one. */
    const virtualMeta = (): Record<string, unknown> | undefined =>
      target.virtualModel
        ? {
            virtualModel: target.virtualModel,
            ...(target.role ? { role: target.role } : {}),
            ...(target.phase ? { phase: target.phase } : {}),
            ...(target.routerFallback ? { routerFallback: target.routerFallback } : {}),
          }
        : undefined;

    if (!body.stream) {
      try {
        const response = mcp
          ? await completeWithMcp(mcp, executor, body, target, target.upstreamModel, signal)
          : await executor.chat(body, target, target.upstreamModel, signal);
        applyAutoDecision(target);
        record(200, response.usage, virtualMeta());
        return c.json(
          {
            ...response,
            provider: target.providerId,
            ...(target.connectionId ? { connection: target.connectionId } : {}),
            ...(target.virtualModel ? { virtual_model: target.virtualModel } : {}),
            ...(target.role ? { role: target.role } : {}),
            ...(target.phase ? { phase: target.phase } : {}),
            ...(target.virtualModel && target.upstreamModel ? { upstream_model: target.upstreamModel } : {}),
          },
          200,
        );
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
        /**
         * A non-provider throw here is still this provider's problem — a credential refresh that
         * rejected, a response shape the adapter could not read — so the client gets the cause
         * instead of a bare "unexpected error". The provider id and the message are what let a
         * person tell "re-sign-in" from "the gateway is broken".
         */
        return c.json(
          errorEnvelope('PROVIDER_ERROR', `The provider request failed. ${describeError(error)}`, {
            requestId,
            provider: target.providerId,
            status: 502,
            providerCode: 'unknown',
            retryable: true,
          }),
          502,
        );
      }
    }

    const encoder = new TextEncoder();
    const source = mcp
      ? streamWithMcp(mcp, executor, body, target, target.upstreamModel, signal)
      : executor.streamChat(body, target, target.upstreamModel, signal);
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
      const envelope =
        opened.error instanceof ProviderRequestError
          ? providerFailure('The provider stream failed.', opened.error, { requestId, provider: target.providerId })
          : errorEnvelope(
              'STREAM_ERROR',
              `The provider stream failed: ${opened.error instanceof Error ? opened.error.message : 'unknown error'}.`,
              { requestId },
            );
      return c.json(envelope, status as 400);
    }
    const streamSource = opened.stream;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let usage: Usage | undefined;
        let status = 200;
        let failureMeta: Record<string, unknown> | undefined;
        // The bounded header wait is over; a comment resets the client's idle timer before the
        // first provider chunk arrives.
        controller.enqueue(encoder.encode(': keep-alive\n\n'));
        // A Kiro tool turn is buffered until its ending is validated; comments keep proxies and
        // clients from treating the silence as a dead connection.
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
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          }
        } catch (error) {
          status = signal?.aborted ? 499 : error instanceof ProviderRequestError ? error.status : 502;
          failureMeta = signal?.aborted
            ? cancelledMeta()
            : error instanceof ProviderRequestError
              ? providerFailureMeta(error)
              : internalFailureMeta(error, status);
          const envelope =
            error instanceof ProviderRequestError
              ? providerFailure('The provider stream failed.', error, { requestId, provider: target.providerId })
              : errorEnvelope(
                  'STREAM_ERROR',
                  `The provider stream failed: ${error instanceof Error ? error.message : 'unknown error'}.`,
                  { requestId },
                );
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(envelope)}\n\n`));
        } finally {
          clearInterval(heartbeat);
          applyAutoDecision(target);
          const merged = { ...(failureMeta ?? {}), ...(virtualMeta() ?? {}) };
          record(status, usage, Object.keys(merged).length > 0 ? merged : undefined);
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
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
