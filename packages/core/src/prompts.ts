import type { Prompt, PromptInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface PromptRow {
  id: string;
  name: string;
  body: string;
  version: number;
  active: number;
  updated_at: string;
}

function toPrompt(row: PromptRow): Prompt {
  return {
    id: row.id,
    name: row.name,
    body: row.body,
    version: row.version,
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

export function createPrompt(db: Database, input: PromptInput): Prompt {
  const latest = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS version FROM prompts WHERE name = ?')
    .get(input.name) as unknown as { version: number };
  const version = Number(latest.version) + 1;
  const id = newId('prompt');
  const updatedAt = nowIso();
  const active = input.activate === true;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO prompts (id, name, body, version, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      input.name,
      input.body,
      version,
      active ? 1 : 0,
      updatedAt,
    );
    if (active) {
      db.prepare('UPDATE prompts SET active = 0 WHERE name = ? AND id <> ?').run(input.name, id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return { id, name: input.name, body: input.body, version, active, updatedAt };
}

export function listPrompts(db: Database): Prompt[] {
  const rows = db.prepare('SELECT * FROM prompts ORDER BY name ASC, version DESC').all() as unknown as PromptRow[];
  return rows.map(toPrompt);
}

export function activatePrompt(db: Database, id: string): boolean {
  const row = db.prepare('SELECT name FROM prompts WHERE id = ?').get(id) as unknown as { name: string } | undefined;
  if (!row) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE prompts SET active = 0 WHERE name = ?').run(row.name);
    db.prepare('UPDATE prompts SET active = 1 WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return true;
}

export function deletePrompt(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM prompts WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
