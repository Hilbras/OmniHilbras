import { requestJson } from './core.ts';

export type GatewayVirtualModelTarget = {
  connectionId: string;
  upstreamModelId: string;
  priority: number;
  enabled: boolean;
};

export type GatewayVirtualModelRole = {
  /** Stable id the brain answers with: `main`, `planner`, `coder`, … */
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  targets: GatewayVirtualModelTarget[];
};

export type GatewayVirtualModel = {
  id: string;
  name: string;
  enabled: boolean;
  strategy: 'priority' | 'round-robin' | 'fastest' | 'smart' | 'fusion' | 'router' | 'phase';
  targets: GatewayVirtualModelTarget[];
  routerModel?: string;
  confidenceThreshold?: number;
  sessionSticky?: boolean;
  judgeModel?: string;
  quorum?: number;
  graceMs?: number;
  hardTimeoutMs?: number;
  /** `strategy: 'router'` only. The strong model that chooses a role per turn. */
  brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
  roles?: GatewayVirtualModelRole[];
  defaultRole?: string;
  digestMaxChars?: number;
  /** `strategy: 'phase'` — deterministic plan/execute targets (opusplan-style). */
  phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
  defaultPhase?: 'plan' | 'execute';
  createdAt: string;
  updatedAt: string;
};

export async function listGatewayVirtualModels(signal?: AbortSignal) {
  const response = await requestJson<{ data: GatewayVirtualModel[] }>('/v1/virtual-models', { signal });
  return response.data;
}

export async function saveGatewayVirtualModel(
  input: {
    id: string;
    name?: string;
    enabled?: boolean;
    strategy?: GatewayVirtualModel['strategy'];
    routerModel?: string;
    confidenceThreshold?: number;
    sessionSticky?: boolean;
    judgeModel?: string;
    quorum?: number;
    graceMs?: number;
    hardTimeoutMs?: number;
    brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
    roles?: GatewayVirtualModelRole[];
    defaultRole?: string;
    digestMaxChars?: number;
    phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
    defaultPhase?: 'plan' | 'execute';
    targets: Array<{ connectionId: string; upstreamModelId: string; priority?: number; enabled?: boolean }>;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ model: GatewayVirtualModel }>('/v1/virtual-models', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
  });
}

export async function updateGatewayVirtualModel(
  id: string,
  input: {
    name?: string;
    enabled?: boolean;
    strategy?: GatewayVirtualModel['strategy'];
    routerModel?: string;
    confidenceThreshold?: number;
    sessionSticky?: boolean;
    judgeModel?: string;
    quorum?: number;
    graceMs?: number;
    hardTimeoutMs?: number;
    brain?: { targets: GatewayVirtualModelTarget[]; maxTokens: number };
    roles?: GatewayVirtualModelRole[];
    defaultRole?: string;
    digestMaxChars?: number;
    phases?: { plan: GatewayVirtualModelTarget[]; execute: GatewayVirtualModelTarget[] };
    defaultPhase?: 'plan' | 'execute';
    targets: Array<{ connectionId: string; upstreamModelId: string; priority?: number; enabled?: boolean }>;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ model: GatewayVirtualModel }>(`/v1/virtual-models/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ id, ...input }),
    signal,
  });
}

export async function removeGatewayVirtualModel(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: boolean; id: string }>(`/v1/virtual-models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

/**
 * The account list.
 *
 * Per-model metadata is ~800 KB across a full account list and is only read by the provider detail
 * page, so the gateway omits it unless `meta` is set. List pages get the small response.
 */
