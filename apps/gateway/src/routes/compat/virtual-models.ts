import { newId, nowIso } from '@omnihilbras/core';
import { fail, requireOwner } from '../../http.ts';
import {
  normalizePhaseConfig,
  normalizeRouterConfig,
  normalizeSmartConfig,
  normalizeTargets,
  readVirtualModels,
  type VirtualModel,
  writeVirtualModels,
} from '../../virtual-models.ts';
import { type CompatDeps, readBody } from './types.ts';

/** Virtual models (combos, the oh/auto router and oh/plan-exec): one stored schema for every strategy. */
export function registerVirtualModelRoutes({ app, db, onChanged }: CompatDeps): void {
  // ── Virtual models ────────────────────────────────────────────────────────
  // `strategy: 'router'` is the oh/auto brain+specialist model the map router executes; every other
  // strategy is the older target-list combo. Both share one stored schema.
  app.get('/v1/virtual-models', (c) => c.json({ object: 'list' as const, data: readVirtualModels(db) }));

  app.post('/v1/virtual-models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const input = parsed.value;
    const id = typeof input.id === 'string' && input.id ? input.id : newId('vm');
    if (
      (input.strategy === 'router' || input.strategy === 'phase') &&
      typeof input.strategy === 'string' &&
      !id.startsWith('oh/')
    ) {
      return fail(c, 'INVALID_REQUEST', 'A routed virtual model id must start with "oh/".');
    }
    const now = nowIso();
    const models = readVirtualModels(db);
    const existing = models.find((model) => model.id === id);
    const strategy = typeof input.strategy === 'string' ? input.strategy : (existing?.strategy ?? 'priority');
    const saved: VirtualModel = {
      ...existing,
      ...input,
      id,
      name: typeof input.name === 'string' && input.name ? input.name : (existing?.name ?? id),
      enabled: input.enabled !== false,
      strategy,
      targets: Array.isArray(input.targets) ? normalizeTargets(input.targets) : (existing?.targets ?? []),
      ...(strategy === 'router' ? normalizeRouterConfig(input, existing) : {}),
      ...(strategy === 'phase' ? normalizePhaseConfig(input, existing) : {}),
      ...(strategy === 'smart' ? normalizeSmartConfig(input, existing) : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    writeVirtualModels(db, [...models.filter((model) => model.id !== id), saved]);
    onChanged?.();
    return c.json({ model: saved }, 201);
  });

  app.put('/v1/virtual-models/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const models = readVirtualModels(db);
    const existing = models.find((model) => model.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Virtual model not found.');
    const strategy =
      typeof parsed.value.strategy === 'string' ? parsed.value.strategy : (existing.strategy ?? 'priority');
    if (strategy === 'router' && !existing.id.startsWith('oh/')) {
      return fail(c, 'INVALID_REQUEST', 'An auto-router model id must start with "oh/".');
    }
    if (strategy === 'phase' && !existing.id.startsWith('oh/')) {
      return fail(c, 'INVALID_REQUEST', 'A routed virtual model id must start with "oh/".');
    }
    const saved: VirtualModel = {
      ...existing,
      ...parsed.value,
      id: existing.id,
      strategy,
      targets: Array.isArray(parsed.value.targets) ? normalizeTargets(parsed.value.targets) : existing.targets,
      ...(strategy === 'router' ? normalizeRouterConfig(parsed.value, existing) : {}),
      ...(strategy === 'phase' ? normalizePhaseConfig(parsed.value, existing) : {}),
      ...(strategy === 'smart' ? normalizeSmartConfig(parsed.value, existing) : {}),
      createdAt: existing.createdAt,
      updatedAt: nowIso(),
    };
    writeVirtualModels(
      db,
      models.map((model) => (model.id === existing.id ? saved : model)),
    );
    onChanged?.();
    return c.json({ model: saved });
  });

  app.delete('/v1/virtual-models/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const models = readVirtualModels(db);
    const id = c.req.param('id');
    if (!models.some((model) => model.id === id)) return fail(c, 'NOT_FOUND', 'Virtual model not found.');
    writeVirtualModels(
      db,
      models.filter((model) => model.id !== id),
    );
    onChanged?.();
    return c.json({ deleted: true, id });
  });
}
