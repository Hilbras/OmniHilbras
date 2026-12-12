import { countMessageTokens, estimateTokens, retrievalMarker } from './ccr.ts';
import type { CcrStore, SavableMessage } from './types.ts';

export type HistoryTrimOptions = {
  /** Trim only when the estimated input exceeds this. Zero disables. */
  maxInputTokens: number;
  /** Last N messages are kept verbatim. */
  keepRecent: number;
  /**
   * Leave a message alone when its content is shorter than this.
   *
   * The marker is about seventy characters, so stubbing a 413-character message saves roughly eighty
   * tokens while replacing something the model may need with an id it cannot resolve. Small messages
   * are cheaper to keep than to explain.
   */
  minChars?: number;
  ccr?: CcrStore;
  reversible?: boolean;
};

export type HistoryTrimResult = {
  messages: SavableMessage[];
  trimmed: number;
  originalTokens: number;
  trimmedTokens: number;
};

function stubbed(message: SavableMessage, marker: string): SavableMessage {
  // Keep role, name, toolCallId and toolCalls: the conversation's structure is what the provider
  // validates; only the content bytes are replaced.
  return { ...message, content: marker };
}

/**
 * Threshold-based conversation trimming.
 *
 * Old tool output is the bulk of a long coding conversation. Whole old messages are replaced with a
 * retrieval marker — never a partial turn — while system prompts, **every** user message, error-bearing
 * tool results, the last N messages and anything shorter than `minChars` stay intact. The first user
 * message is the request; losing it makes the remaining context unanswerable, and an older user
 * instruction is still an instruction rather than disposable prose.
 */
export function trimHistory(messages: readonly SavableMessage[], options: HistoryTrimOptions): HistoryTrimResult {
  const originalTokens = countMessageTokens(messages);
  if (!options.maxInputTokens || originalTokens <= options.maxInputTokens) {
    return { messages: [...messages], trimmed: 0, originalTokens, trimmedTokens: originalTokens };
  }
  const minChars = options.minChars ?? 600;
  const keep = new Set<number>();
  for (let index = 0; index < messages.length; index += 1) {
    const role = messages[index]!.role;
    if (role === 'system' || role === 'user') keep.add(index);
  }
  for (let index = Math.max(0, messages.length - Math.max(1, options.keepRecent)); index < messages.length; index += 1)
    keep.add(index);
  for (let index = 0; index < messages.length; index += 1) {
    if ((messages[index] as { isError?: boolean }).isError === true) keep.add(index);
  }

  let trimmed = 0;
  const output = messages.map((message, index) => {
    if (keep.has(index)) return message;
    const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
    if (text.length < minChars) return message;
    trimmed += 1;
    const marker =
      options.ccr && options.reversible !== false
        ? retrievalMarker(options.ccr.put(text, 'text').id, text.length)
        : `[history trimmed: ${estimateTokens(text)} estimated tokens elided]`;
    return stubbed(message, marker);
  });
  const trimmedTokens = countMessageTokens(output);
  return {
    messages: output,
    trimmed,
    originalTokens,
    trimmedTokens,
  };
}
