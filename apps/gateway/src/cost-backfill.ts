import {
  calculateUsageCost,
  isFreeModel,
  modelsDevPriceFor,
  paidModelCandidates,
  priceForModel,
  priceFromCatalog,
  type TokenPrice,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { enrichModelMeta, modelsDevCatalog } from './model-prices.ts';

/**
 * Recompute historical usage costs from the prices this install actually has.
 *
 * Cost used to be written once from the hand-maintained list table. Provider catalogs carry their own
 * quotes for almost every model, and models.dev fills some of the rest, so a request priced at write
 * time and a request priced after this pass can disagree. Repricing makes the Usage page describe one
 * set of rates instead of mixing old guesses with new quotes.
 *
 * `upstream_model` and `cost_source` (migration 10) make the result auditable. Rows with no trusted
 * price are left unpriced; a model the catalogs do not know is never given a made-up number.
 */
export type CostSource = 'catalog' | 'models.dev' | 'list-price' | 'free';

interface PriceEntry {
  price: TokenPrice;
  source: CostSource;
}

interface ConnectionPrices {
  byModel: Map<string, PriceEntry>;
}

interface UsageCostRow {
  id: number;
  model: string | null;
  provider_id: string | null;
  connection_id: string | null;
  upstream_model: string | null;
  cost_micro_usd: number | null;
  cost_source: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
}

function sourceOf(pricingSource: unknown): CostSource {
  if (pricingSource === 'models.dev') return 'models.dev';
  if (pricingSource === 'list-price') return 'list-price';
  return 'catalog';
}

/** Build the model→quote index for every saved connection, including models.dev gaps. */
export function connectionPriceIndex(db: Database): Map<string, ConnectionPrices> {
  const rows = db.prepare('SELECT id, provider_id, data FROM connections').all() as unknown as Array<{
    id: string;
    provider_id: string;
    data: string;
  }>;
  const index = new Map<string, ConnectionPrices>();
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data) as { modelMeta?: unknown };
      if (!data.modelMeta || typeof data.modelMeta !== 'object') continue;
      const meta = enrichModelMeta(row.provider_id, data.modelMeta as Record<string, Record<string, unknown>>);
      if (!meta) continue;
      const byModel = new Map<string, PriceEntry>();
      for (const [modelId, entry] of Object.entries(meta)) {
        const price = priceFromCatalog(entry?.pricing);
        if (!price) continue;
        byModel.set(modelId.toLowerCase(), { price, source: sourceOf(entry?.pricingSource) });
      }
      if (byModel.size > 0) index.set(row.id, { byModel });
    } catch {
      // A connection with unreadable data contributes no prices; it must not abort the whole pass.
    }
  }
  return index;
}

function candidates(model: string): string[] {
  const trimmed = model.trim().replace(/^~/, '').toLowerCase();
  if (!trimmed) return [];
  // Strip one provider prefix for aliases like `groq/openai/gpt-oss-120b` → `openai/gpt-oss-120b`.
  // A bare last segment is deliberately not tried: it can match another vendor's same-named row.
  const segments = trimmed.split('/');
  const withoutFirst = segments.length > 1 ? segments.slice(1).join('/') : '';
  return [...new Set([trimmed, withoutFirst].filter(Boolean))];
}

function catalogPrice(
  index: Map<string, ConnectionPrices>,
  connectionId: string | null,
  model: string,
): PriceEntry | undefined {
  if (!connectionId) return undefined;
  const connection = index.get(connectionId);
  if (!connection) return undefined;
  for (const candidate of candidates(model)) {
    const found = connection.byModel.get(candidate);
    if (found) return found;
  }
  return undefined;
}

function priceForRow(index: Map<string, ConnectionPrices>, row: UsageCostRow): PriceEntry | undefined {
  if (!row.connection_id) return undefined;
  const connection = index.get(row.connection_id);
  if (!connection) return undefined;
  if (row.upstream_model) {
    const direct = connection.byModel.get(row.upstream_model.toLowerCase());
    if (direct) return direct;
  }
  return row.model ? catalogPrice(index, row.connection_id, row.model) : undefined;
}

function usageOf(row: UsageCostRow) {
  return {
    prompt_tokens: row.prompt_tokens,
    completion_tokens: row.completion_tokens,
    total_tokens: row.prompt_tokens + row.completion_tokens,
    ...(row.reasoning_tokens ? { reasoning_tokens: row.reasoning_tokens } : {}),
    ...(row.cached_tokens ? { cached_tokens: row.cached_tokens } : {}),
    ...(row.cache_write_tokens ? { cache_creation_tokens: row.cache_write_tokens } : {}),
  };
}

/** Recompute every row with measured usage. Returns how many rows changed. */
export function repriceUsageCosts(db: Database): { updated: number; priced: number; unpriced: number } {
  const rows = db
    .prepare(
      `SELECT id, model, provider_id, connection_id, upstream_model, cost_micro_usd, cost_source,
              prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, cache_write_tokens
         FROM usage
        WHERE (prompt_tokens + completion_tokens + reasoning_tokens) > 0`,
    )
    .all() as unknown as UsageCostRow[];
  if (rows.length === 0) return { updated: 0, priced: 0, unpriced: 0 };

  const index = connectionPriceIndex(db);
  const update = db.prepare('UPDATE usage SET cost_micro_usd = ?, cost_source = ? WHERE id = ?');
  let updated = 0;
  let priced = 0;
  let unpriced = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const catalog = priceForRow(index, row);
      let price = catalog?.price;
      let source: CostSource | undefined = catalog?.source;
      if (!price && row.provider_id) {
        const publicCatalog = modelsDevCatalog();
        if (publicCatalog) {
          for (const modelId of [row.upstream_model, row.model].filter(
            (value): value is string => typeof value === 'string' && value.length > 0,
          )) {
            const found = modelsDevPriceFor(publicCatalog, row.provider_id, modelId);
            if (found) {
              price = found.price;
              source = 'models.dev';
              break;
            }
          }
        }
      }
      if (!price) {
        const model = row.model ?? undefined;
        price = priceForModel(model);
        source = price ? (isFreeModel(model) ? 'free' : 'list-price') : undefined;
      }
      // A free model is recorded at the paid sibling's rate from the same provider, as the user asked:
      // the provider charged $0, but the Usage page shows the list-equivalent value.
      if (isFreeModel(row.model ?? undefined) && (!price || (price.input === 0 && price.output === 0))) {
        const publicCatalog = modelsDevCatalog();
        const paidCandidates = [
          ...paidModelCandidates(row.model ?? undefined),
          ...paidModelCandidates(row.upstream_model ?? undefined),
        ];
        for (const candidate of new Set(paidCandidates)) {
          const entry = catalogPrice(index, row.connection_id, candidate);
          if (entry && (entry.price.input > 0 || entry.price.output > 0)) {
            price = entry.price;
            source = entry.source;
            break;
          }
          const publicRate =
            row.provider_id && publicCatalog ? modelsDevPriceFor(publicCatalog, row.provider_id, candidate) : undefined;
          if (publicRate && (publicRate.price.input > 0 || publicRate.price.output > 0)) {
            price = publicRate.price;
            source = 'models.dev';
            break;
          }
          const listRate = priceForModel(candidate);
          if (listRate && (listRate.input > 0 || listRate.output > 0)) {
            price = listRate;
            source = 'list-price';
            break;
          }
        }
      }
      if (!price) {
        unpriced += 1;
        // A row that had a stored cost keeps it: deleting a price we once trusted would rewrite
        // history in the other direction without new evidence.
        continue;
      }
      priced += 1;
      const cost = calculateUsageCost(row.model ?? undefined, usageOf(row), price).costMicroUsd;
      if (row.cost_micro_usd !== cost || row.cost_source !== source) {
        update.run(cost, source ?? null, row.id);
        updated += 1;
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { updated, priced, unpriced };
}
