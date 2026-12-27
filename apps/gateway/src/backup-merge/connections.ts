import { createHash } from 'node:crypto';
import { boundCredentialFields, type CredentialVault, listConnections, newId, nowIso } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { isRecord, type Loose, type MergeObserver, type MergeStat, notify, stat, text } from './types.ts';

/** A deterministic digest of a credential, used only to tell two keyless-by-label accounts apart. */
function credentialFingerprint(credential: unknown): string {
  const seen = new WeakSet<object>();
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (isRecord(value)) {
      if (seen.has(value)) return null;
      seen.add(value);
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, stable(value[key])]),
      );
    }
    return value;
  };
  return createHash('sha256')
    .update(JSON.stringify(stable(credential)) ?? '')
    .digest('hex');
}

function normalisedEndpoint(record: Loose): string {
  const endpoint = text(record.endpoint) || text(record.baseUrl);
  return endpoint.replace(/\/+$/, '').toLowerCase();
}

/**
 * What makes two connection rows the same account.
 *
 * The account name (an OAuth e-mail, profile ARN or provider UUID) is the strongest identity. API-key
 * accounts usually have none, so the endpoint plus a digest of the credential is used; two different
 * keys for one provider stay two accounts. A keyless provider falls back to provider + label +
 * endpoint, which is what an Ollama or vLLM row is.
 */
function connectionIdentity(record: Loose, credential: unknown): string {
  const provider = text(record.providerId).toLowerCase();
  const account = text(record.account).trim().toLowerCase();
  if (account) return `${provider}\u0000account\u0000${account}`;
  const endpoint = normalisedEndpoint(record);
  if (credential !== undefined && credential !== null) {
    return `${provider}\u0000credential\u0000${endpoint}\u0000${credentialFingerprint(credential)}`;
  }
  return `${provider}\u0000label\u0000${text(record.label).toLowerCase()}\u0000${endpoint}`;
}

function openCredential(vault: CredentialVault | undefined, id: string, sealed: unknown): Loose | undefined {
  if (!vault || typeof sealed !== 'string' || !sealed) return undefined;
  try {
    const opened = vault.open<unknown>(id, sealed);
    return isRecord(opened) ? opened : undefined;
  } catch {
    return undefined;
  }
}

function connectionData(
  record: Loose,
  credential: Loose | undefined,
  vault: CredentialVault | undefined,
  id: string,
): Loose {
  const data: Loose = { ...record };
  delete data.id;
  delete data.providerId;
  delete data.label;
  delete data.authType;
  delete data.priority;
  delete data.enabled;
  delete data.createdAt;
  delete data.updatedAt;
  delete data.account;
  if (credential && vault) Object.assign(data, boundCredentialFields(vault, id, record.endpoint, credential));
  return data;
}

function insertConnection(
  db: Database,
  record: Loose,
  credential: Loose | undefined,
  vault: CredentialVault | undefined,
  id: string,
): void {
  db.prepare(
    `INSERT INTO connections
       (id, provider_id, label, auth_type, account, priority, enabled, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    text(record.providerId) || 'openai',
    text(record.label) || text(record.providerId) || 'openai',
    text(record.authType) || 'api-key',
    typeof record.account === 'string' ? record.account : null,
    Number(record.priority ?? 0),
    record.enabled === false ? 0 : 1,
    JSON.stringify(connectionData(record, credential, vault, id)),
    text(record.createdAt) || nowIso(),
    text(record.updatedAt) || nowIso(),
  );
}

interface ExistingConnection {
  id: string;
  providerId: string;
  label: string;
  account?: string;
  data: Loose;
  credential?: Loose;
}

function existingConnections(db: Database, vault: CredentialVault | undefined): ExistingConnection[] {
  return listConnections(db).map((connection) => {
    const record = connection as unknown as Loose;
    const credential = openCredential(vault, connection.id, record.credential);
    return {
      id: connection.id,
      providerId: connection.providerId,
      label: connection.label,
      ...(connection.account === undefined ? {} : { account: connection.account }),
      data: record,
      ...(credential === undefined ? {} : { credential }),
    };
  });
}

/**
 * Fill fields the destination lacks on an account both sides have. A local credential that opens is
 * never replaced; an imported credential only replaces one that is missing or unreadable.
 */
function mergeExistingConnection(
  db: Database,
  existing: ExistingConnection,
  incoming: Loose,
  incomingCredential: Loose | undefined,
  vault: CredentialVault | undefined,
): boolean {
  const data: Loose = { ...(existing.data as Loose) };
  const localCredential = openCredential(vault, existing.id, data.credential);
  let changed = false;
  if (incomingCredential && vault && !localCredential) {
    Object.assign(data, boundCredentialFields(vault, existing.id, data.endpoint, incomingCredential));
    changed = true;
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'id' || key === 'providerId' || key === 'label' || key === 'authType') continue;
    if (key === 'account' || key === 'createdAt' || key === 'updatedAt' || key === 'priority' || key === 'enabled') {
      continue;
    }
    if (key === 'credential') continue;
    if (data[key] === undefined && value !== undefined) {
      data[key] = value;
      changed = true;
    } else if (key === 'probe' && isRecord(data[key]) && isRecord(value)) {
      // A backup may know the provider catalog while this installation has never probed it.
      const probe = data[key] as Loose;
      for (const [probeKey, probeValue] of Object.entries(value)) {
        if (probe[probeKey] === undefined && probeValue !== undefined) {
          probe[probeKey] = probeValue;
          changed = true;
        }
      }
    }
  }
  if (!changed) return false;
  db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(data),
    nowIso(),
    existing.id,
  );
  return true;
}

export function mergeConnections(
  db: Database,
  vault: CredentialVault | undefined,
  rawConnections: unknown[],
  observer?: MergeObserver,
): MergeStat {
  const result = stat();
  const existing = existingConnections(db, vault);
  const byIdentity = new Map(existing.map((row) => [connectionIdentity(row.data, row.credential), row]));
  const insertedIds = new Set(existing.map((row) => row.id));

  for (const item of rawConnections) {
    if (!isRecord(item) || !isRecord(item.record)) {
      result.skipped += 1;
      notify(observer, 'connections', 'skipped', 'malformed connection');
      continue;
    }
    const incoming = item.record;
    const incomingCredential = isRecord(item.credential) ? item.credential : undefined;
    const identity = connectionIdentity(incoming, incomingCredential);
    const name = text(incoming.label) || text(incoming.providerId) || 'openai';
    const identityLabel = `${text(incoming.providerId) || 'openai'}:${text(incoming.account) || name}`;
    let id = text(incoming.id) || newId('conn');

    const sameIdentity = byIdentity.get(identity);
    if (sameIdentity) {
      if (mergeExistingConnection(db, sameIdentity, incoming, incomingCredential, vault)) {
        result.updated += 1;
        notify(observer, 'connections', 'updated', identityLabel, name);
      } else {
        result.skipped += 1;
        notify(observer, 'connections', 'skipped', identityLabel, name);
      }
      continue;
    }

    // The imported id is kept when free, so re-importing into the same workspace is a no-op. When it
    // already names a different account, this row is added under a fresh id rather than overwriting.
    if (insertedIds.has(id)) id = newId('conn');
    try {
      insertConnection(db, incoming, incomingCredential, vault, id);
      insertedIds.add(id);
      const saved = {
        id,
        providerId: text(incoming.providerId) || 'openai',
        label: text(incoming.label) || text(incoming.providerId) || 'openai',
        ...(typeof incoming.account === 'string' ? { account: incoming.account } : {}),
        data: {
          ...incoming,
          ...(incomingCredential && vault
            ? boundCredentialFields(vault, id, incoming.endpoint, incomingCredential)
            : {}),
        },
        ...(incomingCredential === undefined ? {} : { credential: incomingCredential }),
      } satisfies ExistingConnection;
      byIdentity.set(identity, saved);
      result.added += 1;
      notify(observer, 'connections', 'added', identityLabel, name);
    } catch {
      result.skipped += 1;
      notify(observer, 'connections', 'skipped', identityLabel, name);
    }
  }
  return result;
}
