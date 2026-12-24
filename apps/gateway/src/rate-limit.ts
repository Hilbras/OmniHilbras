/**
 * In-memory sliding-window rate limiting for per-key `rpm` and `tpm` limits.
 *
 * The gateway is a single process (the desktop forks one utility process), so the window lives in
 * memory. Counters reset when the gateway restarts; that is acceptable for a client rate limit.
 */

const WINDOW_MS = 60_000;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs?: number;
  limit?: number;
}

export class KeyRateLimiter {
  private readonly requests = new Map<string, number[]>();
  private readonly tokens = new Map<string, Array<{ at: number; tokens: number }>>();
  private now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Record one request against the key's rolling minute; false when `rpm` is exceeded. */
  checkRequest(keyId: string, rpm: number | undefined): RateLimitResult {
    if (rpm === undefined) return { allowed: true };
    const at = this.now();
    const recent = (this.requests.get(keyId) ?? []).filter((time) => at - time < WINDOW_MS);
    if (recent.length >= rpm) {
      this.requests.set(keyId, recent);
      const oldest = recent[0] ?? at;
      return { allowed: false, retryAfterMs: Math.max(1, WINDOW_MS - (at - oldest)), limit: rpm };
    }
    recent.push(at);
    this.requests.set(keyId, recent);
    return { allowed: true, limit: rpm };
  }

  /** Check the rolling token minute before a request is dispatched. */
  checkTokens(keyId: string, tpm: number | undefined): RateLimitResult {
    if (tpm === undefined) return { allowed: true };
    const at = this.now();
    const recent = (this.tokens.get(keyId) ?? []).filter((entry) => at - entry.at < WINDOW_MS);
    this.tokens.set(keyId, recent);
    const used = recent.reduce((sum, entry) => sum + entry.tokens, 0);
    if (used >= tpm) {
      const oldest = recent[0]?.at ?? at;
      return { allowed: false, retryAfterMs: Math.max(1, WINDOW_MS - (at - oldest)), limit: tpm };
    }
    return { allowed: true, limit: tpm };
  }

  /** Record tokens actually consumed by a completed request (after the provider reported usage). */
  recordTokens(keyId: string, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const at = this.now();
    const recent = (this.tokens.get(keyId) ?? []).filter((entry) => at - entry.at < WINDOW_MS);
    recent.push({ at, tokens });
    this.tokens.set(keyId, recent);
  }

  /** Test helper: forget every counter. */
  reset(): void {
    this.requests.clear();
    this.tokens.clear();
  }
}

/** The process-wide limiter the auth middleware and inference routes share. */
export const keyRateLimiter = new KeyRateLimiter();
