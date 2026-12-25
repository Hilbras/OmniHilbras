import type { GatewayConnection, GatewayVirtualModel } from '../lib/gatewayClient';

export const strategies: Array<{ value: GatewayVirtualModel['strategy']; label: string; hint: string }> = [
  { value: 'priority', label: 'Priority', hint: 'Try the lowest-numbered target first.' },
  { value: 'round-robin', label: 'Round robin', hint: 'Rotate targets in order.' },
  { value: 'fastest', label: 'Fastest', hint: 'Prefer the measured fastest account; unmeasured targets come last.' },
  {
    value: 'router',
    label: 'Auto router',
    hint: 'A strong brain picks one specialist per turn; only the specialist writes the answer.',
  },
  {
    value: 'phase',
    label: 'Plan / execute switch',
    hint: 'A strong model for plan mode and a fast one for execution, selected by an explicit phase. No classifier call.',
  },
  { value: 'smart', label: 'Smart', hint: 'One billable router turn picks a target by confidence.' },
  { value: 'fusion', label: 'Fusion', hint: 'One billable turn per panel member plus one judge turn.' },
];

export type DraftTarget = { connectionId: string; upstreamModelId: string; priority: number; enabled: boolean };
export type DraftRole = {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  targets: DraftTarget[];
};
export type Draft = {
  id: string;
  name: string;
  strategy: GatewayVirtualModel['strategy'];
  enabled: boolean;
  targets: DraftTarget[];
  routerModel: string;
  confidenceThreshold: number;
  sessionSticky: boolean;
  judgeModel: string;
  quorum: number;
  graceMs: number;
  hardTimeoutMs: number;
  brainTargets: DraftTarget[];
  brainMaxTokens: number;
  roles: DraftRole[];
  defaultRole: string;
  digestMaxChars: number;
  planTargets: DraftTarget[];
  executeTargets: DraftTarget[];
  defaultPhase: 'plan' | 'execute';
};

export const MAIN_ROLE_DESCRIPTION =
  'General conversation, questions, and anything that does not clearly belong to another specialist.';

export function emptyDraft(connections: GatewayConnection[]): Draft {
  const first = connections[0];
  const target = first
    ? { connectionId: first.id, upstreamModelId: first.modelIds[0] ?? '', priority: 0, enabled: true }
    : undefined;
  return {
    id: 'oh/',
    name: '',
    strategy: 'priority',
    enabled: true,
    targets: first ? [{ ...target!, priority: 1 }] : [],
    routerModel: '',
    confidenceThreshold: 0.8,
    sessionSticky: true,
    judgeModel: '',
    quorum: 2,
    graceMs: 2000,
    hardTimeoutMs: 90000,
    brainTargets: target ? [{ ...target }] : [],
    brainMaxTokens: 256,
    roles: [
      {
        id: 'main',
        label: 'Main',
        description: MAIN_ROLE_DESCRIPTION,
        enabled: true,
        targets: target ? [{ ...target, priority: 0 }] : [],
      },
    ],
    defaultRole: 'main',
    digestMaxChars: 6000,
    planTargets: target ? [{ ...target, priority: 0 }] : [],
    executeTargets: target ? [{ ...target, priority: 0 }] : [],
    defaultPhase: 'execute',
  };
}

export function toDraft(model: GatewayVirtualModel): Draft {
  return {
    id: model.id,
    name: model.name,
    strategy: model.strategy,
    enabled: model.enabled,
    targets: model.targets.map((target) => ({ ...target })),
    routerModel: model.routerModel ?? '',
    confidenceThreshold: model.confidenceThreshold ?? 0.8,
    sessionSticky: model.sessionSticky ?? true,
    judgeModel: model.judgeModel ?? '',
    quorum: model.quorum ?? 2,
    graceMs: model.graceMs ?? 2000,
    hardTimeoutMs: model.hardTimeoutMs ?? 90000,
    brainTargets: (model.brain?.targets ?? []).map((target) => ({ ...target })),
    brainMaxTokens: model.brain?.maxTokens ?? 256,
    roles: (model.roles ?? []).map((role) => ({
      id: role.id,
      label: role.label,
      description: role.description,
      enabled: role.enabled,
      targets: role.targets.map((target) => ({ ...target })),
    })),
    defaultRole: model.defaultRole ?? '',
    digestMaxChars: model.digestMaxChars ?? 6000,
    planTargets: (model.phases?.plan ?? []).map((target) => ({ ...target })),
    executeTargets: (model.phases?.execute ?? []).map((target) => ({ ...target })),
    defaultPhase: model.defaultPhase ?? 'execute',
  };
}
