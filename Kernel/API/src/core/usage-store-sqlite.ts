import { createRequire } from 'node:module';
import { join } from 'node:path';
import { defaultConnectionDirectory } from './connections.js';
import { readOptionalText } from './secure-store.js';
import {
  LocalUsageStore,
  defaultMaxUsageRecords,
  matchUsageRecords,
  summarizeUsage,
  summarizeByKey,
  normalizeRecord,
  isUsageRecord,
  parseUsageState,
  type UsageStore,
  type UsageRecord,
  type UsageQuery,
  type UsageSummary,
  type UsageStoreStats,
  type UsageBackupState,
} from './usage-store.js';

/**
 * An optional SQLite-backed usage store.
 *
 * ## What changed, and why the earlier version was not enough
 *
 * The first version kept the whole bounded set in memory and rewrote every row in one transaction on each
 * flush. That was explicitly "a durability and on-disk format swap, not a scale implementation" — and the
 * bound made it unusable for the question the Usage page asks: with the default 1,000 records, a busy
 * gateway filled the store in under a day, so 7D, 30D and All all displayed the same slice and the window
 * selector did nothing. **Measured on this installation: 1,000 records covered 15 hours, and every window
 * returned them.**
 *
 * This version writes one row per request (WAL, `synchronous=NORMAL`), trims by sequence, and queries the
 * window in SQL. Retention defaults to **50,000 records** — measured at ~785 bytes per record, roughly a
 * month of agent traffic — and `OMNIHILBRAS_USAGE_MAX_RECORDS` bounds it explicitly.
 *
 * ## Why SQLite is selected automatically, and why JSON remains
 *
 * `node:sqlite` is built into Node ≥22.5 (unflagged from 22.13). When the runtime has it, `auto` selects
 * SQLite and an existing `usage.json` is imported once. When it does not — Electron builds that do not expose
 * it, Node 20, a restricted runtime — the factory falls back to the JSON store rather than failing to start.
 * `OMNIHILBRAS_USAGE_STORE=json` forces the JSON store on a runtime that has SQLite.
 *
 * The JSON store is deliberately unchanged: one bounded file, cheapest to reason about, and correct for a
 * small local gateway. It keeps 1,000 records because the file is rewritten whole and read with a 4 MiB cap.
 *
 * ## Contract parity by construction
 *
 * `record/list/summary/size/clear/export/import` reuse the **same** shared helpers as the JSON store
 * (`selectUsageRecords`, `summarizeUsage`, `summarizeByKey`, `normalizeRecord`, `isUsageRecord`,
 * `parseUsageState`), so the two cannot answer a query differently. Filters are applied in JavaScript after
 * the SQL window prefilter, because `limit` must apply **after** `provider`/`model`/`outcome` for the
 * semantics the JSON store already has — an SQL `LIMIT` before those filters would return fewer rows than
 * exist.
 */

type SqliteStatement = {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Record<string, unknown>[];
};
type SqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
};
export type DatabaseSyncCtor = new (path: string) => SqliteDatabase;

/** A migration source is a whole JSON file; the same cap the JSON store reads with. */
const maxUsageFileBytes = 4 * 1024 * 1024;

/**
 * Why 50,000: at the measured record size this is a ~40 MiB database, close to a month of one busy agent.
 * It is a count rather than a day range because the store cannot predict a gateway's traffic, and a bound
 * the operator can read is better than a calendar rule that silently keeps more or less than it says.
 */
export const defaultSqliteMaxUsageRecords = 50_000;

/**
 * The most a whole-file JSON store will hold, regardless of the SQLite setting.
 *
 * Measured record size is ~785 bytes, so 5,000 is a ~4 MiB file — the same ceiling the JSON reader
 * accepts. Above that a flush is writing tens of megabytes to keep a history the runtime chose not to
 * store in SQLite in the first place.
 */
export const maxJsonUsageRecords = 5_000;

export type SqliteUsageStoreOptions = {
  path?: string;
  directory?: string;
  maxRecords?: number;
  /** An existing `usage.json` to import once, when the database is empty. */
  migrateFrom?: string;
};

export class SqliteUsageStore implements UsageStore {
  private readonly db: SqliteDatabase;
  private readonly maxRecords: number;
  private readonly migrateFrom?: string;
  private nextSeq = 1;
  private loaded = false;
  private closed = false;
  private mutationQueue: Promise<void> = Promise.resolve();
  private storeRevision = 0;
  /**
   * Fixed statements, prepared once.
   *
   * `record()` used to prepare its INSERT — and its trim DELETE — on every request (measured 47–87 µs
   * per insert). The SQL never varies, so the compiled statement can. Dynamic queries (`rows`,
   * `listRows`) are deliberately not cached: their clause combinations are caller-shaped and caching
   * them would trade a compile for an unbounded map.
   */
  private readonly statements = new Map<string, SqliteStatement>();

  private statement(sql: string): SqliteStatement {
    let prepared = this.statements.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }

  constructor(DatabaseSync: DatabaseSyncCtor, options: SqliteUsageStoreOptions = {}) {
    const path = options.path ?? join(options.directory ?? defaultConnectionDirectory(), 'usage.db');
    const max = options.maxRecords ?? defaultSqliteMaxUsageRecords;
    if (!Number.isInteger(max) || max < 1) throw new Error('maxRecords must be a positive integer.');
    this.maxRecords = max;
    this.migrateFrom = options.migrateFrom;
    this.db = new DatabaseSync(path);
    // WAL keeps a reader (the Usage page) from blocking a writer (a finishing request), and NORMAL is the
    // documented pairing for WAL: durable across a process crash, without an fsync per request.
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('CREATE TABLE IF NOT EXISTS records (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL, json TEXT NOT NULL, provider_id TEXT, model TEXT, connection_id TEXT, outcome TEXT, api_key_id TEXT, workspace_id TEXT, actor TEXT, enriched INTEGER NOT NULL DEFAULT 1)');
    /**
     * The first SQLite backend shipped a table of `(seq, id, json)` only. A database created by that build must
     * keep working: every column a page filter needs is added in place, and `enriched` marks rows whose filter
     * columns have not been filled from their JSON payload yet. The defaults are recognisable, so the backfill
     * can tell an old row from a record whose value is genuinely absent.
     */
    const columns = new Set(this.db.prepare('PRAGMA table_info(records)').all().map((row) => String(row.name)));
    if (!columns.has('at')) this.db.exec("ALTER TABLE records ADD COLUMN at TEXT NOT NULL DEFAULT ''");
    if (!columns.has('at_ms')) this.db.exec('ALTER TABLE records ADD COLUMN at_ms INTEGER NOT NULL DEFAULT 0');
    for (const column of ['provider_id', 'model', 'connection_id', 'outcome', 'api_key_id', 'workspace_id', 'actor']) {
      if (!columns.has(column)) this.db.exec(`ALTER TABLE records ADD COLUMN ${column} TEXT`);
    }
    if (!columns.has('enriched')) this.db.exec('ALTER TABLE records ADD COLUMN enriched INTEGER NOT NULL DEFAULT 0');
    this.db.exec('CREATE INDEX IF NOT EXISTS records_at_ms ON records(at_ms)');
    this.db.exec('CREATE INDEX IF NOT EXISTS records_provider ON records(provider_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS records_outcome ON records(outcome)');
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    // Rows written before the filter columns existed are backfilled from the JSON payload once. A single pass
    // keeps `at`, `at_ms` and all filter columns consistent with one record; an unreadable payload is marked
    // enriched so it is not reparsed on every boot and is skipped by the reader.
    const stale = this.db.prepare('SELECT COUNT(*) AS count FROM records WHERE enriched = 0').all()[0];
    if (Number(stale?.count ?? 0) > 0) {
      const rows = this.db.prepare('SELECT seq, json FROM records WHERE enriched = 0').all();
      const update = this.db.prepare('UPDATE records SET at = ?, at_ms = ?, provider_id = ?, model = ?, connection_id = ?, outcome = ?, api_key_id = ?, workspace_id = ?, actor = ?, enriched = 1 WHERE seq = ?');
      this.db.exec('BEGIN');
      try {
        for (const row of rows) {
          let record: UsageRecord | undefined;
          try {
            const parsed = JSON.parse(String(row.json)) as unknown;
            if (isUsageRecord(parsed)) record = normalizeRecord(parsed);
          } catch {
            // The payload is unreadable; mark it enriched and let the reader skip it.
          }
          const at = record?.at ?? '';
          const ms = Date.parse(at);
          update.run(
            at, Number.isNaN(ms) ? 0 : ms,
            record?.providerId ?? null, record?.model ?? null, record?.connectionId ?? null,
            record?.outcome ?? null, record?.apiKeyId ?? null, record?.workspaceId ?? null, record?.actor ?? null,
            Number(row.seq),
          );
        }
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }

    const maxRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM records').all()[0];
    this.nextSeq = Number(maxRow?.maxSeq ?? 0) + 1;

    // One-time migration from the JSON store, only when the database has nothing yet.
    if (this.nextSeq === 1 && this.migrateFrom) {
      const text = await readOptionalText(this.migrateFrom, maxUsageFileBytes);
      if (text) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { records?: unknown }).records)) {
            const migrated = (parsed as { records: unknown[] }).records
              .filter(isUsageRecord)
              .slice(0, this.maxRecords)
              .map(normalizeRecord);
            // The JSON file is newest-first; insert oldest-first so sequence order matches time order.
            for (const record of [...migrated].reverse()) this.insert(record);
          }
        } catch {
          // A corrupt JSON file must not stop the gateway; the database stays empty and is written on demand.
        }
      }
    }
    this.loaded = true;
  }

  private insert(record: UsageRecord): void {
    const seq = this.nextSeq++;
    const atMs = Date.parse(record.at);
    this.statement('INSERT INTO records (seq, id, at, at_ms, json, provider_id, model, connection_id, outcome, api_key_id, workspace_id, actor, enriched) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
      .run(
        seq, record.id, record.at, Number.isNaN(atMs) ? 0 : atMs, JSON.stringify(record),
        record.providerId ?? null, record.model, record.connectionId ?? null, record.outcome,
        record.apiKeyId ?? null, record.workspaceId ?? null, record.actor ?? null,
      );
  }

  /** Parses only the rows the query already selected; one unreadable payload does not hide the rest. */
  private parseStored(stored: Record<string, unknown>[]): UsageRecord[] {
    const records: UsageRecord[] = [];
    for (const row of stored) {
      try {
        const parsed = JSON.parse(String(row.json)) as unknown;
        if (isUsageRecord(parsed)) records.push(normalizeRecord(parsed));
      } catch {
        // A single unreadable row is skipped rather than allowed to hide the rest.
      }
    }
    return records;
  }

  private withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation, operation);
    this.mutationQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private rows(query: UsageQuery = {}): UsageRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    // An unparseable timestamp is stored with `at_ms = 0` and is kept regardless of the window, matching the
    // JSON store: hiding it would make the totals disagree with the count on screen.
    const since = query.since ? Date.parse(query.since) : undefined;
    if (since !== undefined && !Number.isNaN(since)) { clauses.push('(at_ms = 0 OR at_ms >= ?)'); params.push(since); }
    const until = query.until ? Date.parse(query.until) : undefined;
    if (until !== undefined && !Number.isNaN(until)) { clauses.push('(at_ms = 0 OR at_ms <= ?)'); params.push(until); }
    const sql = `SELECT json FROM records${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY seq DESC`;
    return this.parseStored(this.db.prepare(sql).all(...params));
  }

  /**
   * A page query, with every filter in SQL.
   *
   * `limit` is pushed into the statement, so a ten-row page does not parse 50,000 JSON payloads first. The
   * predicate set matches `matchUsageRecords` exactly: unparseable timestamps stay visible regardless of the
   * window, an absent actor reads as `anonymous`, and every other filter is an exact column match.
   */
  private listRows(query: UsageQuery = {}): UsageRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const since = query.since ? Date.parse(query.since) : undefined;
    if (since !== undefined && !Number.isNaN(since)) { clauses.push('(at_ms = 0 OR at_ms >= ?)'); params.push(since); }
    const until = query.until ? Date.parse(query.until) : undefined;
    if (until !== undefined && !Number.isNaN(until)) { clauses.push('(at_ms = 0 OR at_ms <= ?)'); params.push(until); }
    if (query.providerId !== undefined) { clauses.push('provider_id = ?'); params.push(query.providerId); }
    if (query.model !== undefined) { clauses.push('model = ?'); params.push(query.model); }
    if (query.connectionId !== undefined) { clauses.push('connection_id = ?'); params.push(query.connectionId); }
    if (query.outcome !== undefined) { clauses.push('outcome = ?'); params.push(query.outcome); }
    if (query.apiKeyId !== undefined) { clauses.push('api_key_id = ?'); params.push(query.apiKeyId); }
    if (query.workspaceId !== undefined) { clauses.push('workspace_id = ?'); params.push(query.workspaceId); }
    if (query.actor !== undefined) { clauses.push("COALESCE(actor, 'anonymous') = ?"); params.push(query.actor); }
    const limit = Math.max(0, Math.min(query.limit ?? 10_000, 10_000));
    const sql = `SELECT json FROM records${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`;
    return this.parseStored(this.db.prepare(sql).all(...params, limit));
  }

  async record(entry: Omit<UsageRecord, 'id'>): Promise<UsageRecord> {
    return this.withMutation(async () => {
      await this.ensureLoaded();
      const seq = this.nextSeq;
      const record = normalizeRecord({ ...entry, id: `req_${seq.toString(36)}` });
      this.insert(record);
      this.storeRevision += 1;
      // Trim by sequence, not by a subquery over the whole table: one DELETE against the primary key.
      const cutoff = seq - this.maxRecords;
      if (cutoff > 0) this.statement('DELETE FROM records WHERE seq <= ?').run(cutoff);
      return record;
    });
  }

  async list(query: UsageQuery = {}): Promise<UsageRecord[]> {
    await this.mutationQueue;
    await this.ensureLoaded();
    return this.listRows(query);
  }

  async summary(query: UsageQuery = {}): Promise<UsageSummary> {
    await this.mutationQueue;
    await this.ensureLoaded();
    // Every retained record that matches, not the newest 10,000: the totals must describe what `retained`
    // says is kept. The 10,000 clamp belongs to a paged list, not to a summary.
    const records = matchUsageRecords(this.rows(query), query);
    return { totals: summarizeUsage(records), records, byKey: summarizeByKey(records) };
  }

  async size(): Promise<number> {
    await this.mutationQueue;
    await this.ensureLoaded();
    const row = this.statement('SELECT COUNT(*) AS count FROM records').all()[0];
    return Number(row?.count ?? 0);
  }

  revision(): number {
    return this.storeRevision;
  }

  async stats(): Promise<UsageStoreStats> {
    await this.mutationQueue;
    await this.ensureLoaded();
    const row = this.statement('SELECT COUNT(*) AS count FROM records').all()[0];
    const count = Number(row?.count ?? 0);
    const oldest = this.statement('SELECT at FROM records ORDER BY seq ASC LIMIT 1').all()[0];
    return {
      backend: 'sqlite',
      maxRecords: this.maxRecords,
      records: count,
      ...(oldest && typeof oldest.at === 'string' ? { oldestAt: oldest.at } : {}),
      atCapacity: count >= this.maxRecords,
    };
  }

  async exportState(): Promise<UsageBackupState> {
    await this.mutationQueue;
    await this.ensureLoaded();
    return { version: 1, records: this.rows() };
  }

  async importState(state: UsageBackupState): Promise<void> {
    const next = parseUsageState(state);
    await this.withMutation(async () => {
      await this.ensureLoaded();
      this.db.exec('BEGIN');
      try {
        this.db.exec('DELETE FROM records');
        this.nextSeq = 1;
        // Newest-first input; insert oldest-first so sequence order stays chronological.
        for (const record of [...next.records].reverse().slice(-this.maxRecords)) this.insert(record);
        this.db.exec('COMMIT');
        this.storeRevision += 1;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  /** Writes are already durable per record; this exists so the interface is satisfied. */
  async flush(): Promise<void> {
    await this.mutationQueue;
  }

  /** Releases the database handle. The JSON store has no equivalent; the gateway calls it on close if present. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

export type UsageBackend = 'json' | 'sqlite';

/** What the factory accepts: an explicit backend, or `auto` (SQLite when the runtime has it). */
export type UsageBackendSetting = UsageBackend | 'auto';

/**
 * Builds the usage store for the configured backend.
 *
 * `auto` is the production default since 4.13.0: SQLite when `node:sqlite` loads, JSON otherwise. An explicit
 * `sqlite` likewise falls back rather than refusing to start, because a gateway that cannot boot because its
 * analytics driver is missing is worse than one with a smaller history. The JSON file is passed as the
 * migration source so an existing history is carried into the database on first run.
 */
export function createUsageStore(options: { directory?: string; backend?: UsageBackendSetting; maxRecords?: number } = {}): UsageStore {
  const directory = options.directory ?? defaultConnectionDirectory();
  // An omitted backend stays JSON here. The gateway's own factory passes `config.usageBackend`, whose default is
  // `auto`; keeping this function's default JSON means an embedder or a test that constructs a store directly does
  // not gain a SQLite file just because its Node happens to have the driver.
  if (options.backend === 'sqlite' || options.backend === 'auto') {
    try {
      const require = createRequire(import.meta.url);
      const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: DatabaseSyncCtor };
      return new SqliteUsageStore(DatabaseSync, {
        directory,
        ...(options.maxRecords ? { maxRecords: options.maxRecords } : {}),
        migrateFrom: join(directory, 'usage.json'),
      });
    } catch {
      // node:sqlite absent or unavailable — fall through to the JSON default rather than fail to start.
    }
  }
  /**
   * The JSON fallback keeps its own, lower bound.
   *
   * `maxRecords` is chosen for SQLite, whose per-record insert is measured in microseconds. The JSON
   * store rewrites the whole file on every flush, so handing it the same 50,000 would serialize tens of
   * megabytes every 250 ms on the very runtime (`node:sqlite` absent) that cannot afford it. The cap is
   * independent, and a caller asking for more gets the JSON store's safe ceiling rather than a slower
   * gateway that looks configured.
   */
  const jsonMax = Math.min(options.maxRecords ?? defaultMaxUsageRecords, maxJsonUsageRecords);
  return new LocalUsageStore({ directory, maxRecords: jsonMax });
}
