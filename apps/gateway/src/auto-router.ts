import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse, Usage } from '@omnihilbras/contract';
import { recordUsage } from '@omnihilbras/core';
import {
  type ChatTarget,
  type MapModelRouter,
  type ProviderAdapter,
  ProviderRequestError,
  type ProviderTarget,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { usageCostFor } from './model-cost.ts';
import { autoConversationKey } from './token-saver.ts';
import type { VirtualModel, VirtualModelRole, VirtualModelTarget } from './virtual-models.ts';

/**
 * `oh/auto`: a strong brain chooses a configured specialist, the specialist answers.
 *
 * The point is token cost, so the brain only ever sees a digest, only writes a role id, and is never
 * in the tool loop. A specialist is pinned for the rest of a conversation's tool round; re-routing
 * on every tool result would pay the strong model repeatedly for the same decision.
 */

export interface AutoRouterDeps {
  router: MapModelRouter;
  db: Database;
}

interface RoleChoice {
  role: VirtualModelRole;
  candidates: ChatTarget[];
  /** Set when the brain was skipped or its decision could not be used. */
  fallback?: string;
  /** What the brain actually answered, when it answered something unusable. */
  brainRole?: string;
}

interface PinEntry {
  role: string;
  at: number;
}

const PIN_TTL_MS = 30 * 60_000;
const PIN_LIMIT = 500;
const DEFAULT_ENDPOINT = '/v1/chat/completions';
const DECISION_TTL_MS = 60_000;
const DECISION_LIMIT = 500;

interface AutoDecision {
  providerId: string;
  connectionId?: string;
  upstreamModel?: string;
  model?: string;
  role?: string;
  phase?: 'plan' | 'execute';
  virtualModel: string;
  routerFallback?: string;
  at: number;
}

/**
 * The specialist a virtual-model adapter chose, keyed by the client request id.
 *
 * The map router wraps a route target before handing it to the route, and the adapter receives the
 * inner account object; mutating that object therefore cannot tell the route who answered. The
 * adapter publishes its decision here instead and the route applies it before recording usage or
 * serialising the response. Entries are short-lived and capped: a route that never reads one must
 * not leak memory.
 */
const decisions = new Map<string, AutoDecision>();

function rememberDecision(
  target: ProviderTarget,
  model: VirtualModel,
  fields: { role?: string; phase?: 'plan' | 'execute' },
): void {
  if (!target.requestId) return;
  const now = Date.now();
  decisions.set(target.requestId, {
    providerId: target.providerId,
    ...(target.connectionId ? { connectionId: target.connectionId } : {}),
    ...(target.upstreamModel ? { upstreamModel: target.upstreamModel } : {}),
    ...(target.model ? { model: target.model } : {}),
    ...(fields.role ? { role: fields.role } : {}),
    ...(fields.phase ? { phase: fields.phase } : {}),
    virtualModel: model.id,
    ...(target.routerFallback ? { routerFallback: target.routerFallback } : {}),
    at: now,
  });
  for (const [key, entry] of decisions) {
    if (now - entry.at > DECISION_TTL_MS) decisions.delete(key);
  }
  while (decisions.size > DECISION_LIMIT) {
    const oldest = decisions.keys().next().value;
    if (oldest === undefined) break;
    decisions.delete(oldest);
  }
}

/** Copy the specialist decision onto the route's target; no-op for an ordinary provider route. */
export function applyAutoDecision(target: ProviderTarget): void {
  const requestId = target.requestId;
  if (!requestId) return;
  const decision = decisions.get(requestId);
  if (!decision) return;
  decisions.delete(requestId);
  if (Date.now() - decision.at > DECISION_TTL_MS) return;
  target.providerId = decision.providerId;
  if (decision.connectionId) target.connectionId = decision.connectionId;
  if (decision.upstreamModel) target.upstreamModel = decision.upstreamModel;
  if (decision.model) target.model = decision.model;
  if (decision.role) target.role = decision.role;
  if (decision.phase) target.phase = decision.phase;
  target.virtualModel = decision.virtualModel;
  if (decision.routerFallback) target.routerFallback = decision.routerFallback;
}

function retryable(error: unknown): boolean {
  if (!(error instanceof ProviderRequestError)) return true;
  return (
    error.status === 0 ||
    error.status === 401 ||
    error.status === 402 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 408 ||
    error.status === 425 ||
    error.status === 429 ||
    error.status >= 500
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** Flatten a message's content (string or multimodal parts) to text for the digest. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content) {
    const part = record(raw);
    if (!part) continue;
    if (typeof part.text === 'string') parts.push(part.text);
    else if (part.type === 'image_url' || part.type === 'input_image' || part.type === 'image') parts.push('[image]');
    else if (part.type === 'file' || part.type === 'input_file' || part.type === 'document') parts.push('[file]');
  }
  return parts.join('\n');
}

function hasImagePart(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((raw) => {
    const part = record(raw);
    return part?.type === 'image_url' || part?.type === 'input_image' || part?.type === 'image';
  });
}

function requestHasImages(request: ChatCompletionRequest): boolean {
  return request.messages.some((message) => hasImagePart((message as { content?: unknown }).content));
}

function requestHasTools(request: ChatCompletionRequest): boolean {
  return Array.isArray(request.tools) && request.tools.length > 0;
}

/** Rough input size, matching the gateway's own byte/4 estimate. */
function approximateTokens(request: ChatCompletionRequest): number {
  try {
    return Math.ceil(Buffer.byteLength(JSON.stringify(request.messages), 'utf8') / 4);
  } catch {
    return 0;
  }
}

/**
 * A compact view for the routing brain.
 *
 * The full transcript is deliberately not sent: a strong model reading 100k tokens of tool output
 * costs more than letting it answer. The first request states the task, the last answer and last
 * request carry the current intent, and the system prompt carries the client's rules.
 */
export function buildRoutingDigest(messages: ChatCompletionRequest['messages'], maxChars = 6000): string {
  const rows = messages as Array<{ role?: unknown; content?: unknown }>;
  const userRows = rows.filter((row) => row.role === 'user');
  const current = userRows.length > 0 ? contentText(userRows[userRows.length - 1]?.content) : '';
  const earlier = userRows.length > 1 ? contentText(userRows[0]?.content) : '';
  const assistantRows = rows.filter((row) => row.role === 'assistant');
  const lastAnswer = assistantRows.length > 0 ? contentText(assistantRows[assistantRows.length - 1]?.content) : '';
  const system = rows
    .filter((row) => row.role === 'system' || row.role === 'developer')
    .map((row) => contentText(row.content))
    .join('\n')
    .trim();

  const sections: Array<{ label: string; value: string; cap: number }> = [];
  if (system) sections.push({ label: 'SYSTEM', value: system, cap: 1500 });
  if (earlier) sections.push({ label: 'EARLIER REQUEST', value: earlier, cap: 1200 });
  if (lastAnswer) sections.push({ label: 'LAST ANSWER', value: lastAnswer, cap: 800 });
  if (current) sections.push({ label: 'CURRENT REQUEST', value: current, cap: 4000 });

  // The current request is the one section that must survive: trim the context around it first.
  const currentOnly = Math.min(current.length, 4000);
  let budget = Math.max(0, maxChars - currentOnly - 80);
  const kept: Array<{ label: string; value: string }> = [];
  for (const section of sections) {
    if (section.label === 'CURRENT REQUEST') continue;
    const take = Math.min(section.cap, budget);
    if (take > 0) {
      kept.push({ label: section.label, value: section.value.slice(0, take) });
      budget -= take;
    }
  }
  const currentSection = current ? [{ label: 'CURRENT REQUEST', value: current.slice(0, currentOnly) }] : [];
  return [...kept, ...currentSection].map((section) => `${section.label}:\n${section.value}`).join('\n\n');
}

export function buildRouterPrompt(roles: VirtualModelRole[], defaultRole: string): string {
  const lines = [
    'You are the routing brain for OmniHilbras. Choose exactly one specialist to handle the CURRENT REQUEST.',
    'You do not answer the request and do not write a plan. Reply with JSON only.',
    '',
    'Specialists:',
  ];
  for (const role of roles) {
    lines.push(`- ${role.id}: ${role.description || role.label}`);
  }
  lines.push(
    '',
    `Answer with exactly: {"role":"<specialist id>"}`,
    `Use "${defaultRole}" when no specialist clearly fits.`,
  );
  return lines.join('\n');
}

/** Parse the brain's answer; JSON first, then a bare role id. Unknown ids are rejected. */
export function parseRoleDecision(content: string | null | undefined, roleIds: readonly string[]): string | undefined {
  const text = (content ?? '').trim();
  if (!text) return undefined;
  const known = new Set(roleIds);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as { role?: unknown };
      if (typeof parsed.role === 'string' && known.has(parsed.role.trim())) return parsed.role.trim();
    } catch {
      // Fall through to the plain-token check.
    }
  }
  const token = text.replace(/^["'`]+|["'`.,;:]+$/g, '').trim();
  if (known.has(token)) return token;
  for (const id of known) {
    if (new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) return id;
  }
  return undefined;
}

function modelEntry(target: ChatTarget): Record<string, unknown> | undefined {
  const meta = target.modelMeta;
  if (!meta) return undefined;
  return record(meta[target.upstreamModel ?? target.model] ?? meta[target.model]);
}

/**
 * Can this target serve the request at all?
 *
 * A brain that picks a text-only model for an image, or a tool-less model for a tool call, has not
 * saved anything — it has produced a failure. Catalog metadata is trusted when it exists; absent
 * metadata is unknown, not a refusal.
 */
export function canServe(target: ChatTarget, request: ChatCompletionRequest): boolean {
  const entry = modelEntry(target);
  if (!entry) return true;
  if (requestHasTools(request)) {
    const supported = Array.isArray(entry.supportedParameters)
      ? entry.supportedParameters.filter((value): value is string => typeof value === 'string')
      : [];
    if (supported.length > 0 && !supported.includes('tools')) return false;
  }
  if (requestHasImages(request)) {
    const modalities = Array.isArray(entry.inputModalities)
      ? entry.inputModalities.filter((value): value is string => typeof value === 'string')
      : [];
    if (modalities.length > 0 && !modalities.includes('image') && !modalities.includes('file')) return false;
  }
  const context = typeof entry.contextLength === 'number' ? entry.contextLength : undefined;
  if (context !== undefined && approximateTokens(request) > context) return false;
  return true;
}

function resolveTargets(targets: VirtualModelTarget[] | undefined, router: MapModelRouter): ChatTarget[] {
  if (!Array.isArray(targets)) return [];
  return (
    [...targets]
      .filter((target) => target.enabled !== false)
      .sort((a, b) => a.priority - b.priority)
      .map((target) => router.resolve(target.upstreamModelId, { connectionId: target.connectionId }))
      .filter((target): target is ChatTarget => target !== undefined)
      // A router may not delegate to another virtual model: two oh/ ids pointing at each other would
      // recurse forever, and a nested brain would hide a second billable routing call.
      .filter((target) => target.providerId !== 'auto')
  );
}

function availableRoles(
  model: VirtualModel,
  request: ChatCompletionRequest,
  router: MapModelRouter,
): Array<{ role: VirtualModelRole; candidates: ChatTarget[] }> {
  const result: Array<{ role: VirtualModelRole; candidates: ChatTarget[] }> = [];
  for (const role of model.roles ?? []) {
    if (role.enabled === false) continue;
    const candidates = resolveTargets(role.targets, router).filter((target) => canServe(target, request));
    if (candidates.length > 0) result.push({ role, candidates });
  }
  return result;
}

function defaultRoleId(model: VirtualModel, available: readonly string[]): string {
  if (model.defaultRole && available.includes(model.defaultRole)) return model.defaultRole;
  if (available.includes('main')) return 'main';
  return available[0] ?? '';
}

function isToolContinuation(messages: ChatCompletionRequest['messages']): boolean {
  const last = messages[messages.length - 1] as { role?: unknown } | undefined;
  return last?.role === 'tool';
}

function pinKey(target: ProviderTarget, request: ChatCompletionRequest): string | undefined {
  return target.conversationId ?? autoConversationKey(request) ?? target.requestId;
}

/** The specialist target list, sorted by the role's priority and de-duplicated by connection. */
interface DispatchDecision {
  candidates: ChatTarget[];
  role?: string;
  phase?: 'plan' | 'execute';
  fallback?: string;
}

function mutateOuterTarget(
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
function publishIntended(outer: ProviderTarget, decision: DispatchDecision, model: VirtualModel): void {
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

async function dispatchChat(
  decision: DispatchDecision,
  request: ChatCompletionRequest,
  outer: ProviderTarget,
  model: VirtualModel,
  signal?: AbortSignal,
): Promise<ChatCompletionResponse> {
  let lastError: unknown;
  for (const candidate of decision.candidates) {
    try {
      const response = await candidate.adapter.chat(request, candidate, candidate.upstreamModel, signal);
      mutateOuterTarget(outer, candidate, model, decision);
      return response;
    } catch (error) {
      lastError = error;
      if (!retryable(error)) throw error;
    }
  }
  throw lastError ?? new ProviderRequestError(model.id, 502, 'No routed target answered.');
}

async function* dispatchStream(
  decision: DispatchDecision,
  request: ChatCompletionRequest,
  outer: ProviderTarget,
  model: VirtualModel,
  signal?: AbortSignal,
): AsyncIterable<ChatCompletionChunk> {
  let lastError: unknown;
  for (const candidate of decision.candidates) {
    const iterator = candidate.adapter
      .streamChat(request, candidate, candidate.upstreamModel, signal)
      [Symbol.asyncIterator]();
    let first: IteratorResult<ChatCompletionChunk>;
    try {
      first = await iterator.next();
    } catch (error) {
      lastError = error;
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

export function createAutoRouterAdapter(model: VirtualModel, deps: AutoRouterDeps): ProviderAdapter {
  const pins = new Map<string, PinEntry>();

  function prune(now: number): void {
    for (const [key, entry] of pins) {
      if (now - entry.at > PIN_TTL_MS) pins.delete(key);
    }
    while (pins.size > PIN_LIMIT) {
      const oldest = pins.keys().next().value;
      if (oldest === undefined) break;
      pins.delete(oldest);
    }
  }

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
      endpoint: outer.endpoint ?? DEFAULT_ENDPOINT,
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

  async function chooseRole(
    request: ChatCompletionRequest,
    outer: ProviderTarget,
    signal?: AbortSignal,
  ): Promise<RoleChoice> {
    const roles = availableRoles(model, request, deps.router);
    if (roles.length === 0) {
      throw new ProviderRequestError(model.id, 400, 'oh/auto has no specialist that can serve this request.');
    }
    const availableIds = roles.map((entry) => entry.role.id);
    const fallbackId = defaultRoleId(model, availableIds);
    const key = pinKey(outer, request);
    const now = Date.now();
    prune(now);

    if (key && isToolContinuation(request.messages)) {
      const pinned = pins.get(key);
      const pinnedRole = pinned ? roles.find((entry) => entry.role.id === pinned.role) : undefined;
      if (pinnedRole && now - pinned!.at <= PIN_TTL_MS) {
        return { role: pinnedRole.role, candidates: pinnedRole.candidates, fallback: 'pinned' };
      }
    }

    const brainTargets = resolveTargets(model.brain?.targets, deps.router);
    if (brainTargets.length === 0) {
      const role = roles.find((entry) => entry.role.id === fallbackId) ?? roles[0]!;
      if (key) pins.set(key, { role: role.role.id, at: now });
      return { role: role.role, candidates: role.candidates, fallback: 'brain-unconfigured' };
    }

    const prompt = buildRouterPrompt(
      roles.map((entry) => entry.role),
      fallbackId,
    );
    const digest = buildRoutingDigest(request.messages, model.digestMaxChars ?? 6000);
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
    let content: string | undefined;
    let usedBrain: ChatTarget | undefined;
    for (const brain of brainTargets) {
      try {
        const response = await brain.adapter.chat(brainRequest, brain, brain.upstreamModel, signal);
        usedBrain = brain;
        content = response.choices[0]?.message?.content ?? '';
        recordBrain(outer, brain, response.usage, 200, {
          ...(content ? { brainRole: parseRoleDecision(content, availableIds) ?? '' } : {}),
        });
        break;
      } catch (error) {
        lastError = error;
        if (!retryable(error)) break;
      }
    }

    if (!usedBrain) {
      const status = lastError instanceof ProviderRequestError ? lastError.status : 502;
      recordBrain(
        outer,
        brainTargets[0]!,
        undefined,
        status,
        lastError instanceof ProviderRequestError ? { error: lastError.body } : {},
      );
      const role = roles.find((entry) => entry.role.id === fallbackId) ?? roles[0]!;
      if (key) pins.set(key, { role: role.role.id, at: now });
      return { role: role.role, candidates: role.candidates, fallback: 'brain-failed' };
    }

    const decided = parseRoleDecision(content, availableIds);
    const role = decided ? roles.find((entry) => entry.role.id === decided) : undefined;
    if (!role) {
      const fallback = roles.find((entry) => entry.role.id === fallbackId) ?? roles[0]!;
      if (key) pins.set(key, { role: fallback.role.id, at: now });
      return {
        role: fallback.role,
        candidates: fallback.candidates,
        fallback: 'invalid-decision',
        ...(content ? { brainRole: content.slice(0, 64) } : {}),
      };
    }
    if (key) pins.set(key, { role: role.role.id, at: now });
    return { role: role.role, candidates: role.candidates };
  }

  return {
    id: `auto:${model.id}`,

    async chat(request, target, _upstreamModel, signal) {
      const choice = await chooseRole(request, target, signal);
      const decision: DispatchDecision = {
        candidates: choice.candidates,
        role: choice.role.id,
        ...(choice.fallback ? { fallback: choice.fallback } : {}),
      };
      publishIntended(target, decision, model);
      return dispatchChat(decision, request, target, model, signal);
    },

    async *streamChat(request, target, _upstreamModel, signal) {
      const choice = await chooseRole(request, target, signal);
      const decision: DispatchDecision = {
        candidates: choice.candidates,
        role: choice.role.id,
        ...(choice.fallback ? { fallback: choice.fallback } : {}),
      };
      publishIntended(target, decision, model);
      yield* dispatchStream(decision, request, target, model, signal);
    },
  };
}

/**
 * The deterministic `opusplan`-style pair: plan uses one target, execution another.
 *
 * The client names the phase — model id suffix `:plan`/`:execute` or `x-omnihilbras-phase` — so there
 * is no classifier call and no per-turn token cost. A tool-loop continuation reuses the pinned phase
 * even if the request carries a different suffix, because switching models mid tool loop breaks
 * tool-call pairing.
 */
function explicitPhase(request: ChatCompletionRequest, outer: ProviderTarget, model: VirtualModel): 'plan' | 'execute' {
  if (outer.phase === 'plan' || outer.phase === 'execute') return outer.phase;
  const match = /:(plan|execute)$/i.exec(request.model ?? '');
  if (match) return match[1]?.toLowerCase() as 'plan' | 'execute';
  return model.defaultPhase === 'plan' ? 'plan' : 'execute';
}

function phaseCandidates(
  model: VirtualModel,
  phase: 'plan' | 'execute',
  request: ChatCompletionRequest,
  router: MapModelRouter,
): ChatTarget[] {
  return resolveTargets(model.phases?.[phase], router).filter((target) => canServe(target, request));
}

export function createPhaseRouterAdapter(model: VirtualModel, deps: AutoRouterDeps): ProviderAdapter {
  const pins = new Map<string, { phase: 'plan' | 'execute'; at: number }>();

  function choose(request: ChatCompletionRequest, outer: ProviderTarget): DispatchDecision {
    const now = Date.now();
    for (const [key, entry] of pins) {
      if (now - entry.at > PIN_TTL_MS) pins.delete(key);
    }
    while (pins.size > PIN_LIMIT) {
      const oldest = pins.keys().next().value;
      if (oldest === undefined) break;
      pins.delete(oldest);
    }
    const key = pinKey(outer, request);
    if (key && isToolContinuation(request.messages)) {
      const pinned = pins.get(key);
      if (pinned && now - pinned.at <= PIN_TTL_MS) {
        const candidates = phaseCandidates(model, pinned.phase, request, deps.router);
        if (candidates.length > 0) return { candidates, phase: pinned.phase, fallback: 'pinned' };
      }
    }

    const requested = explicitPhase(request, outer, model);
    let phase = requested;
    let candidates = phaseCandidates(model, phase, request, deps.router);
    let fallback: string | undefined;
    if (candidates.length === 0) {
      phase = requested === 'plan' ? 'execute' : 'plan';
      candidates = phaseCandidates(model, phase, request, deps.router);
      if (candidates.length > 0) fallback = 'phase-unavailable';
    }
    if (candidates.length === 0) {
      throw new ProviderRequestError(model.id, 400, `${model.id} has no target for this request in either phase.`);
    }
    if (key) pins.set(key, { phase, at: now });
    return {
      candidates,
      phase,
      ...(fallback ? { fallback } : {}),
    };
  }

  return {
    id: `phase:${model.id}`,

    async chat(request, target, _upstreamModel, signal) {
      const decision = choose(request, target);
      publishIntended(target, decision, model);
      return dispatchChat(decision, request, target, model, signal);
    },

    async *streamChat(request, target, _upstreamModel, signal) {
      const decision = choose(request, target);
      publishIntended(target, decision, model);
      yield* dispatchStream(decision, request, target, model, signal);
    },
  };
}

/** Register every enabled router model into the map router. Called after connection routes exist. */
export function registerAutoRoutes(router: MapModelRouter, db: Database, models: readonly VirtualModel[]): void {
  for (const model of models) {
    if (!model.enabled) continue;
    if (model.strategy === 'phase') {
      if (!(model.phases?.plan?.length ?? 0) && !(model.phases?.execute?.length ?? 0)) continue;
      router.set(model.id, {
        providerId: 'phase',
        baseUrl: '',
        upstreamModel: model.id,
        adapter: createPhaseRouterAdapter(model, { router, db }),
      });
      // Hidden aliases resolve the explicit suffixes; `/v1/models` advertises them separately.
      router.alias(`${model.id}:plan`, model.id);
      router.alias(`${model.id}:execute`, model.id);
      continue;
    }
    if (model.strategy !== 'router') continue;
    if (!(model.brain?.targets?.length ?? 0) || !(model.roles?.length ?? 0)) continue;
    router.set(model.id, {
      providerId: 'auto',
      baseUrl: '',
      upstreamModel: model.id,
      adapter: createAutoRouterAdapter(model, { router, db }),
    });
  }
}

export type { VirtualModel };
