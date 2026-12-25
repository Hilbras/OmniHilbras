import type { Context } from 'hono';
import type { AppEnv } from '../../context.ts';
import { fail, requireOwner } from '../../http.ts';
import {
  getOperatorRecord,
  listOperatorRecords,
  type OperatorCollection,
  OperatorStoreError,
  removeOperatorRecord,
  saveOperatorRecord,
} from '../../operator-stores.ts';
import { type CompatDeps, readBody } from './types.ts';

/**
 * Operator stores: v4 kept proxy pools, tunnels and MITM profiles in their own encrypted files.
 * v5 keeps the same records in the settings table, sealed with the credential vault; the public
 * shape redacts proxy credentials and tunnel tokens.
 */
export function registerOperatorRoutes({ app, db, vault }: CompatDeps): void {
  // ── Operator stores ───────────────────────────────────────────────────────
  // v4 kept proxy pools, tunnels and MITM profiles in their own encrypted files. v5 keeps the same
  // records in the settings table, sealed with the credential vault; the public shape redacts proxy
  // credentials and tunnel tokens. HTTP(S) pools are applied to provider egress at dispatch; tunnels
  // and MITM profiles remain stores (see proxyPoolFailure and packages/providers/src/proxy.ts).
  const operatorCollections: Record<string, OperatorCollection> = {
    '/v1/mitm': 'mitm',
    '/v1/proxy-pools': 'proxyPools',
    '/v1/tunnels': 'tunnels',
  };
  const operatorLabel: Record<OperatorCollection, string> = {
    proxyPools: 'proxy pool',
    tunnels: 'tunnel',
    mitm: 'MITM profile',
  };
  const operatorFailure = (c: Context<AppEnv>, error: unknown): Response => {
    if (error instanceof OperatorStoreError) return fail(c, error.code, error.message);
    throw error;
  };
  for (const [base, collection] of Object.entries(operatorCollections)) {
    app.get(base, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      return c.json({ object: 'list' as const, data: listOperatorRecords(db, vault, collection) });
    });

    app.get(`${base}/:id`, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const record = getOperatorRecord(db, vault, collection, c.req.param('id'));
      return record
        ? c.json({ [collection === 'proxyPools' ? 'proxyPool' : collection === 'tunnels' ? 'tunnel' : 'mitm']: record })
        : fail(c, 'NOT_FOUND', `That ${operatorLabel[collection]} does not exist.`);
    });

    app.post(base, async (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const parsed = await readBody(c);
      if (!parsed.ok) return parsed.response;
      try {
        return c.json({ record: saveOperatorRecord(db, vault, collection, parsed.value) }, 201);
      } catch (error) {
        return operatorFailure(c, error);
      }
    });

    for (const method of ['put', 'patch'] as const) {
      app[method](`${base}/:id`, async (c) => {
        const denied = requireOwner(c);
        if (denied) return denied;
        const parsed = await readBody(c);
        if (!parsed.ok) return parsed.response;
        try {
          return c.json({
            record: saveOperatorRecord(db, vault, collection, { ...parsed.value, id: c.req.param('id') }),
          });
        } catch (error) {
          return operatorFailure(c, error);
        }
      });
    }

    app.delete(`${base}/:id`, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const id = c.req.param('id');
      return removeOperatorRecord(db, vault, collection, id)
        ? c.json({ deleted: true, id })
        : fail(c, 'NOT_FOUND', `That ${operatorLabel[collection]} does not exist.`);
    });
  }
}
