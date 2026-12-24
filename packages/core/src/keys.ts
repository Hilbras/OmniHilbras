import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApiKey, ApiKeyCreateRequest, ApiKeyCreateResponse, ApiKeyRole } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';
import { type KeyLimits, parseKeyLimits } from './key-limits.ts';

interface KeyRow {
  id: string;
  name: string;
  key_hash: string;
  prefix: string;
  role: string;
  budget_micro_usd: number | null;
  allowlist: string | null;
  created_at: string;
  revoked_at: string | null;
  limits: string | null;
}

function toKey(row: KeyRow): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    role: row.role as ApiKeyRole,
    ...(row.budget_micro_usd === null ? {} : { budgetMicroUsd: row.budget_micro_usd }),
    ...(row.allowlist === null ? {} : { allowlist: JSON.parse(row.allowlist) as string[] }),
    createdAt: row.created_at,
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
  };
}

export function hashApiKey(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function generateApiKey(): string {
  return `oh_${randomBytes(24).toString('base64url')}`;
}

export function createApiKey(db: Database, input: ApiKeyCreateRequest): ApiKeyCreateResponse {
  const secret = generateApiKey();
  const id = newId('key');
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO api_keys (id, name, key_hash, prefix, role, budget_micro_usd, allowlist, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name,
    hashApiKey(secret),
    secret.slice(0, 8),
    input.role ?? 'operator',
    input.budgetMicroUsd ?? null,
    input.allowlist ? JSON.stringify(input.allowlist) : null,
    createdAt,
  );
  const key: ApiKey = {
    id,
    name: input.name,
    prefix: secret.slice(0, 8),
    role: input.role ?? 'operator',
    ...(input.budgetMicroUsd === undefined ? {} : { budgetMicroUsd: input.budgetMicroUsd }),
    ...(input.allowlist === undefined ? {} : { allowlist: input.allowlist }),
    createdAt,
  };
  return { key, secret };
}

export function listApiKeys(db: Database): ApiKey[] {
  const rows = db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC').all() as unknown as KeyRow[];
  return rows.map(toKey);
}

function verifiedRow(db: Database, secret: string): KeyRow | undefined {
  const row = db
    .prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL AND enabled = 1')
    .get(hashApiKey(secret)) as unknown as KeyRow | undefined;
  if (!row) return undefined;
  const expected = Buffer.from(row.key_hash, 'hex');
  const actual = Buffer.from(hashApiKey(secret), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
  return row;
}

export function findApiKeyBySecret(db: Database, secret: string): ApiKey | undefined {
  const row = verifiedRow(db, secret);
  return row ? toKey(row) : undefined;
}

/** The key plus its parsed per-key limits, for request-path enforcement. */
export function findApiKeyWithLimits(db: Database, secret: string): { key: ApiKey; limits: KeyLimits } | undefined {
  const row = verifiedRow(db, secret);
  if (!row) return undefined;
  return { key: toKey(row), limits: parseKeyLimits(row.limits) };
}

/** Parsed per-key limits for an already-authenticated `apiKeyId`. */
export function findApiKeyLimitsById(db: Database, id: string | undefined): KeyLimits {
  if (!id) return {};
  const row = db.prepare('SELECT limits FROM api_keys WHERE id = ?').get(id) as unknown as
    | { limits: string | null }
    | undefined;
  return parseKeyLimits(row?.limits);
}

export function revokeApiKey(db: Database, id: string): boolean {
  const result = db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), id);
  return Number(result.changes) > 0;
}
