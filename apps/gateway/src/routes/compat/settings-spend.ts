import { budgetPeriodStart } from '@omnihilbras/core';
import { fail, requireOwner } from '../../http.ts';
import { writeJsonSetting } from '../../v4.ts';
import { type CompatDeps, readBody } from './types.ts';

/** API-key enforcement toggle, the spend ledger page and the OpenCode runtime status. */
export function registerSettingsSpendRoutes({ app, db }: CompatDeps): void {
  // ── API-key enforcement ────────────────────────────────────────────────────
  app.put('/v1/settings/require-api-key', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.requireApiKey !== 'boolean')
      return fail(c, 'INVALID_REQUEST', 'requireApiKey must be a boolean.');
    writeJsonSetting(db, 'requireApiKey', parsed.value.requireApiKey);
    return c.json({ requireApiKey: parsed.value.requireApiKey });
  });

  // ── Spend ──────────────────────────────────────────────────────────────────
  app.get('/v1/spend', (c) => {
    const scope = c.req.query('scope') === 'workspace' ? 'workspace' : 'key';
    const id = c.req.query('id') ?? '';
    const period = (c.req.query('period') as 'day' | 'week' | 'month' | 'total' | undefined) ?? 'month';
    /**
     * The same window `evaluateBudget` uses (finding 005): the budget gate sums `spend_entries`,
     * the page sums `usage`, and both must agree. A key's stored `budget_period` wins over the
     * query when the caller asks for the key's own period; the query still narrows the displayed
     * spend window.
     */
    const keyBudget =
      scope === 'key' && id
        ? (db.prepare('SELECT budget_micro_usd, budget_period FROM api_keys WHERE id = ?').get(id) as unknown as
            | { budget_micro_usd: number | null; budget_period: string | null }
            | undefined)
        : undefined;
    const storedPeriod =
      keyBudget?.budget_period === 'day' ||
      keyBudget?.budget_period === 'week' ||
      keyBudget?.budget_period === 'month' ||
      keyBudget?.budget_period === 'total'
        ? keyBudget.budget_period
        : undefined;
    const effectivePeriod = storedPeriod ?? period;
    const sinceDay = budgetPeriodStart(effectivePeriod, new Date());
    const clauses = ['at >= ?'];
    const params: string[] = [sinceDay];
    if (scope === 'key' && id) {
      clauses.push('api_key_id = ?');
      params.push(id);
    }
    const row = db
      .prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens,
                COALESCE(SUM(cost_micro_usd), 0) AS cost,
                COUNT(CASE WHEN cost_micro_usd IS NULL THEN 1 END) AS unpriced
         FROM usage WHERE ${clauses.join(' AND ')}`,
      )
      .get(...params) as unknown as { requests: number; tokens: number; cost: number; unpriced: number };
    const budget = keyBudget?.budget_micro_usd ?? null;
    return c.json({
      ledger: true,
      scope,
      id,
      period,
      spend: {
        usd: Number(row.cost) / 1_000_000,
        usdMicros: Number(row.cost),
        tokens: Number(row.tokens),
        requests: Number(row.requests),
        unpricedRequests: Number(row.unpriced),
        heldUsd: 0,
      },
      ...(budget === null || budget === undefined
        ? {}
        : { budget: { usd: Number(budget) / 1_000_000, period: effectivePeriod } }),
      status: {
        allowed: budget === null || budget === undefined ? true : Number(row.cost) < Number(budget),
        ...(budget === null || budget === undefined
          ? {}
          : { remainingUsd: Math.max(0, (Number(budget) - Number(row.cost)) / 1_000_000) }),
        resetAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      },
    });
  });

  // ── OpenCode runtime ───────────────────────────────────────────────────────
  const runtimeState = {
    installed: false,
    serviceRunning: false,
    installPath: '',
    message: 'This gateway does not manage a local OpenCode runtime.',
  };
  app.get('/v1/runtime/opencode', (c) => c.json(runtimeState));
  app.post('/v1/runtime/opencode/install', (c) => c.json(runtimeState));
  app.post('/v1/runtime/opencode/start', (c) => fail(c, 'NOT_SUPPORTED', runtimeState.message));
}
