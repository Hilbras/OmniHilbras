import type { Database } from '@omnihilbras/state';
import { dayStart, monthStart, spendSince } from './spend.ts';

export type BudgetPeriod = 'day' | 'week' | 'month' | 'total';

export interface BudgetDecision {
  allowed: boolean;
  spentMicroUsd: number;
  limitMicroUsd?: number;
  window?: BudgetPeriod;
  scope?: 'api_key' | 'global';
}

interface BudgetRow {
  id: string;
  scope: string;
  scope_id: string | null;
  window: string;
  limit_micro_usd: number;
}

/** The first day (ISO date) of a budget period as of `at`. */
export function budgetPeriodStart(period: BudgetPeriod, at: Date): string {
  if (period === 'day') return dayStart(at);
  if (period === 'week') return new Date(at.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  if (period === 'total') return '0000-01-01';
  return monthStart(at);
}

/**
 * Checks the key's budget (with the period the dashboard stored: day, week, month or total) plus
 * any explicit budget rows. A refusal is based on settled spend only; reservations are added by
 * the caller if it needs in-flight protection.
 */
export function evaluateBudget(db: Database, apiKeyId: string, at: Date = new Date()): BudgetDecision {
  const key = db
    .prepare('SELECT budget_micro_usd, budget_period FROM api_keys WHERE id = ? AND revoked_at IS NULL')
    .get(apiKeyId) as unknown as { budget_micro_usd: number | null; budget_period: string | null } | undefined;

  const period: BudgetPeriod =
    key?.budget_period === 'day' ||
    key?.budget_period === 'week' ||
    key?.budget_period === 'month' ||
    key?.budget_period === 'total'
      ? key.budget_period
      : 'month';
  const periodSpent = spendSince(db, budgetPeriodStart(period, at), apiKeyId);
  if (key?.budget_micro_usd !== null && key?.budget_micro_usd !== undefined) {
    if (periodSpent >= key.budget_micro_usd) {
      return {
        allowed: false,
        spentMicroUsd: periodSpent,
        limitMicroUsd: key.budget_micro_usd,
        window: period,
        scope: 'api_key',
      };
    }
    return {
      allowed: true,
      spentMicroUsd: periodSpent,
      limitMicroUsd: key.budget_micro_usd,
      window: period,
      scope: 'api_key',
    };
  }

  const rows = db
    .prepare("SELECT * FROM budgets WHERE (scope = 'api_key' AND scope_id = ?) OR scope = 'global'")
    .all(apiKeyId) as unknown as BudgetRow[];
  for (const row of rows) {
    const window: BudgetPeriod = row.window === 'day' ? 'day' : 'month';
    const spent =
      row.scope === 'global'
        ? spendSince(db, budgetPeriodStart(window, at))
        : spendSince(db, budgetPeriodStart(window, at), apiKeyId);
    if (spent >= row.limit_micro_usd) {
      return {
        allowed: false,
        spentMicroUsd: spent,
        limitMicroUsd: row.limit_micro_usd,
        window,
        scope: row.scope === 'global' ? 'global' : 'api_key',
      };
    }
  }
  return { allowed: true, spentMicroUsd: periodSpent };
}
