import type { Database } from '@omnihilbras/state';
import { dayStart, monthStart, spendSince } from './spend.ts';

export interface BudgetDecision {
  allowed: boolean;
  spentMicroUsd: number;
  limitMicroUsd?: number;
  window?: 'day' | 'month';
  scope?: 'api_key' | 'global';
}

interface BudgetRow {
  id: string;
  scope: string;
  scope_id: string | null;
  window: string;
  limit_micro_usd: number;
}

/**
 * Checks the key's monthly budget plus any explicit budget rows. A refusal is
 * based on settled spend only; reservations are added by the caller if it needs
 * in-flight protection.
 */
export function evaluateBudget(db: Database, apiKeyId: string, at: Date = new Date()): BudgetDecision {
  const key = db
    .prepare('SELECT budget_micro_usd FROM api_keys WHERE id = ? AND revoked_at IS NULL')
    .get(apiKeyId) as unknown as { budget_micro_usd: number | null } | undefined;

  const monthSpent = spendSince(db, monthStart(at), apiKeyId);
  if (key?.budget_micro_usd !== null && key?.budget_micro_usd !== undefined) {
    if (monthSpent >= key.budget_micro_usd) {
      return {
        allowed: false,
        spentMicroUsd: monthSpent,
        limitMicroUsd: key.budget_micro_usd,
        window: 'month',
        scope: 'api_key',
      };
    }
    return {
      allowed: true,
      spentMicroUsd: monthSpent,
      limitMicroUsd: key.budget_micro_usd,
      window: 'month',
      scope: 'api_key',
    };
  }

  const rows = db
    .prepare("SELECT * FROM budgets WHERE (scope = 'api_key' AND scope_id = ?) OR scope = 'global'")
    .all(apiKeyId) as unknown as BudgetRow[];
  for (const row of rows) {
    const from = row.window === 'day' ? dayStart(at) : monthStart(at);
    const spent = row.scope === 'global' ? spendSince(db, from) : spendSince(db, from, apiKeyId);
    if (spent >= row.limit_micro_usd) {
      return {
        allowed: false,
        spentMicroUsd: spent,
        limitMicroUsd: row.limit_micro_usd,
        window: row.window === 'day' ? 'day' : 'month',
        scope: row.scope === 'global' ? 'global' : 'api_key',
      };
    }
  }
  return { allowed: true, spentMicroUsd: monthSpent };
}
