import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse } from '@omnihilbras/contract';
import { type ChatTarget, ProviderRequestError, type ProviderTarget } from '@omnihilbras/providers';
import { rememberDecision } from './virtual-decision.ts';
import type { VirtualModel } from './virtual-models.ts';
import { retryable } from './virtual-shared.ts';

/**
 * How a virtual-model executor (brain router, phase pair, smart combo) hands a request to the
 * specialist it chose: try the ordered candidates until one answers, attribute the winner to the
 * virtual model, and never report a failure as a success.
 */
export interface DispatchDecision {
  candidates: ChatTarget[];
  role?: string;
  phase?: 'plan' | 'execute';
  fallback?: string;
}

/** Optional per-candidate request rewrite (for example flattening tool turns for a text-only model). */
export type AdaptRequest = (request: ChatCompletionRequest, candidate: ChatTarget) => ChatCompletionRequest;

/** Notified when a candidate failed and the dispatcher moved on (used to clear sticky decisions). */
export type CandidateFailure = (candidate: ChatTarget, error: unknown) => void;

export function mutateOuterTarget(
  outer: ProviderTarget,
  chosen: ChatTarget,
  model: VirtualModel,
  decision: DispatchDecision,
): void {
  outer.providerId = chosen.providerId;
  outer.connectionId = chosen.connectionId;
  outer.upstreamModel = chosen.upstreamModel;
  outer.model = chosen.model;
  outer.virtualModel = model.id;
  if (decision.role) outer.role = decision.role;
  if (decision.phase) outer.phase = decision.phase;
  rememberDecision(outer, model, {
    ...(decision.role ? { role: decision.role } : {}),
    ...(decision.phase ? { phase: decision.phase } : {}),
  });
}

/** Publish the intended target before dispatch, so a failure is attributed to what was tried. */
export function publishIntended(outer: ProviderTarget, decision: DispatchDecision, model: VirtualModel): void {
  const first = decision.candidates[0];
  if (first) {
    outer.providerId = first.providerId;
    outer.connectionId = first.connectionId;
    outer.upstreamModel = first.upstreamModel ?? outer.upstreamModel;
    outer.model = first.model ?? outer.model;
  }
  outer.virtualModel = model.id;
  if (decision.role) outer.role = decision.role;
  if (decision.phase) outer.phase = decision.phase;
  if (decision.fallback) outer.routerFallback = decision.fallback;
  rememberDecision(outer, model, {
    ...(decision.role ? { role: decision.role } : {}),
    ...(decision.phase ? { phase: decision.phase } : {}),
  });
}

export async function dispatchChat(
  decision: DispatchDecision,
  request: ChatCompletionRequest,
  outer: ProviderTarget,
  model: VirtualModel,
  signal?: AbortSignal,
  adapt?: AdaptRequest,
  onFailure?: CandidateFailure,
): Promise<ChatCompletionResponse> {
  let lastError: unknown;
  for (const candidate of decision.candidates) {
    try {
      const effective = adapt ? adapt(request, candidate) : request;
      const response = await candidate.adapter.chat(effective, candidate, candidate.upstreamModel, signal);
      mutateOuterTarget(outer, candidate, model, decision);
      return response;
    } catch (error) {
      lastError = error;
      onFailure?.(candidate, error);
      if (!retryable(error)) throw error;
    }
  }
  throw lastError ?? new ProviderRequestError(model.id, 502, 'No routed target answered.');
}

export async function* dispatchStream(
  decision: DispatchDecision,
  request: ChatCompletionRequest,
  outer: ProviderTarget,
  model: VirtualModel,
  signal?: AbortSignal,
  adapt?: AdaptRequest,
  onFailure?: CandidateFailure,
): AsyncIterable<ChatCompletionChunk> {
  let lastError: unknown;
  for (const candidate of decision.candidates) {
    const effective = adapt ? adapt(request, candidate) : request;
    const iterator = candidate.adapter
      .streamChat(effective, candidate, candidate.upstreamModel, signal)
      [Symbol.asyncIterator]();
    let first: IteratorResult<ChatCompletionChunk>;
    try {
      first = await iterator.next();
    } catch (error) {
      lastError = error;
      onFailure?.(candidate, error);
      if (!retryable(error)) throw error;
      continue;
    }
    // Only switch the outer target once the target is committed to the stream.
    mutateOuterTarget(outer, candidate, model, decision);
    if (first.done) return;
    yield first.value;
    while (true) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value;
    }
  }
  throw lastError ?? new ProviderRequestError(model.id, 502, 'No routed target answered.');
}
