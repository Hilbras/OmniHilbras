import type { Database } from '@omnihilbras/state';

export interface SpendEntry {
  at?: string;
  apiKeyId?: string;
  amountMicroUsd: number;
  kind: string;
  ref?: string;
}

export function appendSpend(db: Database, entry: SpendEntry): void {
  if (!Number.isInteger(entry.amountMicroUsd) || entry.amountMicroUsd < 0) {
    throw new Error('spend amount must be a non-negative integer of micro-USD');
  }
  const at = entry.at ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO spend_entries (at, day, api_key_id, amount_micro_usd, kind, ref)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(at, at.slice(0, 10), entry.apiKeyId ?? null, entry.amountMicroUsd, entry.kind, entry.ref ?? null);
}

export function spendSince(db: Database, fromDay: string, apiKeyId?: string): number {
  const row = apiKeyId
    ? (db
        .prepare(
          'SELECT COALESCE(SUM(amount_micro_usd), 0) AS total FROM spend_entries WHERE api_key_id = ? AND day >= ?',
        )
        .get(apiKeyId, fromDay) as unknown as { total: number })
    : (db
        .prepare('SELECT COALESCE(SUM(amount_micro_usd), 0) AS total FROM spend_entries WHERE day >= ?')
        .get(fromDay) as unknown as { total: number });
  return Number(row.total);
}

export function dayStart(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function monthStart(at: Date): string {
  return `${at.toISOString().slice(0, 7)}-01`;
}
