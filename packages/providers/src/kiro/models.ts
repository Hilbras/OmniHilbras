import { createHash } from 'node:crypto';
import { assertKiroRegion, kiroTokenExpiry, refreshKiroCredential } from '../auth/kiro.ts';
import { providerFetch } from '../http.ts';
import type { ProviderOAuthCredential } from '../types.ts';
import { kiroClientVersion, kiroIdentity } from './version.ts';

/**
 * Kiro's model layer: id folding, synthetic variants, and the live catalog.
 *
 * Kiro's data plane accepts only its own dotted aliases (`claude-sonnet-4.5`), while clients send
 * Anthropic snapshots (`claude-sonnet-4-5-20250929`). The `-thinking` and `-agentic` variants do not
 * exist upstream at all; they are request-shaping flags this gateway strips before sending.
 */
export const KIRO_AGENTIC_SUFFIX = '-agentic';
export const KIRO_THINKING_SUFFIX = '-thinking';

const ANTHROPIC_SNAPSHOT = /-\d{8}$/;

export function normalizeKiroModelId(model: string): string {
  if (!model) return model;
  const id = model.toLowerCase().replace(ANTHROPIC_SNAPSHOT, '');
  if (id.includes('sonnet')) {
    if (id.includes('5.5') || id.includes('5-5')) return 'claude-sonnet-5.5';
    if (id.includes('4.6') || id.includes('4-6')) return 'claude-sonnet-4.6';
    if (id.includes('sonnet-5') || id.includes('sonnet.5')) return 'claude-sonnet-5';
    if (id.includes('4.5') || id.includes('4-5')) return 'claude-sonnet-4.5';
    if (id.includes('sonnet-4') || id.includes('sonnet.4')) return 'claude-sonnet-4';
    return 'claude-sonnet-4.5';
  }
  if (id.includes('fable')) return 'claude-fable-5';
  if (id.includes('opus')) {
    if (id.includes('5.5') || id.includes('5-5')) return 'claude-opus-5.5';
    if (id.includes('opus-5') || id.includes('opus.5') || id.includes('opus 5')) return 'claude-opus-5';
    if (id.includes('4.8') || id.includes('4-8')) return 'claude-opus-4.8';
    if (id.includes('4.7') || id.includes('4-7')) return 'claude-opus-4.7';
    if (id.includes('4.5') || id.includes('4-5')) return 'claude-opus-4.5';
    return 'claude-opus-4.6';
  }
  if (id.includes('haiku')) return id.includes('5.5') || id.includes('5-5') ? 'claude-haiku-5.5' : 'claude-haiku-4.5';
  if (id === 'auto') return 'auto';
  if (id.includes('deepseek')) return 'deepseek-3.2';
  if (id.includes('glm')) return 'glm-5';
  if (id.includes('minimax')) return id.includes('2.5') || id.includes('2-5') ? 'minimax-m2.5' : 'minimax-m2.1';
  if (id.includes('qwen')) return 'qwen3-coder-next';
  if (id.includes('kimi')) return 'kimi-k3';
  if (id.includes('gpt')) {
    if (id.includes('terra')) return 'gpt-5.6-terra';
    if (id.includes('luna')) return 'gpt-5.6-luna';
    if (id.includes('sol') || id.includes('5.6') || id.includes('5-6')) return 'gpt-5.6-sol';
  }
  return model;
}

export function resolveKiroModel(model: string): { upstream: string; thinking: boolean; agentic: boolean } {
  let upstream = model;
  let agentic = false;
  let thinking = false;
  if (upstream.endsWith(KIRO_AGENTIC_SUFFIX)) {
    agentic = true;
    upstream = upstream.slice(0, -KIRO_AGENTIC_SUFFIX.length);
  }
  if (upstream.endsWith(KIRO_THINKING_SUFFIX)) {
    thinking = true;
    upstream = upstream.slice(0, -KIRO_THINKING_SUFFIX.length);
  }
  return { upstream: normalizeKiroModelId(upstream), thinking, agentic };
}

export interface KiroCatalogModel {
  id: string;
  name: string;
  upstreamId: string;
  contextWindow: number;
  rateMultiplier: number;
  description?: string;
  thinking: boolean;
  agentic: boolean;
}

export interface KiroCatalogResult {
  models: KiroCatalogModel[];
  rawCount: number;
  refreshed?: ProviderOAuthCredential;
}

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { expiresAt: number; models: KiroCatalogModel[] }>();

function cacheKey(credential: ProviderOAuthCredential): string {
  const seed =
    credential.profileArn ?? credential.clientId ?? credential.refreshToken ?? credential.accessToken ?? 'anonymous';
  return createHash('sha256').update(`kiro:${seed}`).digest('hex');
}

export function clearKiroCatalogCache(): void {
  cache.clear();
}

async function fingerprintHeaders(options: { fetchImpl?: typeof fetch }): Promise<Record<string, string>> {
  const version = await kiroClientVersion({
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const identity = kiroIdentity(version);
  return {
    'user-agent': identity.userAgent,
    'x-amz-user-agent': identity.amzUserAgent,
    'x-amzn-kiro-agent-mode': 'vibe',
    'x-amzn-codewhisperer-optout': 'true',
    'amz-sdk-request': 'attempt=1; max=1',
    'amz-sdk-invocation-id': crypto.randomUUID(),
    accept: 'application/json',
  };
}

function variants(
  upstreamId: string,
  name: string | undefined,
  contextWindow: number,
  rateMultiplier: number,
  description?: string,
): KiroCatalogModel[] {
  const base: KiroCatalogModel = {
    id: upstreamId,
    name: `Kiro ${name || upstreamId}`,
    upstreamId,
    contextWindow,
    rateMultiplier,
    ...(description ? { description } : {}),
    thinking: false,
    agentic: false,
  };
  const out: KiroCatalogModel[] = [
    base,
    {
      ...base,
      id: `${upstreamId}${KIRO_THINKING_SUFFIX}`,
      name: `${base.name} (Thinking)`,
      thinking: true,
    },
  ];
  if (upstreamId !== 'auto') {
    out.push(
      { ...base, id: `${upstreamId}${KIRO_AGENTIC_SUFFIX}`, name: `${base.name} (Agentic)`, agentic: true },
      {
        ...base,
        id: `${upstreamId}${KIRO_THINKING_SUFFIX}${KIRO_AGENTIC_SUFFIX}`,
        name: `${base.name} (Thinking + Agentic)`,
        thinking: true,
        agentic: true,
      },
    );
  }
  return out;
}

async function requestCatalog(
  credential: ProviderOAuthCredential,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<{ status: number; body: unknown }> {
  const region = assertKiroRegion(credential.region || 'us-east-1');
  const params = new URLSearchParams({ origin: 'AI_EDITOR' });
  if (credential.profileArn) params.set('profileArn', credential.profileArn);
  const headers: Record<string, string> = {
    ...(await fingerprintHeaders(options)),
    authorization: `Bearer ${credential.accessToken}`,
  };
  if (credential.authMethod === 'api_key') headers.TokenType = 'API_KEY';
  if (credential.authMethod === 'external_idp') headers.TokenType = 'EXTERNAL_IDP';
  const override = process.env.OMNIHILBRAS_KIRO_CATALOG_URL;
  const url = override
    ? `${override}${override.includes('?') ? '&' : '?'}${params.toString()}`
    : `https://q.${region}.amazonaws.com/ListAvailableModels?${params.toString()}`;
  const response = await (options.fetchImpl ?? providerFetch)(url, {
    method: 'GET',
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 300);
  }
  return { status: response.status, body };
}

/**
 * Ask Kiro for this account's catalog. Returns null when the request cannot be made; a 401 renews
 * once (and reports the new credential so the caller can persist it).
 */
export async function listKiroModels(
  credential: ProviderOAuthCredential,
  options: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    force?: boolean;
    onCredentialRefreshed?: (next: ProviderOAuthCredential) => void | Promise<void>;
  } = {},
): Promise<KiroCatalogResult | null> {
  if (!credential.accessToken) return null;
  const key = cacheKey(credential);
  if (!options.force) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return { models: hit.models, rawCount: hit.models.length };
  }

  let current = credential;
  let refreshed: ProviderOAuthCredential | undefined;
  const expiresAt = kiroTokenExpiry(current.accessToken);
  if (expiresAt && Date.parse(expiresAt) - Date.now() < 5 * 60_000 && current.refreshToken) {
    const next = await refreshKiroCredential(current, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    if (next) {
      current = next;
      refreshed = next;
      await options.onCredentialRefreshed?.(next);
    }
  }
  let result = await requestCatalog(current, options);
  if (result.status === 401 && current.refreshToken) {
    const next = await refreshKiroCredential(current, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    if (next) {
      current = next;
      refreshed = next;
      await options.onCredentialRefreshed?.(next);
      result = await requestCatalog(current, options);
    }
  }
  if (result.status < 200 || result.status >= 300) return null;

  const body = result.body as {
    models?: Array<{
      modelId?: string;
      id?: string;
      modelName?: string;
      name?: string;
      description?: string;
      rateMultiplier?: number;
      tokenLimits?: { maxInputTokens?: number };
    }>;
  };
  const raw = Array.isArray(body?.models) ? body.models : [];
  const models: KiroCatalogModel[] = [];
  for (const entry of raw) {
    const upstream = normalizeKiroModelId(entry.modelId ?? entry.id ?? '');
    if (!upstream) continue;
    const rate = Number(entry.rateMultiplier ?? 1);
    const contextWindow = Number(entry.tokenLimits?.maxInputTokens) || 200_000;
    models.push(
      ...variants(
        upstream,
        entry.modelName ?? entry.name,
        contextWindow,
        Number.isFinite(rate) && rate > 0 ? rate : 1,
        entry.description,
      ),
    );
  }
  if (models.length === 0) return null;
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, models });
  return { models, rawCount: raw.length, ...(refreshed ? { refreshed } : {}) };
}
