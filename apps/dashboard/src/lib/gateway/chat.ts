import { desktopBridge, type OmniBridge } from '../electronBridge';
import type { GatewayModelTestResult } from './core.ts';
import {
  gatewayAuthHeaders,
  gatewayBaseUrl,
  gatewayDeviceToken,
  isRecord,
  maxSseBufferChars,
  noteGatewayReachability,
  requestJson,
} from './core.ts';

export const MODEL_TEST_MAX_TOKENS = 1024;

/** A tool call is a real answer even with no text, so it must not read as empty. */
function hasToolCalls(message: Record<string, unknown>) {
  return Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
}

/**
 * Reasoning output, under any of the field names providers use for it. Its
 * presence proves the model generated tokens, which is all a connectivity probe
 * needs to know.
 */
function readReasoning(message: Record<string, unknown>): string {
  for (const field of ['reasoning', 'reasoning_content', 'thinking', 'thinking_content']) {
    const value = message[field];
    if (typeof value === 'string' && value.trim()) return value;
    if (Array.isArray(value) && value.length > 0) return JSON.stringify(value);
  }
  return '';
}

export type GatewayChatMessage = { role: 'user' | 'assistant'; content: string };

export type GatewayChatTurn = {
  content: string;
  provider: string;
  model: string;
  latencyMs: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /**
   * Whether the answer actually arrived in pieces.
   *
   * False for providers that cannot stream — DeepSeek Web, and any other adapter declaring
   * `streaming: false`. The gateway answers such a request `501 NOT_SUPPORTED`, and the panel
   * retries it as one request rather than showing the user a refusal: the provider works, it
   * just cannot do it in a stream, and "this model cannot be tested here" would be wrong.
   */
  streamed: boolean;
};

/**
 * One streamed turn through `/v1/chat/completions`.
 *
 * Streaming, not a single JSON body, because a chat that shows nothing for eight seconds and
 * then prints the whole answer is not a chat — and on the providers page, where the whole
 * point is comparing models, the wait *is* the observation. The caller gets deltas as they
 * arrive and can stop mid-answer.
 *
 * Errors are raised as `Error` carrying the gateway's own message. That is deliberate: the
 * alternative is a panel that says "something went wrong" while the model above it was
 * refused for a specific, actionable reason.
 */
export async function streamGatewayChat(
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number; stream?: boolean },
  onDelta: (delta: string, accumulated: string) => void,
  signal?: AbortSignal,
): Promise<GatewayChatTurn> {
  if (!gatewayBaseUrl) throw new Error('Gateway URL must target a loopback address.');
  const bridge = desktopBridge();
  if (bridge) return streamGatewayChatViaBridge(bridge, request, onDelta, signal);
  if (request.stream === false) {
    return sendWithoutStreaming(request, onDelta, signal, Date.now());
  }
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(`${gatewayBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...gatewayAuthHeaders(),
        'x-omnihilbras-provider': request.providerId,
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens ?? 2048,
        stream: true,
      }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) noteGatewayReachability(false);
    throw error;
  }
  noteGatewayReachability(true);

  if (!response.ok) {
    // The gateway routes errors as JSON, and the message inside is the provider's reason.
    const text = await response.text().catch(() => '');
    let code = '';
    let message = `The gateway refused this request with ${response.status}.`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string; code?: string } };
      if (parsed.error?.message) message = parsed.error.message;
      code = parsed.error?.code ?? '';
    } catch {
      if (text.trim()) message = text.trim().slice(0, 400);
    }
    // A provider that cannot stream is not a provider that cannot answer. Send the same turn
    // as one request so the panel still works against it, and report `streamed: false` so the
    // user is told the answer arrived at once rather than being left waiting on deltas.
    if (code === 'NOT_SUPPORTED') {
      return sendWithoutStreaming(request, onDelta, signal, startedAt);
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error('The gateway returned no response body to stream from.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const state: SseState = { content: '', provider: request.providerId, model: request.model };

  // SSE frames are separated by a blank line, and a frame can be split across reads, so the
  // tail is carried over rather than parsed per chunk.
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > maxSseBufferChars) throw new Error('The stream sent a frame the dashboard will not buffer.');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      consumeSseFrame(frame, state, onDelta);
      boundary = buffer.indexOf('\n\n');
    }
  }
  return {
    content: state.content,
    provider: state.provider,
    model: state.model,
    latencyMs: Date.now() - startedAt,
    streamed: true,
    ...(state.usage ? { usage: state.usage } : {}),
  };
}

function safeErrorPayload(payload: string) {
  try {
    const parsed = JSON.parse(payload) as { error?: { message?: string } };
    return parsed.error?.message ?? 'The stream failed partway through.';
  } catch {
    return 'The stream failed partway through.';
  }
}

type SseState = {
  content: string;
  provider: string;
  model: string;
  usage?: GatewayChatTurn['usage'];
};

/** One SSE frame from the chat stream, applied to the running state. Shared by both transports. */
function consumeSseFrame(frame: string, state: SseState, onDelta: (delta: string, accumulated: string) => void) {
  const dataLine = frame.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  const payload = dataLine.slice(5).trim();
  if (payload === '[DONE]') return;
  // A stream that fails mid-answer reports it as an event, not a status code — by then the 200 is
  // long gone, so this is the only place the reason can come from.
  if (frame.includes('event: error')) throw new Error(safeErrorPayload(payload));

  let parsed: {
    choices?: Array<{ delta?: { content?: string } }>;
    provider?: string;
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return;
  }
  if (parsed.provider) state.provider = parsed.provider;
  if (parsed.model) state.model = parsed.model;
  if (parsed.usage) {
    state.usage = {
      promptTokens: parsed.usage.prompt_tokens ?? 0,
      completionTokens: parsed.usage.completion_tokens ?? 0,
      totalTokens: parsed.usage.total_tokens ?? 0,
    };
  }
  const delta = parsed.choices?.[0]?.delta?.content;
  if (delta) {
    state.content += delta;
    onDelta(delta, state.content);
  }
}

/**
 * The same streaming turn through the desktop bridge.
 *
 * The renderer cannot open a cross-origin SSE connection under `app://`, and the token must not be in
 * the page. Main sends decoded text chunks over IPC; this keeps the one SSE parser above.
 */
async function streamGatewayChatViaBridge(
  bridge: OmniBridge,
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number },
  onDelta: (delta: string, accumulated: string) => void,
  signal?: AbortSignal,
): Promise<GatewayChatTurn> {
  const startedAt = Date.now();
  const state: SseState = { content: '', provider: request.providerId, model: request.model };
  let buffer = '';
  let wake: (() => void) | undefined;
  let ended = false;
  let failure: Error | undefined;

  const cancel = bridge.gateway.streamChat(
    '/v1/chat/completions',
    {
      headers: { 'x-omnihilbras-provider': request.providerId },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens ?? 2048,
        stream: true,
      }),
    },
    {
      onChunk: (text) => {
        buffer += text;
        try {
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            consumeSseFrame(frame, state, onDelta);
            boundary = buffer.indexOf('\n\n');
          }
        } catch (error) {
          failure = error instanceof Error ? error : new Error('The stream failed.');
          ended = true;
          cancel();
        }
        wake?.();
        wake = undefined;
      },
      onEnd: () => {
        ended = true;
        wake?.();
        wake = undefined;
      },
      onError: (error) => {
        failure = error;
        ended = true;
        wake?.();
        wake = undefined;
      },
    },
  );

  const abort = () => {
    failure = new DOMException('Stopped.', 'AbortError');
    ended = true;
    cancel();
    wake?.();
    wake = undefined;
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (!ended || buffer.includes('\n\n')) {
      if (!ended)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      const boundary = buffer.indexOf('\n\n');
      if (boundary === -1) continue;
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      consumeSseFrame(frame, state, onDelta);
    }
    if (failure) throw failure;
  } finally {
    signal?.removeEventListener('abort', abort);
    cancel();
  }
  return {
    content: state.content,
    provider: state.provider,
    model: state.model,
    latencyMs: Date.now() - startedAt,
    streamed: true,
    ...(state.usage ? { usage: state.usage } : {}),
  };
}

/**
 * The same turn, asked for in one piece.
 *
 * Used only when the gateway refuses to stream a provider that works. The content is still
 * handed to `onDelta` so the transcript renders identically — the caller does not need two
 * code paths for "the answer is on screen".
 */
async function sendWithoutStreaming(
  request: { providerId: string; model: string; messages: GatewayChatMessage[]; maxTokens?: number },
  onDelta: (delta: string, accumulated: string) => void,
  signal: AbortSignal | undefined,
  startedAt: number,
): Promise<GatewayChatTurn> {
  const response = await fetch(`${gatewayBaseUrl}/v1/chat/completions`, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...gatewayAuthHeaders(),
      'x-omnihilbras-provider': request.providerId,
    },
    body: JSON.stringify({
      model: request.model,
      messages: request.messages,
      max_tokens: request.maxTokens ?? 2048,
      stream: false,
    }),
    ...(signal ? { signal } : {}),
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `The gateway refused this request with ${response.status}.`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      if (text.trim()) message = text.trim().slice(0, 400);
    }
    throw new Error(message);
  }
  const body = JSON.parse(text) as {
    provider?: string;
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = body.choices?.[0]?.message?.content ?? '';
  if (content) onDelta(content, content);
  return {
    content,
    provider: body.provider ?? request.providerId,
    model: body.model ?? request.model,
    latencyMs: Date.now() - startedAt,
    streamed: false,
    ...(body.usage
      ? {
          usage: {
            promptTokens: body.usage.prompt_tokens ?? 0,
            completionTokens: body.usage.completion_tokens ?? 0,
            totalTokens: body.usage.total_tokens ?? 0,
          },
        }
      : {}),
  };
}

/** A model that is currently cooling (a degraded cluster or an account cooldown). */
export interface GatewayModelCooling {
  model: string;
  providerId?: string;
  connectionId?: string;
  reason: 'degraded' | 'cooldown';
  until: string;
}

/** Which models are cooling down right now, so the dashboard can badge them. */
export async function getModelAvailability(signal?: AbortSignal): Promise<GatewayModelCooling[]> {
  const body = await requestJson<{ object: 'availability'; cooling: GatewayModelCooling[] }>(
    '/v1/models/availability',
    { signal },
  );
  return body.cooling;
}

/**
 * Sends one tiny turn to prove a model answers.
 *
 * `connectionId` names the **account** to spend, and it is not optional decoration: without it the
 * request carries only the provider, so it is routed to whichever account the resolver reaches first.
 * A provider with two accounts then tested the first one every time — the button on account B's row
 * spent account A, and when A was out of quota the failure was reported against B. The gateway has
 * honoured `x-omnihilbras-connection` all along; this caller simply never sent it.
 */
export async function testGatewayModel(
  providerId: string,
  model: string,
  options?: AbortSignal | { signal?: AbortSignal; maxTokens?: number; connectionId?: string },
) {
  const signal = options instanceof AbortSignal ? options : options?.signal;
  const connectionId = options instanceof AbortSignal ? undefined : options?.connectionId;
  const maxTokens =
    options instanceof AbortSignal ? MODEL_TEST_MAX_TOKENS : (options?.maxTokens ?? MODEL_TEST_MAX_TOKENS);
  const startedAt = Date.now();
  const body = await requestJson<unknown>('/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-omnihilbras-provider': providerId,
      ...(connectionId ? { 'x-omnihilbras-connection': connectionId } : {}),
    },
    body: JSON.stringify({
      model,
      // Deliberately trivial. The probe measures whether the model answers, not
      // what it can write, and a longer prompt only adds tokens to reason about.
      messages: [{ role: 'user', content: 'hi' }],
      // Large enough for a reasoning model to finish thinking and still answer.
      // At 16 tokens several models spent the whole budget on hidden reasoning
      // and returned nothing at all, which read as a pass.
      max_tokens: maxTokens,
      stream: false,
    }),
    ...(signal ? { signal } : {}),
  });
  if (!isRecord(body) || body.object !== 'chat.completion' || !Array.isArray(body.choices)) {
    throw new Error('The gateway returned an invalid model test response.');
  }
  const choice = body.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message))
    throw new Error('The gateway returned an invalid model test response.');
  const content = choice.message.content;
  const text = typeof content === 'string' ? content.trim() : '';
  const reasoning = readReasoning(choice.message);
  const truncated = choice.finish_reason === 'length';

  // A reasoning model that spends the whole budget thinking and emits no text has
  // still proved the connection works. Reporting that as a failure is what made
  // working models look broken here while they behaved in other clients.
  if (!text && reasoning) {
    return {
      model: typeof body.model === 'string' ? body.model : model,
      provider: typeof body.provider === 'string' ? body.provider : providerId,
      content: '',
      finishReason: 'length',
      note: 'Reasoning-only reply — the model answered, using its whole budget to think.',
      latencyMs: Math.max(0, Date.now() - startedAt),
    } satisfies GatewayModelTestResult;
  }

  // A response with no visible text and no reasoning is not a working model,
  // however well formed the envelope is.
  if (!text && !hasToolCalls(choice.message)) {
    if (truncated && maxTokens < MODEL_TEST_MAX_TOKENS * 2) {
      return testGatewayModel(providerId, model, { ...(signal ? { signal } : {}), maxTokens: maxTokens * 2 });
    }
    throw new Error(
      truncated ? 'The model produced no output within the test budget.' : 'The model returned an empty response.',
    );
  }
  return {
    model: typeof body.model === 'string' ? body.model : model,
    provider: typeof body.provider === 'string' ? body.provider : providerId,
    content: typeof content === 'string' ? content : '',
    ...(typeof choice.finish_reason === 'string' ? { finishReason: choice.finish_reason } : {}),
    latencyMs: Math.max(0, Date.now() - startedAt),
  } satisfies GatewayModelTestResult;
}

export type GatewayVirtualModelProbe = {
  /** The provider that answered. */
  provider: string;
  /** The account that answered, when the gateway named one. Absent is never invented. */
  connection?: string;
  /** The upstream model that answered — not the `oh/` id that was asked for. */
  model: string;
  /** For an oh/auto turn: the specialist role the brain chose. */
  role?: string;
  /** For a plan/execute virtual model: the phase that answered. */
  phase?: 'plan' | 'execute';
  /** For an oh/auto turn: the virtual model id that routed it. */
  virtualModel?: string;
  /** Whether the member actually produced a turn: text, reasoning, or a tool call. */
  ok: boolean;
  latencyMs: number;
  content: string;
  /** Said when the member answered without visible text (a reasoning-only reply, or an empty body). */
  note?: string;
};

/**
 * Runs **the combo's own routing**: one tiny turn to `oh/<id>`, with no provider and no account pinned.
 *
 * That is the difference between this and `testGatewayModel`, which names an account to spend. Here the
 * combo decides, and the reply's `provider`/`connection`/`model` are the gateway's own report of which member
 * answered — the only honest way to show routing working, since a page that picked a member itself would be
 * testing the page. A real turn is spent (a few tokens) and billed to whichever member answers.
 */
export async function testGatewayVirtualModel(
  model: string,
  options?: { signal?: AbortSignal; maxTokens?: number },
): Promise<GatewayVirtualModelProbe> {
  const startedAt = Date.now();
  const maxTokens = options?.maxTokens ?? MODEL_TEST_MAX_TOKENS;
  const body = await requestJson<unknown>('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: maxTokens,
      stream: false,
    }),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!isRecord(body) || body.object !== 'chat.completion' || !Array.isArray(body.choices)) {
    throw new Error('The gateway returned an invalid model test response.');
  }
  const choice = body.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message))
    throw new Error('The gateway returned an invalid model test response.');
  const content = typeof choice.message.content === 'string' ? choice.message.content.trim() : '';
  const reasoning = readReasoning(choice.message);
  const ok = Boolean(content) || Boolean(reasoning) || hasToolCalls(choice.message);
  return {
    provider: typeof body.provider === 'string' ? body.provider : '',
    ...(typeof body.connection === 'string' ? { connection: body.connection } : {}),
    model: typeof body.model === 'string' ? body.model : model,
    ...(typeof body.role === 'string' ? { role: body.role } : {}),
    ...(body.phase === 'plan' || body.phase === 'execute' ? { phase: body.phase } : {}),
    ...(typeof body.virtual_model === 'string' ? { virtualModel: body.virtual_model } : {}),
    ok,
    latencyMs: Math.max(0, Date.now() - startedAt),
    content,
    ...(!ok
      ? {
          note:
            choice.finish_reason === 'length'
              ? 'The member spent the whole test budget without producing anything.'
              : 'The member answered with an empty body.',
        }
      : !content
        ? { note: 'Reasoning-only reply — the member answered, using its whole budget to think.' }
        : {}),
  };
}
