import type { Webhook, WebhookInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface WebhookRow {
  id: string;
  url: string;
  events: string;
  secret: string | null;
  enabled: number;
  created_at: string;
}

function toWebhook(row: WebhookRow): Webhook {
  return {
    id: row.id,
    url: row.url,
    events: JSON.parse(row.events) as string[],
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export function createWebhook(
  db: Database,
  input: WebhookInput,
  id: string = newId('hook'),
  sealedSecret?: string,
): Webhook {
  const createdAt = nowIso();
  const enabled = input.enabled !== false;
  db.prepare('INSERT INTO webhooks (id, url, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    input.url,
    JSON.stringify(input.events),
    sealedSecret ?? null,
    enabled ? 1 : 0,
    createdAt,
  );
  return { id, url: input.url, events: input.events, enabled, createdAt };
}

export function listWebhooks(db: Database): Webhook[] {
  const rows = db.prepare('SELECT * FROM webhooks ORDER BY created_at DESC').all() as unknown as WebhookRow[];
  return rows.map(toWebhook);
}

export function setWebhookEnabled(db: Database, id: string, enabled: boolean): boolean {
  const result = db.prepare('UPDATE webhooks SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  return Number(result.changes) > 0;
}

export function deleteWebhook(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
