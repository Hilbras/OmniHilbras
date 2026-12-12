/**
 * Tool schemas travel from the client (or an MCP server) to a provider's JSON-Schema validator.
 *
 * Some validators compile `pattern` with a Rust regex engine, which cannot represent surrogate code
 * points; a schema like `^[^\uD800-\uDFFF]*$` — the standard "no lone surrogates" check REA's MCP
 * tools use — is rejected as "not a regex" and takes the whole request down with it. The pattern is
 * advisory anyway (models are told the constraint and servers still validate), so only that keyword
 * is removed from the forwarded copy. The tool itself, its properties and its required list are
 * untouched, and a schema with no surrogate range is forwarded byte-identical.
 */
function containsSurrogate(pattern: string): boolean {
  for (const character of pattern) {
    const code = character.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdfff) return true;
  }
  for (const match of pattern.matchAll(/\\u([0-9a-fA-F]{4})/g)) {
    const code = Number.parseInt(match[1] ?? '', 16);
    if (code >= 0xd800 && code <= 0xdfff) return true;
  }
  return false;
}

function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'pattern' && typeof child === 'string' && containsSurrogate(child)) continue;
    out[key] = clean(child);
  }
  return out;
}

/** A deep copy with surrogate-range `pattern` values removed. Other values are unchanged. */
export function sanitizeToolSchema<T extends object>(schema: T): T {
  return clean(schema) as T;
}

/** The parameter object of one function tool, sanitized; `undefined` stays `undefined`. */
export function sanitizeToolParameters(parameters: unknown): Record<string, unknown> | undefined {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return undefined;
  return sanitizeToolSchema(parameters as Record<string, unknown>);
}

/** Chat-completions tool definitions, sanitized for forwarding. */
export function sanitizeChatTools<T extends { function?: { parameters?: unknown } }>(tools: readonly T[]): T[] {
  return tools.map((tool) => {
    const parameters = sanitizeToolParameters(tool.function?.parameters);
    if (!parameters) return tool;
    return { ...tool, function: { ...tool.function, parameters } };
  });
}
