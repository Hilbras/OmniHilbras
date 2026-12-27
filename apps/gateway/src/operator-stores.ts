import { type CredentialVault, nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { readJsonSetting, writeJsonSetting } from './v4.ts';

/**
 * The operator collections v4 kept in its own encrypted files: proxy pools, tunnels and MITM
 * profiles.
 *
 * v5 keeps them in the settings table, which means every record lives in the same SQLite file as
 * the rest of the gateway state. A proxy entry routinely embeds `user:pass@` and a tunnel record
 * carries the provider's token, so each whole record is sealed with the credential vault before it
 * is written and opened only here, on the way out. The routes hand callers `publicOperatorRecord`,
 * which redacts proxy credentials and omits tunnel tokens — the same split v4 made between
 * `publicProxyPool`/`publicTunnel` and the stored record.
 *
 * These are stores, not data-plane features: like v4, this build does not route provider traffic
 * through a pool or a tunnel. A connection that names a pool is refused at dispatch
 * (`proxyPoolDispatchRefusal`) rather than silently sent direct, and the dashboard says "stored
 * only".
 */

export type OperatorCollection = 'proxyPools' | 'tunnels' | 'mitm';

export const OPERATOR_COLLECTIONS: readonly OperatorCollection[] = ['proxyPools', 'tunnels', 'mitm'];

const SETTING_KEY: Record<OperatorCollection, string> = {
  proxyPools: 'v5.proxyPools',
  tunnels: 'v5.tunnels',
  mitm: 'v5.mitm',
};

const COLLECTION_LABEL: Record<OperatorCollection, string> = {
  proxyPools: 'proxy pool',
  tunnels: 'tunnel',
  mitm: 'MITM profile',
};

type Loose = Record<string, unknown>;

export type OperatorStoreErrorCode = 'INVALID_REQUEST' | 'NOT_FOUND' | 'INTERNAL_ERROR';

export class OperatorStoreError extends Error {
  readonly code: OperatorStoreErrorCode;

  constructor(code: OperatorStoreErrorCode, message: string) {
    super(message);
    this.name = 'OperatorStoreError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A stored entry is either a sealed record (`{ id, sealed }`) or a plain one (`{ id, value }`). */
type StoredEntry = { id?: unknown; sealed?: unknown; value?: unknown };

function storedEntries(db: Database, collection: OperatorCollection): StoredEntry[] {
  const stored = readJsonSetting<unknown>(db, SETTING_KEY[collection], undefined);
  if (!isRecord(stored) || !Array.isArray(stored.records)) return [];
  return stored.records.filter(isRecord) as StoredEntry[];
}

function openedRecords(db: Database, vault: CredentialVault | undefined, collection: OperatorCollection): Loose[] {
  const key = SETTING_KEY[collection];
  const records: Loose[] = [];
  for (const entry of storedEntries(db, collection)) {
    if (typeof entry.sealed === 'string') {
      // A record sealed under a key this installation no longer has is skipped, not thrown: one
      // unreadable record must not make the whole collection unreadable.
      if (!vault || typeof entry.id !== 'string') continue;
      try {
        const opened = vault.open<unknown>(`${key}:${entry.id}`, entry.sealed);
        if (isRecord(opened)) {
          records.push({ ...opened, id: typeof opened.id === 'string' ? opened.id : entry.id });
        }
      } catch {
        /* skip */
      }
    } else if (isRecord(entry.value)) {
      records.push(entry.value);
    }
  }
  return records.sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));
}

/**
 * Whether a record carries credential material. Without a vault these records are refused rather
 * than written in clear; a proxy entry without credentials or a tunnel without a token is public
 * data and may be stored either way.
 */
function carriesCredential(collection: OperatorCollection, record: Loose): boolean {
  if (collection === 'proxyPools') {
    return Array.isArray(record.proxies)
      ? record.proxies.some((entry) => {
          if (typeof entry !== 'string') return false;
          try {
            const parsed = new URL(entry);
            return parsed.username.length > 0 || parsed.password.length > 0;
          } catch {
            return false;
          }
        })
      : false;
  }
  if (collection === 'tunnels') return typeof record.token === 'string' && record.token.length > 0;
  return false;
}

function persist(
  db: Database,
  vault: CredentialVault | undefined,
  collection: OperatorCollection,
  records: Loose[],
): void {
  const key = SETTING_KEY[collection];
  const entries = records.map((record) => {
    const id = String(record.id);
    if (vault) return { id, sealed: vault.seal(`${key}:${id}`, record) };
    if (carriesCredential(collection, record)) {
      throw new OperatorStoreError(
        'INTERNAL_ERROR',
        'Credential encryption is not configured, so a proxy credential or tunnel token cannot be stored.',
      );
    }
    return { id, value: record };
  });
  writeJsonSetting(db, key, { version: 1, records: entries });
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

function requireId(value: unknown, collection: OperatorCollection): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || !idPattern.test(id)) {
    throw new OperatorStoreError(
      'INVALID_REQUEST',
      `${COLLECTION_LABEL[collection]} ids must be non-empty and contain only letters, numbers, . _ : / -`,
    );
  }
  return id;
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

const PROXY_SCHEMES = new Set(['http:', 'https:', 'socks4:', 'socks5:', 'socks5h:']);

/**
 * One proxy entry, validated on the way in.
 *
 * The error names the scheme and the host, never the value: a proxy URL routinely carries
 * `user:pass@`, and an error is a line in a log.
 */
export function validateProxyEntry(entry: unknown): string {
  if (typeof entry !== 'string' || !entry.trim()) {
    throw new OperatorStoreError('INVALID_REQUEST', 'Proxy entries must be non-empty strings.');
  }
  const value = entry.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new OperatorStoreError(
      'INVALID_REQUEST',
      'A proxy entry is not a URL. Expected http://host:port, optionally with user:pass@.',
    );
  }
  if (!PROXY_SCHEMES.has(parsed.protocol)) {
    throw new OperatorStoreError(
      'INVALID_REQUEST',
      `A proxy entry uses "${parsed.protocol}" for host "${parsed.hostname}", which is not a proxy scheme. Expected http, https, socks4, socks5 or socks5h.`,
    );
  }
  if (!parsed.hostname) throw new OperatorStoreError('INVALID_REQUEST', 'A proxy entry has no host.');
  return value;
}

/** The same entry with any credential replaced; what a caller is shown. */
export function redactProxyEntry(entry: string): string {
  try {
    const parsed = new URL(entry);
    if (!parsed.username && !parsed.password) return entry;
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//***:***@${parsed.hostname}${port}`;
  } catch {
    return '<unparseable>';
  }
}

function existingText(record: Loose | undefined, field: string): string | undefined {
  const value = record?.[field];
  return typeof value === 'string' ? value : undefined;
}

function normalizeProxyPool(input: Loose, existing: Loose | undefined): Loose {
  const id = requireId(input.id, 'proxyPools');
  const now = nowIso();
  const existingProxies = Array.isArray(existing?.proxies)
    ? existing.proxies.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const proxies = Array.isArray(input.proxies) ? input.proxies.map(validateProxyEntry) : existingProxies;
  return {
    id,
    name: text(input.name, existingText(existing, 'name') ?? id),
    proxies,
    strategy: text(input.strategy, existingText(existing, 'strategy') ?? 'round-robin'),
    enabled: flag(input.enabled, flag(existing?.enabled, true)),
    createdAt: existingText(existing, 'createdAt') ?? existingText(input, 'createdAt') ?? now,
    updatedAt: now,
  };
}

function normalizeTunnel(input: Loose, existing: Loose | undefined): Loose {
  const id = requireId(input.id, 'tunnels');
  const now = nowIso();
  return {
    id,
    name: text(input.name, existingText(existing, 'name') ?? id),
    provider: text(input.provider, existingText(existing, 'provider') ?? 'cloudflare'),
    // A token is kept when the caller omits the field, so editing the name does not clear it.
    token: typeof input.token === 'string' ? input.token : (existingText(existing, 'token') ?? ''),
    publicUrl:
      typeof input.publicUrl === 'string' ? input.publicUrl.trim() : (existingText(existing, 'publicUrl') ?? ''),
    enabled: flag(input.enabled, flag(existing?.enabled, false)),
    createdAt: existingText(existing, 'createdAt') ?? existingText(input, 'createdAt') ?? now,
    updatedAt: now,
  };
}

function normalizeMitm(input: Loose, existing: Loose | undefined): Loose {
  const id = requireId(input.id, 'mitm');
  const now = nowIso();
  let port = typeof existing?.port === 'number' ? existing.port : 8080;
  if (input.port !== undefined) {
    if (typeof input.port !== 'number' || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
      throw new OperatorStoreError('INVALID_REQUEST', 'port must be an integer between 1 and 65535.');
    }
    port = input.port;
  }
  return {
    id,
    name: text(input.name, existingText(existing, 'name') ?? id),
    port,
    enabled: flag(input.enabled, flag(existing?.enabled, false)),
    certPath: typeof input.certPath === 'string' ? input.certPath.trim() : (existingText(existing, 'certPath') ?? ''),
    createdAt: existingText(existing, 'createdAt') ?? existingText(input, 'createdAt') ?? now,
    updatedAt: now,
  };
}

function normalize(collection: OperatorCollection, input: Loose, existing: Loose | undefined): Loose {
  if (collection === 'proxyPools') return normalizeProxyPool(input, existing);
  if (collection === 'tunnels') return normalizeTunnel(input, existing);
  return normalizeMitm(input, existing);
}

/** A record as a caller may see it: proxy credentials redacted, tunnel token omitted. */
export function publicOperatorRecord(collection: OperatorCollection, record: Loose): Loose {
  if (collection === 'proxyPools') {
    const proxies = Array.isArray(record.proxies)
      ? record.proxies.filter((entry): entry is string => typeof entry === 'string').map(redactProxyEntry)
      : [];
    return { ...record, proxies, proxy: proxies[0] ?? '', size: proxies.length };
  }
  if (collection === 'tunnels') {
    const { token, ...rest } = record;
    return { ...rest, hasToken: typeof token === 'string' && token.length > 0 };
  }
  return { ...record };
}

export function listOperatorRecords(
  db: Database,
  vault: CredentialVault | undefined,
  collection: OperatorCollection,
): Loose[] {
  return openedRecords(db, vault, collection).map((record) => publicOperatorRecord(collection, record));
}

export function getOperatorRecord(
  db: Database,
  vault: CredentialVault | undefined,
  collection: OperatorCollection,
  id: string,
): Loose | undefined {
  const record = openedRecords(db, vault, collection).find((item) => item.id === id);
  return record ? publicOperatorRecord(collection, record) : undefined;
}

/** Create or replace a record; v4 treated the identifier as the key, and so does this. */
export function saveOperatorRecord(
  db: Database,
  vault: CredentialVault | undefined,
  collection: OperatorCollection,
  input: Loose,
): Loose {
  const records = openedRecords(db, vault, collection);
  const id = requireId(input.id, collection);
  const existing = records.find((record) => record.id === id);
  const record = normalize(collection, { ...input, id }, existing);
  persist(db, vault, collection, [...records.filter((item) => item.id !== id), record]);
  return publicOperatorRecord(collection, record);
}

export function removeOperatorRecord(
  db: Database,
  vault: CredentialVault | undefined,
  collection: OperatorCollection,
  id: string,
): boolean {
  const records = openedRecords(db, vault, collection);
  const next = records.filter((record) => record.id !== id);
  if (next.length === records.length) return false;
  persist(db, vault, collection, next);
  return true;
}

export type ProxyPoolRecord = {
  id: string;
  name: string;
  proxies: string[];
  strategy: string;
  enabled: boolean;
};

/**
 * The decrypted proxy pool a connection names, for route building.
 *
 * The record is sealed at rest; this is the one place the router may open it. A missing pool is
 * returned as undefined rather than thrown so the route can carry a precise dispatch error.
 */
export function readProxyPool(
  db: Database,
  vault: CredentialVault | undefined,
  id: string,
): ProxyPoolRecord | undefined {
  const record = openedRecords(db, vault, 'proxyPools').find((item) => item.id === id);
  if (!record) return undefined;
  return {
    id,
    name: typeof record.name === 'string' && record.name ? record.name : id,
    proxies: Array.isArray(record.proxies)
      ? record.proxies.filter((entry): entry is string => typeof entry === 'string')
      : [],
    strategy: typeof record.strategy === 'string' && record.strategy ? record.strategy : 'round-robin',
    enabled: record.enabled !== false,
  };
}

/**
 * A dispatch check for a resolved target.
 *
 * A route that names a pool must actually use it: sending the request direct while the account says
 * "use pool X" would silently route from the operator's own address. If the router resolved a
 * dispatcher the request proceeds; otherwise the target carries the reason and the route refuses.
 */
export function proxyPoolFailure(target: {
  proxyPool?: unknown;
  proxyError?: unknown;
  dispatcher?: unknown;
}): string | undefined {
  const pool = typeof target.proxyPool === 'string' ? target.proxyPool.trim() : '';
  if (!pool) return undefined;
  if (typeof target.proxyError === 'string' && target.proxyError) return target.proxyError;
  if (target.dispatcher !== undefined) return undefined;
  return `This account names proxy pool "${pool}", but no usable proxy was resolved. Use an http:// or https:// proxy entry in that pool.`;
}

/**
 * Every record in clear, for the encrypted backup envelope only.
 *
 * The vault-sealed rows in `settings` are bound to this installation's key, so exporting them as-is
 * would restore into records nobody can open. v4 solved the same problem by putting its store files
 * into the backup payload; v5 opens them here and the import seals them again.
 */
export type OperatorStoreSnapshot = { version: 1 } & Record<OperatorCollection, Loose[]>;

export function exportOperatorRecords(db: Database, vault: CredentialVault | undefined): OperatorStoreSnapshot {
  return {
    version: 1,
    proxyPools: openedRecords(db, vault, 'proxyPools'),
    tunnels: openedRecords(db, vault, 'tunnels'),
    mitm: openedRecords(db, vault, 'mitm'),
  };
}

/** Settings keys the backup must not carry raw; their records travel in `operatorStores` instead. */
export const OPERATOR_SETTING_KEYS: readonly string[] = OPERATOR_COLLECTIONS.map((kind) => SETTING_KEY[kind]);

/**
 * Replace the three collections from a backup payload. Invalid records fail the import, which the
 * caller runs inside its transaction, rather than being skipped silently.
 */
export function replaceOperatorRecords(db: Database, vault: CredentialVault | undefined, snapshot: unknown): number {
  if (!isRecord(snapshot)) return 0;
  let applied = 0;
  for (const collection of OPERATOR_COLLECTIONS) {
    const raw = snapshot[collection];
    if (!Array.isArray(raw)) continue;
    const records = raw.filter(isRecord).map((record) => normalize(collection, record, undefined));
    persist(db, vault, collection, records);
    applied += records.length;
  }
  return applied;
}

export interface OperatorMergeCounts {
  added: number;
  skipped: number;
  collections: Record<OperatorCollection, { added: number; skipped: number }>;
}

/**
 * Add records from a backup without touching the destination's own.
 *
 * The identifier is the merge key. A record the destination already has under that id is kept
 * exactly as it is, including its credentials and timestamps; a new id is added beside it. This is
 * the operator-store half of the portable backup merge, which must never remove local records.
 */
export function mergeOperatorRecords(
  db: Database,
  vault: CredentialVault | undefined,
  snapshot: unknown,
  notify?: (outcome: 'added' | 'skipped', identity: string, name?: string) => void,
): OperatorMergeCounts {
  const result: OperatorMergeCounts = {
    added: 0,
    skipped: 0,
    collections: {
      proxyPools: { added: 0, skipped: 0 },
      tunnels: { added: 0, skipped: 0 },
      mitm: { added: 0, skipped: 0 },
    },
  };
  if (!isRecord(snapshot)) return result;
  for (const collection of OPERATOR_COLLECTIONS) {
    const raw = snapshot[collection];
    if (!Array.isArray(raw)) continue;
    const existing = openedRecords(db, vault, collection);
    const known = new Set(existing.map((record) => String(record.id ?? '')));
    const additions: Loose[] = [];
    for (const candidate of raw) {
      if (!isRecord(candidate)) {
        result.skipped += 1;
        result.collections[collection].skipped += 1;
        notify?.('skipped', 'malformed operator record');
        continue;
      }
      let record: Loose;
      try {
        record = normalize(collection, candidate, undefined);
      } catch {
        // A malformed record from an older file is skipped; the rest of the file still merges.
        result.skipped += 1;
        result.collections[collection].skipped += 1;
        notify?.(
          'skipped',
          `${collection}:${String(candidate.id ?? 'malformed')}`,
          String(candidate.id ?? '') || undefined,
        );
        continue;
      }
      const id = String(record.id);
      const label = `${collection}:${id}`;
      if (known.has(id)) {
        result.skipped += 1;
        result.collections[collection].skipped += 1;
        notify?.('skipped', label, typeof record.name === 'string' ? record.name : id);
        continue;
      }
      known.add(id);
      additions.push(record);
      result.added += 1;
      result.collections[collection].added += 1;
      notify?.('added', label, typeof record.name === 'string' ? record.name : id);
    }
    if (additions.length > 0) persist(db, vault, collection, [...existing, ...additions]);
  }
  return result;
}
