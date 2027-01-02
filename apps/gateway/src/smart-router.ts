import type { ChatCompletionRequest, Usage } from '@omnihilbras/contract';
import { recordUsage } from '@omnihilbras/core';
import {
  type ChatTarget,
  type MapModelRouter,
  type ProviderAdapter,
  ProviderRequestError,
  type ProviderTarget,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { buildRoutingDigest } from './auto-router.ts';
import { detectRequiredCapabilities, reorderByCapabilities, statesNoTools } from './combo-order.ts';
import { usageCostFor } from './model-cost.ts';
import { autoConversationKey } from './token-saver.ts';
import { carriesToolProtocol, flattenToolRequest } from './tool-history.ts';
import { type DispatchDecision, dispatchChat, dispatchStream, publishIntended } from './virtual-dispatch.ts';
import { normalizeSmartPolicy, type SmartPolicy, type VirtualModel } from './virtual-models.ts';
import { isToolContinuation, resolveTargets, retryable, targetLabel } from './virtual-shared.ts';

/**
 * `strategy: 'smart'` — a smart combo.
 *
 * A combo lists its member models; a small classifier call picks the best member for the current
 * turn, and a sticky-session store keeps the choice for the conversation so the upstream prompt
 * cache stays warm. The policy decides when a later turn may switch members:
 *
 * - `smart` (default): switch when the new choice reaches `confidenceThreshold` (0.8);
 * - `strict`: choose once per session, then lock without calling the classifier again;
 * - `per-turn`: re-evaluate every turn and never stick;
 * - `smart-switch-N`: keep the sticky member unless the new choice reaches N% confidence.
 *
 * The classifier reuses the virtual model's `brain` config (a small capped call), never goes in the
 * tool loop, and falls back to the combo's priority order when it fails or answers an unknown id.
 */

export const SMART_STICKY_TTL_MS = 2 * 60 * 60_000;
export const SMART_STICKY_LIMIT = 5000;

export interface SmartRouterDeps {
  router: MapModelRouter;
  db: Database;
  /** Injectable clock so TTL behaviour is testable without waiting. */
  now?: () => number;
}

interface StickyEntry {
  choice: string;
  at: number;
}

const stickySessions = new Map<string, StickyEntry>();

/** Drop every sticky session (tests and a manual routing reset). */
export function resetSmartSticky(): void {
  stickySessions.clear();
}

export function smartStickySize(): number {
  return stickySessions.size;
}

function stickyKey(model: VirtualModel, target: ProviderTarget, request: ChatCompletionRequest): string | undefined {
  const session = target.conversationId ?? autoConversationKey(request) ?? target.requestId;
  return session ? `${model.id}\u0000${session}` : undefined;
}

function pruneSticky(now: number): void {
  for (const [key, entry] of stickySessions) {
    if (now - entry.at > SMART_STICKY_TTL_MS) stickySessions.delete(key);
  }
  while (stickySessions.size > SMART_STICKY_LIMIT) {
    const oldest = stickySessions.keys().next().value;
    if (oldest === undefined) break;
    stickySessions.delete(oldest);
  }
}

function readSticky(key: string, now: number): string | undefined {
  pruneSticky(now);
  const entry = stickySessions.get(key);
  if (!entry) return undefined;
  if (now - entry.at > SMART_STICKY_TTL_MS) {
    stickySessions.delete(key);
    return undefined;
  }
  return entry.choice;
}

function writeSticky(key: string, choice: string, now: number): void {
  stickySessions.delete(key);
  stickySessions.set(key, { choice, at: now });
  pruneSticky(now);
}

/** The confidence a new choice must reach to be accepted (or to switch a sticky session). */
export function smartThreshold(policy: SmartPolicy, confidenceThreshold: number | undefined): number {
  const match = /^smart-switch-(\d+)$/.exec(policy);
  if (match) return Number(match[1]) / 100;
  const parsed = typeof confidenceThreshold === 'number' ? confidenceThreshold : 0.8;
  if (!Number.isFinite(parsed)) return 0.8;
  return Math.min(1, Math.max(0.05, parsed));
}

export function buildSmartPrompt(choices: ReadonlyArray<{ id: string; hint?: string }>): string {
  const lines = [
    'You are the routing classifier for OmniHilbras. Pick the best model to handle the CURRENT REQUEST.',
    'You do not answer the request and do not write a plan. Reply with JSON only.',
    '',
    'Models:',
  ];
  for (const choice of choices) {
    lines.push(`- ${choice.id}${choice.hint ? ` (${choice.hint})` : ''}`);
  }
  lines.push('', 'Answer with exactly: {"choice":"<model id>","confidence":<0..1>}');
  return lines.join('\n');
}

export interface SmartDecision {
  choice: string;
  confidence: number | null;
}

/** Parse the classifier's answer: JSON `{choice, confidence}` or a bare known id. Unknown = undefined. */
export function parseSmartDecision(
  content: string | null | undefined,
  choices: readonly string[],
): SmartDecision | undefined {
  const text = (content ?? '').trim();
  if (!text) return undefined;
  const known = new Set(choices);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { choice?: unknown; confidence?: unknown };
      const choice = typeof parsed.choice === 'string' ? parsed.choice.trim() : '';
      if (!known.has(choice)) return undefined;
      let confidence: number | null = null;
      const raw =
        typeof parsed.confidence === 'string' && parsed.confidence.trim() !== ''
          ? Number(parsed.confidence)
          : parsed.confidence;
      if (typeof raw === 'number' && Number.isFinite(raw)) confidence = Math.min(1, Math.max(0, raw));
      return { choice, confidence };
    } catch {
      return undefined;
    }
  }
  const token = text.replace(/^["'`]+|["'`,.;:]+$/g, '').trim();
  return known.has(token) ? { choice: token, confidence: null } : undefined;
}

/** Move the chosen model's targets to the front, keeping the rest in their current order. */
function chosenFirst(candidates: readonly ChatTarget[], choice: string): ChatTarget[] {
  return [
    ...candidates.filter((target) => targetLabel(target) === choice),
    ...candidates.filter((target) => targetLabel(target) !== choice),
  ];
}

interface SmartChoice {
  candidates: ChatTarget[];
  fallback?: string;
  chosen?: string;
}

export function createSmartRouterAdapter(model: VirtualModel, deps: SmartRouterDeps): ProviderAdapter {
  const now = deps.now ?? Date.now;
  const policy = normalizeSmartPolicy(model.smartPolicy);
  const threshold = smartThreshold(policy, model.confidenceThreshold);
  const digestMaxChars = model.digestMaxChars ?? 6000;

  function recordBrain(
    outer: ProviderTarget,
    brain: ChatTarget,
    usage: Usage | undefined,
    status: number,
    meta: Record<string, unknown>,
  ): void {
    const requestId = outer.requestId;
    if (!requestId) return;
    const priced = usage ? usageCostFor(brain, brain.upstreamModel ?? brain.model, usage) : undefined;
    const cost = priced?.cost;
    recordUsage(deps.db, {
      requestId: `${requestId}:brain`,
      at: new Date().toISOString(),
      providerId: brain.providerId,
      model: brain.upstreamModel ?? brain.model,
      ...(brain.upstreamModel ? { upstreamModel: brain.upstreamModel } : {}),
      ...(brain.connectionId ? { connectionId: brain.connectionId } : {}),
      ...(outer.apiKeyId ? { apiKeyId: outer.apiKeyId } : {}),
      endpoint: outer.endpoint ?? '/v1/chat/completions',
      status,
      promptTokens: usage?.prompt_tokens ?? 0,
      completionTokens: usage?.completion_tokens ?? 0,
      totalTokens: usage?.total_tokens ?? 0,
      ...(usage?.reasoning_tokens === undefined ? {} : { reasoningTokens: usage.reasoning_tokens }),
      ...(usage?.cached_tokens === undefined ? {} : { cachedTokens: usage.cached_tokens }),
      ...(usage?.cache_creation_tokens === undefined ? {} : { cacheWriteTokens: usage.cache_creation_tokens }),
      ...(cost?.priced ? { costMicroUsd: cost.costMicroUsd } : {}),
      ...(priced?.source ? { costSource: priced.source } : {}),
      meta: { virtualModel: model.id, slot: 'brain', ...meta },
    });
  }

  type ClassifyOutcome = { kind: 'decision'; decision?: SmartDecision } | { kind: 'unconfigured' } | { kind: 'failed' };

  async function classify(
    request: ChatCompletionRequest,
    outer: ProviderTarget,
    choices: ReadonlyArray<{ id: string; hint?: string }>,
    signal?: AbortSignal,
  ): Promise<ClassifyOutcome> {
    const brainTargets = resolveTargets(model.brain?.targets, deps.router);
    if (brainTargets.length === 0) return { kind: 'unconfigured' };
    const prompt = buildSmartPrompt(choices);
    const digest = buildRoutingDigest(request.messages, digestMaxChars);
    const maxTokens = Math.min(1024, Math.max(32, model.brain?.maxTokens ?? 256));
    const brainRequest: ChatCompletionRequest = {
      model: brainTargets[0]!.upstreamModel ?? model.id,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: digest },
      ],
      max_tokens: maxTokens,
      temperature: 0,
      stream: false,
    };
    let lastError: unknown;
    for (const brain of brainTargets) {
      try {
        const response = await brain.adapter.chat(brainRequest, brain, brain.upstreamModel, signal);
        const content = response.choices[0]?.message?.content ?? '';
        const decision = parseSmartDecision(
          content,
          choices.map((entry) => entry.id),
        );
        recordBrain(outer, brain, response.usage, 200, {
          ...(content ? { brainChoice: decision?.choice ?? '' } : {}),
          ...(decision?.confidence !== null && decision?.confidence !== undefined
            ? { brainConfidence: decision.confidence }
            : {}),
        });
        return { kind: 'decision', ...(decision ? { decision } : {}) };
      } catch (error) {
        lastError = error;
        if (!retryable(error)) break;
      }
    }
    recordBrain(
      outer,
      brainTargets[0]!,
      undefined,
      lastError instanceof ProviderRequestError ? lastError.status : 502,
      lastError instanceof ProviderRequestError ? { error: lastError.body } : {},
    );
    return { kind: 'failed' };
  }

  async function choose(
    request: ChatCompletionRequest,
    outer: ProviderTarget,
    signal?: AbortSignal,
  ): Promise<SmartChoice> {
    const all = resolveTargets(model.targets, deps.router);
    if (all.length === 0) {
      throw new ProviderRequestError(model.id, 400, `${model.id} has no member that can serve this request.`);
    }
    const required = detectRequiredCapabilities(request);
    const base = reorderByCapabilities(all, required);
    const choices = [...new Set(base.map(targetLabel))].map((id) => {
      const target = base.find((entry) => targetLabel(entry) === id);
      return { id, ...(target?.providerId ? { hint: `provider: ${target.providerId}` } : {}) };
    });
    const clock = now();
    const key = policy === 'per-turn' ? undefined : stickyKey(model, outer, request);
    const stored = key ? readSticky(key, clock) : undefined;
    // A sticky label whose target was removed from the combo is stale: forget it and re-evaluate.
    const sticky = stored && base.some((target) => targetLabel(target) === stored) ? stored : undefined;
    if (key && stored && !sticky) stickySessions.delete(key);
    const finish = (candidates: ChatTarget[], extra: Omit<SmartChoice, 'candidates'> = {}): SmartChoice => ({
      candidates: reorderByCapabilities(candidates, required),
      ...extra,
    });

    // A tool-loop continuation keeps the model already in the loop: switching mid-loop breaks
    // tool-call pairing. Same rationale as oh/auto pinning its specialist for a tool round.
    if (sticky && isToolContinuation(request.messages)) {
      return finish(chosenFirst(base, sticky), { fallback: 'pinned', chosen: sticky });
    }
    if (sticky && policy === 'strict') {
      return finish(chosenFirst(base, sticky), { fallback: 'pinned', chosen: sticky });
    }

    const outcome = await classify(request, outer, choices, signal);
    if (sticky) {
      // Adaptive hysteresis: a sticky session keeps its member unless the classifier confidently
      // names a different one. A failure or a low-confidence answer keeps the warm cache model.
      if (outcome.kind !== 'decision' || !outcome.decision) {
        const fallback =
          outcome.kind === 'unconfigured'
            ? 'brain-unconfigured'
            : outcome.kind === 'failed'
              ? 'brain-failed'
              : 'invalid-decision';
        return finish(chosenFirst(base, sticky), { fallback, chosen: sticky });
      }
      const { choice, confidence } = outcome.decision;
      if (choice !== sticky && confidence !== null && confidence >= threshold) {
        if (key) writeSticky(key, choice, clock);
        return finish(chosenFirst(base, choice), { chosen: choice });
      }
      const retained: Omit<SmartChoice, 'candidates'> = { chosen: sticky };
      if (choice !== sticky) retained.fallback = 'below-threshold';
      return finish(chosenFirst(base, sticky), retained);
    }

    if (outcome.kind === 'unconfigured') return finish(base, { fallback: 'brain-unconfigured' });
    if (outcome.kind === 'failed') return finish(base, { fallback: 'brain-failed' });
    if (!outcome.decision) return finish(base, { fallback: 'invalid-decision' });
    const { choice, confidence } = outcome.decision;
    if (confidence !== null && confidence < threshold) return finish(base, { fallback: 'below-threshold' });
    if (key) writeSticky(key, choice, clock);
    return finish(chosenFirst(base, choice), { chosen: choice });
  }

  return {
    id: `smart:${model.id}`,

    async chat(request, target, _upstreamModel, signal) {
      const choice = await choose(request, target, signal);
      const decision: DispatchDecision = {
        candidates: choice.candidates,
        ...(choice.fallback ? { fallback: choice.fallback } : {}),
      };
      publishIntended(target, decision, model);
      return dispatchChat(decision, request, target, model, signal, adaptForTools, (candidate) => {
        if (choice.chosen && targetLabel(candidate) === choice.chosen) clearStickyFor(model, target, request, policy);
      });
    },

    async *streamChat(request, target, _upstreamModel, signal) {
      const choice = await choose(request, target, signal);
      const decision: DispatchDecision = {
        candidates: choice.candidates,
        ...(choice.fallback ? { fallback: choice.fallback } : {}),
      };
      publishIntended(target, decision, model);
      yield* dispatchStream(decision, request, target, model, signal, adaptForTools, (candidate) => {
        if (choice.chosen && targetLabel(candidate) === choice.chosen) clearStickyFor(model, target, request, policy);
      });
    },
  };
}

/** Tool-history flattening for a member whose catalog explicitly states it has no tool support. */
function adaptForTools(request: ChatCompletionRequest, candidate: ChatTarget): ChatCompletionRequest {
  if (!statesNoTools(candidate) || !carriesToolProtocol(request)) return request;
  return flattenToolRequest(request);
}

function clearStickyFor(
  model: VirtualModel,
  target: ProviderTarget,
  request: ChatCompletionRequest,
  policy: SmartPolicy,
): void {
  const key = stickyKey(model, target, request);
  if (key && policy !== 'per-turn') stickySessions.delete(key);
}

/** Register every enabled smart combo into the map router. Called after connection routes exist. */
export function registerSmartRoutes(router: MapModelRouter, db: Database, models: readonly VirtualModel[]): void {
  for (const model of models) {
    if (!model.enabled || model.strategy !== 'smart') continue;
    if (!(model.targets?.length ?? 0)) continue;
    router.set(model.id, {
      providerId: 'smart',
      baseUrl: '',
      upstreamModel: model.id,
      adapter: createSmartRouterAdapter(model, { router, db }),
    });
  }
}

export type { SmartPolicy };
