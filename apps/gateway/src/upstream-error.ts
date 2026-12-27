import type { ErrorEnvelope } from '@omnihilbras/contract';
import { errorEnvelope } from '@omnihilbras/contract';
import { classifyProviderError, ProviderRequestError, providerErrorMessage } from '@omnihilbras/providers';

export interface ProviderFailureContext {
  requestId?: string;
  provider: string;
}

/**
 * Build the provider-failure envelope shared by `/v1/chat/completions`, `/v1/messages` and
 * `/v1/responses`: keep `PROVIDER_ERROR`, but add the normalized kind, a human hint and the
 * provider's own code/message so a client can say what actually went wrong.
 */
export function providerFailure(
  message: string,
  error: ProviderRequestError,
  context: ProviderFailureContext,
): ErrorEnvelope {
  const classification = classifyProviderError(error.status, error.body);
  return errorEnvelope('PROVIDER_ERROR', providerFailureMessage(message, error), {
    ...(context.requestId ? { requestId: context.requestId } : {}),
    provider: context.provider,
    status: error.status,
    ...(error.retryable || classification.retryable ? { retryable: true as const } : {}),
    providerCode: classification.code,
    ...(classification.detail ? { providerDetail: classification.detail } : {}),
    providerMessage: providerErrorMessage(error.status, error.body),
    hint: classification.hint,
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
  });
}

/**
 * The top-level message has to carry the cause on its own.
 *
 * Coding agents (Cline, Claude Code, Codex) render only `error.message` and discard the extra
 * fields, so "The provider stream failed." hid a 402 quota refusal behind a gateway-sounding
 * sentence. The status, normalized kind and the provider's own words belong in the message; the
 * structured fields stay for clients that understand them.
 */
export function providerFailureMessage(summary: string, error: ProviderRequestError): string {
  const classification = classifyProviderError(error.status, error.body);
  const detail = providerErrorMessage(error.status, error.body);
  const reason = `${error.status} ${classification.code}`;
  return detail ? `${summary} (${reason}): ${detail}` : `${summary} (${reason}).`;
}

/**
 * The HTTP status a streaming route answers when the provider failed before its first event.
 *
 * A refusal that arrived before any output keeps the provider's own status (429, 402, …) so an
 * OpenAI/Anthropic client retries it the way it would a direct call; a transport failure (status 0)
 * or an internal throw has no provider status and becomes 502.
 */
export function providerStreamFailureStatus(error: unknown, aborted: boolean): number {
  if (aborted) return 499;
  if (error instanceof ProviderRequestError && error.status >= 400 && error.status <= 599) return error.status;
  return 502;
}

/** What the usage row keeps about a failed request, so Requests/Reliability show the real cause. */
export function providerFailureMeta(
  error: ProviderRequestError,
  options: { internal?: boolean } = {},
): Record<string, unknown> {
  const classification = classifyProviderError(error.status, error.body);
  return {
    errorCode: classification.code,
    errorMessage: providerErrorMessage(error.status, error.body),
    ...(classification.detail ? { providerDetail: classification.detail } : {}),
    status: error.status,
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    ...(options.internal ? { internal: true } : {}),
  };
}

/**
 * A sentence for a throw that is not a `ProviderRequestError`.
 *
 * These come from inside the provider path — a credential refresh the provider rejected, a body the
 * adapter could not parse — so the client should read the cause, not "the gateway encountered an
 * unexpected error". Never include a stack or a credential.
 */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? (error.cause as { message?: unknown } | undefined)?.message : undefined;
  const text = typeof cause === 'string' && cause && !message.includes(cause) ? `${message}: ${cause}` : message;
  return text
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/\b(sk|pk|rk|nvapi|thk|apx)[-_][A-Za-z0-9_-]{8,}/gi, '$1-***')
    .slice(0, 300);
}

export function internalFailureMeta(error: unknown, status: number): Record<string, unknown> {
  return {
    errorCode: 'stream_error',
    errorMessage: error instanceof Error ? error.message : String(error),
    status,
    internal: true,
  };
}

/**
 * The failover trail for the usage row: how many accounts were tried and which ones.
 *
 * The v4 usage page counts a request with more than one attempt as a failover and lists the path;
 * without this every row looked like a single first-account success even when an earlier account
 * was refused and a sibling answered.
 */
export function attemptMeta(target: {
  attempts?: number;
  attemptPath?: Array<{
    providerId: string;
    connectionId?: string;
    outcome: 'ok' | 'error';
    errorCode?: string;
    latencyMs?: number;
  }>;
}): Record<string, unknown> {
  const path = target.attemptPath;
  if (!path || path.length === 0) return {};
  return {
    attempts: target.attempts ?? path.length,
    path: path.map((step) => ({
      providerId: step.providerId,
      ...(step.connectionId ? { connectionId: step.connectionId } : {}),
      outcome: step.outcome,
      ...(step.errorCode ? { errorCode: step.errorCode } : {}),
      ...(step.latencyMs === undefined ? {} : { latencyMs: step.latencyMs }),
    })),
  };
}

export function cancelledMeta(): Record<string, unknown> {
  return { errorCode: 'cancelled', errorMessage: 'The client disconnected before the provider finished.' };
}
