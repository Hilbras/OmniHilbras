import { type ErrorCode, type ErrorEnvelope, errorEnvelope, statusForError } from '@omnihilbras/contract';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { AppEnv } from './context.ts';

type ErrorDetails = Partial<Omit<ErrorEnvelope['error'], 'code' | 'message' | 'requestId'>>;

export function fail(c: Context<AppEnv>, code: ErrorCode, message: string, extra: ErrorDetails = {}): Response {
  if (code === 'UNAUTHORIZED') c.header('www-authenticate', 'Bearer realm="omnihilbras"');
  return c.json(errorEnvelope(code, message, { requestId: c.get('requestId'), ...extra }), statusForError(code) as 400);
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

/**
 * Owner-only capabilities: API-key issuance/revocation, MCP server configuration (which can start
 * a process), and settings that change enforcement.
 *
 * A missing principal means API-key auth is switched off for this workspace, i.e. whoever can reach
 * the loopback port is already the operator; a `viewer` or `operator` key is refused. The role
 * model used to be a label, so an operator key could mint an owner key and revoke the owner.
 */
export function requireOwner(c: Context<AppEnv>): Response | undefined {
  const principal = c.get('principal');
  if (!principal) return undefined;
  if (principal.kind === 'dashboard' || principal.role === 'owner') return undefined;
  return fail(c, 'FORBIDDEN', 'This action requires an owner API key.');
}

/** True for a read-only API key. The dashboard token is always an owner. */
export function isViewer(c: Context<AppEnv>): boolean {
  const principal = c.get('principal');
  return principal?.kind === 'api-key' && principal.role === 'viewer';
}

export async function readJson<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<Parsed<T>> {
  /**
   * A JSON route only accepts a JSON body.
   *
   * Without this, a cross-site HTML form (or a `text/plain` fetch, which is a CORS-safelisted
   * request and skips the preflight) could submit a valid JSON document to a same-origin proxy
   * that attaches credentials — the v4 dashboard proxy did exactly that. Browsers must preflight
   * `application/json`, so requiring it turns that class of request into a rejected one.
   */
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  if (contentType && !contentType.includes('application/json') && !contentType.includes('+json')) {
    return {
      ok: false,
      response: fail(c, 'INVALID_REQUEST', 'The request body must be sent as application/json.'),
    };
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be valid JSON.') };
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'body'}: ${issue.message}`)
      .join('; ');
    return { ok: false, response: fail(c, 'INVALID_REQUEST', message) };
  }
  return { ok: true, value: result.data };
}

export function readQuery<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Parsed<T> {
  const params = Object.fromEntries(new URL(c.req.url).searchParams);
  const result = schema.safeParse(params);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'query'}: ${issue.message}`)
      .join('; ');
    return { ok: false, response: fail(c, 'INVALID_REQUEST', message) };
  }
  return { ok: true, value: result.data };
}
