import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { isAccountBoundAuth, resolveDefaultProfileArn } from '../auth/kiro.ts';
import {
  buildKiroTurns,
  canonicalizeKiroConversation,
  emptyRepairs,
  type KiroTurn,
  type KiroUserMessage,
  normalizeKiroToolSpecs,
} from './conversation.ts';
import { resolveKiroModel } from './models.ts';
import { applyKiroSessionReplay } from './session.ts';
import { KIRO_AGENTIC_PROMPT, planKiroThinking } from './thinking.ts';

export interface KiroConversationState {
  chatTriggerType: 'MANUAL';
  conversationId: string;
  currentMessage: { userInputMessage: KiroUserMessage['userInputMessage'] };
  history: KiroTurn[];
}

export interface KiroPayload {
  conversationState: KiroConversationState;
  profileArn?: string;
  inferenceConfig?: { maxTokens: number; temperature?: number; topP?: number };
  additionalModelRequestFields?: Record<string, unknown>;
}

export interface KiroRequestBuild {
  payload: KiroPayload;
  toolNameMap: Map<string, string>;
  upstreamModel: string;
  repairs: ReturnType<typeof emptyRepairs>;
  errors: string[];
}

type LooseRequest = ChatCompletionRequest & {
  reasoning_effort?: string;
  reasoning?: { effort?: string };
  output_config?: { effort?: string };
  thinking?: { budget_tokens?: number; effort?: string; type?: string };
  metadata?: Record<string, string>;
};

function sessionIdOf(request: LooseRequest): { id: string; stable: boolean } {
  const meta = request.metadata ?? {};
  const candidate = meta.session_id ?? meta.conversation_id ?? meta.user_id ?? request.user;
  if (typeof candidate === 'string' && candidate.trim()) return { id: candidate.trim().slice(0, 128), stable: true };
  return { id: crypto.randomUUID(), stable: false };
}

function prependToFirstUser(history: KiroTurn[], current: KiroUserMessage, prefix: string): void {
  if (!prefix) return;
  const first = history.find((turn) => 'userInputMessage' in turn) as KiroUserMessage | undefined;
  const target = first ?? current;
  const content = target.userInputMessage.content;
  target.userInputMessage.content = content ? `${prefix}\n\n${content}` : prefix;
}

/**
 * Kiro has no `tool_choice` field on the wire. The same three guarantees are expressed as a short
 * policy line on the current user turn; `none` additionally withholds the tool specs so the model
 * has nothing to call. Names are resolved through the sanitized map the model actually sees.
 */
export function kiroToolDirective(
  choice: ChatCompletionRequest['tool_choice'],
  nameMap: Map<string, string> = new Map(),
): string {
  if (choice === undefined || choice === 'auto') return '';
  if (choice === 'none') return '[Tool policy: Do not call any tools in this response. Answer in text only.]';
  if (choice === 'required') return '[Tool policy: Call at least one of the available tools in this response.]';
  if (typeof choice === 'object' && choice.type === 'function') {
    const name = nameMap.get(choice.function.name) ?? choice.function.name;
    return `[Tool policy: Call the tool "${name}" in this response.]`;
  }
  return '';
}

export function buildKiroRequest(
  request: ChatCompletionRequest,
  upstreamModelHint: string,
  credential: { profileArn?: string; authMethod?: string } | undefined,
  connectionId?: string,
): KiroRequestBuild | null {
  const loose = request as LooseRequest;
  const intent = resolveKiroModel(upstreamModelHint);
  const upstreamModel = intent.upstream;
  const repairs = emptyRepairs();
  const { turns } = buildKiroTurns(request.messages, upstreamModel);

  let history = turns;
  let current: KiroUserMessage;
  const last = turns[turns.length - 1];
  if (last && 'userInputMessage' in last) {
    current = turns[turns.length - 1] as KiroUserMessage;
    history = turns.slice(0, -1);
  } else {
    current = { userInputMessage: { content: '', modelId: upstreamModel } };
  }

  const thinking = planKiroThinking(loose, upstreamModel, intent.thinking);
  const prefix = [thinking.promptPrefix, intent.agentic ? KIRO_AGENTIC_PROMPT : ''].filter(Boolean).join('\n\n');
  prependToFirstUser(history, current, prefix);

  const session = sessionIdOf(loose);
  if (session.stable) {
    const replay = applyKiroSessionReplay({
      ...(connectionId ? { connectionId } : {}),
      conversationId: session.id,
      modelId: upstreamModel,
      history,
      currentMessage: current,
    });
    history = replay.history;
    current = replay.currentMessage;
  }

  const timePrefix = `[Context: Current time is ${new Date().toISOString()}]`;
  current.userInputMessage.content = current.userInputMessage.content
    ? `${timePrefix}\n\n${current.userInputMessage.content}`
    : timePrefix;

  const { specs, nameMap } = normalizeKiroToolSpecs(loose.tool_choice === 'none' ? undefined : loose.tools);
  const toolDirective = kiroToolDirective(loose.tool_choice, nameMap);

  const canonical = canonicalizeKiroConversation({
    history,
    currentMessage: current,
    modelId: upstreamModel,
    toolSpecs: specs,
    nameMap,
    repairs,
  });
  if (!canonical.valid) return null;
  if (toolDirective) {
    const message = canonical.currentMessage.userInputMessage;
    message.content = `${message.content}\n\n${toolDirective}`;
  }

  const accountBound = isAccountBoundAuth(credential?.authMethod);
  const profileArn = accountBound
    ? credential?.profileArn || undefined
    : credential?.profileArn || resolveDefaultProfileArn(credential?.authMethod);

  const maxTokens = Math.min(Math.max(1, loose.max_completion_tokens ?? loose.max_tokens ?? 32_000), 128_000);
  const payload: KiroPayload = {
    conversationState: {
      chatTriggerType: 'MANUAL',
      conversationId: session.id,
      currentMessage: {
        userInputMessage: { ...canonical.currentMessage.userInputMessage, origin: 'AI_EDITOR' },
      },
      history: canonical.history,
    },
    ...(profileArn ? { profileArn } : {}),
    inferenceConfig: {
      maxTokens,
      ...(loose.temperature === undefined ? {} : { temperature: loose.temperature }),
      ...(loose.top_p === undefined ? {} : { topP: loose.top_p }),
    },
    ...(thinking.additionalModelRequestFields
      ? { additionalModelRequestFields: thinking.additionalModelRequestFields }
      : {}),
  };

  const restored = new Map<string, string>();
  for (const [original, sanitized] of nameMap) {
    if (original !== sanitized) restored.set(sanitized, original);
  }
  return {
    payload,
    toolNameMap: restored,
    upstreamModel,
    repairs: canonical.repairs,
    errors: canonical.errors,
  };
}
