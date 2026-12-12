import type { ProviderRegistry } from '@omnihilbras/providers';
import { effectiveBaseUrl } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';

/**
 * Repair v4 site origins that the JSON import copied into `connections.data.endpoint`.
 *
 * The router already resolves through `effectiveBaseUrl`, so routing works without this. This pass
 * exists so the stored value — what the provider page shows in its Endpoint field and what a later
 * save writes back — agrees with the base requests actually use. Only a same-origin endpoint that is
 * a prefix of the manifest base is rewritten; a custom proxy or local endpoint is untouched.
 *
 * Idempotent: a second run finds the stored value already equal and writes nothing.
 */
export function repairConnectionEndpoints(db: Database, registry: ProviderRegistry): number {
  const rows = db.prepare('SELECT id, provider_id, data FROM connections').all() as unknown as Array<{
    id: string;
    provider_id: string;
    data: string;
  }>;
  const update = db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?');
  let repaired = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    const manifest = registry.get(row.provider_id);
    if (!manifest) continue;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    const before = typeof data.endpoint === 'string' ? data.endpoint : '';
    const after = effectiveBaseUrl(manifest.baseUrl, before);
    if (after === before) continue;
    data.endpoint = after;
    update.run(JSON.stringify(data), now, row.id);
    repaired++;
  }
  return repaired;
}
