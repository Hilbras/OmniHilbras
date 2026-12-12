import { randomUUID } from 'node:crypto';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { toResponsesWireRequest } from '../translators/responses.ts';
import { codexModelInfo, resolveCodexModel } from './models.ts';
import { stripCodexUnsupportedPatterns } from './tools.ts';

/** Short default; the Codex backend rejects an empty instructions field. */
export const CODEX_DEFAULT_INSTRUCTIONS =
  'You are Codex, a coding agent. Help the user with their software task, use the provided tools when they are needed, and keep changes focused.';

type LooseRequest = ChatCompletionRequest & {
  reasoning_effort?: string;
  reasoning?: { effort?: string; summary?: string };
  output_config?: { effort?: string };
  thinking?: { effort?: string };
};

const SERVER_ID = /^(rs|fc|resp|msg)_/;
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function sessionIdOf(request: LooseRequest): string {
  const metadata = request.metadata ?? {};
  const candidate = metadata.session_id ?? metadata.conversation_id ?? metadata.user_id ?? request.user;
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 128);
  return randomUUID();
}

function effortOf(request: LooseRequest, model: string): string {
  const declared =
    request.reasoning?.effort ?? request.reasoning_effort ?? request.output_config?.effort ?? request.thinking?.effort;
  if (typeof declared === 'string' && EFFORTS.has(declared)) return declared;
  if (declared === 'ultra') return 'xhigh';
  const suffix = /-(none|minimal|low|medium|high|xhigh|max)$/.exec(model);
  if (suffix?.[1]) return suffix[1];
  return codexModelInfo(model)?.responsesLite ? 'medium' : 'low';
}

function stripItemIds(input: unknown[], preserveDeveloperMessages: boolean): unknown[] {
  return input.filter((raw) => {
    if (typeof raw === 'string') return !SERVER_ID.test(raw);
    if (!raw || typeof raw !== 'object') return true;
    const item = raw as Record<string, unknown>;
    if (item.type === 'item_reference') return false;
    if (typeof item.id === 'string' && SERVER_ID.test(item.id)) {
      if (preserveDeveloperMessages && item.role === 'developer' && item.id.startsWith('msg_')) return true;
      delete item.id;
    }
    return true;
  });
}

/** Internal chat request → the ChatGPT Codex Responses body. */
export function toCodexRequest(
  request: ChatCompletionRequest,
  upstreamModel: string,
  options: { sessionId?: string; responsesLite?: boolean } = {},
): Record<string, unknown> {
  const loose = request as LooseRequest;
  let model = upstreamModel;
  const modelSuffix = /-(none|minimal|low|medium|high|xhigh|max)$/.exec(model);
  if (modelSuffix) model = model.slice(0, -modelSuffix[0].length);
  const resolved = resolveCodexModel(model);
  const info = codexModelInfo(model);
  const lite = options.responsesLite ?? info?.responsesLite === true;
  const sessionId = options.sessionId ?? sessionIdOf(loose);

  const base = toResponsesWireRequest({ ...request, model: resolved.upstream });
  const body: Record<string, unknown> = {
    model: resolved.upstream,
    input: Array.isArray(base.input) ? base.input : [],
    stream: true,
    store: false,
    prompt_cache_key: sessionId,
  };

  const declaredEffort = effortOf(loose, model);
  let effort = modelSuffix?.[1] ?? declaredEffort;
  if (lite && (effort === 'none' || effort === 'minimal')) effort = 'low';
  body.reasoning = { effort, summary: 'auto', ...(lite ? { context: 'all_turns' } : {}) };
  if (effort !== 'none') body.include = ['reasoning.encrypted_content'];

  const instructions = base.instructions?.trim() || CODEX_DEFAULT_INSTRUCTIONS;
  const tools: Array<Record<string, unknown>> = ((base.tools ?? []) as Array<Record<string, unknown>>).map((tool) => {
    const parameters = tool.parameters as Record<string, unknown> | undefined;
    return { ...tool, ...(parameters ? { parameters: stripCodexUnsupportedPatterns(parameters) } : {}) };
  });
  const names = new Set(tools.map((tool) => String(tool.name ?? '')));
  const choice = base.tool_choice as { type?: string; name?: string } | undefined;
  if (choice && typeof choice === 'object' && typeof choice.name === 'string' && !names.has(choice.name)) {
    delete base.tool_choice;
  }

  if (lite) {
    const input = body.input as unknown[];
    const prefix: unknown[] = [{ type: 'additional_tools', role: 'developer', tools }];
    if (instructions)
      prefix.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] });
    body.input = [...prefix, ...input];
    body.tool_choice = base.tool_choice ?? 'auto';
    body.parallel_tool_calls = false;
  } else {
    body.instructions = instructions;
    if (tools.length > 0) body.tools = tools;
    if (base.tool_choice) body.tool_choice = base.tool_choice;
  }

  body.input = stripItemIds(body.input as unknown[], lite);
  return body;
}

/** Headers beyond the manifest identity: auth, session and the account binding. */
export function codexRequestHeaders(
  version: string,
  sessionId: string,
  accountId?: string,
  accessToken?: string,
): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    originator: 'codex_cli_rs',
    'user-agent': `codex_cli_rs/${version}`,
    version,
    session_id: sessionId,
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    ...(accountId ? { 'ChatGPT-Account-ID': accountId } : {}),
  };
}
