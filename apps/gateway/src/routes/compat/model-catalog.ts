import { fail, requireOwner } from '../../http.ts';
import { normalizeModelCatalog, readModelCatalog, writeModelCatalog } from '../../model-catalog.ts';
import { type CompatDeps, readBody } from './types.ts';

/**
 * The model catalog: aliases, custom model descriptors and disabled ids.
 *
 * One GET/PUT pair keeps the store small and atomic: the dashboard (or a curl user) reads the
 * catalog, edits it, and PUTs the whole document back. `normalizeModelCatalog` refuses a malformed
 * document instead of half-saving it, and `onChanged` rebuilds the router so the new aliases and
 * disabled set apply to the next request.
 */
export function registerModelCatalogRoutes({ app, db, onChanged }: CompatDeps): void {
  app.get('/v1/models/catalog', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    return c.json({ object: 'catalog' as const, ...readModelCatalog(db) });
  });

  app.put('/v1/models/catalog', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const validated = normalizeModelCatalog(parsed.value);
    if (!validated.ok) return fail(c, 'INVALID_REQUEST', validated.message);
    writeModelCatalog(db, validated.catalog);
    onChanged?.();
    return c.json({ object: 'catalog' as const, ...validated.catalog });
  });
}
