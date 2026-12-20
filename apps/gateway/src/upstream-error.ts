import type { ErrorEnvelope } from '@omnihilbras/contract';
import { errorEnvelope } from '@omnihilbras/contract';
import { classifyProviderError, type ProviderRequestError, providerErrorMessage } from '@omnihilbras/providers';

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

export function internalFailureMeta(error: unknown, status: number): Record<string, unknown> {
  return {
    errorCode: 'stream_error',
    errorMessage: error instanceof Error ? error.message : String(error),
    status,
    internal: true,
  };
}

export function cancelledMeta(): Record<string, unknown> {
  return { errorCode: 'cancelled', errorMessage: 'The client disconnected before the provider finished.' };
}
