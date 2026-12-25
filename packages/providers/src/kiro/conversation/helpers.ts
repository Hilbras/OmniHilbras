import { KIRO_TOOL_NAME_MAX_LENGTH } from './types.ts';

export function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function trimCodePoints(value: string, limit: number): string {
  return [...value].slice(0, limit).join('');
}

export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function sanitizeName(raw: string, index: number, used: Set<string>): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = trimCodePoints(cleaned || `tool_${index + 1}`, KIRO_TOOL_NAME_MAX_LENGTH);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = `${base.slice(0, KIRO_TOOL_NAME_MAX_LENGTH - tail.length)}${tail}`;
  }
  used.add(candidate);
  return candidate;
}

export function cleanSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'additionalProperties') continue;
    if (key === 'required' && Array.isArray(child) && child.length === 0) continue;
    out[key] = cleanSchema(child);
  }
  return out;
}

export function normalizeRootSchema(schema: unknown): Record<string, unknown> {
  const cleaned = cleanSchema(clone(schema ?? {})) as Record<string, unknown>;
  cleaned.type = 'object';
  if (!cleaned.properties || typeof cleaned.properties !== 'object' || Array.isArray(cleaned.properties)) {
    cleaned.properties = {};
  }
  if (Array.isArray(cleaned.required)) {
    const properties = cleaned.properties as Record<string, unknown>;
    const required = [...new Set(cleaned.required.filter((name) => typeof name === 'string' && name in properties))];
    if (required.length > 0) cleaned.required = required;
    else delete cleaned.required;
  }
  return cleaned;
}
