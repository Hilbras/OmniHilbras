import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { sanitizeToolSchema } from '../../tool-schema.ts';
import { normalizeRootSchema, sanitizeName, trimCodePoints } from './helpers.ts';
import { KIRO_TOOL_DESCRIPTION_MAX_LENGTH, type KiroToolSpec } from './types.ts';

/** Accept both OpenAI (`function.parameters`) and Claude (`input_schema`) tool definitions. */
export function normalizeKiroToolSpecs(tools: ChatCompletionRequest['tools']): {
  specs: KiroToolSpec[];
  nameMap: Map<string, string>;
} {
  const specs: KiroToolSpec[] = [];
  const nameMap = new Map<string, string>();
  const used = new Set<string>();
  for (const [index, tool] of (tools ?? []).entries()) {
    const source = tool as unknown as {
      function?: { name?: string; description?: string; parameters?: unknown };
      name?: string;
      description?: string;
      input_schema?: unknown;
      parameters?: unknown;
    };
    const rawName = source.function?.name ?? source.name;
    if (typeof rawName !== 'string' || !rawName.trim()) continue;
    if (nameMap.has(rawName)) continue;
    const name = sanitizeName(rawName, index, used);
    nameMap.set(rawName, name);
    const description = trimCodePoints(
      String(source.function?.description ?? source.description ?? `Tool: ${rawName}`),
      KIRO_TOOL_DESCRIPTION_MAX_LENGTH,
    );
    specs.push({
      toolSpecification: {
        name,
        description,
        inputSchema: {
          json: sanitizeToolSchema(
            normalizeRootSchema(source.function?.parameters ?? source.parameters ?? source.input_schema),
          ),
        },
      },
    });
  }
  return { specs, nameMap };
}
