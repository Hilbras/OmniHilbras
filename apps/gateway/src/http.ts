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

export async function readJson<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<Parsed<T>> {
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
