import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { type ChatTarget, type MapModelRouter, ProviderRequestError } from '@omnihilbras/providers';
import type { VirtualModelTarget } from './virtual-models.ts';

/**
 * Request and target helpers shared by the virtual-model executors (`oh/auto`, the plan/execute pair
 * and the smart combo). They live in one module so every executor asks the same questions about a
 * request — does it need tools, does it carry an image, can this target serve it — instead of each
 * growing its own slightly different copy.
 */

export function retryable(error: unknown): boolean {
  if (!(error instanceof ProviderRequestError)) return true;
  return (
    error.status === 0 ||
    error.status === 401 ||
    error.status === 402 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 408 ||
    error.status === 425 ||
    error.status === 429 ||
    error.status >= 500
  );
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** Flatten a message's content (string or multimodal parts) to text for a digest. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content) {
    const part = record(raw);
    if (!part) continue;
    if (typeof part.text === 'string') parts.push(part.text);
    else if (part.type === 'image_url' || part.type === 'input_image' || part.type === 'image') parts.push('[image]');
    else if (part.type === 'file' || part.type === 'input_file' || part.type === 'document') parts.push('[file]');
  }
  return parts.join('\n');
}

export function hasImagePart(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((raw) => {
    const part = record(raw);
    return part?.type === 'image_url' || part?.type === 'input_image' || part?.type === 'image';
  });
}

export function requestHasImages(request: ChatCompletionRequest): boolean {
  return request.messages.some((message) => hasImagePart((message as { content?: unknown }).content));
}

export function requestHasTools(request: ChatCompletionRequest): boolean {
  return Array.isArray(request.tools) && request.tools.length > 0;
}

/** Rough input size, matching the gateway's own byte/4 estimate. */
export function approximateTokens(request: ChatCompletionRequest): number {
  try {
    return Math.ceil(Buffer.byteLength(JSON.stringify(request.messages), 'utf8') / 4);
  } catch {
    return 0;
  }
}

export function modelEntry(target: ChatTarget): Record<string, unknown> | undefined {
  const meta = target.modelMeta;
  if (!meta) return undefined;
  return record(meta[target.upstreamModel ?? target.model] ?? meta[target.model]);
}

/**
 * Can this target serve the request at all?
 *
 * A brain that picks a text-only model for an image, or a tool-less model for a tool call, has not
 * saved anything — it has produced a failure. Catalog metadata is trusted when it exists; absent
 * metadata is unknown, not a refusal.
 */
export function canServe(target: ChatTarget, request: ChatCompletionRequest): boolean {
  const entry = modelEntry(target);
  if (!entry) return true;
  if (requestHasTools(request)) {
    const supported = Array.isArray(entry.supportedParameters)
      ? entry.supportedParameters.filter((value): value is string => typeof value === 'string')
      : [];
    if (supported.length > 0 && !supported.includes('tools')) return false;
  }
  if (requestHasImages(request)) {
    const modalities = Array.isArray(entry.inputModalities)
      ? entry.inputModalities.filter((value): value is string => typeof value === 'string')
      : [];
    if (modalities.length > 0 && !modalities.includes('image') && !modalities.includes('file')) return false;
  }
  const context = typeof entry.contextLength === 'number' ? entry.contextLength : undefined;
  if (context !== undefined && approximateTokens(request) > context) return false;
  return true;
}

/** Resolve a virtual model's target list into concrete targets, ordered by priority. */
export function resolveTargets(targets: VirtualModelTarget[] | undefined, router: MapModelRouter): ChatTarget[] {
  if (!Array.isArray(targets)) return [];
  return (
    [...targets]
      .filter((target) => target.enabled !== false)
      .sort((a, b) => a.priority - b.priority)
      .map((target) => router.resolve(target.upstreamModelId, { connectionId: target.connectionId }))
      .filter((target): target is ChatTarget => target !== undefined)
      // A router may not delegate to another virtual model: two oh/ ids pointing at each other would
      // recurse forever, and a nested brain would hide a second billable routing call.
      .filter(
        (target) => target.providerId !== 'auto' && target.providerId !== 'phase' && target.providerId !== 'smart',
      )
  );
}

export function isToolContinuation(messages: ChatCompletionRequest['messages']): boolean {
  const last = messages[messages.length - 1] as { role?: unknown } | undefined;
  return last?.role === 'tool';
}

/** The id a virtual-model decision is recorded under (the target's upstream model id). */
export function targetLabel(target: ChatTarget): string {
  return target.upstreamModel ?? target.model;
}
