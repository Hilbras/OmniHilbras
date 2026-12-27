import type { OpenAPIHono } from '@hono/zod-openapi';
import { apiKeyCreateRequestSchema } from '@omnihilbras/contract';
import { createApiKey, listApiKeys, revokeApiKey } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { fail, readJson, requireOwner } from '../http.ts';
import { requireApiKeyEnabled, v4ApiKeys } from '../v4.ts';

/**
 * The key surface both generations read.
 *
 * v5's own clients read `{ object, data }` and the `{ key, secret }` creation response. The v4
 * dashboard's key page reads `{ keys, requireApiKey }` and each key's limits. Both are answered
 * from the same rows; `v4ApiKeys` is the projection and this file is where writes land.
 */

const patternList = z.array(z.string().trim().min(1)).nullable().optional();
const limitPatchSchema = z.object({
  name: z.string().min(1).optional(),
  /** Changing the role changes what the key may do (owner controls, operator infers, viewer reads). */
  role: z.enum(['owner', 'operator', 'viewer']).optional(),
  enabled: z.boolean().optional(),
  rpm: z.number().int().nonnegative().nullable().optional(),
  expiresAt: z
    .string()
    .nullable()
    .optional()
    .refine((value) => value === undefined || value === null || Number.isFinite(Date.parse(value)), {
      message: 'expiresAt must be an ISO date-time.',
    }),
  tpm: z.number().int().nonnegative().nullable().optional(),
  budget: z
    .object({
      usd: z.number().nonnegative().optional(),
      tokens: z.number().int().nonnegative().optional(),
      period: z.enum(['day', 'week', 'month', 'total']),
    })
    .nullable()
    .optional(),
  allowedProviders: patternList,
  allowedModels: patternList,
  allowedRoutes: patternList,
});

interface KeyRow {
  id: string;
  name: string;
  key_hash: string;
  prefix: string;
  role: string;
  enabled: number;
  limits: string | null;
  created_at: string;
  updated_at: string | null;
  revoked_at: string | null;
  budget_micro_usd: number | null;
  budget_period: string | null;
}

export function registerKeyRoutes(app: OpenAPIHono<AppEnv>, db: Database): void {
  app.get('/v1/keys', (c) =>
    c.json({
      object: 'list' as const,
      data: listApiKeys(db),
      keys: v4ApiKeys(db),
      // The effective value, not the stored one: with OMNIHILBRAS_REQUIRE_API_KEY unset the gateway
      // enforces auth even though the v4 toggle was never touched.
      requireApiKey: c.get('authEnforced') ?? requireApiKeyEnabled(db),
    }),
  );

  app.post('/v1/keys', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, apiKeyCreateRequestSchema);
    if (!parsed.ok) return parsed.response;
    const created = createApiKey(db, parsed.value);
    const apiKey = v4ApiKeys(db).find((key) => key.id === created.key.id);
    return c.json({ ...created, apiKey }, 201);
  });

  /**
   * Rename, pause, or change one key's limits.
   *
   * v4 sent one intent per call, because `rpm` and `expiresAt` answer different questions. This
   * handler applies each field that is present, leaves absent fields alone, and treats `null` as
   * "clear this limit".
   */
  app.patch('/v1/keys/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, limitPatchSchema);
    if (!parsed.ok) return parsed.response;
    const id = c.req.param('id');
    const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as unknown as KeyRow | undefined;
    if (!row || row.revoked_at !== null) return fail(c, 'NOT_FOUND', 'API key not found.');
    const input = parsed.value;

    if (input.name !== undefined) {
      db.prepare('UPDATE api_keys SET name = ? WHERE id = ?').run(input.name, id);
    }
    if (input.enabled !== undefined) {
      db.prepare('UPDATE api_keys SET enabled = ? WHERE id = ?').run(input.enabled ? 1 : 0, id);
    }
    if (input.role !== undefined) {
      db.prepare('UPDATE api_keys SET role = ? WHERE id = ?').run(input.role, id);
    }

    let limits: Record<string, unknown> = {};
    if (row.limits) {
      try {
        limits = JSON.parse(row.limits) as Record<string, unknown>;
      } catch {
        limits = {};
      }
    }
    const keys = ['rpm', 'expiresAt', 'tpm', 'budget', 'allowedProviders', 'allowedModels', 'allowedRoutes'] as const;
    let limitsChanged = false;
    for (const key of keys) {
      const value = input[key];
      if (value === undefined) continue;
      limitsChanged = true;
      if (value === null) delete limits[key];
      else limits[key] = value;
    }
    if (limitsChanged) {
      db.prepare('UPDATE api_keys SET limits = ? WHERE id = ?').run(
        Object.keys(limits).length === 0 ? null : JSON.stringify(limits),
        id,
      );
    }
    if (input.budget !== undefined) {
      // A v5 budget lives in its own column; a v4 `budget.usd` is the same guardrail in USD.
      // The period is stored beside it and `evaluateBudget` sums spend over that window.
      if (input.budget === null) {
        db.prepare('UPDATE api_keys SET budget_micro_usd = NULL, budget_period = NULL WHERE id = ?').run(id);
      } else if (typeof input.budget.usd === 'number') {
        db.prepare('UPDATE api_keys SET budget_micro_usd = ?, budget_period = ? WHERE id = ?').run(
          Math.round(input.budget.usd * 1_000_000),
          input.budget.period,
          id,
        );
      }
    }
    db.prepare('UPDATE api_keys SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);

    const apiKey = v4ApiKeys(db).find((key) => key.id === id);
    return c.json({ apiKey, key: listApiKeys(db).find((key) => key.id === id) });
  });

  app.delete('/v1/keys/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    if (!revokeApiKey(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'API key not found.');
    return c.body(null, 204);
  });
}
