import type { ChatCompletionRequest } from '@omnihilbras/contract';
import type { ChatTarget } from '@omnihilbras/providers';
import { modelEntry } from './virtual-shared.ts';

/**
 * Capability-aware candidate ordering for combos.
 *
 * A combo lists its members in priority order, but a text-only model cannot answer a request that
 * carries an image and a model without tool support cannot run an agent loop. Ordering, not
 * filtering: a member that lacks a hard capability is moved behind the ones that have it, never
 * dropped, so the fallback chain stays intact when no listed model states the capability.
 */

export type ComboCapability = 'vision' | 'pdf' | 'audio' | 'video' | 'search';

const HARD_CAPS = new Set<ComboCapability>(['vision', 'pdf', 'audio', 'video']);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function addMime(required: Set<ComboCapability>, mime: unknown): void {
  if (typeof mime !== 'string') return;
  if (mime.startsWith('image/')) required.add('vision');
  else if (mime === 'application/pdf') required.add('pdf');
  else if (mime.startsWith('audio/')) required.add('audio');
  else if (mime.startsWith('video/')) required.add('video');
}

function scanText(required: Set<ComboCapability>, text: string): void {
  if (text.includes('data:image/')) required.add('vision');
  if (text.includes('data:application/pdf')) required.add('pdf');
  if (text.includes('data:audio/')) required.add('audio');
  if (text.includes('data:video/')) required.add('video');
}

function scanPart(required: Set<ComboCapability>, part: Record<string, unknown>): void {
  if (part.type === 'image_url' || part.type === 'image' || part.type === 'input_image') required.add('vision');
  if (part.type === 'input_audio' || part.type === 'audio_url' || part.type === 'audio') required.add('audio');
  if (part.type === 'input_video' || part.type === 'video_url' || part.type === 'video') required.add('video');
  if (part.type === 'file' || part.type === 'document' || part.type === 'input_file') {
    const file = record(part.file);
    const source = record(part.source);
    let mime: string | undefined;
    if (typeof file?.file_data === 'string') mime = file.file_data.match(/^data:([^;,]+)/)?.[1];
    else if (typeof source?.media_type === 'string') mime = source.media_type;
    else if (typeof source?.data === 'string') mime = source.data.match(/^data:([^;,]+)/)?.[1];
    if (mime) addMime(required, mime);
    else required.add('pdf');
  }
  if (typeof part.text === 'string') scanText(required, part.text);
  if (typeof part.inlineData === 'object' && part.inlineData !== null) {
    addMime(required, record(part.inlineData)?.mimeType);
  }
  if (typeof part.fileData === 'object' && part.fileData !== null) {
    addMime(required, record(part.fileData)?.mimeType);
  }
}

function scanMessage(required: Set<ComboCapability>, message: Record<string, unknown>): void {
  if (Array.isArray(message.images) && message.images.length > 0) required.add('vision');
  if (message.image_url || message.image) required.add('vision');
  if (message.audio_url || message.audio) required.add('audio');
  if (typeof message.content === 'string') scanText(required, message.content);
  if (Array.isArray(message.content)) {
    for (const raw of message.content) {
      const part = record(raw);
      if (part) scanPart(required, part);
    }
  }
  for (const key of ['experimental_attachments', 'attachments']) {
    const attachments = message[key];
    if (!Array.isArray(attachments)) continue;
    for (const raw of attachments) {
      const attachment = record(raw);
      if (!attachment) continue;
      const mime = attachment.contentType ?? attachment.mediaType;
      if (typeof mime === 'string') addMime(required, mime);
      else if (attachment.url || attachment.data) required.add('vision');
    }
  }
}

/**
 * Capabilities the current turn needs. Modalities are read from the trailing user run only (history
 * media must not pin the combo to a vision model), and `search` comes from a search tool.
 */
export function detectRequiredCapabilities(request: ChatCompletionRequest): Set<ComboCapability> {
  const required = new Set<ComboCapability>();
  const messages = request.messages as Array<Record<string, unknown>>;
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'assistant') {
      start = index + 1;
      break;
    }
  }
  for (const message of messages.slice(start)) {
    if (message?.role !== 'user') continue;
    scanMessage(required, message);
  }
  for (const tool of request.tools ?? []) {
    const name = typeof tool.function?.name === 'string' ? tool.function.name : '';
    if (/(?:^|_)(?:web_?search|search|browse)(?:$|_)/i.test(name)) required.add('search');
  }
  return required;
}

function satisfies(target: ChatTarget, capability: ComboCapability): boolean {
  const entry = modelEntry(target);
  if (!entry) return false;
  if (capability === 'search') {
    if (entry.search === true) return true;
    const supported = Array.isArray(entry.supportedParameters) ? entry.supportedParameters : [];
    return supported.includes('web_search') || supported.includes('search') || supported.includes('search_preview');
  }
  const modalities = Array.isArray(entry.inputModalities)
    ? entry.inputModalities.filter((value): value is string => typeof value === 'string')
    : [];
  if (capability === 'vision') return modalities.includes('image');
  if (capability === 'pdf') return modalities.includes('file') || modalities.includes('pdf');
  return modalities.includes(capability);
}

/**
 * Stable sort: tier 0 satisfies every hard and soft capability, tier 1 every hard one, tier 2 the
 * rest. The input order is the tie-breaker, and no target is ever removed.
 */
export function reorderByCapabilities(
  candidates: readonly ChatTarget[],
  required: ReadonlySet<ComboCapability>,
): ChatTarget[] {
  if (required.size === 0 || candidates.length <= 1) return [...candidates];
  const hard = [...required].filter((capability) => HARD_CAPS.has(capability));
  const soft = [...required].filter((capability) => !HARD_CAPS.has(capability));
  const tierOf = (target: ChatTarget): number => {
    if (!hard.every((capability) => satisfies(target, capability))) return 2;
    return soft.every((capability) => satisfies(target, capability)) ? 0 : 1;
  };
  return candidates
    .map((target, index) => ({ target, index, tier: tierOf(target) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map((entry) => entry.target);
}

/** Whether the catalog explicitly states this model has no tool support. Unknown is allowed. */
export function statesNoTools(target: ChatTarget): boolean {
  const entry = modelEntry(target);
  if (!entry) return false;
  const supported = Array.isArray(entry.supportedParameters)
    ? entry.supportedParameters.filter((value): value is string => typeof value === 'string')
    : [];
  return supported.length > 0 && !supported.includes('tools');
}
