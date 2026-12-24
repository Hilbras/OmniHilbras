/**
 * Per-key limits stored in `api_keys.limits` (JSON) by `PATCH /v1/keys/:id`.
 *
 * These were accepted, stored and shown in the dashboard but never read on a request path until
 * the 2026-12-24 audit remediation (finding 004). `parseKeyLimits` tolerates the hand-written or
 * old rows that may live in the column: an invalid value is ignored rather than throwing.
 */
export interface KeyLimits {
  rpm?: number;
  tpm?: number;
  expiresAt?: string;
  allowedProviders?: string[];
  allowedModels?: string[];
  allowedRoutes?: string[];
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
  return entries.length > 0 ? entries : undefined;
}

export function parseKeyLimits(raw: string | null | undefined): KeyLimits {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const expiresAt =
    typeof record.expiresAt === 'string' && Number.isFinite(Date.parse(record.expiresAt))
      ? record.expiresAt
      : undefined;
  return {
    ...(positiveNumber(record.rpm) === undefined ? {} : { rpm: positiveNumber(record.rpm) }),
    ...(positiveNumber(record.tpm) === undefined ? {} : { tpm: positiveNumber(record.tpm) }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(stringList(record.allowedProviders) === undefined
      ? {}
      : { allowedProviders: stringList(record.allowedProviders) }),
    ...(stringList(record.allowedModels) === undefined ? {} : { allowedModels: stringList(record.allowedModels) }),
    ...(stringList(record.allowedRoutes) === undefined ? {} : { allowedRoutes: stringList(record.allowedRoutes) }),
  };
}

/** True when the key's `expiresAt` is in the past. */
export function keyExpired(limits: KeyLimits, at: number = Date.now()): boolean {
  if (!limits.expiresAt) return false;
  const parsed = Date.parse(limits.expiresAt);
  return Number.isFinite(parsed) && parsed <= at;
}

/** Glob match (`*` matches any run, `?` one character), case-insensitive. */
export function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(value);
  } catch {
    return pattern.toLowerCase() === value.toLowerCase();
  }
}

function listAllows(list: string[] | undefined, value: string): boolean {
  if (!list || list.length === 0) return true;
  return list.some((pattern) => globMatch(pattern, value));
}

export interface KeyScopeCheck {
  route: string;
  model: string;
  providerId: string;
  upstreamModel?: string;
}

/**
 * Check a key's model / provider / route allowlists for one resolved request. Returns a sentence
 * naming the refused field, or undefined when the request is allowed.
 */
export function keyScopeDenial(limits: KeyLimits, scope: KeyScopeCheck): string | undefined {
  if (!listAllows(limits.allowedRoutes, scope.route)) {
    return `This API key is not allowed to use route ${scope.route}.`;
  }
  if (!listAllows(limits.allowedProviders, scope.providerId)) {
    return `This API key is not allowed to use provider ${scope.providerId}.`;
  }
  if (!listAllows(limits.allowedModels, scope.model)) {
    return `This API key is not allowed to use model ${scope.model}.`;
  }
  if (
    scope.upstreamModel &&
    scope.upstreamModel !== scope.model &&
    !listAllows(limits.allowedModels, scope.upstreamModel)
  ) {
    return `This API key is not allowed to use model ${scope.upstreamModel}.`;
  }
  return undefined;
}
