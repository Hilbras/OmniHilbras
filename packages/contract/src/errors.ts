import { z } from 'zod';

export const ERROR_CODES = [
  'INVALID_REQUEST',
  'MISDIRECTED_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'RATE_LIMITED',
  'BUDGET_EXCEEDED',
  'POLICY_DENIED',
  'PROVIDER_ERROR',
  'PROVIDER_UNAVAILABLE',
  'UPSTREAM_TIMEOUT',
  'STREAM_ERROR',
  'NOT_SUPPORTED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorCodeSchema = z.enum(ERROR_CODES);

/**
 * Normalized provider failure kinds. The top-level envelope stays `PROVIDER_ERROR`; this tells a
 * client what the upstream actually said so it can react (re-auth, back off, shrink context).
 */
export const PROVIDER_ERROR_CODES = [
  'auth',
  'permission',
  'rate_limit',
  'quota',
  'model_not_found',
  'not_found',
  'context_length',
  'content_filter',
  'bad_request',
  'overloaded',
  'timeout',
  'network',
  'server',
  'unknown',
] as const;

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export const providerErrorCodeSchema = z.enum(PROVIDER_ERROR_CODES);

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string().min(1),
    requestId: z.string().min(1).optional(),
    provider: z.string().min(1).optional(),
    status: z.number().int().min(100).max(599).optional(),
    retryable: z.literal(true).optional(),
    providerMessage: z.string().optional(),
    /** Normalized classification of the provider failure. */
    providerCode: providerErrorCodeSchema.optional(),
    /** The provider's own machine code (for example `invalid_api_key` or `insufficient_quota`). */
    providerDetail: z.string().optional(),
    /** A short, actionable sentence a UI can show verbatim. */
    hint: z.string().optional(),
    /** Milliseconds to wait before retrying, when the provider or the classifier knows. */
    retryAfterMs: z.number().int().min(0).optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  INVALID_REQUEST: 400,
  MISDIRECTED_REQUEST: 421,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  BUDGET_EXCEEDED: 402,
  POLICY_DENIED: 403,
  PROVIDER_ERROR: 502,
  PROVIDER_UNAVAILABLE: 503,
  UPSTREAM_TIMEOUT: 504,
  STREAM_ERROR: 502,
  NOT_SUPPORTED: 501,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};

export function statusForError(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

export function errorEnvelope(
  code: ErrorCode,
  message: string,
  extra: Omit<z.infer<typeof errorEnvelopeSchema>['error'], 'code' | 'message'> = {},
): ErrorEnvelope {
  return { error: { code, message, ...extra } };
}
