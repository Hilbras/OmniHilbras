import type { SavableMessage } from './types.ts';

/**
 * The always-on tool-result shortener.
 *
 * Agent loops resend every tool result on every turn, and most of a long output is never read again.
 * This keeps the head and tail of a plain-text tool result and states how many lines were dropped.
 * It is deliberately small and unconditional: no configuration, no provider call, no external store.
 *
 * It never touches a result marked as an error, a non-tool message, or non-text content, and returns
 * the original array when nothing exceeds the line limit or when the output would not shrink.
 */

const LONG_AFTER_LINES = 250;
const KEEP_HEAD_LINES = 120;
const KEEP_TAIL_LINES = 60;
const GREP_CONTEXT = 2;
const LISTING_EDGE = 3;

export type ToolShortenerResult = {
  messages: SavableMessage[];
  changed: number;
  bytesBefore: number;
  bytesAfter: number;
};

function isErrorResult(message: SavableMessage): boolean {
  if (message.isError === true) return true;
  if (typeof message.content !== 'string') return false;
  return message.content.startsWith('MCP error:') || message.content.startsWith('MCP tool error:');
}

function exceedsLineLimit(text: string): boolean {
  let lines = 1;
  let at = -1;
  while (lines <= LONG_AFTER_LINES) {
    at = text.indexOf('\n', at + 1);
    if (at === -1) return false;
    lines += 1;
  }
  return true;
}

function toolNamesByCallId(messages: readonly SavableMessage[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    const calls = message.tool_calls ?? (Array.isArray(message.toolCalls) ? message.toolCalls : undefined);
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      if (!call || typeof call !== 'object') continue;
      const record = call as { id?: unknown; function?: { name?: unknown } };
      if (typeof record.id === 'string' && typeof record.function?.name === 'string') {
        names.set(record.id, record.function.name);
      }
    }
  }
  return names;
}

function keepHeadAndTail(lines: string[]): string {
  const omitted = lines.length - KEEP_HEAD_LINES - KEEP_TAIL_LINES;
  return [
    ...lines.slice(0, KEEP_HEAD_LINES),
    `... ${omitted} lines omitted ...`,
    ...lines.slice(lines.length - KEEP_TAIL_LINES),
  ].join('\n');
}

const grepLine = /^[^\s:][^:]*:\d+:/;

function keepGrepMatches(lines: string[]): string | undefined {
  const matches = lines.map((line, index) => (grepLine.test(line) ? index : -1)).filter((index) => index >= 0);
  if (matches.length === 0) return undefined;
  const keep = new Set<number>();
  for (const index of matches) {
    for (let offset = -GREP_CONTEXT; offset <= GREP_CONTEXT; offset += 1) {
      const at = index + offset;
      if (at >= 0 && at < lines.length) keep.add(at);
    }
  }
  return joinKept(lines, keep, 'lines omitted');
}

function keepDiffChanges(lines: string[]): string | undefined {
  const isChange = (line: string) =>
    (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---');
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
      keep.add(index);
    }
    if (isChange(line)) {
      keep.add(index);
      for (let offset = -GREP_CONTEXT; offset <= GREP_CONTEXT; offset += 1) {
        const at = index + offset;
        if (at >= 0 && at < lines.length) keep.add(at);
      }
    }
  });
  if (keep.size === 0) return undefined;
  return joinKept(lines, keep, 'lines omitted');
}

const listingHeading = /^[^ ].*:$/;

function keepListingStructure(lines: string[]): string | undefined {
  const keep = new Set<number>();
  let blockStart = 0;
  const closeBlock = (end: number) => {
    for (let index = blockStart; index < end; index += 1) {
      if (index - blockStart < LISTING_EDGE || end - index <= LISTING_EDGE) keep.add(index);
    }
  };
  lines.forEach((line, index) => {
    if (listingHeading.test(line) || line.startsWith('total ')) {
      keep.add(index);
      closeBlock(index);
      blockStart = index + 1;
    }
  });
  closeBlock(lines.length);
  if (keep.size === 0) return undefined;
  return joinKept(lines, keep, 'entries omitted');
}

function joinKept(lines: readonly string[], keep: ReadonlySet<number>, label: string): string {
  const out: string[] = [];
  let omitted = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (keep.has(index)) {
      if (omitted > 0) out.push(`... ${omitted} ${label} ...`);
      omitted = 0;
      out.push(lines[index] ?? '');
    } else {
      omitted += 1;
    }
  }
  if (omitted > 0) out.push(`... ${omitted} ${label} ...`);
  return out.join('\n');
}

function compressOne(message: SavableMessage, toolName: string | undefined): SavableMessage {
  if (message.role !== 'tool' || isErrorResult(message) || typeof message.content !== 'string') return message;
  if (!exceedsLineLimit(message.content)) return message;
  const lines = message.content.split('\n');
  const shortened =
    (toolName === 'grep'
      ? keepGrepMatches(lines)
      : toolName === 'git_diff' || toolName === 'git-diff'
        ? keepDiffChanges(lines)
        : toolName === 'ls'
          ? keepListingStructure(lines)
          : undefined) ?? keepHeadAndTail(lines);
  if (shortened.length >= message.content.length) return message;
  return { ...message, content: shortened };
}

export function shortenToolResults(messages: readonly SavableMessage[]): ToolShortenerResult {
  const bytesBefore = toolResultBytes(messages);
  try {
    let candidate = false;
    for (const message of messages) {
      if (message.role === 'tool' && !isErrorResult(message) && typeof message.content === 'string') {
        if (exceedsLineLimit(message.content)) {
          candidate = true;
          break;
        }
      }
    }
    if (!candidate) return { messages: [...messages], changed: 0, bytesBefore, bytesAfter: bytesBefore };

    const names = toolNamesByCallId(messages);
    let changed = 0;
    const output = messages.map((message) => {
      const next = compressOne(message, message.tool_call_id ? names.get(message.tool_call_id) : undefined);
      if (next !== message) changed += 1;
      return next;
    });
    return { messages: output, changed, bytesBefore, bytesAfter: toolResultBytes(output) };
  } catch {
    return { messages: [...messages], changed: 0, bytesBefore, bytesAfter: bytesBefore };
  }
}

export function toolResultBytes(messages: readonly SavableMessage[]): number {
  let total = 0;
  for (const message of messages) {
    if (message.role === 'tool' && typeof message.content === 'string') {
      total += Buffer.byteLength(message.content, 'utf8');
    }
  }
  return total;
}
