import { sanitizeToolSchema } from '../tool-schema.ts';

/**
 * Codex's function-schema validator does not implement Unicode property escapes (`\p{...}`) and
 * rejects the whole request when a tool pattern contains one. Strip only those constraints, on the
 * Codex path only; every other provider keeps the schema byte-identical. Surrogate ranges are
 * removed by the shared sanitizer for every wire (its validator cannot compile them either).
 */
const UNICODE_PROPERTY_ESCAPE = /(^|[^\\])(\\\\)*\\[pP]\{/;

export function hasUnicodePropertyEscape(pattern: unknown): boolean {
  return typeof pattern === 'string' && UNICODE_PROPERTY_ESCAPE.test(pattern);
}

function stripNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => stripNode(item));
  if (!node || typeof node !== 'object') return node;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'pattern' && hasUnicodePropertyEscape(value)) continue;
    next[key] = stripNode(value);
  }
  return next;
}

/** Deep-copy with the Codex-incompatible `pattern` values removed. */
export function stripCodexUnsupportedPatterns(schema: Record<string, unknown>): Record<string, unknown> {
  return sanitizeToolSchema(stripNode(schema) as Record<string, unknown>);
}
