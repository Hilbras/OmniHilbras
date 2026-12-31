import type { ProviderErrorCode } from '@omnihilbras/contract';

/**
 * Provider error classification.
 *
 * Upstreams disagree about status codes and error bodies: a quota exhaustion can be a 400, 402, 403
 * or 429; a context overflow is usually a 400 with a provider-specific sentence; `invalid_api_key`
 * arrives as 400, 401 or 403 depending on the vendor. This module normalizes what the provider
 * actually said so the gateway can emit `providerCode`/`hint`/`retryAfterMs` alongside
 * `providerMessage`, and so account rotation can tell a dead credential from a full quota.
 */

export interface ProviderErrorClassification {
  code: ProviderErrorCode;
  hint: string;
  retryable: boolean;
  retryAfterMs?: number;
  /** True when retryAfterMs came from the provider, not a local fallback default. */
  retryAfterExplicit?: boolean;
  /** The provider's own machine code, when the body exposes one. */
  detail?: string;
  /** The provider's own human message, when the body exposes one. */
  message?: string;
}

/**
 * Whether the provider's wording says the **account** is restricted (not merely out of allowance).
 *
 * Rotating on a restriction sends the same fingerprint from the same address to the next account,
 * which is how one restricted account becomes several. The request stops and the account is cooled;
 * the person is told what the provider said.
 */
export function saysAccountRestricted(text: string): boolean {
  const wording = text.toLowerCase();
  return (
    wording.includes('request illegal') ||
    wording.includes('unusual activity') ||
    wording.includes('account has been restricted') ||
    wording.includes('account restricted') ||
    wording.includes('account is restricted') ||
    wording.includes('account suspended') ||
    wording.includes('account flagged') ||
    wording.includes('账号存在异常行为') ||
    wording.includes('已被限制') ||
    wording.includes('账号异常')
  );
}

/**
 * NVIDIA NIM answers `400 ... DEGRADED function cannot be invoked` when a model's backend cluster
 * is degraded. The account is fine and the model id is valid; retrying the same model later works,
 * so the rule is model-scoped (cool that model, not the account) and rotates to a sibling account.
 */
export function saysModelDegraded(text: string): boolean {
  return /degraded\s+function\s+cannot\s+be\s+invoked/i.test(text);
}

/** How long a model whose cluster reported degraded stays skipped (15 minutes). */
export const MODEL_DEGRADED_COOLDOWN_MS = 15 * 60_000;

/**
 * Whether the provider's wording says the account's **allowance** is gone, whatever the HTTP status.
 *
 * Aggregators report an exhausted plan as a 400 or 422 with `insufficient_quota` in the body; the
 * status alone reads as "the request was refused" (terminal) and the sibling account that could have
 * served the request is never asked. Matching the words first makes that plan rotate while a
 * genuinely malformed body still does not.
 */
export function saysQuotaGone(text: string): boolean {
  const wording = text.toLowerCase();
  return (
    wording.includes('insufficient_quota') ||
    wording.includes('insufficient quota') ||
    wording.includes('exceeded your current quota') ||
    wording.includes('exceeded your quota') ||
    wording.includes('quota exceeded') ||
    wording.includes('quota_exceeded') ||
    wording.includes('out of quota') ||
    wording.includes('out of credits') ||
    wording.includes('credit balance') ||
    wording.includes('insufficient balance') ||
    wording.includes('insufficient_balance') ||
    wording.includes('usage limit reached') ||
    wording.includes('usage_limit_reached') ||
    wording.includes('free_tier_limit_reached') ||
    wording.includes('free allowance') ||
    wording.includes('free trial') ||
    wording.includes('spending limit') ||
    wording.includes('rate_limit_exceeded') ||
    wording.includes('rate limit exceeded') ||
    wording.includes('too many requests') ||
    wording.includes('capacity exceeded')
  );
}

/**
 * Whether a failed attempt should move on to the **next account** of the same provider.
 *
 * Distinct from whether the same account is worth retrying: a 400 is not worth a second attempt on
 * one account, but a 400 whose body says `insufficient_quota` is a reason to try the sibling. The
 * provider's wording outranks its status, and an account restriction stops the rotation (see
 * `saysAccountRestricted`).
 *
 * - `402` / `403` / `404` / `429` and `5xx` rotate: they are how providers signal a spent allowance,
 *   a model not on this plan, a momentary limit, or an unhealthy host — a sibling answers the same
 *   request.
 * - A plain `400` / `422` without quota wording does not rotate: every account refuses it identically.
 * - `401` is not decided here: a caller may rotate to a sibling that holds its own credential (see
 *   `failoverAllowed` in `router.ts`), while an adapter that can refresh its own token does so first.
 */
export function shouldRotateAccount(status: number, body: string | undefined, aborted: boolean): boolean {
  if (aborted) return false;
  const wording = `${body ?? ''}`;
  if (saysAccountRestricted(wording)) return false;
  if (saysModelDegraded(wording)) return true;
  if (saysQuotaGone(wording)) return true;
  if (status === 402 || status === 403 || status === 404 || status === 429) return true;
  if (status >= 500) return true;
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

interface ParsedBody {
  detail?: string;
  message?: string;
  type?: string;
  retryAfterMs?: number;
}

function parseBody(body: string | undefined): ParsedBody {
  if (!body) return {};
  try {
    const json: unknown = JSON.parse(body);
    // A relay can wrap the whole error in a JSON string (`"<html>…"`).
    if (typeof json === 'string') return json.trim() ? { message: json.trim() } : {};
    const parsed = asRecord(json);
    if (!parsed) return {};
    const error = asRecord(parsed.error) ?? parsed;
    // A bare string under `error` is a sentence (Cline answers 404 with `{"error":"Not Found"}`).
    const errorText = typeof parsed.error === 'string' ? parsed.error.trim() : undefined;
    const rawDetail = firstString(
      error.code,
      error.reason,
      parsed.code,
      parsed.reason,
      error.title,
      parsed.title,
      error.type,
      parsed.type,
    );
    // RFC 7807 uses `type: "about:blank"` or a documentation URL; that is not a provider code.
    const detail =
      rawDetail && !/^about:blank$/i.test(rawDetail) && !/^https?:\/\//i.test(rawDetail) ? rawDetail : undefined;
    /*
     * `error_msg` and `msg` are what several relay panels (APISIX, and the one-api family) put the
     * human sentence in. Missing them echoed the raw JSON at the user, e.g.
     * `{"error_msg":"404 Route Not Found"}` instead of "404 Route Not Found".
     */
    const message = firstString(
      errorText,
      error.message,
      error.error_msg,
      error.msg,
      parsed.message,
      parsed.error_msg,
      parsed.msg,
      parsed.detail,
      parsed.error_description,
    );
    const type = firstString(error.type, parsed.type);
    const seconds = numeric(error.retry_after ?? parsed.retry_after);
    const millis = numeric(error.retry_after_ms ?? parsed.retry_after_ms);
    return {
      ...(detail ? { detail } : {}),
      ...(message ? { message } : {}),
      ...(type ? { type } : {}),
      ...(millis !== undefined && millis >= 0
        ? { retryAfterMs: Math.round(millis) }
        : seconds !== undefined && seconds >= 0
          ? { retryAfterMs: Math.round(seconds * 1000) }
          : {}),
    };
  } catch {
    // Plain-text, HTML or streamed error bodies: the text still classifies below.
    return {};
  }
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function retryAfterFromHeaders(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  const millis = numeric(headers.get('retry-after-ms'));
  if (millis !== undefined && millis >= 0) return Math.round(millis);
  const retryAfter = headers.get('retry-after')?.trim();
  if (!retryAfter) return undefined;
  const seconds = numeric(retryAfter);
  if (seconds !== undefined && seconds >= 0) return Math.round(seconds * 1000);
  // RFC 9110 permits either delta-seconds or an HTTP-date. Ignore malformed values, but keep a
  // past date as zero so callers know the server's requested delay has already elapsed.
  const timestamp = Date.parse(retryAfter);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined;
}

const HINTS: Record<ProviderErrorCode, string> = {
  auth: 'The provider rejected the credential. Re-check or re-sign-in this account.',
  permission: 'The credential is valid but is not allowed to use this resource or model.',
  rate_limit: 'The provider is throttling requests. Retry shortly or add another account.',
  quota: 'The account is out of quota or credits. Top it up, wait for the reset, or switch accounts.',
  model_not_found: 'The provider does not offer that model id for this account.',
  not_found: 'The provider endpoint was not found. Check the base URL.',
  context_length: 'The request exceeded the model context window. Shorten the history or prompt.',
  content_filter: 'The provider blocked the request under its content policy.',
  bad_request: 'The provider rejected the request shape. Check the model id and parameters.',
  overloaded: 'The provider is overloaded. Retry shortly.',
  timeout: 'The provider did not answer in time. Retry, possibly with a smaller request.',
  network: 'The provider could not be reached from the gateway.',
  server: 'The provider failed with a server error. Retry shortly.',
  unknown: 'The provider request failed for an unclassified reason.',
};

function classify(text: string, type: string | undefined): ProviderErrorCode {
  const haystack = `${text} ${type ?? ''}`.toLowerCase();
  const has = (...needles: string[]) => needles.some((needle) => haystack.includes(needle));

  if (
    has(
      'insufficient_quota',
      'quota exceeded',
      'quota_exceeded',
      'exceeded your current quota',
      'exceeded your quota',
      'out of quota',
      'out of credits',
      'credit balance',
      'billing',
      'payment required',
      'usage limit reached',
      'usage_limit_reached',
      'spending limit',
    )
  ) {
    return 'quota';
  }
  if (
    has(
      'context_length',
      'context window',
      'maximum context',
      'too many tokens',
      'reduce the length',
      'prompt is too long',
      'input is too long',
      'token limit',
    )
  ) {
    return 'context_length';
  }
  if (
    has(
      'content_filter',
      'content policy',
      'content management policy',
      'safety system',
      'safety_violation',
      'blocked by',
      'moderation',
    )
  ) {
    return 'content_filter';
  }
  if (has('model_not_found', 'model not found', 'no such model', 'unknown model', 'does not exist', 'not available')) {
    return 'model_not_found';
  }
  if (
    has('invalid_api_key', 'invalid api key', 'incorrect api key', 'invalid token', 'authentication', 'unauthorized')
  ) {
    return 'auth';
  }
  return 'unknown';
}

export function classifyProviderError(status: number, body?: string, headers?: Headers): ProviderErrorClassification {
  const parsed = parseBody(body);
  const headerRetry = retryAfterFromHeaders(headers);
  const text = `${body ?? ''} ${parsed.detail ?? ''}`.slice(0, 4000);
  const hint = (code: ProviderErrorCode) => HINTS[code];
  const finish = (code: ProviderErrorCode, retryable: boolean, retryAfterMs?: number): ProviderErrorClassification => ({
    code,
    hint: hint(code),
    retryable,
    ...(parsed.detail ? { detail: parsed.detail } : {}),
    ...(parsed.message ? { message: parsed.message } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(retryAfterMs !== undefined && (headerRetry !== undefined || parsed.retryAfterMs !== undefined)
      ? { retryAfterExplicit: true }
      : {}),
  });

  // fetch-level failures (no HTTP response) are reported by adapters as status 0.
  if (!Number.isFinite(status) || status <= 0) {
    return finish('network', true, 5000);
  }
  if (status === 401) {
    // Some gateways answer 401 with "quota exceeded"; the body wins over the status.
    if (classify(text, parsed.type) === 'quota') return finish('quota', true, 60_000);
    return finish('auth', false);
  }
  if (status === 402) return finish('quota', true, headerRetry ?? parsed.retryAfterMs ?? 60_000);
  if (status === 403) {
    const kind = classify(text, parsed.type);
    if (kind === 'quota') return finish('quota', true, headerRetry ?? parsed.retryAfterMs ?? 60_000);
    // "Authorization failed" / "invalid api key" / "invalid access token" without the usual
    // "authentication" spelling: a 403 that says the credential was refused is an auth failure,
    // not a permission one. The current hint told the user the credential was valid.
    if (
      /authorization failed|invalid api key|invalid_api_key|incorrect api key|invalid access token|invalid token|api key appears to be invalid/i.test(
        text,
      )
    ) {
      return finish('auth', false);
    }
    return finish('permission', false);
  }
  if (status === 404) {
    const kind = classify(text, parsed.type);
    if (kind === 'model_not_found') return finish('model_not_found', false);
    if (kind === 'not_found') return finish('not_found', false);
    // NVIDIA and similar gateways answer an unavailable model with a function/account sentence,
    // or a bare "model not supported". Both name the model, not the endpoint; the old default hint
    // told the user to check the base URL.
    if (
      /function .*not found|model not (?:found|supported)|unknown model|not found for account|is not available|not found for this account/i.test(
        text,
      )
    ) {
      return finish('model_not_found', false);
    }
    // Many gateways return a bare 404 for an unknown model id.
    return finish(/model/i.test(text) ? 'model_not_found' : 'not_found', false);
  }
  if (status === 408) return finish('timeout', true, headerRetry ?? parsed.retryAfterMs ?? 5000);
  // 410 Gone is how providers retire a model id (NVIDIA's end-of-life answers this way).
  if (status === 410) return finish('model_not_found', false);
  if (status === 413) {
    const kind = classify(text, parsed.type);
    return finish(kind === 'context_length' ? 'context_length' : 'bad_request', false);
  }
  if (status === 422) {
    const kind = classify(text, parsed.type);
    return finish(kind === 'unknown' ? 'bad_request' : kind, false);
  }
  if (status === 429) {
    const kind = classify(text, parsed.type);
    if (kind === 'quota') return finish('quota', true, headerRetry ?? parsed.retryAfterMs ?? 60_000);
    return finish('rate_limit', true, headerRetry ?? parsed.retryAfterMs ?? 5000);
  }
  if (status === 503 || status === 529) {
    return finish('overloaded', true, headerRetry ?? parsed.retryAfterMs ?? 5000);
  }
  if (status >= 500) {
    return finish('server', true, headerRetry ?? parsed.retryAfterMs ?? 5000);
  }
  if (status === 400) {
    const kind = classify(text, parsed.type);
    return finish(kind === 'unknown' ? 'bad_request' : kind, false);
  }
  return finish('unknown', false);
}

/**
 * A web page is not an API error.
 *
 * A wrong base URL (or a v4 origin copied without its API prefix) makes the host answer with its
 * HTML 404 page. Echoing that document into the UI produced a wall of Next.js markup where a
 * sentence belongs, so a markup body is summarized instead.
 */
function looksLikeMarkup(text: string): boolean {
  const start = text.trimStart().slice(0, 512);
  return (
    /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<\?xml\b|<!--)/i.test(start) ||
    /<\/(?:html|head|body)>/i.test(start)
  );
}

function markupTitle(text: string): string | undefined {
  const match = /<title[^>]*>([^<]{1,160})<\/title>/i.exec(text);
  const title = match?.[1]?.replace(/\s+/g, ' ').replace(/&amp;/g, '&').trim();
  return title || undefined;
}

function webPageMessage(text: string): string {
  const title = markupTitle(text);
  return `The endpoint answered with a web page${title ? ` ("${title}")` : ''} instead of an API response. Check that the base URL points at the provider's API.`;
}

/** The provider's own most useful sentence, for `providerMessage` without JSON or HTML noise. */
export function providerErrorMessage(status: number, body?: string): string {
  const parsed = parseBody(body);
  if (parsed.message) {
    // A relay can put its HTML page inside a JSON string; the sentence is still not an API error.
    if (looksLikeMarkup(parsed.message)) return webPageMessage(parsed.message);
    // Keep the machine code when the sentence does not already carry it (Kiro's
    // "Improperly formed request." hides REQUEST_BODY_INVALID in a sibling field).
    // Only a machine-looking code (snake/kebab/colon or ALL_CAPS) is worth appending; an RFC 7807
    // title such as "Gone" would just restate the sentence.
    const detail = parsed.detail;
    const codeLike = detail !== undefined && (/[_:-]/.test(detail) || /^[A-Z0-9_]+$/.test(detail));
    return codeLike && detail !== undefined && !parsed.message.includes(detail)
      ? `${parsed.message} (${detail})`
      : parsed.message;
  }
  const trimmed = (body ?? '').trim();
  if (!trimmed) return `The provider responded ${status}.`;
  if (looksLikeMarkup(trimmed)) return webPageMessage(trimmed);
  // Plain text: collapse whitespace so a multi-line engine trace stays one readable sentence.
  return trimmed.replace(/\s+/g, ' ').slice(0, 300) || `The provider responded ${status}.`;
}
