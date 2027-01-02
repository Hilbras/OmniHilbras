import type { Database } from '@omnihilbras/state';
import { readJsonSetting, writeJsonSetting } from './v4.ts';

/**
 * The virtual-model store.
 *
 * v4 shipped `oh/` virtual models as a dashboard concept; v5 kept the CRUD but no executor. This
 * module is the single schema both the CRUD routes and the router read, so a saved model cannot
 * differ from the one the resolver sees. `strategy: 'router'` is the built-in brain/specialist
 * model; every other strategy is the older target-list combo.
 */
export const VIRTUAL_MODELS_KEY = 'v4.virtual-models';
export const AUTO_MODEL_ID = 'oh/auto';
export const PLAN_EXEC_MODEL_ID = 'oh/plan-exec';

export interface VirtualModelTarget {
  connectionId: string;
  upstreamModelId: string;
  priority: number;
  enabled: boolean;
}

export interface VirtualModelBrain {
  targets: VirtualModelTarget[];
  /** Hard cap on the routing answer; a brain that writes an essay is not saving tokens. */
  maxTokens: number;
}

export interface VirtualModelRole {
  /** Stable id the brain answers with (`main`, `planner`, `coder`, …). */
  id: string;
  label: string;
  /** Shown to the brain; one line about when this role is the right choice. */
  description: string;
  enabled: boolean;
  targets: VirtualModelTarget[];
}

export interface VirtualModel {
  id: string;
  name: string;
  enabled: boolean;
  strategy: string;
  targets: VirtualModelTarget[];
  /** `strategy: 'router'` — a brain model chooses one of `roles` per turn. */
  brain?: VirtualModelBrain;
  roles?: VirtualModelRole[];
  defaultRole?: string;
  digestMaxChars?: number;
  /** `strategy: 'phase'` — deterministic plan/execute switch (an opusplan-style pair). */
  phases?: { plan: VirtualModelTarget[]; execute: VirtualModelTarget[] };
  defaultPhase?: 'plan' | 'execute';
  /** `strategy: 'smart'` — a classifier picks a member; the policy governs sticky-session switching. */
  smartPolicy?: SmartPolicy;
  confidenceThreshold?: number;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

/**
 * How a smart combo switches between its members.
 *
 * `smart` uses `confidenceThreshold` (default 0.8). `strict` chooses once per session and locks the
 * member without calling the classifier again. `per-turn` re-evaluates every turn and never sticks.
 * `smart-switch-N` keeps the sticky member unless a new choice reaches N% confidence.
 */
export type SmartPolicy = 'smart' | 'strict' | 'per-turn' | `smart-switch-${number}`;

const ROLE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/** Keep only rows a resolver can actually use. */
export function normalizeTargets(input: unknown): VirtualModelTarget[] {
  if (!Array.isArray(input)) return [];
  const rows: VirtualModelTarget[] = [];
  for (const [index, raw] of input.entries()) {
    const entry = record(raw);
    if (!entry) continue;
    const connectionId = typeof entry.connectionId === 'string' ? entry.connectionId.trim() : '';
    const upstreamModelId = typeof entry.upstreamModelId === 'string' ? entry.upstreamModelId.trim() : '';
    if (!connectionId || !upstreamModelId) continue;
    rows.push({
      connectionId,
      upstreamModelId,
      priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : index,
      enabled: entry.enabled !== false,
    });
  }
  return rows;
}

function normalizeRole(raw: unknown): VirtualModelRole | undefined {
  const entry = record(raw);
  if (!entry) return undefined;
  const id = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : '';
  if (!ROLE_ID.test(id)) return undefined;
  return {
    id,
    label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : id,
    description: typeof entry.description === 'string' ? entry.description.trim() : '',
    enabled: entry.enabled !== false,
    targets: normalizeTargets(entry.targets),
  };
}

function normalizeRoles(input: unknown): VirtualModelRole[] {
  if (!Array.isArray(input)) return [];
  const roles: VirtualModelRole[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const role = normalizeRole(raw);
    if (!role || seen.has(role.id)) continue;
    seen.add(role.id);
    roles.push(role);
  }
  return roles;
}

function normalizeBrain(input: unknown): VirtualModelBrain {
  const entry = record(input);
  return {
    targets: normalizeTargets(entry?.targets),
    maxTokens: clamp(entry?.maxTokens, 256, 32, 1024),
  };
}

/**
 * Normalize the router-only fields of a POST/PUT input.
 *
 * Absent fields keep the existing value (an edit that only renames the model must not erase the
 * roles), which is the same merge rule the rest of the virtual-model route follows.
 */
export function normalizeRouterConfig(
  input: Record<string, unknown>,
  existing: VirtualModel | undefined,
): Pick<VirtualModel, 'brain' | 'roles' | 'defaultRole' | 'digestMaxChars'> {
  const brain = input.brain === undefined ? existing?.brain : normalizeBrain(input.brain);
  const roles = input.roles === undefined ? (existing?.roles ?? []) : normalizeRoles(input.roles);
  const requestedDefault =
    typeof input.defaultRole === 'string'
      ? input.defaultRole.trim().toLowerCase()
      : typeof existing?.defaultRole === 'string'
        ? existing.defaultRole
        : '';
  const defaultRole = roles.some((role) => role.id === requestedDefault) ? requestedDefault : '';
  return {
    ...(brain ? { brain } : {}),
    roles,
    defaultRole,
    digestMaxChars: clamp(
      input.digestMaxChars !== undefined ? input.digestMaxChars : existing?.digestMaxChars,
      6000,
      1000,
      20000,
    ),
  };
}

export function normalizeSmartPolicy(value: unknown): SmartPolicy {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text === 'smart' || text === 'strict' || text === 'per-turn') return text;
  const match = /^smart-switch-(\d{1,2})$/.exec(text);
  if (match) {
    const percent = Number(match[1]);
    if (percent >= 1 && percent <= 99) return `smart-switch-${percent}` as SmartPolicy;
  }
  return 'smart';
}

function normalizeThreshold(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0.8;
  return Math.min(1, Math.max(0.05, parsed));
}

/** Normalize the classifier and policy fields of `strategy: 'smart'`. */
export function normalizeSmartConfig(
  input: Record<string, unknown>,
  existing: VirtualModel | undefined,
): Pick<VirtualModel, 'brain' | 'smartPolicy' | 'confidenceThreshold' | 'digestMaxChars'> {
  const brain = input.brain === undefined ? existing?.brain : normalizeBrain(input.brain);
  const smartPolicy = normalizeSmartPolicy(input.smartPolicy !== undefined ? input.smartPolicy : existing?.smartPolicy);
  const confidenceThreshold = normalizeThreshold(
    input.confidenceThreshold !== undefined ? input.confidenceThreshold : existing?.confidenceThreshold,
  );
  return {
    ...(brain ? { brain } : {}),
    smartPolicy,
    confidenceThreshold,
    digestMaxChars: clamp(
      input.digestMaxChars !== undefined ? input.digestMaxChars : existing?.digestMaxChars,
      6000,
      1000,
      20000,
    ),
  };
}

/**
 * Normalize the plan/execute pair of `strategy: 'phase'`.
 *
 * This is the deterministic `opusplan`-style alternative to the brain router: the client names the
 * phase (model suffix `:plan`/`:execute` or the `x-omnihilbras-phase` header), and the gateway picks
 * the configured target for that phase. No classifier call, no per-turn token cost.
 */
export function normalizePhaseConfig(
  input: Record<string, unknown>,
  existing: VirtualModel | undefined,
): Pick<VirtualModel, 'phases' | 'defaultPhase'> {
  const raw = record(input.phases);
  const phases =
    input.phases === undefined
      ? existing?.phases
      : {
          plan: normalizeTargets(raw?.plan),
          execute: normalizeTargets(raw?.execute),
        };
  const requested = typeof input.defaultPhase === 'string' ? input.defaultPhase.trim().toLowerCase() : undefined;
  const fallback = existing?.defaultPhase;
  const defaultPhase: 'plan' | 'execute' =
    requested === 'plan' || requested === 'execute'
      ? requested
      : fallback === 'plan' || fallback === 'execute'
        ? fallback
        : 'execute';
  return {
    ...(phases ? { phases } : {}),
    defaultPhase,
  };
}

export function readVirtualModels(db: Database): VirtualModel[] {
  const rows = readJsonSetting<unknown>(db, VIRTUAL_MODELS_KEY, []);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((entry) => record(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== undefined)
    .filter((entry) => typeof entry.id === 'string' && entry.id.length > 0)
    .map((entry) => entry as unknown as VirtualModel);
}

export function writeVirtualModels(db: Database, models: VirtualModel[]): void {
  writeJsonSetting(db, VIRTUAL_MODELS_KEY, models);
}

/**
 * Seed the built-in virtual models once.
 *
 * `oh/auto` is the brain router; `oh/plan-exec` is the deterministic plan/execute pair. Both ship
 * disabled and without targets: the models exist so a person can configure them, but the router only
 * registers one once its targets exist. Re-seeding after a delete is deliberate — these ids are
 * product surfaces, not user records.
 */
export function ensureDefaultVirtualModel(db: Database): boolean {
  const models = readVirtualModels(db);
  const now = new Date().toISOString();
  const defaults: VirtualModel[] = [];
  if (!models.some((model) => model.id === AUTO_MODEL_ID)) {
    defaults.push({
      id: AUTO_MODEL_ID,
      name: 'Auto',
      enabled: false,
      strategy: 'router',
      targets: [],
      brain: { targets: [], maxTokens: 256 },
      roles: [],
      defaultRole: '',
      digestMaxChars: 6000,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (!models.some((model) => model.id === PLAN_EXEC_MODEL_ID)) {
    defaults.push({
      id: PLAN_EXEC_MODEL_ID,
      name: 'Plan / execute',
      enabled: false,
      strategy: 'phase',
      targets: [],
      phases: { plan: [], execute: [] },
      defaultPhase: 'execute',
      createdAt: now,
      updatedAt: now,
    });
  }
  if (defaults.length === 0) return false;
  writeVirtualModels(db, [...models, ...defaults]);
  return true;
}
