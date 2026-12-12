import type { ChatCompletionRequest, ChatMessage } from '@omnihilbras/contract';
import { sanitizeToolSchema } from '../tool-schema.ts';

/**
 * Kiro conversation construction.
 *
 * CodeWhisperer accepts a very narrow shape: strictly alternating user/assistant turns, a user turn
 * first and last, no empty content, and every assistant tool call paired one-to-one with the next
 * user turn's results. A malformed history is not a warning upstream — it is a 400. This module
 * repairs what it can, flattens what it cannot represent, and reports what it changed.
 */
export const KIRO_TOOL_RESULTS_PLACEHOLDER = 'Tool results provided.';
export const KIRO_EMPTY_USER_PLACEHOLDER = 'continue';
export const KIRO_TOOL_NAME_MAX_LENGTH = 64;
export const KIRO_TOOL_DESCRIPTION_MAX_LENGTH = 10_237;
export const KIRO_TOOL_ID_MAX_LENGTH = 64;

export interface KiroToolUse {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface KiroToolResult {
  toolUseId: string;
  status: 'success' | 'error';
  content: Array<{ text: string }>;
}

export interface KiroUserMessage {
  userInputMessage: {
    content: string;
    modelId: string;
    origin?: 'AI_EDITOR';
    images?: Array<{ format: string; source: { bytes: string } }>;
    userInputMessageContext?: {
      tools?: KiroToolSpec[];
      toolResults?: KiroToolResult[];
    };
  };
}

export interface KiroAssistantMessage {
  assistantResponseMessage: {
    content: string;
    toolUses?: KiroToolUse[];
  };
}

export type KiroTurn = KiroUserMessage | KiroAssistantMessage;

export interface KiroToolSpec {
  toolSpecification: {
    name: string;
    description: string;
    inputSchema: { json: Record<string, unknown> };
  };
}

export interface KiroRepairReport {
  missingResults: number;
  orphanResults: number;
  invalidToolUses: number;
  droppedTools: number;
  mergedTurns: number;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function trimCodePoints(value: string, limit: number): string {
  return [...value].slice(0, limit).join('');
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function sanitizeName(raw: string, index: number, used: Set<string>): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = trimCodePoints(cleaned || `tool_${index + 1}`, KIRO_TOOL_NAME_MAX_LENGTH);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = `${base.slice(0, KIRO_TOOL_NAME_MAX_LENGTH - tail.length)}${tail}`;
  }
  used.add(candidate);
  return candidate;
}

function cleanSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'additionalProperties') continue;
    if (key === 'required' && Array.isArray(child) && child.length === 0) continue;
    out[key] = cleanSchema(child);
  }
  return out;
}

function normalizeRootSchema(schema: unknown): Record<string, unknown> {
  const cleaned = cleanSchema(clone(schema ?? {})) as Record<string, unknown>;
  cleaned.type = 'object';
  if (!cleaned.properties || typeof cleaned.properties !== 'object' || Array.isArray(cleaned.properties)) {
    cleaned.properties = {};
  }
  if (Array.isArray(cleaned.required)) {
    const properties = cleaned.properties as Record<string, unknown>;
    const required = [...new Set(cleaned.required.filter((name) => typeof name === 'string' && name in properties))];
    if (required.length > 0) cleaned.required = required;
    else delete cleaned.required;
  }
  return cleaned;
}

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

function appendText(turn: KiroUserMessage | KiroAssistantMessage, extra: string): void {
  if (!extra) return;
  if ('userInputMessage' in turn) {
    turn.userInputMessage.content = turn.userInputMessage.content
      ? `${turn.userInputMessage.content}\n\n${extra}`
      : extra;
  } else {
    turn.assistantResponseMessage.content = turn.assistantResponseMessage.content
      ? `${turn.assistantResponseMessage.content}\n\n${extra}`
      : extra;
  }
}

function toolCallText(call: { name?: string; input?: unknown }): string {
  return `[Tool call: ${call.name || 'unknown'}(${text(call.input ?? {})})]`;
}

function toolResultText(result: KiroToolResult): string {
  const body = result.content
    .map((part) => part.text)
    .filter(Boolean)
    .join('\n');
  return `[Tool result${result.status === 'error' ? ' (error)' : ''}: ${body}]`;
}

function emptyUserContent(hasResults: boolean): string {
  return hasResults ? KIRO_TOOL_RESULTS_PLACEHOLDER : KIRO_EMPTY_USER_PLACEHOLDER;
}

function userContent(message: ChatMessage): {
  content: string;
  images: Array<{ format: string; source: { bytes: string } }>;
  results: KiroToolResult[];
} {
  let content = '';
  const images: Array<{ format: string; source: { bytes: string } }> = [];
  const results: KiroToolResult[] = [];
  if (typeof message.content === 'string') {
    content = message.content;
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type === 'text') content += (content ? '\n' : '') + part.text;
      else if (part.type === 'image_url') {
        const url = part.image_url.url;
        const data = /^data:([^;,]+);base64,(.+)$/s.exec(url);
        if (data) {
          const mediaType = data[1] ?? 'image/png';
          images.push({
            format: mediaType.split('/')[1] || mediaType,
            source: { bytes: data[2] ?? '' },
          });
        } else content += `${content ? '\n' : ''}[Image: ${url}]`;
      } else if (part.type === 'file') {
        content += `${content ? '\n' : ''}[File: ${part.file.filename ?? part.file.file_id ?? 'attachment'}]`;
      } else if (part.type === 'input_audio') {
        content += `${content ? '\n' : ''}[Audio: ${part.input_audio.format}]`;
      } else if (part.type === 'video_url') {
        content += `${content ? '\n' : ''}[Video: ${part.video_url.url}]`;
      }
    }
    // Anthropic-shaped tool_result blocks survive the OpenAI conversion in some lanes.
    for (const part of message.content as unknown as Array<Record<string, unknown>>) {
      if (part.type !== 'tool_result') continue;
      const raw = part.content;
      const body = Array.isArray(raw)
        ? raw
            .map((entry) => (typeof entry === 'string' ? entry : text((entry as { text?: unknown })?.text ?? entry)))
            .join('\n')
        : text(raw);
      results.push({
        toolUseId: String(part.tool_use_id ?? ''),
        status: part.is_error ? 'error' : 'success',
        content: [{ text: body }],
      });
    }
  }
  if (message.role === 'tool') {
    // A tool turn's text is the result body, not user text: putting it in `content` would suppress
    // the "Tool results provided." placeholder and make Kiro read the output as an instruction.
    results.push({
      toolUseId: String(message.tool_call_id ?? ''),
      status: 'success',
      content: [{ text: typeof message.content === 'string' ? message.content : text(message.content) }],
    });
    content = '';
  }
  return { content: content.trim(), images, results };
}

function assistantParts(message: ChatMessage): {
  content: string;
  calls: Array<{ id?: string; name: string; input: unknown }>;
} {
  let content = '';
  const calls: Array<{ id?: string; name: string; input: unknown }> = [];
  if (typeof message.content === 'string') content = message.content.trim();
  else if (Array.isArray(message.content)) {
    content = message.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .trim();
  }
  for (const call of message.tool_calls ?? []) {
    calls.push({ id: call.id, name: call.function.name, input: parseToolInput(call.function.arguments) });
  }
  return { content, calls };
}

function parseToolInput(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) return clone(value);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      return null;
    } catch {
      return null;
    }
  }
  return value === null || value === undefined ? {} : null;
}

function mergeIntoUser(target: KiroUserMessage, source: KiroUserMessage): void {
  appendText(target, source.userInputMessage.content);
  if (source.userInputMessage.images?.length) {
    target.userInputMessage.images = [...(target.userInputMessage.images ?? []), ...source.userInputMessage.images];
  }
  const results = source.userInputMessage.userInputMessageContext?.toolResults ?? [];
  if (results.length > 0) {
    target.userInputMessage.userInputMessageContext ??= {};
    target.userInputMessage.userInputMessageContext.toolResults = [
      ...(target.userInputMessage.userInputMessageContext.toolResults ?? []),
      ...results,
    ];
  }
}

function mergeIntoAssistant(target: KiroAssistantMessage, source: KiroAssistantMessage): void {
  appendText(target, source.assistantResponseMessage.content);
  if (source.assistantResponseMessage.toolUses?.length) {
    target.assistantResponseMessage.toolUses = [
      ...(target.assistantResponseMessage.toolUses ?? []),
      ...source.assistantResponseMessage.toolUses,
    ];
  }
}

function buildTurns(messages: ChatMessage[], model: string, repairs: KiroRepairReport): KiroTurn[] {
  const turns: KiroTurn[] = [];
  let pending: KiroTurn | null = null;
  const flush = (): void => {
    if (pending) turns.push(pending);
    pending = null;
  };

  for (const message of messages) {
    const role = message.role === 'system' || message.role === 'tool' ? 'user' : message.role;
    if (role === 'user') {
      const { content, images, results } = userContent(message);
      const textValue =
        message.role === 'system' ? (content ? `<instructions>\n${content}\n</instructions>` : '') : content;
      const user: KiroUserMessage = {
        userInputMessage: {
          content: textValue || emptyUserContent(results.length > 0),
          modelId: model,
          ...(images.length ? { images } : {}),
          ...(results.length ? { userInputMessageContext: { toolResults: results } } : {}),
        },
      };
      if (pending && 'userInputMessage' in pending) {
        mergeIntoUser(pending, user);
        repairs.mergedTurns++;
      } else {
        flush();
        pending = user;
      }
    } else if (role === 'assistant') {
      const { content, calls } = assistantParts(message);
      const validCalls = calls.filter(
        (call) => call.input !== null && typeof call.input === 'object' && !Array.isArray(call.input),
      );
      const invalidCalls = calls.filter((call) => !validCalls.includes(call));
      // A call whose arguments are not a JSON object cannot be represented upstream. Keep its text
      // in the assistant turn so older turns stay readable instead of silently losing the intent.
      repairs.invalidToolUses += invalidCalls.length;
      const assistantContent = [
        content,
        ...invalidCalls.map((call) => toolCallText({ name: call.name, input: call.input ?? '' })),
      ]
        .filter(Boolean)
        .join('\n\n');
      const assistant: KiroAssistantMessage = {
        assistantResponseMessage: {
          content: assistantContent,
          ...(validCalls.length
            ? {
                toolUses: validCalls.map((call, index) => ({
                  toolUseId: call.id || `call_${turns.length}_${index}`,
                  name: call.name,
                  input: call.input as Record<string, unknown>,
                })),
              }
            : {}),
        },
      };
      if (pending && 'assistantResponseMessage' in pending) {
        mergeIntoAssistant(pending, assistant);
        repairs.mergedTurns++;
      } else {
        flush();
        pending = assistant;
      }
    }
  }
  flush();
  return turns;
}

function flattenResults(message: KiroUserMessage, results: KiroToolResult[]): void {
  for (const result of results) appendText(message, toolResultText(result));
}

function reserveToolId(value: string, turn: number, callIndex: number, name: string, used: Set<string>): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]/g, '');
  const generated = `call_msg${turn}_tc${callIndex}_${name || 'tool'}`;
  const base = trimCodePoints(
    /^[a-zA-Z0-9_-]+$/.test(sanitized) && sanitized ? sanitized : generated,
    KIRO_TOOL_ID_MAX_LENGTH,
  );
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = `${base.slice(0, KIRO_TOOL_ID_MAX_LENGTH - tail.length)}${tail}`;
  }
  used.add(candidate);
  return candidate;
}

function normalizeResult(result: KiroToolResult): KiroToolResult {
  const content = result.content.length > 0 ? result.content : [{ text: '' }];
  return {
    toolUseId: typeof result.toolUseId === 'string' ? result.toolUseId : '',
    status: result.status === 'error' ? 'error' : 'success',
    content,
  };
}

function reconcilePair(
  assistant: KiroAssistantMessage,
  user: KiroUserMessage,
  turnIndex: number,
  nameMap: Map<string, string>,
  specNames: Set<string>,
  usedIds: Set<string>,
  repairs: KiroRepairReport,
): void {
  const calls = assistant.assistantResponseMessage.toolUses ?? [];
  const results = (user.userInputMessage.userInputMessageContext?.toolResults ?? []).map(normalizeResult);
  if (calls.length === 0) {
    if (results.length > 0) {
      flattenResults(user, results);
      repairs.orphanResults += results.length;
    }
    if (user.userInputMessage.userInputMessageContext) delete user.userInputMessage.userInputMessageContext.toolResults;
    return;
  }

  const queues = new Map<string, Array<{ call: KiroToolUse; index: number; result: KiroToolResult | null }>>();
  const records = calls.map((call, index) => {
    const record = { call, index, result: null as KiroToolResult | null };
    const key = typeof call.toolUseId === 'string' ? call.toolUseId : '';
    queues.set(key, [...(queues.get(key) ?? []), record]);
    return record;
  });
  const orphans: KiroToolResult[] = [];
  for (const result of results) {
    const queue = queues.get(result.toolUseId);
    const record = queue?.find((candidate) => candidate.result === null);
    if (record) record.result = result;
    else orphans.push(result);
  }

  const keptCalls: KiroToolUse[] = [];
  const keptResults: KiroToolResult[] = [];
  for (const record of records) {
    const mappedName = nameMap.get(record.call.name) ?? record.call.name;
    const input =
      record.call.input && typeof record.call.input === 'object' && !Array.isArray(record.call.input)
        ? (record.call.input as Record<string, unknown>)
        : null;
    const result = record.result;
    const valid = result !== null && specNames.has(mappedName) && input !== null;
    if (!valid) {
      appendText(assistant, toolCallText({ name: mappedName, input: record.call.input }));
      if (result === null) repairs.missingResults++;
      if (!specNames.has(mappedName) || input === null) repairs.invalidToolUses++;
      if (result) {
        flattenResults(user, [result]);
        repairs.orphanResults++;
      }
      continue;
    }
    const toolUseId = reserveToolId(record.call.toolUseId ?? '', turnIndex, record.index, mappedName, usedIds);
    keptCalls.push({ toolUseId, name: mappedName, input });
    keptResults.push({ ...result, toolUseId });
  }
  if (orphans.length > 0) {
    flattenResults(user, orphans);
    repairs.orphanResults += orphans.length;
  }
  if (keptCalls.length > 0) assistant.assistantResponseMessage.toolUses = keptCalls;
  else delete assistant.assistantResponseMessage.toolUses;
  if (keptResults.length > 0) {
    user.userInputMessage.userInputMessageContext ??= {};
    user.userInputMessage.userInputMessageContext.toolResults = keptResults;
  } else if (user.userInputMessage.userInputMessageContext) {
    delete user.userInputMessage.userInputMessageContext.toolResults;
  }
}

export interface KiroConversation {
  history: KiroTurn[];
  currentMessage: KiroUserMessage;
  valid: boolean;
  errors: string[];
  repairs: KiroRepairReport;
}

export function emptyRepairs(): KiroRepairReport {
  return { missingResults: 0, orphanResults: 0, invalidToolUses: 0, droppedTools: 0, mergedTurns: 0 };
}

/** Validate the final wire conversation without mutating it. */
export function validateKiroConversation(
  history: KiroTurn[],
  currentMessage: KiroUserMessage,
  toolSpecs: KiroToolSpec[],
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const turns: KiroTurn[] = [...history, currentMessage];
  const specNames = new Set(toolSpecs.map((spec) => spec.toolSpecification.name));
  const usedIds = new Set<string>();
  for (let index = 0; index < turns.length; index++) {
    const expectedUser = index % 2 === 0;
    const turn = turns[index];
    if (!turn) continue;
    const isUser = 'userInputMessage' in turn;
    if (isUser !== expectedUser) errors.push(`role:${index}`);
    if (!isUser) {
      const calls = turn.assistantResponseMessage.toolUses ?? [];
      const next = turns[index + 1];
      const results =
        next && 'userInputMessage' in next ? (next.userInputMessage.userInputMessageContext?.toolResults ?? []) : [];
      const resultIds = new Set(results.map((result) => result.toolUseId));
      if (calls.length !== results.length || calls.some((call) => !resultIds.has(call.toolUseId))) {
        errors.push(`pair:${index}`);
      }
      for (const call of calls) {
        if (!call.toolUseId || usedIds.has(call.toolUseId)) errors.push(`id:${index}`);
        usedIds.add(call.toolUseId);
        if (!specNames.has(call.name)) errors.push(`spec:${index}`);
      }
    } else if (index === 0) {
      if ((turn.userInputMessage.userInputMessageContext?.toolResults ?? []).length > 0) errors.push('orphan:0');
    }
  }
  if (!currentMessage.userInputMessage.content) errors.push('current');
  return { valid: errors.length === 0, errors };
}

function flattenAllTools(turns: KiroTurn[], repairs: KiroRepairReport): void {
  for (const turn of turns) {
    if ('assistantResponseMessage' in turn) {
      const calls = turn.assistantResponseMessage.toolUses ?? [];
      for (const call of calls) {
        appendText(turn, toolCallText({ name: call.name, input: call.input }));
        repairs.droppedTools++;
      }
      delete turn.assistantResponseMessage.toolUses;
    } else {
      const results = turn.userInputMessage.userInputMessageContext?.toolResults ?? [];
      if (results.length > 0) {
        flattenResults(turn, results);
        repairs.orphanResults += results.length;
        if (turn.userInputMessage.userInputMessageContext)
          delete turn.userInputMessage.userInputMessageContext.toolResults;
      }
    }
  }
}

export function canonicalizeKiroConversation(input: {
  history: KiroTurn[];
  currentMessage: KiroUserMessage;
  modelId: string;
  toolSpecs?: KiroToolSpec[];
  nameMap?: Map<string, string>;
  repairs?: KiroRepairReport;
}): KiroConversation {
  const repairs = input.repairs ?? emptyRepairs();
  const toolSpecs = input.toolSpecs ?? [];
  const nameMap = input.nameMap ?? new Map<string, string>();
  const turns = [...input.history.map(clone), clone(input.currentMessage)];

  // Strictly alternating, user first and last.
  const alternating: KiroTurn[] = [];
  for (const turn of turns) {
    const previous = alternating[alternating.length - 1];
    if (previous && 'userInputMessage' in previous && 'userInputMessage' in turn) {
      mergeIntoUser(previous, turn);
      repairs.mergedTurns++;
    } else if (previous && 'assistantResponseMessage' in previous && 'assistantResponseMessage' in turn) {
      mergeIntoAssistant(previous, turn);
      repairs.mergedTurns++;
    } else {
      alternating.push(turn);
    }
  }
  if (alternating.length === 0) {
    alternating.push({ userInputMessage: { content: '', modelId: input.modelId } });
  }
  const first = alternating[0];
  if (first && 'assistantResponseMessage' in first) {
    alternating.unshift({ userInputMessage: { content: KIRO_EMPTY_USER_PLACEHOLDER, modelId: input.modelId } });
  }
  const lastAlternating = alternating[alternating.length - 1];
  if (lastAlternating && 'assistantResponseMessage' in lastAlternating) {
    alternating.push({ userInputMessage: { content: KIRO_EMPTY_USER_PLACEHOLDER, modelId: input.modelId } });
  }

  for (const turn of alternating) {
    if ('userInputMessage' in turn) {
      const message = turn.userInputMessage;
      message.content =
        text(message.content).trim() ||
        emptyUserContent((message.userInputMessageContext?.toolResults ?? []).length > 0);
      message.modelId ||= input.modelId;
      delete message.userInputMessageContext?.tools;
    } else {
      turn.assistantResponseMessage.content = text(turn.assistantResponseMessage.content).trim() || '...';
    }
  }

  const specNames = new Set(toolSpecs.map((spec) => spec.toolSpecification.name));
  const usedIds = new Set<string>();
  for (let index = 0; index < alternating.length; index += 2) {
    const user = alternating[index];
    if (!user || !('userInputMessage' in user)) continue;
    if (index === 0) {
      const leading = user.userInputMessage.userInputMessageContext?.toolResults ?? [];
      if (leading.length > 0) {
        flattenResults(user, leading);
        repairs.orphanResults += leading.length;
        if (user.userInputMessage.userInputMessageContext)
          delete user.userInputMessage.userInputMessageContext.toolResults;
      }
    }
    const assistant = alternating[index + 1];
    const nextUser = alternating[index + 2];
    if (assistant && 'assistantResponseMessage' in assistant && nextUser && 'userInputMessage' in nextUser) {
      reconcilePair(assistant, nextUser, index + 1, nameMap, specNames, usedIds, repairs);
    }
  }

  const currentMessage = alternating[alternating.length - 1] as KiroUserMessage;
  currentMessage.userInputMessage.userInputMessageContext ??= {};
  if (toolSpecs.length > 0) currentMessage.userInputMessage.userInputMessageContext.tools = clone(toolSpecs);
  if (!currentMessage.userInputMessage.userInputMessageContext.tools?.length) {
    delete currentMessage.userInputMessage.userInputMessageContext.tools;
  }
  if (!currentMessage.userInputMessage.userInputMessageContext.toolResults?.length) {
    delete currentMessage.userInputMessage.userInputMessageContext.toolResults;
  }
  if (Object.keys(currentMessage.userInputMessage.userInputMessageContext).length === 0) {
    delete currentMessage.userInputMessage.userInputMessageContext;
  }

  let history = alternating.slice(0, -1);
  let validation = validateKiroConversation(history, currentMessage, toolSpecs);
  if (!validation.valid) {
    flattenAllTools(alternating, repairs);
    history = alternating.slice(0, -1);
    validation = validateKiroConversation(history, currentMessage, toolSpecs);
  }
  return {
    history,
    currentMessage,
    valid: validation.valid,
    errors: validation.errors,
    repairs,
  };
}

export function buildKiroTurns(
  messages: ChatMessage[],
  model: string,
): { turns: KiroTurn[]; repairs: KiroRepairReport } {
  const repairs = emptyRepairs();
  return { turns: buildTurns(messages, model, repairs), repairs };
}
