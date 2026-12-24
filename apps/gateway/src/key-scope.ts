import { findApiKeyLimitsById, keyScopeDenial } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import type { Context } from 'hono';
import type { AppEnv } from './context.ts';
import { fail } from './http.ts';
import { keyRateLimiter } from './rate-limit.ts';

/**
 * Per-key limits on a resolved inference request (2026-12-24 audit finding 004): the model,
 * provider and route allowlists and the tokens-per-minute ceiling. Expiry and RPM are enforced in
 * the auth middleware for every authenticated request.
 */
export function checkKeyScope(
  c: Context<AppEnv>,
  db: Database,
  scope: { route: string; model: string; providerId: string; upstreamModel?: string },
): Response | undefined {
  const principal = c.get('principal');
  const apiKeyId = principal?.kind === 'api-key' ? principal.apiKeyId : undefined;
  if (!apiKeyId) return undefined;
  const limits = findApiKeyLimitsById(db, apiKeyId);

  const denial = keyScopeDenial(limits, scope);
  if (denial) return fail(c, 'POLICY_DENIED', denial);

  const tpm = keyRateLimiter.checkTokens(apiKeyId, limits.tpm);
  if (!tpm.allowed) {
    const retryAfterMs = tpm.retryAfterMs ?? 60_000;
    c.header('retry-after', String(Math.ceil(retryAfterMs / 1000)));
    return fail(c, 'RATE_LIMITED', 'This API key exceeded its tokens-per-minute limit.', { retryAfterMs });
  }
  return undefined;
}

/** Record tokens a completed request consumed against the key's rolling token minute. */
export function recordKeyTokens(apiKeyId: string | undefined, tokens: number): void {
  if (!apiKeyId) return;
  keyRateLimiter.recordTokens(apiKeyId, tokens);
}
