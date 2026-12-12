import type { CacheEntry } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { nowIso } from './ids.ts';

interface CacheRow {
  key: string;
  value: string;
  expires_at: string | null;
  created_at: string;
}

function toEntry(row: CacheRow): CacheEntry {
  return { key: row.key, expiresAt: row.expires_at, createdAt: row.created_at };
}

export function pruneCache(db: Database): number {
  const result = db.prepare('DELETE FROM cache_entries WHERE expires_at IS NOT NULL AND expires_at <= ?').run(nowIso());
  return Number(result.changes);
}

export function putCache(db: Database, key: string, value: string, ttlSeconds?: number): CacheEntry {
  const createdAt = nowIso();
  const expiresAt = ttlSeconds ? new Date(Date.now() + ttlSeconds * 1000).toISOString() : null;
  db.prepare('INSERT OR REPLACE INTO cache_entries (key, value, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    key,
    value,
    expiresAt,
    createdAt,
  );
  return { key, expiresAt, createdAt };
}

export function getCache(db: Database, key: string): string | null {
  const row = db.prepare('SELECT * FROM cache_entries WHERE key = ?').get(key) as unknown as CacheRow | undefined;
  if (!row) return null;
  if (row.expires_at !== null && row.expires_at <= nowIso()) {
    deleteCache(db, key);
    return null;
  }
  return row.value;
}

export function listCache(db: Database, limit = 100): CacheEntry[] {
  pruneCache(db);
  const rows = db
    .prepare('SELECT * FROM cache_entries ORDER BY created_at DESC LIMIT ?')
    .all(limit) as unknown as CacheRow[];
  return rows.map(toEntry);
}

export function deleteCache(db: Database, key: string): boolean {
  const result = db.prepare('DELETE FROM cache_entries WHERE key = ?').run(key);
  return Number(result.changes) > 0;
}
