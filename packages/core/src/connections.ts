import type { Connection, ConnectionInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface ConnectionRow {
  id: string;
  provider_id: string;
  label: string;
  auth_type: string;
  account: string | null;
  priority: number;
  enabled: number;
  data: string;
  created_at: string;
  updated_at: string;
}

function toConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    providerId: row.provider_id,
    label: row.label,
    authType: row.auth_type as Connection['authType'],
    priority: row.priority,
    enabled: row.enabled === 1,
    ...(row.account === null ? {} : { account: row.account }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(JSON.parse(row.data) as Record<string, unknown>),
  };
}

/**
 * `data` is the caller's opaque record. Secrets must already be sealed by the
 * credential vault; this repository never accepts plaintext credentials.
 */
export function createConnection(
  db: Database,
  input: ConnectionInput,
  data: Record<string, unknown> = {},
  id: string = newId('conn'),
): Connection {
  const now = nowIso();
  db.prepare(
    `INSERT INTO connections (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.providerId,
    input.label ?? input.providerId,
    input.authType,
    input.account ?? null,
    input.priority ?? 0,
    input.enabled === false ? 0 : 1,
    JSON.stringify(data),
    now,
    now,
  );
  return {
    id,
    providerId: input.providerId,
    label: input.label ?? input.providerId,
    authType: input.authType,
    priority: input.priority ?? 0,
    enabled: input.enabled !== false,
    ...(input.account === undefined ? {} : { account: input.account }),
    createdAt: now,
    updatedAt: now,
    ...data,
  };
}

/**
 * Rewrites one connection in place.
 *
 * `PUT /v1/connections/:providerId` is an upsert: the dashboard's Edit dialog names its own row and
 * sends the new key. Treating that as a create was a `UNIQUE constraint failed: connections.id`
 * 500 — a saved account could never have its key or endpoint edited.
 */
export function updateConnection(
  db: Database,
  id: string,
  input: {
    label?: string;
    authType?: Connection['authType'];
    account?: string | null;
    priority?: number;
    enabled?: boolean;
  },
  data?: Record<string, unknown>,
): Connection | undefined {
  const row = getConnectionRow(db, id);
  if (!row) return undefined;
  db.prepare(
    `UPDATE connections
        SET label = ?, auth_type = ?, account = ?, priority = ?, enabled = ?, data = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    input.label ?? row.label,
    input.authType ?? row.auth_type,
    input.account === undefined ? row.account : input.account,
    input.priority ?? row.priority,
    input.enabled === undefined ? row.enabled : input.enabled ? 1 : 0,
    data === undefined ? row.data : JSON.stringify(data),
    nowIso(),
    id,
  );
  return getConnection(db, id);
}

/** The caller-owned part of a connection's `data` column, or undefined when the id is gone. */
export function readConnectionData(db: Database, id: string): Record<string, unknown> | undefined {
  const row = getConnectionRow(db, id);
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.data) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function getConnectionRow(db: Database, id: string): ConnectionRow | undefined {
  return db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as ConnectionRow | undefined;
}

export function listConnections(db: Database): Connection[] {
  const rows = db
    .prepare('SELECT * FROM connections ORDER BY priority ASC, created_at ASC')
    .all() as unknown as ConnectionRow[];
  return rows.map(toConnection);
}

export function getConnection(db: Database, id: string): Connection | undefined {
  const row = db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as unknown as ConnectionRow | undefined;
  return row ? toConnection(row) : undefined;
}

/**
 * Whether another account of the same provider already carries this name.
 *
 * Accounts of one provider are told apart by their name (the accounts panel titles each row with
 * it), so two rows called the same thing made a provider with a dozen accounts unmanageable and a
 * "test account" ambiguous. A rename checks against the other rows only, so saving an edit that
 * keeps the current name is not a collision with itself.
 */
export function connectionNameTaken(db: Database, providerId: string, name: string, exceptId?: string): boolean {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return false;
  return listConnections(db).some(
    (connection) =>
      connection.providerId === providerId &&
      connection.id !== exceptId &&
      connection.label.trim().toLowerCase() === wanted,
  );
}

/**
 * A unique name for an account whose credential already identifies it (an OAuth email) when the
 * provider already has a row with that label: `x@y.com` → `x@y.com (2)`.
 */
export function uniqueConnectionName(db: Database, providerId: string, name: string, exceptId?: string): string {
  const base = name.trim() || providerId;
  if (!connectionNameTaken(db, providerId, base, exceptId)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base} (${suffix})`;
    if (!connectionNameTaken(db, providerId, candidate, exceptId)) return candidate;
  }
  return `${base} (${Date.now()})`;
}

export function setConnectionEnabled(db: Database, id: string, enabled: boolean): boolean {
  const result = db
    .prepare('UPDATE connections SET enabled = ?, updated_at = ? WHERE id = ?')
    .run(enabled ? 1 : 0, nowIso(), id);
  return Number(result.changes) > 0;
}

export function deleteConnection(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM connections WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

/**
 * Record what a credential probe established, in the connection's opaque data.
 *
 * `models` is what the provider itself listed, so the detail page can show the account's real catalog
 * rather than the static seed. The timestamp is the only claim: a probe ran and was accepted then.
 */
export function setConnectionProbe(
  db: Database,
  id: string,
  probe: { verifiedAt: string; models: string[]; latencyMs: number },
): boolean {
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(id) as unknown as
    | { data: string }
    | undefined;
  if (!row) return false;
  const data = JSON.parse(row.data) as Record<string, unknown>;
  data.probe = probe;
  const result = db
    .prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(data), nowIso(), id);
  return Number(result.changes) > 0;
}

/**
 * Record a catalog the provider published, without claiming the credential was accepted.
 *
 * A public `/models` (Hugging Face, NVIDIA) is a fact about the provider, not about this token. When
 * a completion check is refused, the models still belong on the card and in routing, so they live in
 * `catalog` — a field health and credential state never read. `probe` stays reserved for an accepted
 * check, which is the only thing that may mark the account verified.
 */
export function setConnectionCatalog(
  db: Database,
  id: string,
  models: string[],
  meta?: Record<string, unknown>,
): boolean {
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(id) as unknown as
    | { data: string }
    | undefined;
  if (!row) return false;
  const data = JSON.parse(row.data) as Record<string, unknown>;
  data.catalog = { models, fetchedAt: nowIso() };
  if (meta && Object.keys(meta).length > 0) {
    const existing = data.modelMeta && typeof data.modelMeta === 'object' ? data.modelMeta : {};
    data.modelMeta = { ...(existing as Record<string, unknown>), ...meta };
  }
  const result = db
    .prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(data), nowIso(), id);
  return Number(result.changes) > 0;
}

/** The model ids a connection can route, from an accepted probe or a public catalog. */
export function connectionModelIds(connection: unknown): string[] {
  const data = connection as { probe?: { models?: unknown }; catalog?: { models?: unknown } } | null;
  const probe = data?.probe?.models;
  if (Array.isArray(probe) && probe.length > 0) return probe.filter((id): id is string => typeof id === 'string');
  const catalog = data?.catalog?.models;
  return Array.isArray(catalog) ? catalog.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Replace only the sealed credential (and its expiry), leaving probe/router state intact.
 *
 * A refresh happens on the request path, so it must be one atomic write: readers either see the old
 * pair or the new one, never a credential that disagrees with `credentialExpiresAt`.
 */
export function setConnectionCredential(db: Database, id: string, sealed: string, expiresAt?: string): boolean {
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(id) as unknown as
    | { data: string }
    | undefined;
  if (!row) return false;
  const data = JSON.parse(row.data) as Record<string, unknown>;
  data.credential = sealed;
  if (expiresAt) data.credentialExpiresAt = expiresAt;
  else delete data.credentialExpiresAt;
  const result = db
    .prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(data), nowIso(), id);
  return Number(result.changes) > 0;
}
