import { timingSafeEqual } from 'node:crypto';
import { type ApiKeyRole, errorEnvelope } from '@omnihilbras/contract';
import { findApiKeyWithLimits, keyExpired } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from './context.ts';
import { keyRateLimiter } from './rate-limit.ts';

/**
 * Public routes: reachable without a key. Everything else is governed by the route policy below.
 */
export const PUBLIC_PATHS = new Set(['/', '/health', '/metrics', '/v1/openapi']);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** POSTs that only read/estimate and must not require an operator key. */
const READ_ONLY_POSTS = new Set(['/v1/messages/count_tokens']);

type Role = ApiKeyRole;
const OWNER: readonly Role[] = ['owner'];
const OPERATOR: readonly Role[] = ['owner', 'operator'];
const VIEWER: readonly Role[] = ['owner', 'viewer'];
const ALL: readonly Role[] = ['owner', 'operator', 'viewer'];

export interface RouteRule {
  method: string;
  path: string;
  roles: readonly Role[];
}

function rule(method: string, path: string, roles: readonly Role[]): RouteRule {
  return { method, path, roles };
}

/**
 * Every authenticated route the gateway serves, with the key roles allowed to call it.
 *
 * The role model is: `owner` controls the workspace (keys, connections, settings, backups, MCP
 * servers, operator stores, OAuth sign-in); `operator` is the inference client key the dashboard
 * creates (chat/messages/responses, model list, inbound read-only MCP); `viewer` is read-only
 * observation (usage, logs, system, token-saver statistics).
 *
 * A route that is not classified here defaults to `owner` in `rolesForRoute` — deny by default —
 * and `route-policy-coverage.test.ts` fails when a registered route is missing from this table.
 */
export const ROUTE_POLICY: readonly RouteRule[] = [
  // ── Inference and model metadata ──────────────────────────────────────────
  rule('POST', '/v1/chat/completions', OPERATOR),
  rule('POST', '/v1/messages', OPERATOR),
  rule('POST', '/v1/responses', OPERATOR),
  rule('POST', '/v1/messages/count_tokens', ALL),
  rule('GET', '/v1/models', ALL),
  rule('GET', '/v1/models/availability', ALL),
  rule('GET', '/v1/models/info', ALL),
  rule('GET', '/v1/models/info/*', ALL),
  rule('POST', '/v1/mcp', OPERATOR),
  rule('GET', '/v1/mcp', OPERATOR),
  rule('POST', '/v1/token-saver/analyze', OPERATOR),
  rule('GET', '/v1/providers', ALL),
  rule('GET', '/v1/providers/:id', ALL),
  rule('GET', '/v1/translators', ALL),

  // ── Read-only observation ─────────────────────────────────────────────────
  rule('GET', '/v1/usage', VIEWER),
  rule('GET', '/v1/spend', VIEWER),
  rule('GET', '/v1/logs', VIEWER),
  rule('GET', '/v1/logs/stream', VIEWER),
  rule('GET', '/v1/events', VIEWER),
  rule('GET', '/v1/system', VIEWER),
  rule('GET', '/v1/system/info', VIEWER),
  rule('GET', '/v1/system/update', VIEWER),
  rule('GET', '/v1/health/:providerId', VIEWER),
  rule('GET', '/v1/token-saver/stats', VIEWER),
  rule('GET', '/v1/token-saver/retrieval/stats', VIEWER),

  // ── Control plane (owner only) ────────────────────────────────────────────
  // Keys
  rule('GET', '/v1/keys', OWNER),
  rule('POST', '/v1/keys', OWNER),
  rule('PATCH', '/v1/keys/:id', OWNER),
  rule('DELETE', '/v1/keys/:id', OWNER),
  // Connections and routing
  rule('GET', '/v1/connections', OWNER),
  rule('GET', '/v1/models/catalog', OWNER),
  rule('PUT', '/v1/models/catalog', OWNER),
  rule('GET', '/v1/connections/:id/quota', OWNER),
  rule('POST', '/v1/connections', OWNER),
  rule('PUT', '/v1/connections/:providerId', OWNER),
  rule('POST', '/v1/connections/:id/probe', OWNER),
  rule('POST', '/v1/connections/:id/test', OWNER),
  rule('POST', '/v1/connections/probe-all', OWNER),
  rule('POST', '/v1/connections/:providerId/check', OWNER),
  rule('POST', '/v1/connections/:id/models', OWNER),
  rule('DELETE', '/v1/connections/:id/models', OWNER),
  rule('POST', '/v1/connections/:id/models/refresh', OWNER),
  rule('PUT', '/v1/connections/:id/enabled', OWNER),
  rule('PUT', '/v1/connections/:id/responsibility', OWNER),
  rule('PUT', '/v1/connections/:id/resilience', OWNER),
  rule('PATCH', '/v1/connections/:id', OWNER),
  rule('DELETE', '/v1/connections/:id', OWNER),
  rule('PUT', '/v1/providers/:id/strategy', OWNER),
  rule('GET', '/v1/routing', OWNER),
  // Settings and shutdown
  rule('GET', '/v1/settings', OWNER),
  rule('PUT', '/v1/settings', OWNER),
  rule('PUT', '/v1/settings/require-api-key', OWNER),
  rule('PUT', '/v1/settings/token-saver', OWNER),
  rule('POST', '/v1/system/shutdown', OWNER),
  // Backup
  rule('POST', '/v1/backup/export', OWNER),
  rule('POST', '/v1/backup/import', OWNER),
  rule('POST', '/v1/backup/verify', OWNER),
  rule('POST', '/v1/backup/preview', OWNER),
  rule('GET', '/v1/backup/schedule', OWNER),
  rule('PUT', '/v1/backup/schedule', OWNER),
  rule('POST', '/v1/backup/schedule/run', OWNER),
  // MCP servers (GET is redacted for a viewer by the route itself)
  rule('GET', '/v1/mcp/servers', VIEWER),
  rule('POST', '/v1/mcp/servers', OWNER),
  rule('PUT', '/v1/mcp/servers/:id', OWNER),
  rule('PATCH', '/v1/mcp/servers/:id', OWNER),
  rule('DELETE', '/v1/mcp/servers/:id', OWNER),
  rule('POST', '/v1/mcp/servers/:id/test', OWNER),
  // Resources
  rule('GET', '/v1/prompts', OWNER),
  rule('POST', '/v1/prompts', OWNER),
  rule('POST', '/v1/prompts/:id/activate', OWNER),
  rule('POST', '/v1/prompts/:id/render', OWNER),
  rule('DELETE', '/v1/prompts/:id', OWNER),
  rule('GET', '/v1/skills', OWNER),
  rule('GET', '/v1/skills/:id', OWNER),
  rule('POST', '/v1/skills', OWNER),
  rule('PUT', '/v1/skills/:id', OWNER),
  rule('DELETE', '/v1/skills/:id', OWNER),
  rule('GET', '/v1/virtual-models', OWNER),
  rule('POST', '/v1/virtual-models', OWNER),
  rule('PUT', '/v1/virtual-models/:id', OWNER),
  rule('DELETE', '/v1/virtual-models/:id', OWNER),
  rule('GET', '/v1/guardrails', OWNER),
  rule('POST', '/v1/guardrails', OWNER),
  rule('PATCH', '/v1/guardrails/:id', OWNER),
  rule('DELETE', '/v1/guardrails/:id', OWNER),
  // Pipeline surfaces
  rule('GET', '/v1/webhooks', OWNER),
  rule('POST', '/v1/webhooks', OWNER),
  rule('PATCH', '/v1/webhooks/:id', OWNER),
  rule('DELETE', '/v1/webhooks/:id', OWNER),
  rule('GET', '/v1/batches', OWNER),
  rule('GET', '/v1/batches/:id', OWNER),
  rule('POST', '/v1/batches', OWNER),
  rule('PATCH', '/v1/batches/:id', OWNER),
  rule('GET', '/v1/cache', OWNER),
  rule('GET', '/v1/cache/:key', OWNER),
  rule('PUT', '/v1/cache/:key', OWNER),
  rule('DELETE', '/v1/cache/:key', OWNER),
  // Operator stores
  rule('GET', '/v1/proxy-pools', OWNER),
  rule('GET', '/v1/proxy-pools/:id', OWNER),
  rule('POST', '/v1/proxy-pools', OWNER),
  rule('PUT', '/v1/proxy-pools/:id', OWNER),
  rule('PATCH', '/v1/proxy-pools/:id', OWNER),
  rule('DELETE', '/v1/proxy-pools/:id', OWNER),
  rule('GET', '/v1/tunnels', OWNER),
  rule('GET', '/v1/tunnels/:id', OWNER),
  rule('POST', '/v1/tunnels', OWNER),
  rule('PUT', '/v1/tunnels/:id', OWNER),
  rule('PATCH', '/v1/tunnels/:id', OWNER),
  rule('DELETE', '/v1/tunnels/:id', OWNER),
  rule('GET', '/v1/mitm', OWNER),
  rule('GET', '/v1/mitm/:id', OWNER),
  rule('POST', '/v1/mitm', OWNER),
  rule('PUT', '/v1/mitm/:id', OWNER),
  rule('PATCH', '/v1/mitm/:id', OWNER),
  rule('DELETE', '/v1/mitm/:id', OWNER),
  // Token-saver control and runtime
  rule('GET', '/v1/token-saver/headroom/health', OWNER),
  rule('GET', '/v1/token-saver/:id', OWNER),
  rule('GET', '/v1/runtime/opencode', OWNER),
  rule('POST', '/v1/runtime/opencode/install', OWNER),
  rule('POST', '/v1/runtime/opencode/start', OWNER),
  // OAuth sign-in
  rule('POST', '/v1/oauth/kilocode/start', OWNER),
  rule('GET', '/v1/oauth/kilocode/session/:id', OWNER),
  rule('POST', '/v1/oauth/kiro/start', OWNER),
  rule('GET', '/v1/oauth/kiro/session/:id', OWNER),
  rule('POST', '/v1/oauth/kiro/import-token', OWNER),
  rule('POST', '/v1/oauth/kiro/api-key', OWNER),
  rule('POST', '/v1/oauth/kiro/social/start', OWNER),
  rule('POST', '/v1/oauth/nous/start', OWNER),
  rule('GET', '/v1/oauth/nous/session/:id', OWNER),
  rule('POST', '/v1/oauth/codex/start', OWNER),
  rule('GET', '/v1/oauth/codex/session/:id', OWNER),
  rule('POST', '/v1/oauth/zcode/start', OWNER),
  rule('GET', '/v1/oauth/zcode/session/:id', OWNER),
  rule('POST', '/v1/oauth/:provider/start', OWNER),
  rule('GET', '/v1/oauth/:provider/session/:id', OWNER),
  rule('ALL', '/v1/oauth/*', OWNER),
];

function escapeSegment(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function patternToRegex(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map((segment) => {
      if (segment === '*') return '.*';
      if (segment.startsWith(':')) return '[^/]+';
      return escapeSegment(segment);
    })
    .join('/');
  return new RegExp(`^${body}$`);
}

const COMPILED = ROUTE_POLICY.map((entry) => ({
  method: entry.method,
  path: entry.path,
  regex: patternToRegex(entry.path),
  roles: entry.roles,
}));

/**
 * Which key roles may call this method + path. Unknown routes are owner-only: a new route is
 * closed until someone classifies it here.
 */
export function rolesForRoute(method: string, path: string): readonly Role[] {
  const upper = method.toUpperCase();
  for (const entry of COMPILED) {
    if (entry.method !== 'ALL' && entry.method !== upper) continue;
    if (entry.regex.test(path)) return entry.roles;
  }
  return OWNER;
}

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
 * only as a SHA-256 hash. Each route declares the roles that may call it
 * (`ROUTE_POLICY`); anything unclassified is owner-only.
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

    const found = findApiKeyWithLimits(options.db, presented);
    if (!found) {
      c.header('www-authenticate', 'Bearer realm="omnihilbras"');
      return c.json(errorEnvelope('UNAUTHORIZED', 'The API key is invalid or revoked.'), 401);
    }
    const { key, limits } = found;

    if (keyExpired(limits)) {
      return c.json(errorEnvelope('FORBIDDEN', 'This API key has expired.'), 403);
    }

    const roles = rolesForRoute(c.req.method, path);
    if (!roles.includes(key.role)) {
      return c.json(errorEnvelope('FORBIDDEN', 'This API key role cannot access this route.'), 403);
    }

    // Belt and braces for a viewer: read-only regardless of how a route is classified.
    if (key.role === 'viewer' && !READ_METHODS.has(c.req.method) && !READ_ONLY_POSTS.has(path)) {
      return c.json(errorEnvelope('FORBIDDEN', 'This API key is read-only.'), 403);
    }

    if (key.id) {
      const rpm = keyRateLimiter.checkRequest(key.id, limits.rpm);
      if (!rpm.allowed) {
        const retryAfterSeconds = Math.ceil((rpm.retryAfterMs ?? 60_000) / 1000);
        c.header('retry-after', String(retryAfterSeconds));
        return c.json(
          errorEnvelope('RATE_LIMITED', 'This API key exceeded its requests-per-minute limit.', {
            retryAfterMs: rpm.retryAfterMs ?? 60_000,
          }),
          429,
        );
      }
    }

    c.set('principal', {
      kind: 'api-key',
      role: key.role,
      ...(key.id ? { apiKeyId: key.id } : {}),
    });
    await next();
  });
}
