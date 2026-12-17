import { createHash } from 'node:crypto';
import type { ProviderManifest, ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';

/**
 * Custom endpoints are providers, not accounts of one provider.
 *
 * Every custom endpoint used to be saved as `openai-compatible`, the generic wire. The dashboard
 * groups cards by provider id, so two endpoints appeared as one "Custom endpoint" provider holding
 * two accounts — and an account list is not what the operator created: the two endpoints have
 * different hosts, keys, models and failure modes, and one card's endpoint/modellist described only
 * whichever account happened to be first.
 *
 * The provider id is now derived from the endpoint itself. The same endpoint (trailing slash and
 * case aside) always produces the same id, so adding a second key for it is still a second account
 * of that provider — which is the one case where several accounts under one card is correct.
 * Routing, probes, quota and health all resolve the derived id through a manifest cloned from the
 * generic wire, so nothing downstream needs to know the ids are synthetic.
 */

/** The generic manifest every custom endpoint is cloned from. */
export const CUSTOM_WIRE_PROVIDER = 'openai-compatible';
export const CUSTOM_PROVIDER_PREFIX = 'custom-';

/** A URL without its trailing slash, lower-cased host, so cosmetic edits keep the provider id. */
function normalizedEndpoint(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (!url.hostname) return undefined;
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

/**
 * A readable, stable provider id for one endpoint.
 *
 * `custom-<host>[-port]-<10 hex>`: the host makes a log line or a URL legible, and the digest keeps
 * two paths on one host (or two ports) distinct without embedding a slash in a route segment.
 */
export function customProviderId(endpoint: string): string | undefined {
  const normalized = normalizedEndpoint(endpoint);
  if (!normalized) return undefined;
  const url = new URL(normalized);
  const hostPart =
    `${url.hostname}${url.port ? `-${url.port}` : ''}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'endpoint';
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 10);
  return `${CUSTOM_PROVIDER_PREFIX}${hostPart}-${digest}`;
}

export function isCustomProviderId(id: string): boolean {
  return id.startsWith(CUSTOM_PROVIDER_PREFIX);
}

/** The manifest for a derived id, registered on first use. */
export function ensureCustomProvider(
  registry: ProviderRegistry | undefined,
  id: string,
  endpoint: string,
): ProviderManifest | undefined {
  if (!registry) return undefined;
  const existing = registry.get(id);
  if (existing) return existing;
  const base = registry.get(CUSTOM_WIRE_PROVIDER);
  if (!base) return undefined;
  let host = 'endpoint';
  try {
    host = new URL(endpoint).host;
  } catch {
    // The adapter reports an invalid endpoint; the manifest only needs a display name.
  }
  const manifest: ProviderManifest = {
    ...base,
    id,
    name: `Custom · ${host}`,
    group: 'custom',
    // The endpoint used to live only on the connection. The manifest carries it too so a derived
    // provider still resolves after its last connection is deleted and re-added from a backup.
    baseUrl: endpoint,
  };
  try {
    registry.register(manifest);
  } catch {
    // Two requests derived the same id at once; the first registration wins.
  }
  return registry.get(id);
}

/** Resolve (and register) the provider a custom endpoint belongs to. */
export function customProviderForEndpoint(
  registry: ProviderRegistry | undefined,
  endpoint: string,
): ProviderManifest | undefined {
  const id = customProviderId(endpoint);
  return id ? ensureCustomProvider(registry, id, endpoint) : undefined;
}

/**
 * Boot/import migration: rewrite stored custom connections so one endpoint is one provider.
 *
 * Rows already carrying a derived id get their manifest registered (a backup imported elsewhere
 * brings the id but not the in-memory registry). Rows under the generic wire are split by endpoint.
 * A row with no endpoint is left alone: it is the generic default, not a custom endpoint.
 */
export function splitCustomProviders(db: Database, registry: ProviderRegistry | undefined): number {
  if (!registry) return 0;
  const rows = db.prepare('SELECT id, provider_id, data FROM connections').all() as unknown as Array<{
    id: string;
    provider_id: string;
    data: string;
  }>;
  let changed = 0;
  for (const row of rows) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    const endpoint = typeof data.endpoint === 'string' ? data.endpoint.trim() : '';
    if (!endpoint) continue;
    const custom = row.provider_id === CUSTOM_WIRE_PROVIDER || isCustomProviderId(row.provider_id);
    if (!custom) continue;
    const derived = customProviderId(endpoint);
    if (!derived) continue;
    ensureCustomProvider(registry, derived, endpoint);
    if (row.provider_id !== derived) {
      db.prepare('UPDATE connections SET provider_id = ? WHERE id = ?').run(derived, row.id);
      changed += 1;
    }
  }
  return changed;
}
