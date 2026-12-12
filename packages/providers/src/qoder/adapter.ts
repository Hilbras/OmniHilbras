import { createHash, randomUUID } from 'node:crypto';
import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse } from '@omnihilbras/contract';
import { ProviderRequestError } from '../adapters/openai-compatible.ts';
import { providerFetch } from '../http.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { cosyHeaders } from './cosy.ts';
import { qoderEncodeBody } from './encoding.ts';

const OPENAPI = 'https://openapi.qoder.sh';
const CHAT_BASE = 'https://api2.qoder.sh';
const CHAT_URL = `${CHAT_BASE}/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`;
const MODEL_LIST = `${CHAT_BASE}/algo/api/v2/model/list`;

const MODEL_NAMES: Record<string, string> = {
  auto: 'Auto',
  ultimate: 'Ultimate',
  performance: 'Performance',
  efficient: 'Efficient',
  lite: 'Lite',
  qmodel_38max: 'Qwen3.8-Max',
  qmodel_latest: 'Qwen3.7-Max',
  qmodel: 'Qwen3.7-Plus',
  qfmodel: 'Qwen3.8-Flash',
  kmodel_latest: 'Kimi-K3',
  kmodel: 'Kimi-K2.7-Code',
  gmodel: 'GLM-5.3',
  gfmodel: 'GLM-5.3-Flash',
  dmodel: 'DeepSeek-V4-Pro',
  dfmodel: 'DeepSeek-V4-Flash',
  mmodel: 'MiniMax-M3',
  smodel: 'Sonus',
  cmodel: 'Cantus',
};

type QoderCredentials = {
  token: string;
  userId: string;
  expiresAt: number;
};

type Catalog = {
  expiresAt: number;
  configs: Record<string, Record<string, unknown>>;
};

const credentialsCache = new Map<string, QoderCredentials>();
const catalogCache = new Map<string, Catalog>();

function staticConfig(key: string): Record<string, unknown> {
  return {
    key,
    model: '',
    display_name: MODEL_NAMES[key] ?? key,
    format: 'openai',
    source: 'system',
    url: '',
    is_vl: key === 'smodel' || key === 'cmodel',
    is_reasoning: true,
    max_input_tokens: 131072,
    max_output_tokens: 16384,
  };
}

async function resolveCredentials(pat: string, signal?: AbortSignal): Promise<QoderCredentials> {
  const cached = credentialsCache.get(pat);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached;
  const response = await providerFetch(`${OPENAPI}/api/v1/jobToken/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'qodercli/1.0.0' },
    body: JSON.stringify({ personal_token: pat }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new ProviderRequestError('qoder', response.status, await response.text());
  const body = (await response.json()) as { token?: string; expires_at?: string; expires_in?: number };
  if (!body.token) throw new ProviderRequestError('qoder', 502, 'Qoder returned no job token for this PAT.');
  let expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  if (typeof body.expires_at === 'string') {
    const parsed = Date.parse(body.expires_at);
    if (Number.isFinite(parsed)) expiresAt = parsed;
  } else if (typeof body.expires_in === 'number' && body.expires_in > 0) {
    expiresAt = Date.now() + body.expires_in * 1000;
  }
  let userId = '';
  try {
    const info = await providerFetch(`${OPENAPI}/api/v1/userinfo`, {
      headers: { authorization: `Bearer ${body.token}`, accept: 'application/json', 'user-agent': 'qodercli/1.0.0' },
      ...(signal ? { signal } : {}),
    });
    if (info.ok) {
      const profile = (await info.json()) as { id?: string; userId?: string; user_id?: string };
      userId = profile.id ?? profile.userId ?? profile.user_id ?? '';
    }
  } catch {
    // The chat signature needs a user id; an empty one becomes a clear 401 below.
  }
  if (!userId) throw new ProviderRequestError('qoder', 401, 'Qoder did not return a user id for this PAT.');
  const credentials = { token: body.token, userId, expiresAt };
  credentialsCache.set(pat, credentials);
  return credentials;
}

async function catalogFor(
  pat: string,
  credentials: QoderCredentials,
  target: ProviderTarget,
  signal?: AbortSignal,
): Promise<Catalog> {
  const cached = catalogCache.get(pat);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const headers = {
    accept: 'application/json',
    'accept-encoding': 'identity',
    ...cosyHeaders(Buffer.alloc(0), MODEL_LIST, { userId: credentials.userId, authToken: credentials.token }),
  };
  const response = await providerFetch(MODEL_LIST, {
    headers,
    ...(signal ? { signal } : {}),
    ...(target.dispatcher ? { dispatcher: target.dispatcher } : {}),
  });
  if (!response.ok) throw new ProviderRequestError('qoder', response.status, await response.text());
  const body = (await response.json()) as { chat?: unknown };
  const configs: Record<string, Record<string, unknown>> = {};
  if (Array.isArray(body.chat)) {
    for (const entry of body.chat) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const key = typeof record.key === 'string' ? record.key : '';
      if (key) configs[key] = record;
    }
  }
  if (Object.keys(configs).length === 0)
    throw new ProviderRequestError('qoder', 502, 'Qoder returned an empty model catalog.');
  const catalog = { expiresAt: Date.now() + 60 * 60 * 1000, configs };
  catalogCache.set(pat, catalog);
  return catalog;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    if (part && typeof part === 'object') {
      const record = part as Record<string, unknown>;
      if (typeof record.text === 'string') text += record.text;
    }
  }
  return text;
}

function buildPayload(
  request: ChatCompletionRequest,
  model: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const system: string[] = [];
  const messages: Array<Record<string, unknown>> = [];
  for (const message of request.messages) {
    if (message.role === 'system') {
      const text = textOf(message.content);
      if (text) system.push(text);
      continue;
    }
    messages.push({
      role: message.role,
      content: textOf(message.content),
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
    });
  }
  let lastUser = '';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') {
      lastUser = String(messages[index]?.content ?? '');
      break;
    }
  }
  const requestId = randomUUID();
  const recordId = createHash('sha256')
    .update(`${model}${JSON.stringify(request.messages)}`)
    .digest('hex')
    .slice(0, 16);
  const maxTokens = Math.min(Number(config.max_output_tokens) || 16_384, request.max_tokens ?? 32_768);
  return {
    request_id: requestId,
    request_set_id: recordId,
    chat_record_id: recordId,
    session_id: createHash('sha256').update(`qoder-session${model}`).digest('hex').slice(0, 16),
    stream: true,
    chat_task: 'FREE_INPUT',
    is_reply: true,
    is_retry: false,
    source: 1,
    version: '3',
    session_type: 'qodercli',
    agent_id: 'agent_common',
    task_id: 'common',
    code_language: '',
    chat_prompt: '',
    image_urls: null,
    aliyun_user_type: '',
    system: system.join(' '),
    messages,
    tools: Array.isArray(request.tools) ? request.tools : [],
    parameters: { max_tokens: maxTokens },
    chat_context: {
      chatPrompt: '',
      imageUrls: null,
      extra: { context: [], modelConfig: { key: model, is_reasoning: true }, originalContent: lastUser },
      features: [],
      text: lastUser,
    },
    model_config: config,
    business: {
      product: 'cli',
      version: '1.0.0',
      type: 'agent',
      stage: 'start',
      id: randomUUID(),
      name: lastUser.slice(0, 30),
      begin_at: Date.now(),
    },
  };
}

function unwrap(raw: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.statusCodeValue === 'number' && typeof record.body === 'string') {
    if (record.statusCodeValue !== 200) throw new ProviderRequestError('qoder', 502, record.body);
    const body = record.body.trim();
    if (!body || body === '[DONE]') return undefined;
    try {
      value = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  const inner = value as Record<string, unknown>;
  if (inner.error) throw new ProviderRequestError('qoder', 502, JSON.stringify(inner.error));
  return inner;
}

async function* streamChat(
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): AsyncIterable<ChatCompletionChunk> {
  const pat = target.apiKey ?? target.credential?.accessToken;
  if (!pat) throw new ProviderRequestError('qoder', 401, 'A Qoder personal access token is required.');
  const credentials = await resolveCredentials(pat, signal);
  const catalog = await catalogFor(pat, credentials, target, signal);
  const model = upstreamModel.replace(/^qoder\//, '');
  const config = catalog.configs[model] ?? staticConfig(model);
  const payload = buildPayload(request, model, config);
  const encoded = Buffer.from(qoderEncodeBody(JSON.stringify(payload)), 'latin1');
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'cache-control': 'no-cache',
    'accept-encoding': 'identity',
    'x-model-key': model,
    'x-model-source': typeof config.source === 'string' ? config.source : 'system',
    ...cosyHeaders(encoded, CHAT_URL, {
      userId: credentials.userId,
      authToken: credentials.token,
      name: '',
      email: '',
    }),
  };
  const response = await providerFetch(CHAT_URL, {
    method: 'POST',
    headers,
    body: encoded,
    ...(signal ? { signal } : {}),
    ...(target.dispatcher ? { dispatcher: target.dispatcher } : {}),
  });
  if (!response.ok) throw new ProviderRequestError('qoder', response.status, await response.text());
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderRequestError('qoder', 502, 'Qoder returned an empty stream.');
  const decoder = new TextDecoder();
  let buffer = '';
  const created = Math.floor(Date.now() / 1000);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(String.fromCharCode(10));
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const raw = trimmed.slice(5).trim();
      if (raw === '[DONE]') return;
      const inner = unwrap(raw);
      if (!inner || !Array.isArray(inner.choices)) continue;
      yield {
        id: typeof inner.id === 'string' ? inner.id : randomUUID(),
        object: 'chat.completion.chunk',
        created,
        model: request.model,
        choices: inner.choices.map((choice, index) => {
          const record = choice && typeof choice === 'object' ? (choice as Record<string, unknown>) : {};
          const delta =
            record.delta && typeof record.delta === 'object'
              ? (record.delta as Record<string, unknown>)
              : record.message && typeof record.message === 'object'
                ? (record.message as Record<string, unknown>)
                : {};
          return {
            index: typeof record.index === 'number' ? record.index : index,
            delta: delta as never,
            finish_reason: (record.finish_reason as never) ?? null,
          };
        }),
        ...(inner.usage && typeof inner.usage === 'object' ? { usage: inner.usage as never } : {}),
      };
    }
  }
}

export function createQoderAdapter(): ProviderAdapter {
  return {
    id: 'qoder',
    async chat(request, target, upstreamModel, signal) {
      let id: string = randomUUID();
      let content = '';
      let reasoning = '';
      let finish: 'stop' | 'length' | 'tool_calls' | 'content_filter' = 'stop';
      const calls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
      for await (const chunk of streamChat(request, target, upstreamModel, signal)) {
        id = chunk.id;
        const choice = chunk.choices[0];
        if (!choice) continue;
        const delta = choice.delta as {
          content?: string;
          reasoning_content?: string;
          tool_calls?: Array<Record<string, unknown>>;
        };
        if (typeof delta.content === 'string') content += delta.content;
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
        if (Array.isArray(delta.tool_calls)) {
          for (const partial of delta.tool_calls) {
            const index = typeof partial.index === 'number' ? partial.index : 0;
            const existing = calls.get(index) ?? {
              id: '',
              type: 'function' as const,
              function: { name: '', arguments: '' },
            };
            if (typeof partial.id === 'string') existing.id = partial.id;
            const fn =
              partial.function && typeof partial.function === 'object'
                ? (partial.function as Record<string, unknown>)
                : {};
            if (typeof fn.name === 'string') existing.function.name += fn.name;
            if (typeof fn.arguments === 'string') existing.function.arguments += fn.arguments;
            calls.set(index, existing);
          }
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
      const toolCalls = [...calls.values()].filter((call) => call.function.name);
      return {
        id,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: request.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: content || null,
              ...(reasoning ? { reasoning_content: reasoning } : {}),
              ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls.length ? 'tool_calls' : finish,
          },
        ],
      } satisfies ChatCompletionResponse;
    },
    streamChat,
  };
}
