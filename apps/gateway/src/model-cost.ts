import type { Usage } from '@omnihilbras/contract';
import {
  calculateUsageCost,
  isFreeModel,
  modelsDevPriceFor,
  type ProviderTarget,
  paidModelCandidates,
  priceForModel,
  priceFromCatalog,
  type TokenPrice,
  type UsageCost,
} from '@omnihilbras/providers';
import { modelsDevCatalog } from './model-prices.ts';

/**
 * Where a recorded cost came from.
 *
 * `catalog` is the provider's own quote — the real billable rate. `models.dev` is the public list
 * fallback for providers that publish none. `list-price` is the gateway's hand-maintained table and
 * `free` is the free-name rule. The Usage page prints this provenance so an estimate never hides
 * behind four decimal places.
 */
export type CostSource = 'catalog' | 'models.dev' | 'list-price' | 'free';

type PricedTarget = ProviderTarget & { upstreamModel?: string; model?: string };

export interface PricedUsage {
  cost: UsageCost;
  source?: CostSource;
}

function bareModel(model: string): string {
  const slash = model.indexOf('/');
  return slash === -1 ? model : model.slice(slash + 1);
}

/**
 * The catalog key for a target.
 *
 * The upstream id is exact when it differs from the declared id; otherwise the request id minus its
 * provider prefix is the model key the catalog was read under.
 */
function metaKey(target: PricedTarget, requestedModel: string): string {
  const candidates = [
    requestedModel,
    bareModel(requestedModel),
    target.upstreamModel,
    target.model,
    target.model ? bareModel(target.model) : undefined,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
  for (const candidate of candidates) {
    if (target.modelMeta?.[candidate]) return candidate;
  }
  return candidates[0] ?? requestedModel;
}

/** The catalog quote for the model actually sent upstream, if the connection carries one. */
export function catalogQuote(
  target: PricedTarget,
  requestedModel: string,
): { price: TokenPrice; source: CostSource } | undefined {
  const entry = target.modelMeta?.[metaKey(target, requestedModel)];
  const price = priceFromCatalog(entry?.pricing);
  if (!price) return undefined;
  const origin = entry?.pricingSource;
  const source: CostSource =
    origin === 'models.dev' ? 'models.dev' : origin === 'list-price' ? 'list-price' : 'catalog';
  return { price, source };
}

/**
 * Price a free model at the paid sibling from the same provider.
 *
 * The request still costs the provider nothing, but the usage ledger records the list-equivalent
 * value the user asked for. Only a sibling with a non-zero rate qualifies; falling back to another
 * provider's price would make the figure fiction.
 */
function paidSiblingPrice(
  target: PricedTarget,
  requestedModel: string,
): { price: TokenPrice; source: CostSource } | undefined {
  const catalog = modelsDevCatalog();
  const candidates = [
    ...paidModelCandidates(requestedModel),
    ...(target.upstreamModel && target.upstreamModel !== requestedModel
      ? paidModelCandidates(target.upstreamModel)
      : []),
  ];
  for (const candidate of [...new Set(candidates)]) {
    const quote = catalogQuote(target, candidate);
    if (quote && (quote.price.input > 0 || quote.price.output > 0)) return quote;
    const publicRate = catalog ? modelsDevPriceFor(catalog, target.providerId, candidate) : undefined;
    if (publicRate && (publicRate.price.input > 0 || publicRate.price.output > 0)) {
      return { price: publicRate.price, source: 'models.dev' };
    }
    const listRate = priceForModel(candidate);
    if (listRate && (listRate.input > 0 || listRate.output > 0)) return { price: listRate, source: 'list-price' };
  }
  return undefined;
}

/** Cost of one answered request, preferring the provider's quote over the list table. */
export function usageCostFor(target: PricedTarget, requestedModel: string, usage: Usage): PricedUsage {
  const free = isFreeModel(requestedModel);
  const quote = catalogQuote(target, requestedModel);
  const zeroQuote = quote !== undefined && quote.price.input === 0 && quote.price.output === 0;
  if (quote && !(free && zeroQuote)) {
    return { cost: calculateUsageCost(requestedModel, usage, quote.price), source: quote.source };
  }
  /*
   * The connection catalog may list a model without metadata (NVIDIA publishes a model list but its
   * price table is often partial). The public list is still a real published rate for that provider,
   * so consult it before falling back to our own table.
   */
  const catalog = modelsDevCatalog();
  const publicRate = catalog
    ? (modelsDevPriceFor(catalog, target.providerId, target.upstreamModel ?? requestedModel) ??
      modelsDevPriceFor(catalog, target.providerId, requestedModel))
    : undefined;
  const zeroPublic = publicRate !== undefined && publicRate.price.input === 0 && publicRate.price.output === 0;
  if (publicRate && !(free && zeroPublic)) {
    return { cost: calculateUsageCost(requestedModel, usage, publicRate.price), source: 'models.dev' };
  }
  if (free) {
    const sibling = paidSiblingPrice(target, requestedModel);
    if (sibling) return { cost: calculateUsageCost(requestedModel, usage, sibling.price), source: sibling.source };
    const freeCost = quote
      ? calculateUsageCost(requestedModel, usage, quote.price)
      : calculateUsageCost(requestedModel, usage);
    return { cost: freeCost, source: quote?.source ?? 'free' };
  }
  const cost = calculateUsageCost(requestedModel, usage);
  return cost.priced ? { cost, source: 'list-price' } : { cost };
}
