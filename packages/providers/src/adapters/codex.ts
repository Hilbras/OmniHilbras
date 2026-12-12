import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ToolCall,
  Usage,
} from '@omnihilbras/contract';
import { CODEX_CLIENT_VERSION } from '../auth/codex.ts';
import { toCodexRequest } from '../codex/request.ts';
import { providerFetch } from '../http.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { ProviderRequestError } from './openai-compatible.ts';
import { parseResponsesStream } from './responses.ts';

function sessionIdOf(request: ChatCompletionRequest): string {
  const metadata = request.metadata ?? {};
  const candidate = metadata.session_id ?? metadata.conversation_id ?? metadata.user_id ?? request.user;
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 128);
  return randomUUID();
}

function headersFor(target: ProviderTarget, sessionId: string): Record<string, string> {
  const credential = target.credential;
  return {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...(target.apiKey || credential?.accessToken
      ? { authorization: `Bearer ${credential?.accessToken ?? target.apiKey}` }
      : {}),
    ...(credential?.chatgptAccountId ? { 'ChatGPT-Account-ID': credential.chatgptAccountId } : {}),
    ...target.headers,
    session_id: sessionId,
  };
}

async function post(
  target: ProviderTarget,
  body: Record<string, unknown>,
  sessionId: string,
  signal?: AbortSignal,
): Promise<Response> {
  let refreshed = false;
  while (true) {
    const response = await providerFetch(target.baseUrl, {
      method: 'POST',
      headers: headersFor(target, sessionId),
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
      dispatcher: target.dispatcher,
    });
    if (response.status === 401 && !refreshed && target.refresh && target.credential) {
      refreshed = true;
      const next = await target.refresh(target.credential).catch(() => undefined);
      if (next) {
        target.credential = next;
        continue;
      }
    }
    return response;
  }
}

function asProviderError(target: ProviderTarget, error: unknown): ProviderRequestError {
  if (error instanceof ProviderRequestError) return error;
  return new ProviderRequestError(
    target.providerId,
    502,
    error instanceof Error ? error.message : 'The Codex stream failed.',
  );
}

function aggregate(model: string, chunks: ChatCompletionChunk[]): ChatCompletionResponse {
  let content = '';
  let reasoning = '';
  let finish: ChatCompletionResponse['choices'][number]['finish_reason'] = 'stop';
  let usage: Usage | undefined;
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  for (const chunk of chunks) {
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices[0];
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    if (choice.delta.content) content += choice.delta.content;
    if (choice.delta.reasoning_content) reasoning += choice.delta.reasoning_content;
    for (const delta of choice.delta.tool_calls ?? []) {
      const index = delta.index ?? calls.size;
      const call = calls.get(index) ?? { id: '', name: '', arguments: '' };
      if (delta.id) call.id = delta.id;
      if (delta.function?.name) call.name = delta.function.name;
      if (delta.function?.arguments) call.arguments += delta.function.arguments;
      calls.set(index, call);
    }
  }
  const toolCalls: ToolCall[] = [...calls.values()]
    .filter((call) => call.name)
    .map((call) => ({
      id: call.id || `call_${randomUUID().slice(0, 8)}`,
      type: 'function' as const,
      function: { name: call.name, arguments: call.arguments || '{}' },
    }));
  return {
    id: randomUUID(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: content || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length > 0 ? 'tool_calls' : finish,
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

async function* streamCodex(
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): AsyncIterable<ChatCompletionChunk> {
  // Refresh ahead of expiry; waiting for the 401 costs the first request after an idle hour.
  if (target.credential?.expiresAt && target.refresh) {
    const expiresAt = Date.parse(target.credential.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt - Date.now() < 5 * 60_000) {
      const next = await target.refresh(target.credential).catch(() => undefined);
      if (next) target.credential = next;
    }
  }
  const sessionId = sessionIdOf(request);
  const meta = target.modelMeta?.[upstreamModel];
  const lite = typeof meta?.responsesLite === 'boolean' ? meta.responsesLite : undefined;
  const body = toCodexRequest(request, upstreamModel, {
    sessionId,
    ...(lite === undefined ? {} : { responsesLite: lite }),
  });
  const response = await post(target, body, sessionId, signal);
  if (!response.ok) {
    throw new ProviderRequestError(target.providerId, response.status, await response.text().catch(() => ''));
  }
  if (!response.body) throw new ProviderRequestError(target.providerId, 502, 'Codex returned an empty stream.');
  try {
    yield* parseResponsesStream(response.body, request.model);
  } catch (error) {
    throw asProviderError(target, error);
  }
}

export function createCodexAdapter(id = 'codex'): ProviderAdapter {
  return {
    id,

    async chat(request, target, upstreamModel, signal) {
      const chunks: ChatCompletionChunk[] = [];
      for await (const chunk of streamCodex(request, target, upstreamModel, signal)) chunks.push(chunk);
      return aggregate(request.model, chunks);
    },

    streamChat: streamCodex,
  };
}

/** Exported for tests: the identity constant the manifest and adapter share. */
export const CODE_IDENTITY_VERSION = CODEX_CLIENT_VERSION;
