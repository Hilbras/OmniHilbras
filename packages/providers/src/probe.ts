import { classifyProviderError, type ProviderErrorClassification, providerErrorMessage } from './errors.ts';
import { providerFetch } from './http.ts';
import type { ProviderManifest } from './manifest.ts';
import { applyProviderModelOverrides } from './model-overrides.ts';
import { priceForModel } from './pricing.ts';

export interface ProbeTarget {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  wire?: ProviderManifest['wire'];
  /** Provider-required client headers (a fingerprint gate, for example). */
  headers?: Record<string, string>;
  /**
   * Send the credential as `Authorization: Bearer` even on the Anthropic wire.
   *
   * A Claude OAuth token is not an `x-api-key`; sending it there is refused, which is why a forced
   * Test account on a credential-mode OAuth provider used to answer from the stored timestamp instead
   * of asking the provider.
   */
  bearerAuth?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  models: string[];
  /** Which question was asked; a completion probe costs one token and lists no models. */
  mode: 'models' | 'completion' | 'credential';
  error?: string;
  /** Normalized classification when the provider refused the probe. */
  providerCode?: ProviderErrorClassification['code'];
  hint?: string;
  retryAfterMs?: number;
  /** The provider's own sentence, without JSON wrapping; falls back to `error`. */
  message?: string;
  /** Per-model facts the catalog publishes (modalities, limits, prices, parameters). */
  modelMeta?: Record<string, Record<string, unknown>>;
}

function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '$1-***')
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/([?&](?:key|api_key|apikey|token)=)[^&\s"]{4,}/gi, '$1***');
}

function failureDetails(
  status: number,
  body: string,
): {
  providerCode: ProviderErrorClassification['code'];
  hint: string;
  retryAfterMs?: number;
  message: string;
} {
  const classified = classifyProviderError(status, body);
  return {
    providerCode: classified.code,
    hint: classified.hint,
    message: providerErrorMessage(status, body),
    ...(classified.retryAfterMs === undefined ? {} : { retryAfterMs: classified.retryAfterMs }),
  };
}

/**
 * The largest catalog body worth parsing.
 *
 * This used to be 1 MB, which silently broke any catalog bigger than that: AnyRouter publishes a
 * 3.4 MB `/models` list, the body was cut mid-JSON, `JSON.parse` failed, and the account showed
 * "no models" while the provider was answering 200. Parsing the whole list is the point of the
 * probe; the limit only exists so a runaway response cannot exhaust memory.
 */
const MAX_BODY_BYTES = 8_000_000;

/**
 * The credential probe.
 *
 * It asks the provider one read-only question — "list your models" — with the stored key. That is the
 * strongest fact obtainable without spending a completion, and it distinguishes a working key from a
 * wrong one. It never claims inference works; the UI says "credential accepted", not "route health".
 */
export async function probeProvider(
  target: ProbeTarget,
  options: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    mode?: 'models' | 'completion' | 'credential';
    model?: string;
    /** Exact catalog URL when it is not `<baseUrl>/models` (Kilo Code). */
    modelsUrl?: string;
    /** The published catalog, for a provider with no catalog endpoint (Kiro). */
    staticModels?: string[];
  } = {},
): Promise<ProbeResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 8000;
  const doFetch = options.fetchImpl ?? providerFetch;
  const wire = target.wire ?? 'openai-compatible';
  const mode = options.mode ?? 'models';

  if (mode === 'credential') {
    // No request: the sign-in that produced this credential already exchanged it for a token.
    return {
      ok: true,
      status: 200,
      latencyMs: 0,
      models: [...(options.staticModels ?? [])],
      mode: 'credential',
    };
  }

  if (mode === 'completion') {
    return probeCompletion(target, {
      started,
      timeoutMs,
      doFetch,
      model: options.model ?? 'gpt-4o-mini',
      ...(options.modelsUrl ? { modelsUrl: options.modelsUrl } : {}),
      ...(options.staticModels ? { staticModels: options.staticModels } : {}),
    });
  }

  let url: string;
  const headers: Record<string, string> = { accept: 'application/json', ...target.headers };
  if (options.modelsUrl) {
    url = options.modelsUrl;
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  } else if (wire === 'anthropic-messages') {
    url = `${target.baseUrl.replace(/\/+$/, '')}/models`;
    if (target.apiKey) {
      if (target.bearerAuth) headers.authorization = `Bearer ${target.apiKey}`;
      else headers['x-api-key'] = target.apiKey;
    }
    headers['anthropic-version'] = '2023-06-01';
  } else if (wire === 'gemini') {
    url = `${target.baseUrl.replace(/\/+$/, '')}/models${target.apiKey ? `?key=${encodeURIComponent(target.apiKey)}` : ''}`;
  } else {
    url = `${target.baseUrl.replace(/\/+$/, '')}/models`;
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  }

  try {
    assertProbeUrl(url);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'invalid endpoint';
    return {
      ok: false,
      status: 0,
      latencyMs: 0,
      models: [],
      mode,
      error: message,
      ...failureDetails(0, message),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(url, { headers, signal: controller.signal });
    const latencyMs = Date.now() - started;
    const text = (await response.text()).slice(0, MAX_BODY_BYTES);
    // The raw text feeds catalog parsing; everything returned to a caller is redacted. A relay that
    // echoes the request's Authorization header or a Gemini URL containing `?key=` must not turn a
    // probe result into a credential copy.
    const safeText = redactSecrets(text);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        models: [],
        mode,
        error: safeText.slice(0, 200) || response.statusText,
        ...failureDetails(response.status, safeText),
      };
    }
    const listed = parseModelIds(text);
    const models = listed.length > 0 ? listed : (options.staticModels ?? []);
    const modelMeta = withListPrices(models, applyProviderModelOverrides(target.providerId, parseModelMetadata(text)));
    return {
      ok: true,
      status: response.status,
      latencyMs,
      models,
      mode,
      ...(modelMeta ? { modelMeta } : {}),
    };
  } catch (cause) {
    const aborted = controller.signal.aborted;
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      models: [],
      mode,
      error: aborted
        ? `The provider did not answer within ${Math.round(timeoutMs / 1000)} s.`
        : cause instanceof Error
          ? redactSecrets(cause.message)
          : 'the provider did not answer',
      ...(aborted
        ? {
            providerCode: 'timeout' as const,
            hint: 'The provider did not answer in time. Retry, or check that the endpoint is reachable.',
          }
        : failureDetails(0, cause instanceof Error ? redactSecrets(cause.message) : 'the provider did not answer')),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The probe may only reach https, or http on loopback for a local runtime. */
export function assertProbeUrl(value: string): void {
  const url = new URL(value);
  if (url.username || url.password) throw new Error('probe endpoint must not carry credentials');
  // Cloud metadata is never a provider; refuse it explicitly so an https spelling cannot slip past
  // the loopback-only http rule.
  if (
    url.hostname === '169.254.169.254' ||
    url.hostname === '100.100.100.200' ||
    url.hostname === 'metadata.google.internal' ||
    url.hostname === '[fd00:ec2::254]'
  ) {
    throw new Error('probe endpoint must not be a cloud metadata address');
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:' && loopback) return;
  throw new Error('probe endpoint must be https (or http on loopback)');
}

function parseModelIds(text: string): string[] {
  try {
    const body = JSON.parse(text) as { data?: unknown; models?: unknown };
    const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    const ids: string[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const record = row as Record<string, unknown>;
      const id = record.id ?? (typeof record.name === 'string' ? record.name.replace(/^models\//, '') : undefined);
      if (typeof id === 'string' && id.length > 0) ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * A one-token completion, for providers whose model list is public.
 *
 * NVIDIA's `/v1/models` answers 200 for any key — measured today with `invalid-key`. A check that only
 * lists models therefore reports a bad credential as healthy. This sends the smallest possible real
 * request instead; the answer proves authentication and costs at most one token.
 */
async function probeCompletion(
  target: ProbeTarget,
  context: {
    started: number;
    timeoutMs: number;
    doFetch: typeof fetch;
    model: string;
    modelsUrl?: string;
    staticModels?: string[];
  },
): Promise<ProbeResult> {
  const url = `${target.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), context.timeoutMs);
  /** Declared outside the try so a failed completion can still collect the catalog it started. */
  let modelsPromise: ReturnType<typeof listModelsQuietly> | undefined;
  try {
    assertProbeUrl(url);
    /**
     * The catalog read starts beside the completion, not after it. On an HTTP/2 provider the two
     * share one connection, so the probe costs the slower call instead of the sum; the catalog is
     * best-effort anyway and a failure there cannot turn a proven key into a refusal.
     */
    modelsPromise = listModelsQuietly(target, context);
    const response = await context.doFetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...target.headers,
        ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: context.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - context.started;
    const text = (await response.text()).slice(0, 100_000);
    /*
     * The catalog is a fact about the provider, not about this credential — Hugging Face and NVIDIA
     * answer `/models` without a key. Returning it beside a refusal is what lets the card show the
     * models a person is paying for while the Test button correctly says the token was rejected.
     */
    const catalog = modelsPromise ? await modelsPromise : { models: [] };
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        models: catalog.models,
        mode: 'completion',
        error: text.slice(0, 200) || response.statusText,
        ...(catalog.modelMeta ? { modelMeta: catalog.modelMeta } : {}),
        ...failureDetails(response.status, text),
      };
    }
    return {
      ok: true,
      status: response.status,
      latencyMs,
      models: catalog.models,
      mode: 'completion',
      ...(catalog.modelMeta ? { modelMeta: catalog.modelMeta } : {}),
    };
  } catch (cause) {
    const aborted = controller.signal.aborted;
    const message = aborted
      ? `The provider did not answer within ${Math.round(context.timeoutMs / 1000)} s.`
      : cause instanceof Error
        ? cause.message
        : 'the provider did not answer';
    // A failed completion may still have a readable public catalog; it stays a provider fact.
    const catalog = modelsPromise ? await modelsPromise.catch(() => undefined) : undefined;
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - context.started,
      models: catalog?.models ?? [],
      mode: 'completion',
      ...(catalog?.modelMeta ? { modelMeta: catalog.modelMeta } : {}),
      error: message,
      ...(aborted
        ? {
            providerCode: 'timeout' as const,
            hint: 'The provider did not answer in time. Retry, or check that the endpoint is reachable.',
          }
        : failureDetails(0, message)),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Best-effort model list; a failure here must not turn a proven credential into a refusal. */
async function listModelsQuietly(
  target: ProbeTarget,
  context: { timeoutMs: number; doFetch: typeof fetch; modelsUrl?: string },
): Promise<{ models: string[]; modelMeta?: Record<string, Record<string, unknown>> }> {
  try {
    const url = context.modelsUrl ?? `${target.baseUrl.replace(/\/+$/, '')}/models`;
    const baseHeaders = { accept: 'application/json', ...target.headers };
    let response = await context.doFetch(url, {
      headers: {
        ...baseHeaders,
        ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(context.timeoutMs),
    });
    if (!response.ok && target.apiKey) {
      /*
       * Some catalogs are public even when an account is blocked: Hugging Face answers `/models`
       * without a key, but applies an unpaid-invoice block to authenticated requests. Retry
       * anonymously before giving up — the catalog is a provider fact, not an account one.
       */
      await response.body?.cancel().catch(() => undefined);
      response = await context.doFetch(url, {
        headers: baseHeaders,
        signal: AbortSignal.timeout(context.timeoutMs),
      });
    }
    if (!response.ok) return { models: [] };
    const text = (await response.text()).slice(0, MAX_BODY_BYTES);
    const models = parseModelIds(text);
    const modelMeta = withListPrices(models, applyProviderModelOverrides(target.providerId, parseModelMetadata(text)));
    return { models, ...(modelMeta ? { modelMeta } : {}) };
  } catch {
    return { models: [] };
  }
}

/**
 * Read the metadata an OpenRouter-shaped catalog publishes.
 *
 * This is what tells a client that a model accepts PDFs or images. The gateway used to keep only
 * ids, so an OpenRouter client asking `/v1/models` saw no `architecture` and treated every model as
 * text-only — which is why an attached PDF came back as "this model can't take PDF input".
 */
function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Normalize a provider's price pair to the per-token strings OpenRouter publishes.
 *
 * OpenRouter quotes `"0.0000015"`; Hugging Face quotes `0.06` in dollars per million on each live
 * provider. Storing one unit keeps every reader (dashboard badges, `/v1/models`) on one conversion.
 */
function priceRecord(
  input: unknown,
  output: unknown,
  cacheRead: unknown,
  unit: 'per-token' | 'per-million',
): { prompt?: string; completion?: string; input_cache_read?: string } | undefined {
  const convert = (value: unknown): string | undefined => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    return String(unit === 'per-million' ? parsed / 1_000_000 : parsed);
  };
  const prompt = convert(input);
  const completion = convert(output);
  const cached = convert(cacheRead);
  if (prompt === undefined && completion === undefined && cached === undefined) return undefined;
  return {
    ...(prompt === undefined ? {} : { prompt }),
    ...(completion === undefined ? {} : { completion }),
    ...(cached === undefined ? {} : { input_cache_read: cached }),
  };
}

function hasUsablePrice(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const price = value as { prompt?: unknown; completion?: unknown };
  return priceRecord(price.prompt, price.completion, undefined, 'per-token') !== undefined;
}

/**
 * Fill prices our own list-price table knows but the catalog did not state.
 *
 * This is a **labelled** estimate: `pricingSource: 'list-price'` travels with the entry, and the
 * dashboard prints "list" beside the figure. It never overwrites a price the provider published.
 */
export function withListPrices(
  models: string[],
  meta: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> | undefined {
  const result: Record<string, Record<string, unknown>> = { ...(meta ?? {}) };
  for (const model of models) {
    const entry = result[model] ?? {};
    if (hasUsablePrice(entry.pricing)) continue;
    const price = priceForModel(model);
    if (!price) continue;
    result[model] = {
      ...entry,
      pricing: priceRecord(price.input, price.output, price.cached, 'per-million'),
      pricingSource: 'list-price',
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function parseModelMetadata(text: string): Record<string, Record<string, unknown>> | undefined {
  try {
    const body = JSON.parse(text) as { data?: unknown };
    if (!Array.isArray(body.data)) return undefined;
    const meta: Record<string, Record<string, unknown>> = {};
    for (const raw of body.data) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      const id = typeof entry.id === 'string' ? entry.id : '';
      if (!id) continue;
      const architecture = entry.architecture as
        | { input_modalities?: unknown; output_modalities?: unknown }
        | undefined;
      const top = entry.top_provider as { context_length?: unknown; max_completion_tokens?: unknown } | undefined;
      const topPricing = entry.pricing as { prompt?: unknown; completion?: unknown } | undefined;
      /*
       * Hugging Face publishes one row per inference provider, each with its own availability, limit
       * and price. Prefer a live row — a model whose only rows are cold is not one a request can use.
       */
      const providers = Array.isArray(entry.providers)
        ? entry.providers.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        : [];
      const live = providers.find((row) => row.status === 'live') ?? providers[0];
      const livePricing = live?.pricing as
        | { input?: unknown; output?: unknown; input_cache_read?: unknown }
        | undefined;
      const modelType = typeof entry.model_type === 'string' ? entry.model_type : undefined;
      const inputs = stringArray(architecture?.input_modalities);
      const outputs = stringArray(architecture?.output_modalities);
      const supportsTools = entry.supports_tools === true || live?.supports_tools === true;
      const declared = stringArray(entry.supported_parameters);
      const supported = declared.length > 0 ? declared : stringArray(live?.supported_parameters);
      if (supportsTools && !supported.includes('tools')) supported.push('tools');
      const contextLength =
        finiteNumber(top?.context_length) ??
        finiteNumber(entry.context_length) ??
        finiteNumber(entry.context_window) ??
        finiteNumber(live?.context_length);
      const maxCompletion =
        finiteNumber(top?.max_completion_tokens) ??
        finiteNumber(entry.max_completion_tokens) ??
        finiteNumber(live?.max_completion_tokens);
      const reasoningRaw = entry.reasoning as
        | { mandatory?: unknown; default_enabled?: unknown; supported_efforts?: unknown }
        | undefined;
      const reasoning =
        reasoningRaw || entry.supports_thinking === true
          ? {
              ...(reasoningRaw?.mandatory === true ? { mandatory: true } : {}),
              ...(reasoningRaw?.default_enabled === true ? { defaultEnabled: true } : {}),
              ...(entry.supports_thinking === true ? { supported: true } : {}),
              ...(stringArray(reasoningRaw?.supported_efforts).length
                ? { efforts: stringArray(reasoningRaw?.supported_efforts) }
                : {}),
            }
          : undefined;
      const pricing = topPricing
        ? priceRecord(topPricing.prompt, topPricing.completion, undefined, 'per-token')
        : livePricing
          ? priceRecord(livePricing.input, livePricing.output, livePricing.input_cache_read, 'per-million')
          : undefined;
      const inferredInputs = inputs.length > 0 ? inputs : modelType === 'vlm' ? ['text', 'image'] : [];
      const record: Record<string, unknown> = {
        ...(inferredInputs.length > 0 ? { inputModalities: inferredInputs } : {}),
        ...(outputs.length > 0 ? { outputModalities: outputs } : modelType ? { outputModalities: ['text'] } : {}),
        ...(contextLength === undefined ? {} : { contextLength }),
        ...(maxCompletion === undefined ? {} : { maxCompletionTokens: maxCompletion }),
        ...(pricing ? { pricing } : {}),
        ...(supported.length > 0 ? { supportedParameters: supported } : {}),
        ...(reasoning && Object.keys(reasoning).length > 0 ? { reasoning } : {}),
      };
      if (Object.keys(record).length > 0) meta[id] = record;
    }
    return Object.keys(meta).length > 0 ? meta : undefined;
  } catch {
    return undefined;
  }
}
