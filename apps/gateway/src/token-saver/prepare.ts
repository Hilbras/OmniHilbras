import { createHash } from 'node:crypto';
import type { ChatCompletionRequest, ChatMessage } from '@omnihilbras/contract';
import type { ProviderAdapter } from '@omnihilbras/providers';
import { headroomCompress, type SavableMessage } from '@omnihilbras/token-saver';
import { type CompressionTelemetry, sanitize, type TokenSaverConfig } from './config.ts';
import { headroomUrlAllowed } from './headroom.ts';
import { runPipeline } from './pipeline.ts';
import { pruneSessions, sessions, store, storeSession } from './state.ts';
import { bytesOf, newCompressionTelemetry, recorder } from './telemetry.ts';

type PrepareResult = {
  request: ChatCompletionRequest;
  telemetry: CompressionTelemetry;
};

export function hasMedia(messages: readonly SavableMessage[]): boolean {
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type !== 'text') return true;
    }
  }
  return false;
}

export function isPrefix(previous: readonly SavableMessage[], incoming: readonly SavableMessage[]): boolean {
  if (previous.length > incoming.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (JSON.stringify(previous[index]) !== JSON.stringify(incoming[index])) return false;
  }
  return true;
}

/**
 * A session key derived from the conversation's opening.
 *
 * Coding agents rarely send the conversation header; they just resend the whole history on every
 * tool round. The first two messages identify the conversation without hashing the growing history,
 * so the next round gets the byte-for-byte prefix replay — and with it the provider's prompt cache —
 * with no client change. A two-message opening is the system prompt plus the first user turn; two
 * unrelated conversations that share both are, for caching purposes, the same conversation.
 */
export function autoSessionKey(messages: readonly SavableMessage[]): string | undefined {
  if (messages.length < 2) return undefined;
  const opening = messages.slice(0, 2).map((message) => ({ role: message.role, content: message.content }));
  const digest = createHash('sha256').update(JSON.stringify(opening)).digest('hex').slice(0, 32);
  return `auto:${digest}`;
}

/**
 * The conversation key a client did not send but the request shape implies.
 *
 * Exported for the virtual-model router: a coding agent resends the history on every tool round
 * without a conversation header, and the router must pin the specialist for that loop instead of
 * asking the brain on every tool result. Same opening → same key, deliberately.
 */
export function autoConversationKey(request: ChatCompletionRequest): string | undefined {
  return autoSessionKey(request.messages as SavableMessage[]);
}

export async function prepare(
  request: ChatCompletionRequest,
  config: TokenSaverConfig,
  context: { conversationId?: string; providerId: string; model: string; requestId: string },
): Promise<PrepareResult> {
  const messages = request.messages as SavableMessage[];
  const telemetry = newCompressionTelemetry();
  if (!config.enabled) return { request, telemetry };
  const record = recorder(telemetry);
  store.setLimit(config.ccrLimit);

  const ttlMs = config.session.ttlMinutes * 60_000;
  pruneSessions(ttlMs);
  const sessionKey = config.session.cacheSafe ? (context.conversationId ?? autoSessionKey(messages)) : undefined;

  /*
   * A cache-safe session freezes what the previous turn forwarded: the prefix is replayed
   * byte-for-byte and only the new suffix is compressed. Headroom and the prompt injectors obey the
   * same boundary, or a provider prefix cache would be rewritten on every turn.
   */
  let frozenPrefix: SavableMessage[] = [];
  let body = [...messages];
  let prompts = true;
  if (sessionKey) {
    const previous = sessions.get(sessionKey);
    if (previous && isPrefix(previous.original, messages)) {
      frozenPrefix = previous.forwarded;
      body = messages.slice(previous.original.length);
      prompts = false;
    }
  }

  let processed = runPipeline(body, config, record, { prompts, ccr: store });

  // External Headroom runs on the text that is allowed to change. It is async, so the synchronous
  // pipeline above leaves it to this seam.
  if (config.headroom?.enabled) {
    const before = bytesOf(processed);
    const media = hasMedia(processed);
    if (!headroomUrlAllowed(config.headroom.url, config.headroom.allowRemote)) {
      record('headroom', 'text', 'skipped', { bytesBefore: before, bytesAfter: before, detail: 'URL is not loopback' });
    } else if (media) {
      record('headroom', 'text', 'skipped', { bytesBefore: before, bytesAfter: before, detail: 'media present' });
    } else {
      const result = await headroomCompress(processed, context.model || request.model, {
        url: config.headroom.url,
        timeoutMs: config.headroom.timeoutMs,
        compressUserMessages: config.headroom.compressUserMessages,
      });
      if (result.applied) {
        processed = result.messages;
        record('headroom', 'text', 'ran', {
          tokensSaved: Math.ceil((before - result.bytesAfter) / 4),
          bytesBefore: before,
          bytesAfter: result.bytesAfter,
          ...(result.reportedTokensSaved === undefined ? {} : { detail: `reported ${result.reportedTokensSaved}` }),
        });
      } else {
        record('headroom', 'text', 'skipped', {
          bytesBefore: before,
          bytesAfter: before,
          detail: result.detail ? `${result.reason}: ${result.detail}` : result.reason,
        });
      }
    }
  }

  const forwarded = [...frozenPrefix, ...processed];
  if (sessionKey) {
    storeSession(sessionKey, [...messages], [...forwarded]);
  }

  return {
    request: { ...request, messages: forwarded as ChatMessage[] },
    telemetry,
  };
}

export type TokenSaverOptions = {
  enabled: boolean;
  config: TokenSaverConfig;
  requestId: string;
  providerId: string;
  model: string;
  conversationId?: string;
};

/** Wrap one adapter for one request. `telemetry` is mutable and read by the route when recording usage. */
export function mergeTelemetry(into: CompressionTelemetry, from: CompressionTelemetry): void {
  into.totalTokensSaved += from.totalTokensSaved;
  into.totalBytesSaved += from.totalBytesSaved;
  for (const [id, entry] of Object.entries(from.savers)) {
    const current = into.savers[id];
    if (!current) {
      into.savers[id] = { ...entry };
      continue;
    }
    current.state = entry.state;
    current.tokensSaved += entry.tokensSaved;
    current.bytesBefore += entry.bytesBefore;
    current.bytesAfter += entry.bytesAfter;
    if (entry.detail) current.detail = entry.detail;
  }
}

export function wrapAdapter(
  adapter: ProviderAdapter,
  options: TokenSaverOptions,
  telemetry: CompressionTelemetry,
): ProviderAdapter {
  if (!options.enabled) return adapter;
  const requested = options.config.overrides?.[options.providerId];
  const config = requested ? sanitize(requested, options.config) : options.config;
  return {
    id: adapter.id,
    async chat(request, target, upstreamModel, signal) {
      const prepared = await prepare(request, config, {
        requestId: options.requestId,
        providerId: options.providerId,
        model: options.model,
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      });
      mergeTelemetry(telemetry, prepared.telemetry);
      return adapter.chat(prepared.request, target, upstreamModel, signal);
    },
    async *streamChat(request, target, upstreamModel, signal) {
      const prepared = await prepare(request, config, {
        requestId: options.requestId,
        providerId: options.providerId,
        model: options.model,
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      });
      mergeTelemetry(telemetry, prepared.telemetry);
      yield* adapter.streamChat(prepared.request, target, upstreamModel, signal);
    },
  };
}

export function conversationIdFrom(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(trimmed) ? trimmed : undefined;
}
