/**
 * A token count for a provider that will not give one.
 *
 * The usage page showed `—` for every request through a provider that reports no token usage, which is honest but
 * useless: the operator learns nothing about what the request cost. The alternative to silence is not invention — it
 * is an **estimate that says it is an estimate**, which this file computes and which the record stores as
 * `tokensEstimated: true`.
 *
 * ## The method, and why this one
 *
 * Four characters per token, rounded up, minimum one for non-empty text. It is the heuristic every tokenizer
 * documentation warns about, and it is wrong in both directions: English prose is closer to 4, code and JSON closer to
 * 2.5–3, CJK closer to 1–1.5 per character. That is exactly why the result is labelled rather than presented as a
 * measurement.
 *
 * The alternative — shipping a tokenizer per provider — is a dependency per model family, kept in step with each
 * vendor, to produce a number this gateway does not need to be exact: it is not billing anyone, it is telling an
 * operator roughly what a provider that reports nothing has been asked to do. `/v1/usage` says which figures were
 * measured and which were guessed, and the page prints the word.
 *
 * ## What it deliberately does not do
 *
 * - It does not count tool definitions, images or audio. A request with a 4,000-token tool schema will be
 *   underestimated, and the label is what makes that acceptable.
 * - It does not run on a measured record. A provider's own number always wins; this only fills a hole.
 */

/** Roughly how many characters one token spans, with an allowance for whitespace-heavy text. */
const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string | undefined | null): number | undefined {
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  return Math.max(1, Math.ceil(trimmed.length / CHARS_PER_TOKEN));
}

/**
 * The prompt side: every message's content, including tool-call arguments, because those are tokens the provider was
 * charged for whether or not it reports them.
 */
export function estimatePromptTokens(messages: readonly unknown[] | undefined): number | undefined {
  if (!messages || messages.length === 0) return undefined;
  /**
   * Summed, not joined.
   *
   * The old version built one string of the whole conversation (with a separator per message) just to
   * count its length — a full copy of the prompt on a path that runs when a provider reports no
   * usage. The result is the same heuristic, computed from lengths. `\n` between messages and ` `
   * between a message's own parts are counted explicitly, so the estimate does not drift.
   */
  let length = 0;
  let firstMessage = true;
  for (const message of messages) {
    let messageLength = 0;
    let firstPart = true;
    const addPart = (part: string) => {
      if (part.length === 0) return;
      if (!firstPart) messageLength += 1;
      messageLength += part.length;
      firstPart = false;
    };
    if (typeof message === 'string') addPart(message);
    else if (message && typeof message === 'object') {
      const record = message as { content?: unknown; tool_calls?: unknown; name?: unknown };
      if (typeof record.content === 'string') addPart(record.content);
      else if (Array.isArray(record.content)) {
        for (const part of record.content) {
          const text = (part as { text?: unknown })?.text;
          if (typeof text === 'string') addPart(text);
        }
      }
      if (record.name && typeof record.name === 'string') addPart(record.name);
      if (record.tool_calls !== undefined) addPart(JSON.stringify(record.tool_calls));
    }
    if (messageLength === 0) continue;
    if (!firstMessage) length += 1;
    length += messageLength;
    firstMessage = false;
  }
  return length === 0 ? undefined : Math.max(1, Math.ceil(length / CHARS_PER_TOKEN));
}
