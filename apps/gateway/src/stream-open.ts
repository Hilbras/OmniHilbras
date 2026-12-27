import type { ChatCompletionChunk } from '@omnihilbras/contract';

/**
 * How long a streaming route waits for the provider's first event before committing to SSE headers.
 *
 * Waiting lets a refusal that arrives before any output (429, quota, bad request) travel with the
 * provider's real HTTP status, so a client can retry it like a normal provider error instead of
 * parsing an error frame out of a 200 stream. The wait is bounded because a thinking model or a
 * buffered Kiro turn can be silent for minutes: after the budget the route opens the SSE response
 * and its `: keep-alive` comments so proxies and clients do not treat the silence as a dead socket.
 */
export const STREAM_HEADER_GRACE_MS = 10_000;

type FirstEvent = { state: 'chunk'; result: IteratorResult<ChatCompletionChunk> } | { state: 'error'; error: unknown };

export type OpenedProviderStream =
  | { ok: false; error: unknown }
  | { ok: true; stream: AsyncIterable<ChatCompletionChunk> };

/**
 * Pull the provider stream's first event with a bounded wait.
 *
 * An error that lands inside the grace budget is returned to the route as `{ok:false}` so it can
 * answer with the provider's HTTP status. Otherwise the stream is returned immediately and the
 * in-flight first `next()` is replayed as the first chunk (or raised as the first error) once the
 * route is already streaming.
 */
export async function openProviderStream(
  source: AsyncIterable<ChatCompletionChunk>,
  options: { graceMs?: number; signal?: AbortSignal } = {},
): Promise<OpenedProviderStream> {
  const iterator = source[Symbol.asyncIterator]();
  const holder: { first?: FirstEvent } = {};
  const firstPromise = iterator.next().then(
    (result): FirstEvent => {
      const event: FirstEvent = { state: 'chunk', result };
      holder.first = event;
      return event;
    },
    (error: unknown): FirstEvent => {
      const event: FirstEvent = { state: 'error', error };
      holder.first = event;
      return event;
    },
  );

  const graceMs = options.graceMs ?? STREAM_HEADER_GRACE_MS;
  if (graceMs > 0 && !options.signal?.aborted) {
    await new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', finish);
        resolve();
      };
      timer = setTimeout(finish, graceMs);
      options.signal?.addEventListener('abort', finish, { once: true });
      void firstPromise.then(finish);
    });
  }
  if (holder.first?.state === 'error') return { ok: false, error: holder.first.error };

  async function* replay(): AsyncGenerator<ChatCompletionChunk> {
    const first = await firstPromise;
    if (first.state === 'error') throw first.error;
    if (first.result.done) return;
    yield first.result.value;
    while (true) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value;
    }
  }
  return { ok: true, stream: replay() };
}
