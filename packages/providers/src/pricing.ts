import type { Usage } from '@omnihilbras/contract';

/**
 * Token pricing and cost calculation.
 *
 * Prices are list rates in **US dollars per 1M tokens**. The usage convention is the same one the
 * adapters produce: `prompt_tokens` is cache-inclusive, `cached_tokens` and `cache_creation_tokens`
 * are subsets of it. That is what makes `prompt - cached - cache_write` the full-rate input.
 *
 * A model with no published price stays unpriced. Returning `$0` for "we do not know" would make the
 * Usage page claim free usage for paid traffic, which is the one thing the page must not do.
 */

export interface TokenPrice {
  input: number;
  output: number;
  /** Cache-read rate; defaults to the input rate. */
  cached?: number;
  /** Cache-write rate; defaults to the input rate. */
  cacheCreation?: number;
  /** Reasoning rate for tokens beyond `completion_tokens`; defaults to the output rate. */
  reasoning?: number;
}

export interface UsageCost {
  priced: boolean;
  /** Integer micro-US dollars. */
  costMicroUsd: number;
}

const ZERO: TokenPrice = { input: 0, output: 0, cached: 0, cacheCreation: 0, reasoning: 0 };

/** Upstreams that meter a namespace or suffix at $0. Checked before any table lookup. */
export function isFreeModel(model: string | undefined): boolean {
  if (!model) return false;
  return /(^|[/:_-])free($|[/:_-])/i.test(model);
}

const PRICES: Readonly<Record<string, TokenPrice>> = {
  // Anthropic / Claude
  'claude-opus-5': { input: 4, output: 20, cached: 0.2, cacheCreation: 5, reasoning: 20 },
  'claude-opus-5-5': { input: 4, output: 20, cached: 0.2, cacheCreation: 5, reasoning: 20 },
  'claude-opus-4.6': { input: 5, output: 25, cached: 0.5, cacheCreation: 6.25, reasoning: 25 },
  'claude-opus-4.7': { input: 5, output: 25, cached: 0.5, cacheCreation: 6.25, reasoning: 25 },
  'claude-opus-4.8': { input: 5, output: 25, cached: 0.5, cacheCreation: 6.25, reasoning: 25 },
  'claude-sonnet-5': { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 },
  'claude-sonnet-4.6': { input: 3, output: 15, cached: 0.3, cacheCreation: 3.75, reasoning: 15 },
  'claude-sonnet-4.5': { input: 3, output: 15, cached: 0.3, cacheCreation: 3, reasoning: 15 },
  'claude-haiku-4.5': { input: 1, output: 5, cached: 0.1, cacheCreation: 1.25, reasoning: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cached: 0.01, cacheCreation: 0.125, reasoning: 0.5 },
  'claude-fable-5': { input: 10, output: 50, cached: 1, cacheCreation: 12.5, reasoning: 50 },
  'claude-fable-5-1': { input: 10, output: 50, cached: 1, cacheCreation: 12.5, reasoning: 50 },
  'claude-fable-5-2': { input: 8, output: 40, cached: 0.2, cacheCreation: 10, reasoning: 40 },
  // OpenAI
  'gpt-6-astra': { input: 10, output: 50, cached: 1, cacheCreation: 12.5, reasoning: 50 },
  'gpt-6.2-sol': { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 },
  'gpt-6.1-sol': { input: 2, output: 10, cached: 0.1, cacheCreation: 2.5, reasoning: 10 },
  'gpt-6.1-terra': { input: 1, output: 5, cached: 0.05, cacheCreation: 1.25, reasoning: 5 },
  'gpt-6-sol': { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 },
  'gpt-6-luna': { input: 0.1, output: 0.5, cached: 0.01, cacheCreation: 0.125, reasoning: 0.5 },
  'gpt-5.6': { input: 2.5, output: 15, cached: 0.25, cacheCreation: 2.5, reasoning: 15 },
  'gpt-5.6-sol': { input: 5, output: 30, cached: 0.5, cacheCreation: 5, reasoning: 30 },
  'gpt-5.6-terra': { input: 2.5, output: 15, cached: 0.25, cacheCreation: 2.5, reasoning: 15 },
  'gpt-5.6-luna': { input: 1, output: 6, cached: 0.1, cacheCreation: 1, reasoning: 6 },
  'gpt-5.3-codex': { input: 1.75, output: 14, cached: 0.175, cacheCreation: 1.75, reasoning: 14 },
  'gpt-5.2': { input: 1.75, output: 14, cached: 0.175, cacheCreation: 1.75, reasoning: 14 },
  'gpt-5.2-codex': { input: 1.75, output: 14, cached: 0.175, cacheCreation: 1.75, reasoning: 14 },
  'gpt-5.1': { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 },
  'gpt-5.1-codex': { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 },
  'gpt-5.1-codex-mini': { input: 1.5, output: 6, cached: 0.75, cacheCreation: 1.5, reasoning: 9 },
  'gpt-5.1-codex-max': { input: 8, output: 32, cached: 4, cacheCreation: 8, reasoning: 48 },
  'gpt-5': { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 },
  'gpt-5-mini': { input: 0.25, output: 2, cached: 0.125, cacheCreation: 0.25, reasoning: 2 },
  'gpt-5-codex': { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 },
  'gpt-4.1': { input: 2.5, output: 10, cached: 1.25, cacheCreation: 2.5, reasoning: 15 },
  'gpt-4o': { input: 2.5, output: 10, cached: 1.25, cacheCreation: 2.5, reasoning: 15 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cached: 0.075, cacheCreation: 0.15, reasoning: 0.9 },
  o1: { input: 15, output: 60, cached: 7.5, cacheCreation: 15, reasoning: 90 },
  'o1-mini': { input: 3, output: 12, cached: 1.5, cacheCreation: 3, reasoning: 18 },
  o3: { input: 2, output: 8, cached: 0.5, cacheCreation: 2, reasoning: 8 },
  'o4-mini': { input: 1.1, output: 4.4, cached: 0.275, cacheCreation: 1.1, reasoning: 4.4 },
  // Gemini
  'gemini-3.8-flash': { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.875, reasoning: 7.5 },
  'gemini-3.7-flash': { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.875, reasoning: 7.5 },
  'gemini-3.6-flash': { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.875, reasoning: 7.5 },
  'gemini-3.5-flash': { input: 0.5, output: 3, cached: 0.03, cacheCreation: 0.5, reasoning: 3 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cached: 0.03, cacheCreation: 0.375, reasoning: 2.5 },
  'gemini-3.1-pro-preview': { input: 2, output: 12, cached: 0.25, cacheCreation: 2, reasoning: 12 },
  'gemini-3-pro-preview': { input: 2, output: 12, cached: 0.25, cacheCreation: 2, reasoning: 12 },
  'gemini-2.5-pro': { input: 2, output: 12, cached: 0.25, cacheCreation: 2, reasoning: 12 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5, cached: 0.03, cacheCreation: 0.3, reasoning: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.15, output: 1.25, cached: 0.015, cacheCreation: 0.15, reasoning: 1.25 },
  // DeepSeek
  'deepseek-chat': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-reasoner': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-r1': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-v3.2-chat': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-v4-flash': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-v4.1-flash': { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 },
  'deepseek-v4-pro': { input: 0.435, output: 0.87, cached: 0.003625, cacheCreation: 0.435, reasoning: 0.87 },
  // Kimi
  'kimi-k3': { input: 3, output: 15, cached: 0.3, cacheCreation: 3, reasoning: 15 },
  k3: { input: 3, output: 15, cached: 0.3, cacheCreation: 3, reasoning: 15 },
  'kimi-k3.1-pro': { input: 2, output: 10, cached: 0.2, cacheCreation: 2, reasoning: 10 },
  'kimi-k2.7-code': { input: 0.95, output: 4, cached: 0.19, cacheCreation: 0.95, reasoning: 4 },
  'kimi-k2.7-code-highspeed': { input: 1.9, output: 8, cached: 0.38, cacheCreation: 1.9, reasoning: 8 },
  'kimi-for-coding': { input: 0.95, output: 4, cached: 0.19, cacheCreation: 0.95, reasoning: 4 },
  'kimi-for-coding-highspeed': { input: 1.9, output: 8, cached: 0.38, cacheCreation: 1.9, reasoning: 8 },
  'kimi-k2.6': { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 },
  'kimi-k2.5': { input: 1.2, output: 4.8, cached: 0.6, cacheCreation: 1.2, reasoning: 4.8 },
  'kimi-latest': { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 },
  // GLM
  'glm-5': { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 },
  'glm-4.6': { input: 0.5, output: 2, cached: 0.25, cacheCreation: 0.5, reasoning: 2 },
  'glm-4.7': { input: 0.75, output: 3, cached: 0.375, cacheCreation: 0.75, reasoning: 3 },
  // Qwen
  'qwen3.8-max': { input: 2, output: 6, cached: 0.25, cacheCreation: 2.5, reasoning: 6 },
  'qwen3.7-max': { input: 1.25, output: 3.75, cached: 0.25, cacheCreation: 1.25, reasoning: 3.75 },
  'qwen3.7-plus': { input: 0.4, output: 1.6, cached: 0.08, cacheCreation: 0.4, reasoning: 1.6 },
  'qwen3-coder-plus': { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 },
  'qwen3-coder-flash': { input: 0.5, output: 2, cached: 0.25, cacheCreation: 0.5, reasoning: 2 },
  // MiniMax
  'minimax-m3': { input: 0.3, output: 1.2, cached: 0.06, cacheCreation: 0.3, reasoning: 1.2 },
  'minimax-m2.7': { input: 0.3, output: 1.2, cached: 0.06, cacheCreation: 0.3, reasoning: 1.2 },
  'minimax-m2.7-highspeed': { input: 0.6, output: 2.4, cached: 0.06, cacheCreation: 0.6, reasoning: 2.4 },
  'minimax-m2.5': { input: 0.3, output: 1.2, cached: 0.03, cacheCreation: 0.3, reasoning: 1.2 },
  // Grok
  'grok-code-fast-1': { input: 0.5, output: 2, cached: 0.25, cacheCreation: 0.5, reasoning: 2 },
  'grok-4': { input: 3, output: 15, cached: 0.75, cacheCreation: 3, reasoning: 15 },
  'grok-4-fast': { input: 0.2, output: 0.5, cached: 0.05, cacheCreation: 0.2, reasoning: 0.5 },
  // Mistral
  'mistral-medium': { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.5, reasoning: 7.5 },
  'mistral-small': { input: 0.15, output: 0.6, cached: 0.015, cacheCreation: 0.15, reasoning: 0.6 },
  codestral: { input: 0.3, output: 1.5, cached: 0.03, cacheCreation: 0.3, reasoning: 1.5 },
  'ministral-14b': { input: 0.2, output: 1, cached: 0.02, cacheCreation: 0.2, reasoning: 1 },
  'ministral-8b': { input: 0.1, output: 0.5, cached: 0.01, cacheCreation: 0.1, reasoning: 0.5 },
  'ministral-3b': { input: 0.04, output: 0.2, cached: 0.004, cacheCreation: 0.04, reasoning: 0.2 },
};

/** Family fallbacks for ids with a variant suffix (`-high`, `-thinking`, dated snapshots). */
const PATTERNS: ReadonlyArray<readonly [RegExp, TokenPrice]> = [
  [/^claude-opus-5/, { input: 4, output: 20, cached: 0.2, cacheCreation: 5, reasoning: 20 }],
  [/^claude-opus-4/, { input: 5, output: 25, cached: 0.5, cacheCreation: 6.25, reasoning: 25 }],
  [/^claude-sonnet-5/, { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 }],
  [/^claude-sonnet-4/, { input: 3, output: 15, cached: 0.3, cacheCreation: 3.75, reasoning: 15 }],
  [/^claude-haiku-5/, { input: 0.1, output: 0.5, cached: 0.01, cacheCreation: 0.125, reasoning: 0.5 }],
  [/^claude-haiku-4/, { input: 1, output: 5, cached: 0.1, cacheCreation: 1.25, reasoning: 5 }],
  [/^claude-fable-5/, { input: 10, output: 50, cached: 1, cacheCreation: 12.5, reasoning: 50 }],
  [/^gpt-6\.[12]-sol/, { input: 2, output: 10, cached: 0.1, cacheCreation: 2.5, reasoning: 10 }],
  [/^gpt-6\.1/, { input: 1, output: 5, cached: 0.05, cacheCreation: 1.25, reasoning: 5 }],
  [/^gpt-6/, { input: 2, output: 10, cached: 0.2, cacheCreation: 2.5, reasoning: 10 }],
  [/^gpt-5\.6/, { input: 2.5, output: 15, cached: 0.25, cacheCreation: 2.5, reasoning: 15 }],
  [/^gpt-5\.3/, { input: 1.75, output: 14, cached: 0.175, cacheCreation: 1.75, reasoning: 14 }],
  [/^gpt-5\.2/, { input: 1.75, output: 14, cached: 0.175, cacheCreation: 1.75, reasoning: 14 }],
  [/^gpt-5\.1/, { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 }],
  [/^gpt-5/, { input: 1.25, output: 10, cached: 0.625, cacheCreation: 1.25, reasoning: 10 }],
  [/^gpt-4o-mini/, { input: 0.15, output: 0.6, cached: 0.075, cacheCreation: 0.15, reasoning: 0.9 }],
  [/^gpt-4o/, { input: 2.5, output: 10, cached: 1.25, cacheCreation: 2.5, reasoning: 15 }],
  [/^gpt-4\.1/, { input: 2.5, output: 10, cached: 1.25, cacheCreation: 2.5, reasoning: 15 }],
  [/^gemini-3\.[678]-flash/, { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.875, reasoning: 7.5 }],
  [/^gemini-3.*pro/, { input: 2, output: 12, cached: 0.25, cacheCreation: 2, reasoning: 12 }],
  [/^gemini-3.*flash/, { input: 0.5, output: 3, cached: 0.03, cacheCreation: 0.5, reasoning: 3 }],
  [/^gemini-2\.5-pro/, { input: 2, output: 12, cached: 0.25, cacheCreation: 2, reasoning: 12 }],
  [/^gemini-2\.5-flash/, { input: 0.3, output: 2.5, cached: 0.03, cacheCreation: 0.3, reasoning: 2.5 }],
  [/^deepseek-v4\.1/, { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 }],
  [/^deepseek-v4/, { input: 0.14, output: 0.28, cached: 0.0028, cacheCreation: 0.14, reasoning: 0.28 }],
  [/^kimi-k3/, { input: 3, output: 15, cached: 0.3, cacheCreation: 3, reasoning: 15 }],
  [/^kimi-k2\.7/, { input: 0.95, output: 4, cached: 0.19, cacheCreation: 0.95, reasoning: 4 }],
  [/^kimi-k2\.[56]/, { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 }],
  [/^kimi-for-coding/, { input: 0.95, output: 4, cached: 0.19, cacheCreation: 0.95, reasoning: 4 }],
  [/^glm-5/, { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 }],
  [/^glm-4/, { input: 0.75, output: 3, cached: 0.375, cacheCreation: 0.75, reasoning: 3 }],
  [/^qwen3\.8/, { input: 2, output: 6, cached: 0.25, cacheCreation: 2.5, reasoning: 6 }],
  [/^qwen3\.7/, { input: 1.25, output: 3.75, cached: 0.25, cacheCreation: 1.25, reasoning: 3.75 }],
  [/^qwen.*coder/, { input: 1, output: 4, cached: 0.5, cacheCreation: 1, reasoning: 4 }],
  [/^minimax-m3/, { input: 0.3, output: 1.2, cached: 0.06, cacheCreation: 0.3, reasoning: 1.2 }],
  [/^minimax-m2\.7/, { input: 0.3, output: 1.2, cached: 0.06, cacheCreation: 0.3, reasoning: 1.2 }],
  [/^grok-code/, { input: 0.5, output: 2, cached: 0.25, cacheCreation: 0.5, reasoning: 2 }],
  [/^grok-4/, { input: 3, output: 15, cached: 0.75, cacheCreation: 3, reasoning: 15 }],
  [/^mistral-medium/, { input: 1.5, output: 7.5, cached: 0.15, cacheCreation: 1.5, reasoning: 7.5 }],
  [/^codestral/, { input: 0.3, output: 1.5, cached: 0.03, cacheCreation: 0.3, reasoning: 1.5 }],
  [/^ministral-14b/, { input: 0.2, output: 1, cached: 0.02, cacheCreation: 0.2, reasoning: 1 }],
];

function normalizeModel(model: string): string[] {
  const trimmed = model.trim().replace(/^~/, '');
  const candidates = new Set<string>();
  if (trimmed) candidates.add(trimmed.toLowerCase());
  const last = trimmed.split('/').pop();
  if (last) candidates.add(last.toLowerCase());
  return [...candidates];
}

/** The published rate for a model id, or `undefined` when there is no trusted price. */
export function priceForModel(model: string | undefined): TokenPrice | undefined {
  if (!model) return undefined;
  if (isFreeModel(model)) return ZERO;
  for (const candidate of normalizeModel(model)) {
    const exact = PRICES[candidate];
    if (exact) return exact;
  }
  for (const candidate of normalizeModel(model)) {
    for (const [pattern, price] of PATTERNS) {
      if (pattern.test(candidate)) return price;
    }
  }
  return undefined;
}

/**
 * Candidate paid ids for a free model id.
 *
 * A free variant is often the same model under a promotional name (`-free`, `:free`, a `free/`
 * namespace). Usage is billed at the paid sibling's rate so a free run still shows what it would have
 * cost; the actual provider charge is not invented, only the list-equivalent value is recorded.
 */
export function paidModelCandidates(model: string | undefined): string[] {
  if (!model) return [];
  const out = new Set<string>();
  const visit = (value: string): void => {
    if (!value) return;
    if (!isFreeModel(value)) {
      out.add(value);
      return;
    }
    const next = value
      .replace(/:free\b/gi, '')
      .replace(/-free\b/gi, '')
      .replace(/\/free$/i, '')
      .replace(/(^|\/)free\//gi, '$1');
    if (next && next !== value) {
      out.add(next);
      visit(next);
    }
  };
  visit(model.trim().replace(/^~/, ''));
  return [...out];
}

/** A catalog quote, which uses OpenRouter's per-token decimal strings. */
function catalogRate(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}

/**
 * Read a provider's own quote into the gateway's per-million rate.
 *
 * Catalogs normalize prices to OpenRouter's per-token decimal strings. Some resellers publish `-1`
 * for "not priced"; a negative rate is a sentinel, not a discount, so the whole quote is rejected.
 * Both input and output must be present: charging a known input rate while treating an unstated
 * output rate as free would understate every request.
 */
export function priceFromCatalog(value: unknown): TokenPrice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const quote = value as { prompt?: unknown; completion?: unknown; input_cache_read?: unknown };
  const input = catalogRate(quote.prompt);
  const output = catalogRate(quote.completion);
  if (input === undefined || output === undefined) return undefined;
  const cached = catalogRate(quote.input_cache_read);
  return {
    input: input * 1_000_000,
    output: output * 1_000_000,
    ...(cached === undefined ? {} : { cached: cached * 1_000_000 }),
  };
}

/** Format a per-token rate without JS exponent notation, which some catalogs do not parse. */
function perToken(value: number): string {
  return (value / 1_000_000).toFixed(15).replace(/\.?0+$/, '');
}

/** Render a per-million rate as the catalog's per-token strings. */
export function catalogPricingFromPrice(price: TokenPrice): {
  prompt: string;
  completion: string;
  input_cache_read?: string;
} {
  return {
    prompt: perToken(price.input),
    completion: perToken(price.output),
    ...(price.cached === undefined ? {} : { input_cache_read: perToken(price.cached) }),
  };
}

/**
 * Cost of one request in micro-USD.
 *
 * Cache reads and writes are subsets of `prompt_tokens`; they are charged at their own rates and the
 * remainder at the full input rate. Reasoning tokens are normally included in `completion_tokens`;
 * only the excess is charged again at the reasoning rate.
 */
export function calculateUsageCost(model: string | undefined, usage: Usage, quote?: TokenPrice): UsageCost {
  // A provider's own quote is the real price. It beats both the list table and the free-name rule:
  // the name is a heuristic, while the catalog is what the account is actually billed against.
  const price = quote ?? priceForModel(model);
  if (!price) return { priced: false, costMicroUsd: 0 };
  const cached = usage.cached_tokens ?? 0;
  const cacheWrite = usage.cache_creation_tokens ?? 0;
  const prompt = usage.prompt_tokens;
  const completion = usage.completion_tokens;
  const reasoning = usage.reasoning_tokens ?? 0;
  const fullRateInput = Math.max(0, prompt - cached - cacheWrite);
  const micro =
    fullRateInput * price.input +
    cached * (price.cached ?? price.input) +
    cacheWrite * (price.cacheCreation ?? price.input) +
    completion * price.output +
    Math.max(0, reasoning - completion) * (price.reasoning ?? price.output);
  return { priced: true, costMicroUsd: Math.max(0, Math.round(micro)) };
}
