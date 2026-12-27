import type { Database } from '@omnihilbras/state';
import type { MergeObserver } from '../backup/sections.ts';
import {
  bindValue,
  isRecord,
  type Loose,
  type MergeStat,
  MIRRORED_TABLES,
  type MirroredTable,
  notify,
  stat,
  text,
} from './types.ts';

function columnsOf(db: Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function insertTableRow(db: Database, table: string, columns: string[], row: Loose, omit: string[] = []): void {
  const selected = columns.filter((column) => !omit.includes(column));
  db.prepare(
    `INSERT INTO ${table} (${selected.map((column) => `"${column}"`).join(', ')}) VALUES (${selected
      .map(() => '?')
      .join(', ')})`,
  ).run(...selected.map((column) => bindValue(row[column])));
}

function spendKey(row: Loose): string {
  return JSON.stringify([
    text(row.at),
    text(row.day),
    typeof row.api_key_id === 'string' ? row.api_key_id : null,
    Number(row.amount_micro_usd ?? 0),
    text(row.kind),
    typeof row.ref === 'string' ? row.ref : null,
  ]);
}

function budgetScope(row: Loose): string {
  return JSON.stringify([text(row.scope), typeof row.scope_id === 'string' ? row.scope_id : null, text(row.window)]);
}

function webhookKey(row: Loose): string {
  return JSON.stringify([
    text(row.url),
    text(row.events),
    typeof row.secret === 'string' ? row.secret : null,
    text(row.created_at),
  ]);
}

/**
 * Per-table identity: which local values already exist, and which of those a file row duplicates.
 *
 * SQLite's integer ids are installation-local, so usage/spend rows are inserted without their id and
 * identified by a natural key; this cannot overwrite a local row whose id happens to be the same
 * number. Tables with a text id keep it and also check their natural key, so a re-created row with
 * a new id is still recognised as the same budget, guardrail or webhook.
 */
interface TableSpec {
  omitId: boolean;
  existing(db: Database): string[];
  keys(row: Loose): string[] | undefined;
  label(row: Loose): string;
}

const SPECS: Record<MirroredTable, TableSpec> = {
  usage: {
    omitId: true,
    existing: (db) =>
      (db.prepare('SELECT request_id FROM usage').all() as unknown as Array<{ request_id: string }>).map(
        (row) => `req:${row.request_id}`,
      ),
    keys: (row) => {
      const requestId = text(row.request_id);
      return requestId ? [`req:${requestId}`] : undefined;
    },
    label: (row) => text(row.request_id) || 'usage row',
  },
  spend_entries: {
    omitId: true,
    existing: (db) =>
      (
        db
          .prepare('SELECT at, day, api_key_id, amount_micro_usd, kind, ref FROM spend_entries')
          .all() as unknown as Loose[]
      ).map((row) => `spend:${spendKey(row)}`),
    keys: (row) => [`spend:${spendKey(row)}`],
    label: (row) => `${text(row.kind) || 'spend'} ${text(row.day) || text(row.at)}`.trim(),
  },
  budgets: {
    omitId: false,
    existing: (db) =>
      (db.prepare('SELECT id, scope, scope_id, window FROM budgets').all() as unknown as Loose[]).flatMap((row) => [
        `id:${text(row.id)}`,
        `scope:${budgetScope(row)}`,
      ]),
    keys: (row) => {
      const id = text(row.id);
      return id ? [`id:${id}`, `scope:${budgetScope(row)}`] : undefined;
    },
    label: (row) => `${text(row.scope) || 'budget'} ${text(row.window)}`.trim(),
  },
  guardrails: {
    omitId: false,
    existing: (db) =>
      (db.prepare('SELECT id, name FROM guardrails').all() as unknown as Array<{ id: string; name: string }>).flatMap(
        (row) => [`id:${row.id}`, `name:${row.name}`],
      ),
    keys: (row) => {
      const id = text(row.id);
      const name = text(row.name);
      return id && name ? [`id:${id}`, `name:${name}`] : undefined;
    },
    label: (row) => text(row.name) || text(row.id) || 'guardrail',
  },
  webhooks: {
    omitId: false,
    existing: (db) =>
      (db.prepare('SELECT id, url, events, secret, created_at FROM webhooks').all() as unknown as Loose[]).flatMap(
        (row) => [`id:${text(row.id)}`, `hook:${webhookKey(row)}`],
      ),
    keys: (row) => {
      const id = text(row.id);
      return id ? [`id:${id}`, `hook:${webhookKey(row)}`] : undefined;
    },
    label: (row) => text(row.url) || text(row.id) || 'webhook',
  },
  batches: {
    omitId: false,
    existing: (db) =>
      (db.prepare('SELECT id FROM batches').all() as unknown as Array<{ id: string }>).map((row) => `id:${row.id}`),
    keys: (row) => {
      const id = text(row.id);
      return id ? [`id:${id}`] : undefined;
    },
    label: (row) => text(row.id) || 'batch',
  },
  cache_entries: {
    omitId: false,
    existing: (db) =>
      (db.prepare('SELECT key FROM cache_entries').all() as unknown as Array<{ key: string }>).map(
        (row) => `key:${row.key}`,
      ),
    keys: (row) => {
      const key = text(row.key);
      return key ? [`key:${key}`] : undefined;
    },
    label: (row) => text(row.key) || 'cache row',
  },
};

/** Add mirrored history rows the destination does not already have. */
export function mergeMirroredTables(
  db: Database,
  rawTables: Loose,
  result: Record<string, MergeStat>,
  observer?: MergeObserver,
): void {
  for (const table of MIRRORED_TABLES) {
    const rows = rawTables[table];
    if (!Array.isArray(rows)) continue;
    const columns = columnsOf(db, table);
    const counts = result[table] ?? stat();
    result[table] = counts;
    const spec = SPECS[table];
    if (!spec) continue;
    const known = new Set(spec.existing(db));

    for (const row of rows) {
      if (!isRecord(row)) {
        counts.skipped += 1;
        notify(observer, table, 'skipped', 'malformed row');
        continue;
      }
      const keys = spec.keys(row);
      if (!keys || keys.some((key) => known.has(key))) {
        counts.skipped += 1;
        notify(observer, table, 'skipped', spec.label(row));
        continue;
      }
      try {
        insertTableRow(db, table, columns, row, spec.omitId ? ['id'] : []);
        for (const key of keys) known.add(key);
        counts.added += 1;
        notify(observer, table, 'added', spec.label(row));
      } catch {
        counts.skipped += 1;
        notify(observer, table, 'skipped', spec.label(row));
      }
    }
  }
}
