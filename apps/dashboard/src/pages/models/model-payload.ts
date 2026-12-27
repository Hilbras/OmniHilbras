import type { Draft, DraftRole, DraftTarget } from '../models-draft';

export type VirtualModelInput = {
  name: string;
  enabled: boolean;
  strategy: Draft['strategy'];
  routerModel?: string;
  confidenceThreshold?: number;
  sessionSticky?: boolean;
  judgeModel?: string;
  quorum?: number;
  graceMs?: number;
  hardTimeoutMs?: number;
  brain?: { targets: DraftTarget[]; maxTokens: number };
  roles?: DraftRole[];
  defaultRole?: string;
  digestMaxChars?: number;
  phases?: { plan: DraftTarget[]; execute: DraftTarget[] };
  defaultPhase?: 'plan' | 'execute';
  targets: DraftTarget[];
};

const targetPayload = (target: DraftTarget): DraftTarget => ({
  connectionId: target.connectionId,
  upstreamModelId: target.upstreamModelId,
  priority: target.priority,
  enabled: target.enabled,
});

/** The first problem with the draft, in the order the save action reports them; undefined when it can be saved. */
export function validateDraft(draft: Draft): string | undefined {
  if (!draft.id.startsWith('oh/') || draft.id.length <= 3) {
    return 'A virtual model id must start with "oh/" and have a name after it.';
  }
  if (draft.strategy === 'router') {
    if (draft.brainTargets.length === 0) {
      return 'The brain needs at least one provider target.';
    }
    const roles = draft.roles.filter((role) => role.enabled);
    if (roles.length === 0) {
      return 'Add at least one enabled specialist role.';
    }
    if (roles.some((role) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(role.id))) {
      return 'Role ids are lowercase letters, digits, dashes or underscores (1–32 characters).';
    }
    if (new Set(roles.map((role) => role.id)).size !== roles.length) {
      return 'Role ids must be unique.';
    }
    if (roles.some((role) => role.targets.length === 0)) {
      return 'Every specialist role needs at least one target.';
    }
    if (draft.defaultRole && !roles.some((role) => role.id === draft.defaultRole)) {
      return 'The default role must be one of the configured roles.';
    }
  } else if (draft.strategy === 'phase') {
    if (draft.planTargets.length === 0) {
      return 'The plan phase needs at least one target.';
    }
    if (draft.executeTargets.length === 0) {
      return 'The execute phase needs at least one target.';
    }
  } else if (draft.targets.length === 0) {
    return 'Add at least one target.';
  }
  if (draft.strategy === 'smart' && !draft.routerModel.trim()) {
    return 'Smart needs a concrete router model id (not an oh/ id).';
  }
  if (draft.strategy === 'fusion' && !draft.judgeModel.trim()) {
    return 'Fusion needs a concrete judge model id (not an oh/ id).';
  }
  return undefined;
}

export function buildVirtualModelInput(draft: Draft): VirtualModelInput {
  return {
    name: draft.name || draft.id.slice(3),
    enabled: draft.enabled,
    strategy: draft.strategy,
    ...(draft.strategy === 'smart'
      ? {
          routerModel: draft.routerModel,
          confidenceThreshold: draft.confidenceThreshold,
          sessionSticky: draft.sessionSticky,
        }
      : {}),
    ...(draft.strategy === 'fusion'
      ? {
          judgeModel: draft.judgeModel,
          quorum: draft.quorum,
          graceMs: draft.graceMs,
          hardTimeoutMs: draft.hardTimeoutMs,
        }
      : {}),
    ...(draft.strategy === 'router'
      ? {
          brain: {
            targets: draft.brainTargets.map(targetPayload),
            maxTokens: draft.brainMaxTokens,
          },
          roles: draft.roles.map((role) => ({
            id: role.id,
            label: role.label,
            description: role.description,
            enabled: role.enabled,
            targets: role.targets.map(targetPayload),
          })),
          defaultRole: draft.defaultRole,
          digestMaxChars: draft.digestMaxChars,
        }
      : {}),
    ...(draft.strategy === 'phase'
      ? {
          phases: {
            plan: draft.planTargets.map(targetPayload),
            execute: draft.executeTargets.map(targetPayload),
          },
          defaultPhase: draft.defaultPhase,
        }
      : {}),
    targets: draft.strategy === 'router' || draft.strategy === 'phase' ? [] : draft.targets.map(targetPayload),
  };
}
