import type { GatewayApiKey, GatewayApiKeyList, GatewaySpend } from './core.ts';
import { requestJson } from './core.ts';

export function listGatewayApiKeys(signal?: AbortSignal) {
  return requestJson<GatewayApiKeyList & { object: 'list' }>('/v1/keys', { signal }).then((body) => ({
    keys: body.keys,
    requireApiKey: body.requireApiKey,
  }));
}

/** The returned `key` is the only time the gateway will ever hand out the secret. */
export function createGatewayApiKey(name: string, signal?: AbortSignal) {
  return requestJson<{ apiKey?: GatewayApiKey; key?: GatewayApiKey; secret?: string }>('/v1/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
    ...(signal ? { signal } : {}),
  }).then((body) => ({
    // v5 answers `{ key: ApiKey, secret }`; v4 answered `{ apiKey: ApiKey, key: secret }`. The v5
    // gateway now sends both projections, and this accepts either so an older gateway still works.
    apiKey: (body.apiKey ?? body.key) as GatewayApiKey,
    key: (body.secret ?? (typeof body.key === 'string' ? body.key : '')) as string,
  }));
}

/**
 * Renames a key without rotating it.
 *
 * A separate call from `setGatewayApiKeyEnabled` because the gateway refuses a body carrying both — the two are
 * different intents, and a rename must never be able to pause a client by accident.
 */
export function renameGatewayApiKey(id: string, name: string, signal?: AbortSignal) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
    signal,
  }).then((body) => body.apiKey);
}

/** Changes what a key may do. v4 never exposed the role; this is the owner's control over it. */
export function setGatewayApiKeyRole(id: string, role: 'owner' | 'operator' | 'viewer', signal?: AbortSignal) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.apiKey);
}

/**
 * Sets or clears a key's limits.
 *
 * One call per intent, because the gateway refuses a body that carries two: `rpm` and `expiresAt` are different
 * questions and a request that answered both would make "which one did I just change" a matter of field order.
 */
export function setGatewayApiKeyLimits(
  id: string,
  limits: {
    rpm?: number | null;
    expiresAt?: string | null;
    tpm?: number | null;
    budget?: GatewayApiKey['budget'] | null;
    allowedProviders?: string[] | null;
    allowedModels?: string[] | null;
    allowedRoutes?: string[] | null;
  },
  signal?: AbortSignal,
) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(limits),
    signal,
  }).then((body) => body.apiKey);
}

/** What one key has spent in a period, and how much of its budget remains. */
export function getGatewaySpend(
  id: string,
  period: 'day' | 'week' | 'month' | 'total' = 'month',
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ scope: 'key', id, period });
  return requestJson<GatewaySpend>(`/v1/spend?${query.toString()}`, { signal });
}

export function setGatewayApiKeyEnabled(id: string, enabled: boolean, signal?: AbortSignal) {
  return requestJson<{ apiKey: GatewayApiKey }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.apiKey);
}

export function removeGatewayApiKey(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}

export function setGatewayRequireApiKey(requireApiKey: boolean, signal?: AbortSignal) {
  return requestJson<{ requireApiKey: boolean }>('/v1/settings/require-api-key', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requireApiKey }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.requireApiKey);
}

/** The encrypted envelope; the passphrase never leaves this call and is not stored. */
