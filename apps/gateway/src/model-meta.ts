import { applyProviderModelOverrides, withListPrices } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { enrichModelMeta } from './model-prices.ts';

/**
 * The model facts a connection record publishes: the stored catalog, enriched with the public
 * models.dev prices, corrected by the per-model overrides, then filled from the list-price table.
 * `v4Connection` and the router both read this, so the two projections cannot drift.
 */
export function connectionModelMeta(
  providerId: string,
  modelIds: string[],
  stored: unknown,
): Record<string, Record<string, unknown>> | undefined {
  const meta =
    typeof stored === 'object' && stored !== null ? (stored as Record<string, Record<string, unknown>>) : undefined;
  return withListPrices(modelIds, applyProviderModelOverrides(providerId, enrichModelMeta(providerId, meta)));
}

/**
 * Persist per-model facts learned from a provider catalog.
 *
 * The probe used to keep only ids, so `/v1/models` could not tell an OpenRouter-style client that a
 * model accepts PDFs or images. Those clients then treated every model as text-only and extracted
 * attached files locally instead of sending them. This merge keeps what the catalog published.
 */
export function persistModelMeta(
  db: Database,
  connectionId: string,
  modelMeta: Record<string, Record<string, unknown>> | undefined,
): void {
  if (!modelMeta || Object.keys(modelMeta).length === 0) return;
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(connectionId) as { data: string } | undefined;
  if (!row) return;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(row.data) as Record<string, unknown>;
  } catch {
    return;
  }
  const existing =
    data.modelMeta && typeof data.modelMeta === 'object' ? (data.modelMeta as Record<string, unknown>) : {};
  data.modelMeta = { ...existing, ...modelMeta };
  db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(data),
    new Date().toISOString(),
    connectionId,
  );
}
