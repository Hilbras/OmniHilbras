import type { ChatMessage } from '@omnihilbras/contract';
import { clone, text, trimCodePoints } from './helpers.ts';
import {
  KIRO_EMPTY_USER_PLACEHOLDER,
  KIRO_TOOL_ID_MAX_LENGTH,
  KIRO_TOOL_RESULTS_PLACEHOLDER,
  type KiroAssistantMessage,
  type KiroRepairReport,
  type KiroToolResult,
  type KiroToolUse,
  type KiroTurn,
  type KiroUserMessage,
} from './types.ts';

export function appendText(turn: KiroUserMessage | KiroAssistantMessage, extra: string): void {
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

export function toolCallText(call: { name?: string; input?: unknown }): string {
  return `[Tool call: ${call.name || 'unknown'}(${text(call.input ?? {})})]`;
}

export function toolResultText(result: KiroToolResult): string {
  const body = result.content
    .map((part) => part.text)
    .filter(Boolean)
    .join('\n');
  return `[Tool result${result.status === 'error' ? ' (error)' : ''}: ${body}]`;
}

export function emptyUserContent(hasResults: boolean): string {
  return hasResults ? KIRO_TOOL_RESULTS_PLACEHOLDER : KIRO_EMPTY_USER_PLACEHOLDER;
}

export function userContent(message: ChatMessage): {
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

export function assistantParts(message: ChatMessage): {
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

export function parseToolInput(value: unknown): unknown {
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

export function mergeIntoUser(target: KiroUserMessage, source: KiroUserMessage): void {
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

export function mergeIntoAssistant(target: KiroAssistantMessage, source: KiroAssistantMessage): void {
  appendText(target, source.assistantResponseMessage.content);
  if (source.assistantResponseMessage.toolUses?.length) {
    target.assistantResponseMessage.toolUses = [
      ...(target.assistantResponseMessage.toolUses ?? []),
      ...source.assistantResponseMessage.toolUses,
    ];
  }
}

export function buildTurns(messages: ChatMessage[], model: string, repairs: KiroRepairReport): KiroTurn[] {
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

export function flattenResults(message: KiroUserMessage, results: KiroToolResult[]): void {
  for (const result of results) appendText(message, toolResultText(result));
}

export function reserveToolId(value: string, turn: number, callIndex: number, name: string, used: Set<string>): string {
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

export function normalizeResult(result: KiroToolResult): KiroToolResult {
  const content = result.content.length > 0 ? result.content : [{ text: '' }];
  return {
    toolUseId: typeof result.toolUseId === 'string' ? result.toolUseId : '',
    status: result.status === 'error' ? 'error' : 'success',
    content,
  };
}

export function reconcilePair(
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
