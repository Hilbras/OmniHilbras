import type { Guardrail, GuardrailInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface GuardrailRow {
  id: string;
  name: string;
  policy: string;
  enabled: number;
  created_at: string;
}

function toGuardrail(row: GuardrailRow): Guardrail {
  return {
    id: row.id,
    name: row.name,
    policy: JSON.parse(row.policy) as Record<string, unknown>,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export function createGuardrail(db: Database, input: GuardrailInput): Guardrail {
  const id = newId('guard');
  const createdAt = nowIso();
  const enabled = input.enabled !== false;
  db.prepare('INSERT INTO guardrails (id, name, policy, enabled, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    input.name,
    JSON.stringify(input.policy),
    enabled ? 1 : 0,
    createdAt,
  );
  return { id, name: input.name, policy: input.policy, enabled, createdAt };
}

export function listGuardrails(db: Database): Guardrail[] {
  const rows = db.prepare('SELECT * FROM guardrails ORDER BY name ASC').all() as unknown as GuardrailRow[];
  return rows.map(toGuardrail);
}

export function setGuardrailEnabled(db: Database, id: string, enabled: boolean): boolean {
  const result = db.prepare('UPDATE guardrails SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  return Number(result.changes) > 0;
}

export function deleteGuardrail(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM guardrails WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
