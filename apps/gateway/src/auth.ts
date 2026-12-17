import { timingSafeEqual } from 'node:crypto';
import { errorEnvelope } from '@omnihilbras/contract';
import { findApiKeyBySecret } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from './context.ts';

const PUBLIC_PATHS = new Set(['/', '/health', '/metrics', '/v1/openapi']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** POSTs that only read/estimate and must not require an operator key. */
const READ_ONLY_POSTS = new Set(['/v1/messages/count_tokens']);

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface AuthOptions {
  db: Database;
  dashboardToken?: string;
  /**
   * Evaluated per request, so the dashboard's auth toggle can turn enforcement on without a
   * restart. Absent means "always enforce" for callers that mount this middleware conditionally.
   */
  require?: () => boolean;
}

/**
 * API-key auth for the v1 surface. The dashboard uses the per-launch token
 * published by the launcher; API clients use a bearer key whose twin is stored
 * only as a SHA-256 hash. Viewers are read-only.
 */
export function authMiddleware(options: AuthOptions) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const enforced = options.require ? options.require() : true;
    c.set('authEnforced', enforced);
    if (!enforced) {
      await next();
      return;
    }
    const path = new URL(c.req.url).pathname;
    if (PUBLIC_PATHS.has(path)) {
      await next();
      return;
    }

    const dashboardToken = c.req.header('x-omnihilbras-dashboard-token');
    if (dashboardToken && options.dashboardToken && safeEqual(dashboardToken, options.dashboardToken)) {
      c.set('principal', { kind: 'dashboard', role: 'owner' });
      await next();
      return;
    }

    const header = c.req.header('authorization') ?? '';
    const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1];
    // Anthropic SDK/Claude Code present `x-api-key`; Gemini clients use `x-goog-api-key`.
    const presented = (bearer ?? c.req.header('x-api-key') ?? c.req.header('x-goog-api-key'))?.trim();
    if (!presented) {
      c.header('www-authenticate', 'Bearer realm="omnihilbras"');
      return c.json(errorEnvelope('UNAUTHORIZED', 'A bearer API key is required.'), 401);
    }

    const key = findApiKeyBySecret(options.db, presented);
    if (!key) {
      c.header('www-authenticate', 'Bearer realm="omnihilbras"');
      return c.json(errorEnvelope('UNAUTHORIZED', 'The API key is invalid or revoked.'), 401);
    }

    if (key.role === 'viewer' && !READ_METHODS.has(c.req.method) && !READ_ONLY_POSTS.has(path)) {
      return c.json(errorEnvelope('FORBIDDEN', 'This API key is read-only.'), 403);
    }

    c.set('principal', {
      kind: 'api-key',
      role: key.role,
      ...(key.id ? { apiKeyId: key.id } : {}),
    });
    await next();
  });
}
