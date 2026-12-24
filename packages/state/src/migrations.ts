import type { Database } from './db.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'core',
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE connections (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        label TEXT NOT NULL,
        auth_type TEXT NOT NULL,
        account TEXT,
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX connections_provider ON connections(provider_id);
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'operator',
        allowlist TEXT,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL UNIQUE,
        at TEXT NOT NULL,
        provider_id TEXT,
        model TEXT,
        connection_id TEXT,
        api_key_id TEXT,
        endpoint TEXT NOT NULL,
        status INTEGER NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        cost_micro_usd INTEGER,
        latency_ms INTEGER,
        meta TEXT
      );
      CREATE INDEX usage_at ON usage(at);
      CREATE INDEX usage_api_key_at ON usage(api_key_id, at);
    `,
  },
  {
    version: 2,
    name: 'spend',
    sql: `
      CREATE TABLE spend_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        day TEXT NOT NULL,
        api_key_id TEXT,
        amount_micro_usd INTEGER NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT
      );
      CREATE INDEX spend_day ON spend_entries(day);
      CREATE INDEX spend_key_day ON spend_entries(api_key_id, day);
      CREATE TABLE budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT,
        window TEXT NOT NULL,
        limit_micro_usd INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX budgets_scope ON budgets(scope, scope_id, window);
    `,
  },
  {
    version: 3,
    name: 'prompts_mcp',
    sql: `
      CREATE TABLE prompts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        body TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX prompts_name_version ON prompts(name, version);
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        transport TEXT NOT NULL,
        config TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: 'guardrails_budgets',
    sql: `
      CREATE TABLE guardrails (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        policy TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      ALTER TABLE api_keys ADD COLUMN budget_micro_usd INTEGER;
    `,
  },
  {
    version: 5,
    name: 'webhooks_batches_cache',
    sql: `
      CREATE TABLE webhooks (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        events TEXT NOT NULL,
        secret TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE batches (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        input TEXT NOT NULL,
        output TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX batches_status ON batches(status);
      CREATE TABLE cache_entries (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX cache_expires ON cache_entries(expires_at);
    `,
  },
  {
    version: 6,
    name: 'api_key_operator_metadata',
    sql: `
      ALTER TABLE api_keys ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE api_keys ADD COLUMN limits TEXT;
      ALTER TABLE api_keys ADD COLUMN updated_at TEXT;
    `,
  },
  {
    version: 7,
    name: 'usage_cache_write',
    sql: `
      ALTER TABLE usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 8,
    name: 'token-saver-telemetry',
    sql: `
      ALTER TABLE usage ADD COLUMN saved_tokens INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usage ADD COLUMN saved_bytes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usage ADD COLUMN compression TEXT;
    `,
  },
  {
    version: 9,
    name: 'token-saver-accounting-v2',
    // Accounting v1 counted untouched non-tool bytes as "saved" for the tool shortener and repeated
    // whole-conversation byte figures for every compressed route, so a row could claim more tokens
    // than the prompt it sent. These figures are analytics, not billing, and no trustworthy per-row
    // correction exists; the invalid telemetry is cleared rather than leaving the dashboard to show
    // a discount that never happened. New rows carry `"accounting":2` in `compression`.
    sql: `
      UPDATE usage
         SET saved_tokens = 0, saved_bytes = 0, compression = NULL
       WHERE compression IS NOT NULL
         AND compression NOT LIKE '%"accounting":2%';
    `,
  },
  {
    version: 10,
    name: 'usage_upstream_and_cost_source',
    // A usage row recorded the requested model, not the id sent upstream, so a historical reprice
    // could not tell which catalog row billed it. `cost_source` records which rate was used
    // (provider catalog, models.dev, list table or the free-name rule) instead of leaving the page to
    // present an estimate as if it were a provider quote.
    sql: `
      ALTER TABLE usage ADD COLUMN upstream_model TEXT;
      ALTER TABLE usage ADD COLUMN cost_source TEXT;
    `,
  },
  {
    version: 11,
    name: 'xai_into_grok',
    // `xai` and `grok` were two cards for the same platform at api.x.ai. The duplicate provider is
    // removed; its saved accounts keep working as Grok accounts, and historical usage stays labelled
    // with the provider that actually served it.
    sql: `
      UPDATE connections SET provider_id = 'grok', updated_at = updated_at WHERE provider_id = 'xai';
    `,
  },
  {
    version: 12,
    name: 'spend_ledger_and_budget_period',
    // `recordUsage` used to write usage rows (what /v1/spend sums) without writing spend_entries
    // (what evaluateBudget sums), so a dollar budget never triggered. Backfill the ledger from
    // priced usage history once, make the (kind, ref) pair the idempotency guard, and store the
    // budget period the dashboard already lets a user pick (day | week | month | total).
    sql: `
      INSERT INTO spend_entries (at, day, api_key_id, amount_micro_usd, kind, ref)
      SELECT u.at, substr(u.at, 1, 10), u.api_key_id, u.cost_micro_usd, 'usage', u.request_id
        FROM usage u
       WHERE u.cost_micro_usd IS NOT NULL
         AND u.cost_micro_usd > 0
         AND NOT EXISTS (
           SELECT 1 FROM spend_entries s WHERE s.kind = 'usage' AND s.ref = u.request_id
         );
      CREATE INDEX IF NOT EXISTS spend_kind_ref ON spend_entries(kind, ref);
      ALTER TABLE api_keys ADD COLUMN budget_period TEXT;
    `,
  },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function currentVersion(db: Database): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

export function migrate(db: Database): number {
  let version = currentVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      version = migration.version;
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${migration.version} (${migration.name}) failed: ${String(error)}`);
    }
  }
  return version;
}
