import type { ChatCompletionChunk } from '@omnihilbras/contract';

/**
 * Empty-stream detection: a provider that answers 200 and then finishes without ever producing a
 * visible delta (Gemini `MALFORMED_FUNCTION_CALL`, an aborted generation, a relay that drops the
 * turn) used to look like a successful turn — the client got an empty 200. The signal is
 * structural: "the stream ended and no delta frame was ever emitted". The finish-reason enum is
 * used only in the inverse, to NOT retry a legitimately empty content-filter block.
 *
 * The peek is bounded by a deadline and by a buffered-size cap; on either bound it fails open as
 * content and hands the buffered chunks (plus any in-flight read) back so nothing is dropped.
 */

/** How long the peek waits for the first visible delta before failing open. */
export const EMPTY_PEEK_DEADLINE_MS = 45_000;

/** Buffered chunk bytes (JSON size) after which the peek fails open as content. */
const MAX_BUFFERED_BYTES = 256 * 1024;

/** Finish reasons whose empty output is legitimate and would recur on every candidate. */
const NO_RETRY_EMPTY_FINISH = new Set(['content_filter']);

/**
 * Whether a chunk carries a visible delta the caller receives: answer text, a tool call, or
 * reasoning text. Reasoning counts — the gateway forwards `reasoning_content` as deltas, so
 * buffering a thinking model would delay its first token. An empty turn is one that ends with no
 * delta at all (only role / finish frames), which is what a malformed tool call or an aborted
 * generation looks like.
 */
export function chunkHasContent(chunk: ChatCompletionChunk): boolean {
  for (const choice of chunk.choices ?? []) {
    const delta = choice.delta ?? {};
    if (typeof delta.content === 'string' && delta.content.length > 0) return true;
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) return true;
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
  }
  return false;
}

/** The last finish reason any choice carried, when the stream ended. */
export function chunkFinishReason(chunk: ChatCompletionChunk): string | null {
  let finish: string | null = null;
  for (const choice of chunk.choices ?? []) {
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  return finish;
}

/** True when an empty stream ending in this finish reason should NOT be retried. */
export function emptyFinishIsFinal(finishReason: string | null): boolean {
  return finishReason !== null && NO_RETRY_EMPTY_FINISH.has(finishReason.toLowerCase());
}

export type EmptyPeekOutcome =
  | { outcome: 'content'; head: ChatCompletionChunk[]; pending?: Promise<IteratorResult<ChatCompletionChunk>> }
  | { outcome: 'empty'; head: ChatCompletionChunk[]; finishReason: string | null }
  | { outcome: 'error'; head: ChatCompletionChunk[]; error: unknown };

/**
 * Pull chunks from a provider stream until the first visible delta, the end of the stream, the
 * deadline, or an error. Never throws: an iterator failure is returned as `{outcome:'error'}`.
 *
 * A deadline or a large buffered head fails open as `content`; an in-flight read that lost the
 * deadline race is returned as `pending` so the caller replays it instead of dropping it.
 */
export async function peekForContent(
  iterator: AsyncIterator<ChatCompletionChunk>,
  options: { deadlineMs?: number; signal?: AbortSignal } = {},
): Promise<EmptyPeekOutcome> {
  const head: ChatCompletionChunk[] = [];
  let finishReason: string | null = null;
  let bufferedBytes = 0;
  const deadlineMs =
    Number.isFinite(options.deadlineMs) && (options.deadlineMs ?? 0) > 0
      ? (options.deadlineMs as number)
      : EMPTY_PEEK_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;
  /** One outstanding read at a time; a read that loses the deadline race is handed back. */
  let pending: Promise<IteratorResult<ChatCompletionChunk>> | undefined;

  const nextRead = (): Promise<IteratorResult<ChatCompletionChunk>> => {
    if (!pending) pending = iterator.next();
    return pending;
  };

  while (true) {
    if (options.signal?.aborted) return { outcome: 'error', head, error: new Error('aborted') };
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) return { outcome: 'content', head, ...(pending ? { pending } : {}) };

    let next: IteratorResult<ChatCompletionChunk>;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'__timeout__'>((resolve) => {
        timer = setTimeout(() => resolve('__timeout__'), remaining);
      });
      const raced = await Promise.race([nextRead(), timeout]);
      if (timer) clearTimeout(timer);
      if (raced === '__timeout__') return { outcome: 'content', head, ...(pending ? { pending } : {}) };
      next = raced as IteratorResult<ChatCompletionChunk>;
      pending = undefined;
    } catch (error) {
      pending = undefined;
      return { outcome: 'error', head, error };
    }

    if (next.done) {
      return head.some(chunkHasContent) ? { outcome: 'content', head } : { outcome: 'empty', head, finishReason };
    }
    const chunk = next.value;
    head.push(chunk);
    bufferedBytes += JSON.stringify(chunk).length;
    const finish = chunkFinishReason(chunk);
    if (finish) finishReason = finish;
    if (chunkHasContent(chunk)) return { outcome: 'content', head };
    if (bufferedBytes >= MAX_BUFFERED_BYTES) return { outcome: 'content', head };
  }
}
