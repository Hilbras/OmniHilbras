import { catalogPricingFromPrice, priceFromCatalog, type TokenPrice } from './pricing.ts';

/**
 * The public models.dev catalog, reduced to what the gateway needs.
 *
 * A provider's own `/models` quote is the primary price. Some providers do not publish prices there
 * (Groq, NVIDIA, several resellers), so models.dev fills the gap as a labelled fallback. Rates are
 * USD per 1M tokens, the same unit the gateway uses internally.
 *
 * This module is pure: fetching and caching live in the gateway. A snapshot that failed to download
 * is simply absent and no price is invented.
 */
export interface ModelsDevCatalog {
  fetchedAt: string;
  /** provider id → lowercased model id → rate */
  providers: Record<string, ModelsDevProvider>;
}

export interface ModelsDevProvider {
  models: Record<string, TokenPrice>;
  /** lowercased canonical id → lowercased model key */
  canonical: Record<string, string>;
}

/**
 * Provider ids the manifests use but models.dev names differently.
 *
 * Only unambiguous renames belong here. `codex`, `kiro` and the local runtimes are intentionally
 * absent: a subscription or a local model has no per-token list price to copy.
 */
const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  gemini: 'google',
  kilocode: 'kilo',
  novita: 'novita-ai',
  together: 'togetherai',
  fireworks: 'fireworks-ai',
  grok: 'xai',
  kimi: 'moonshotai',
  moonshot: 'moonshotai',
  zhipu: 'zhipuai',
  glm: 'zhipuai',
  'glm-cn': 'zhipuai',
  qwen: 'alibaba',
  'qwen-token-plan': 'alibaba-token-plan',
  'claude-code': 'anthropic',
  'opencode-console': 'opencode',
  zcode: 'zai',
  'mimo-free': 'xiaomi',
  'agnes-ai': 'agnes',
  'nous-research': 'nousresearch',
};

function rate(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}

/** Read one models.dev `cost` object into the gateway's per-million rate. */
function costToPrice(value: unknown): TokenPrice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const cost = value as {
    input?: unknown;
    output?: unknown;
    cache_read?: unknown;
    cache_write?: unknown;
    reasoning?: unknown;
  };
  const input = rate(cost.input);
  const output = rate(cost.output);
  if (input === undefined || output === undefined) return undefined;
  const cached = rate(cost.cache_read);
  const cacheCreation = rate(cost.cache_write);
  const reasoning = rate(cost.reasoning);
  return {
    input,
    output,
    ...(cached === undefined ? {} : { cached }),
    ...(cacheCreation === undefined ? {} : { cacheCreation }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

/** Trim the 330-provider API document to prices, keeping the canonical-id aliases. */
export function parseModelsDevCatalog(
  raw: unknown,
  fetchedAt = new Date().toISOString(),
): ModelsDevCatalog | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const providers: Record<string, ModelsDevProvider> = {};
  for (const [providerId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const modelsRaw = (value as { models?: unknown }).models;
    if (!modelsRaw || typeof modelsRaw !== 'object') continue;
    const models: Record<string, TokenPrice> = {};
    const canonical: Record<string, string> = {};
    for (const [modelId, modelValue] of Object.entries(modelsRaw as Record<string, unknown>)) {
      if (!modelValue || typeof modelValue !== 'object') continue;
      const price = costToPrice((modelValue as { cost?: unknown }).cost);
      if (!price) continue;
      const key = modelId.trim().toLowerCase();
      if (!key) continue;
      models[key] = price;
      const canonicalId = (modelValue as { canonical_model_id?: unknown }).canonical_model_id;
      if (typeof canonicalId === 'string' && canonicalId.trim()) canonical[canonicalId.trim().toLowerCase()] = key;
    }
    if (Object.keys(models).length > 0) providers[providerId] = { models, canonical };
  }
  return Object.keys(providers).length > 0 ? { fetchedAt, providers } : undefined;
}

/** The models.dev provider row that matches one of our manifest ids. */
function providerRow(catalog: ModelsDevCatalog, providerId: string): ModelsDevProvider | undefined {
  const direct = catalog.providers[providerId];
  if (direct) return direct;
  const alias = PROVIDER_ALIASES[providerId];
  return alias ? catalog.providers[alias] : undefined;
}

function modelCandidates(modelId: string): string[] {
  const trimmed = modelId.trim().replace(/^~/, '').toLowerCase();
  if (!trimmed) return [];
  // Only strip the provider prefix. Matching the last path segment alone would let a `glm-5` row
  // from one namespace price a different vendor's model.
  const withoutVendor = trimmed.split('/').length > 1 ? trimmed.split('/').slice(1).join('/') : '';
  return [...new Set([trimmed, withoutVendor].filter(Boolean))];
}

/**
 * A public list rate for one provider model, if models.dev has one.
 *
 * The provider row is matched first (a reseller's quote must not be replaced by another provider's
 * rate for the same model id). Canonical ids cover rows the provider renames.
 */
export function modelsDevPriceFor(
  catalog: ModelsDevCatalog,
  providerId: string,
  modelId: string,
): { price: TokenPrice; provider: string; model: string } | undefined {
  const row = providerRow(catalog, providerId);
  if (!row) return undefined;
  const candidates = modelCandidates(modelId);
  for (const candidate of candidates) {
    const price = row.models[candidate];
    if (price) return { price, provider: providerId, model: candidate };
    const canonical = row.canonical[candidate];
    if (canonical) {
      const canonicalPrice = row.models[canonical];
      if (canonicalPrice) return { price: canonicalPrice, provider: providerId, model: canonical };
    }
  }
  return undefined;
}

/**
 * Fill only the models whose catalog row has no usable price.
 *
 * A provider quote is never overwritten. A previous list-price fill is replaced: models.dev is a
 * published rate rather than our hand-maintained table, so it is the better fallback.
 */
export function enrichWithModelsDev(
  catalog: ModelsDevCatalog,
  providerId: string,
  meta: Record<string, Record<string, unknown>> | undefined,
): { meta: Record<string, Record<string, unknown>>; filled: number } {
  const result: Record<string, Record<string, unknown>> = { ...(meta ?? {}) };
  let filled = 0;
  for (const [modelId, entry] of Object.entries(result)) {
    const usable = priceFromCatalog(entry?.pricing) !== undefined;
    if (usable && entry.pricingSource !== 'list-price') continue;
    const found = modelsDevPriceFor(catalog, providerId, modelId);
    if (!found) continue;
    result[modelId] = {
      ...(entry ?? {}),
      pricing: catalogPricingFromPrice(found.price),
      pricingSource: 'models.dev',
    };
    filled += 1;
  }
  return { meta: result, filled };
}
