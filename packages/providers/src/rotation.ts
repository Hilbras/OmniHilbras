import type { ChatCompletionChunk } from '@omnihilbras/contract';
import { ProviderRequestError } from './adapters/openai-compatible.ts';
import { emptyFinishIsFinal, peekForContent } from './empty-stream.ts';
import { classifyProviderError, saysAccountRestricted, shouldRotateAccount } from './errors.ts';
import type { ChatTarget, ProviderAdapter, ProviderTarget } from './types.ts';

export interface AttemptRecord {
  providerId: string;
  connectionId?: string;
  outcome: 'ok' | 'error';
  errorCode?: string;
  latencyMs?: number;
}

/**
 * Whether a failed attempt should move on to the **next account**.
 *
 * The provider's wording decides on a spent allowance (an aggregator reports it as 400/422 with
 * `insufficient_quota`), an account restriction stops the rotation (the next account would present
 * the same fingerprint), and a dead credential, network failure or timeout belongs to this account —
 * a sibling can answer. A plain 400/422 is the request itself and every account refuses it the same.
 */
function failoverAllowed(error: unknown, aborted: boolean): boolean {
  if (aborted) return false;
  if (!(error instanceof ProviderRequestError)) return true;
  if (saysAccountRestricted(error.body)) return false;
  if (shouldRotateAccount(error.status, error.body, aborted)) return true;
  return error.status === 0 || error.status === 401 || error.status === 408 || error.status === 425;
}

/**
 * A gateway-level failure, not a refusal of the request: 5xx means the provider's edge or relay
 * failed before producing an answer. A single-account route gets one short retry, which is what
 * turns a transient `Cannot connect to API: write EPIPE` into a normal turn instead of an error.
 */
function transientServerFailure(error: unknown): boolean {
  if (!(error instanceof ProviderRequestError)) return false;
  return error.status >= 500 && error.status <= 504;
}

/**
 * Retries for a 429 that produced no output.
 *
 * A rate-limited request has spent nothing, and free relays answer 429 intermittently under burst
 * load (TokenRouter's free models are one). A client that only sees an SSE error frame cannot retry
 * the turn the way an OpenAI client retries a real HTTP 429, so the gateway tries a couple of times
 * before giving up. The wait stays short: an upstream that asks for a longer reset through an
 * explicit Retry-After is surfaced instead of being held open, and a stream is only retried before
 * its first chunk.
 */
const RATE_LIMIT_RETRY_BACKOFF_MS = [500, 1_500] as const;
const MAX_EXPLICIT_RATE_LIMIT_RETRY_MS = 2_000;

function rateLimitRetryDelay(error: unknown, retryIndex: number): number | undefined {
  if (!(error instanceof ProviderRequestError) || error.status !== 429) return undefined;
  if (error.retryAfterExplicit) {
    if (retryIndex > 0) return undefined;
    const delay = error.retryAfterMs;
    return delay !== undefined && delay >= 0 && delay <= MAX_EXPLICIT_RATE_LIMIT_RETRY_MS ? delay : undefined;
  }
  return RATE_LIMIT_RETRY_BACKOFF_MS[retryIndex];
}

/** A wait that ends early when the caller disconnects, so a retry never outlives its request. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

interface RetryRound {
  delay: number;
  accounts: ChatTarget[];
  kind: 'rate-limit' | 'server';
}

/**
 * Decide whether every account that just failed gets another attempt. Only accounts that answered
 * 429 are retried (a 5xx on one account must not re-ask a sibling that already succeeded or failed
 * differently); the one-shot 5xx grace stays limited to a single-account route as before.
 */
function nextRetryRound(input: {
  allAccounts: ChatTarget[];
  rateLimited: Array<{ account: ChatTarget; error: unknown }>;
  lastError: unknown;
  rateLimitRetries: number;
  serverRetried: boolean;
  aborted: boolean;
}): RetryRound | undefined {
  if (input.aborted) return undefined;
  const rateLimit = input.rateLimited[input.rateLimited.length - 1];
  if (rateLimit) {
    const delay = rateLimitRetryDelay(rateLimit.error, input.rateLimitRetries);
    if (delay !== undefined) {
      return { delay, accounts: input.rateLimited.map((entry) => entry.account), kind: 'rate-limit' };
    }
  }
  if (input.allAccounts.length === 1 && !input.serverRetried && transientServerFailure(input.lastError)) {
    return { delay: 300, accounts: input.allAccounts, kind: 'server' };
  }
  return undefined;
}

/**
 * Try the accounts in order. A stream is only allowed to fail over before its first chunk: once
 * bytes reached the client, switching accounts would corrupt the turn.
 *
 * The outer target is updated with the account that actually answered, so the usage row, the
 * response's `connection`, and the cost are attributed to the account whose quota was spent rather
 * than the one that failed first. Each attempt is kept on `attempts` / `attemptPath`.
 */
export function rotatingAdapter(
  providerId: string,
  accounts: ChatTarget[],
  onFailure: (connectionId: string, status: number, error: unknown) => void,
  onSuccess: (connectionId: string, latencyMs: number) => void,
): ProviderAdapter {
  const record = (routeTarget: ProviderTarget, path: AttemptRecord[]): void => {
    routeTarget.attempts = path.length;
    routeTarget.attemptPath = path;
  };
  const served = (routeTarget: ProviderTarget, account: ChatTarget): void => {
    if (account.connectionId) routeTarget.connectionId = account.connectionId;
    routeTarget.providerId = account.providerId;
  };
  const failedAttempt = (account: ChatTarget, error: unknown, startedAt: number): AttemptRecord => {
    const recordError = error instanceof ProviderRequestError;
    return {
      providerId: account.providerId,
      ...(account.connectionId ? { connectionId: account.connectionId } : {}),
      outcome: 'error',
      ...(recordError ? { errorCode: classifyProviderError(error.status, error.body).code } : {}),
      latencyMs: Date.now() - startedAt,
    };
  };
  /**
   * The route target carries request-scoped metadata the route set after `resolve` (request id,
   * endpoint, key id, conversation key). The adapter is handed the inner account object, so copy it
   * across before every attempt; a virtual-model adapter needs it to attribute its internal calls.
   */
  const carry = (route: ProviderTarget, account: ChatTarget): void => {
    if (route.requestId) account.requestId = route.requestId;
    if (route.endpoint) account.endpoint = route.endpoint;
    if (route.apiKeyId) account.apiKeyId = route.apiKeyId;
    if (route.conversationId) account.conversationId = route.conversationId;
    if (route.phase) account.phase = route.phase;
  };
  return {
    id: `rotating-${providerId}`,
    async chat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      const path: AttemptRecord[] = [];
      let candidates = accounts;
      let rateLimitRetries = 0;
      let serverRetried = false;
      while (candidates.length > 0) {
        const rateLimited: Array<{ account: ChatTarget; error: unknown }> = [];
        for (const account of candidates) {
          const startedAt = Date.now();
          try {
            carry(routeTarget, account);
            const response = await account.adapter.chat(request, account, upstreamModel, signal);
            const latencyMs = Date.now() - startedAt;
            path.push({
              providerId: account.providerId,
              ...(account.connectionId ? { connectionId: account.connectionId } : {}),
              outcome: 'ok',
              latencyMs,
            });
            served(routeTarget, account);
            if (account.connectionId) onSuccess(account.connectionId, latencyMs);
            record(routeTarget, path);
            return response;
          } catch (error) {
            lastError = error;
            path.push(failedAttempt(account, error, startedAt));
            if (!failoverAllowed(error, signal?.aborted === true)) {
              record(routeTarget, path);
              throw error;
            }
            if (account.connectionId && error instanceof ProviderRequestError) {
              onFailure(account.connectionId, error.status, error);
            }
            if (error instanceof ProviderRequestError && error.status === 429) {
              rateLimited.push({ account, error });
            }
          }
        }
        const retry = nextRetryRound({
          allAccounts: accounts,
          rateLimited,
          lastError,
          rateLimitRetries,
          serverRetried,
          aborted: signal?.aborted === true,
        });
        if (!retry) break;
        if (retry.kind === 'rate-limit') rateLimitRetries += 1;
        else serverRetried = true;
        await wait(retry.delay, signal);
        if (signal?.aborted === true) break;
        candidates = retry.accounts;
      }
      record(routeTarget, path);
      throw lastError ?? new Error('Every account for this provider failed.');
    },
    async *streamChat(request, routeTarget, upstreamModel, signal) {
      let lastError: unknown;
      const path: AttemptRecord[] = [];
      let candidates = accounts;
      let rateLimitRetries = 0;
      let serverRetried = false;
      while (candidates.length > 0) {
        const rateLimited: Array<{ account: ChatTarget; error: unknown }> = [];
        /**
         * A 200 that ends without ever emitting content (Gemini's `MALFORMED_FUNCTION_CALL`, an
         * aborted generation, a relay dropping the turn) is a failed turn: retry the next account
         * instead of handing the client an empty 200. The last candidate's empty head is yielded
         * as-is so a legitimate empty finish still reaches the client.
         */
        let lastEmpty: { account: ChatTarget; head: ChatCompletionChunk[]; startedAt: number } | undefined;
        for (const account of candidates) {
          const startedAt = Date.now();
          carry(routeTarget, account);
          const iterator = account.adapter.streamChat(request, account, upstreamModel, signal)[Symbol.asyncIterator]();
          const peeked = await peekForContent(iterator, signal ? { signal } : {});
          if (peeked.outcome === 'error') {
            const error = peeked.error;
            lastError = error;
            path.push(failedAttempt(account, error, startedAt));
            if (!failoverAllowed(error, signal?.aborted === true)) {
              record(routeTarget, path);
              throw error;
            }
            if (account.connectionId && error instanceof ProviderRequestError) {
              onFailure(account.connectionId, error.status, error);
            }
            if (error instanceof ProviderRequestError && error.status === 429) {
              rateLimited.push({ account, error });
            }
            continue;
          }
          if (peeked.outcome === 'empty' && !emptyFinishIsFinal(peeked.finishReason)) {
            lastEmpty = { account, head: peeked.head, startedAt };
            path.push({
              providerId: account.providerId,
              ...(account.connectionId ? { connectionId: account.connectionId } : {}),
              outcome: 'error',
              errorCode: 'empty',
              latencyMs: Date.now() - startedAt,
            });
            continue;
          }
          // Content (or a legitimate content-filter finish): this account is serving the turn.
          served(routeTarget, account);
          for (const chunk of peeked.head) yield chunk;
          if (peeked.outcome === 'empty') {
            const latencyMs = Date.now() - startedAt;
            path.push({
              providerId: account.providerId,
              ...(account.connectionId ? { connectionId: account.connectionId } : {}),
              outcome: 'ok',
              latencyMs,
            });
            if (account.connectionId) onSuccess(account.connectionId, latencyMs);
            record(routeTarget, path);
            return;
          }
          try {
            // A read that lost the peek deadline race is still in flight; replay it first.
            let inFlight = peeked.outcome === 'content' ? peeked.pending : undefined;
            while (true) {
              const next = inFlight ? await inFlight : await iterator.next();
              inFlight = undefined;
              if (next.done) break;
              yield next.value;
            }
          } catch (error) {
            // The stream died mid-answer. The account stays the one recorded on the target — it is the
            // account that spent quota and failed — and the attempt trail keeps the failure.
            path.push(failedAttempt(account, error, startedAt));
            record(routeTarget, path);
            throw error;
          }
          const latencyMs = Date.now() - startedAt;
          path.push({
            providerId: account.providerId,
            ...(account.connectionId ? { connectionId: account.connectionId } : {}),
            outcome: 'ok',
            latencyMs,
          });
          if (account.connectionId) onSuccess(account.connectionId, latencyMs);
          record(routeTarget, path);
          return;
        }
        if (lastEmpty) {
          // Every candidate ended empty: hand the last one's frames through (finish frame only).
          served(routeTarget, lastEmpty.account);
          for (const chunk of lastEmpty.head) yield chunk;
          const latencyMs = Date.now() - lastEmpty.startedAt;
          path.push({
            providerId: lastEmpty.account.providerId,
            ...(lastEmpty.account.connectionId ? { connectionId: lastEmpty.account.connectionId } : {}),
            outcome: 'ok',
            latencyMs,
          });
          if (lastEmpty.account.connectionId) onSuccess(lastEmpty.account.connectionId, latencyMs);
          record(routeTarget, path);
          return;
        }
        // No chunk reached the caller, so the accounts that answered 429 may be asked again.
        const retry = nextRetryRound({
          allAccounts: accounts,
          rateLimited,
          lastError,
          rateLimitRetries,
          serverRetried,
          aborted: signal?.aborted === true,
        });
        if (!retry) break;
        if (retry.kind === 'rate-limit') rateLimitRetries += 1;
        else serverRetried = true;
        await wait(retry.delay, signal);
        if (signal?.aborted === true) break;
        candidates = retry.accounts;
      }
      record(routeTarget, path);
      throw lastError ?? new Error('Every account for this provider failed.');
    },
  };
}
