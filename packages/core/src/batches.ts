import type { Batch, BatchInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface BatchRow {
  id: string;
  status: string;
  endpoint: string;
  input: string;
  output: string | null;
  created_at: string;
  updated_at: string;
}

function toBatch(row: BatchRow): Batch {
  return {
    id: row.id,
    status: row.status as Batch['status'],
    endpoint: row.endpoint,
    input: JSON.parse(row.input) as Record<string, unknown>,
    output: row.output === null ? null : (JSON.parse(row.output) as Record<string, unknown>),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createBatch(db: Database, input: BatchInput, id: string = newId('batch')): Batch {
  const now = nowIso();
  db.prepare(
    'INSERT INTO batches (id, status, endpoint, input, output, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, 'queued', input.endpoint, JSON.stringify(input.input), null, now, now);
  return {
    id,
    status: 'queued',
    endpoint: input.endpoint,
    input: input.input,
    output: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function getBatch(db: Database, id: string): Batch | undefined {
  const row = db.prepare('SELECT * FROM batches WHERE id = ?').get(id) as unknown as BatchRow | undefined;
  return row ? toBatch(row) : undefined;
}

export function listBatches(db: Database, limit = 50): Batch[] {
  const rows = db.prepare('SELECT * FROM batches ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as BatchRow[];
  return rows.map(toBatch);
}

export function updateBatchStatus(
  db: Database,
  id: string,
  status: Batch['status'],
  output?: Record<string, unknown> | null,
): boolean {
  const result = db
    .prepare('UPDATE batches SET status = ?, output = ?, updated_at = ? WHERE id = ?')
    .run(status, output === undefined || output === null ? null : JSON.stringify(output), nowIso(), id);
  return Number(result.changes) > 0;
}
