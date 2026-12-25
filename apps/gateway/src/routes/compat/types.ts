import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Connection } from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import type { ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { Context } from 'hono';
import type { GatewayConfig } from '../../config.ts';
import type { AppEnv } from '../../context.ts';
import { fail, type Parsed } from '../../http.ts';

export type Loose = Record<string, unknown>;

/** The compat routes take the v4 payloads, which are looser than the v5 Zod schemas. */
export async function readBody(c: Context<AppEnv>): Promise<Parsed<Loose>> {
  try {
    const value: unknown = await c.req.json();
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { ok: true, value: value as Loose };
    }
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be a JSON object.') };
  } catch {
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be valid JSON.') };
  }
}

/** Everything a compat route module needs; `registerCompatRoutes` builds it once. */
export interface CompatDeps {
  app: OpenAPIHono<AppEnv>;
  db: Database;
  vault: CredentialVault | undefined;
  registry: ProviderRegistry | undefined;
  config: GatewayConfig;
  onChanged?: () => void;
  dataDir?: string;
  toV4: (connection: Connection) => unknown;
}
