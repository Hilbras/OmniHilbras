import type { OpenAPIHono } from '@hono/zod-openapi';
import { batchInputSchema, batchStatusSchema, cachePutSchema, webhookInputSchema } from '@omnihilbras/contract';
import {
  type CredentialVault,
  createBatch,
  createWebhook,
  deleteCache,
  deleteWebhook,
  getBatch,
  getCache,
  listBatches,
  listCache,
  listWebhooks,
  newId,
  putCache,
  setWebhookEnabled,
  updateBatchStatus,
} from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { fail, isViewer, readJson, requireOwner } from '../http.ts';

const enableSchema = z.object({ enabled: z.boolean() });
const batchPatchSchema = z.object({
  status: batchStatusSchema,
  output: z.record(z.string(), z.unknown()).optional(),
});

export function registerPipelineRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  vault: CredentialVault | undefined,
): void {
  app.get('/v1/webhooks', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const data = listWebhooks(db);
    if (!isViewer(c)) return c.json({ object: 'list' as const, data });
    /**
     * A webhook URL is a secret: Slack/Discord paths and query strings authenticate the poster.
     * A viewer gets the origin so it can tell destinations apart, not a URL it could post to.
     */
    return c.json({
      object: 'list' as const,
      data: data.map((webhook) => ({
        ...webhook,
        url: (() => {
          try {
            return new URL(webhook.url).origin;
          } catch {
            return '(redacted)';
          }
        })(),
      })),
    });
  });

  app.post('/v1/webhooks', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, webhookInputSchema);
    if (!parsed.ok) return parsed.response;
    const id = newId('hook');
    let sealedSecret: string | undefined;
    if (parsed.value.secret) {
      if (!vault) return fail(c, 'SERVICE_UNAVAILABLE', 'The credential vault is not configured.');
      sealedSecret = vault.seal(id, parsed.value.secret);
    }
    return c.json(createWebhook(db, parsed.value, id, sealedSecret), 201);
  });

  app.patch('/v1/webhooks/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, enableSchema);
    if (!parsed.ok) return parsed.response;
    if (!setWebhookEnabled(db, c.req.param('id'), parsed.value.enabled)) {
      return fail(c, 'NOT_FOUND', 'Webhook not found.');
    }
    return c.json({ ok: true });
  });

  app.delete('/v1/webhooks/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    if (!deleteWebhook(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'Webhook not found.');
    return c.body(null, 204);
  });

  app.get('/v1/batches', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    return c.json({ object: 'list' as const, data: listBatches(db) });
  });

  app.post('/v1/batches', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, batchInputSchema);
    if (!parsed.ok) return parsed.response;
    return c.json(createBatch(db, parsed.value), 201);
  });

  app.get('/v1/batches/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const batch = getBatch(db, c.req.param('id'));
    return batch ? c.json(batch) : fail(c, 'NOT_FOUND', 'Batch not found.');
  });

  app.patch('/v1/batches/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, batchPatchSchema);
    if (!parsed.ok) return parsed.response;
    if (!updateBatchStatus(db, c.req.param('id'), parsed.value.status, parsed.value.output)) {
      return fail(c, 'NOT_FOUND', 'Batch not found.');
    }
    const batch = getBatch(db, c.req.param('id'));
    return batch ? c.json(batch) : fail(c, 'NOT_FOUND', 'Batch not found.');
  });

  app.get('/v1/cache', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    return c.json({ object: 'list' as const, data: listCache(db) });
  });

  app.get('/v1/cache/:key', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const value = getCache(db, c.req.param('key'));
    return value === null ? fail(c, 'NOT_FOUND', 'Cache entry not found.') : c.json({ key: c.req.param('key'), value });
  });

  app.put('/v1/cache/:key', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, cachePutSchema);
    if (!parsed.ok) return parsed.response;
    return c.json(putCache(db, c.req.param('key'), parsed.value.value, parsed.value.ttlSeconds), 200);
  });

  app.delete('/v1/cache/:key', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    if (!deleteCache(db, c.req.param('key'))) return fail(c, 'NOT_FOUND', 'Cache entry not found.');
    return c.body(null, 204);
  });
}
