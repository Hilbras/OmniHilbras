import type { ProviderTarget } from '@omnihilbras/providers';
import type { VirtualModel } from './virtual-models.ts';

/**
 * The specialist a virtual-model adapter chose, keyed by the client request id.
 *
 * The map router wraps a route target before handing it to the route, and the adapter receives the
 * inner account object; mutating that object therefore cannot tell the route who answered. The
 * adapter publishes its decision here instead and the route applies it before recording usage or
 * serialising the response. Entries are short-lived and capped: a route that never reads one must
 * not leak memory.
 */
export interface VirtualDecision {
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

const DECISION_TTL_MS = 60_000;
const DECISION_LIMIT = 500;

const decisions = new Map<string, VirtualDecision>();

export function rememberDecision(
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
