import type { Connection } from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import { clineHeaders, type ProviderManifest, providerFetch } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { connectionCredential } from './kiro-catalog.ts';

/**
 * Provider allowance, per connection.
 *
 * Three kinds of answer, never blurred together:
 *   - a provider that publishes a meter (Codex, Kiro, Cline/ClinePass, Kimi Code) — those figures;
 *   - a provider that publishes none — the gateway's own measured use for this connection, clearly
 *     labelled, plus the count of quota refusals it has seen;
 *   - a provider with no credential — an explicit error.
 */

export interface QuotaResource {
  used: number;
  /** Absent when the provider publishes no limit (measured use only). */
  limit?: number;
  remaining?: number;
  resetsAt?: string;
  unit?: string;
  note?: string;
}

export interface QuotaReading {
  plan?: string;
  source: 'provider' | 'gateway';
  resources: Record<string, QuotaResource>;
}

function iso(value: unknown): string | undefined {
  if (typeof value === 'number') {
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  if (typeof value === 'string' && value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  return undefined;
}

function percentageWindow(value: unknown): QuotaResource | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const window = value as { used_percent?: unknown; percent_used?: unknown; reset_at?: unknown; resets_at?: unknown };
  const used = Number(window.used_percent ?? window.percent_used);
  if (!Number.isFinite(used)) return undefined;
  return {
    used: Math.max(0, Math.min(100, used)),
    limit: 100,
    remaining: Math.max(0, 100 - Math.max(0, Math.min(100, used))),
    ...(iso(window.reset_at ?? window.resets_at) ? { resetsAt: iso(window.reset_at ?? window.resets_at) } : {}),
    unit: '%',
  };
}

async function codexQuota(
  credential: NonNullable<ReturnType<typeof connectionCredential>>,
): Promise<QuotaReading | undefined> {
  const response = await providerFetch('https://chatgpt.com/backend-api/wham/usage', {
    headers: {
      authorization: `Bearer ${credential.accessToken}`,
      accept: 'application/json',
      ...(credential.chatgptAccountId ? { 'ChatGPT-Account-ID': credential.chatgptAccountId } : {}),
    },
  }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const data = (await response.json().catch(() => undefined)) as
    | {
        plan_type?: string;
        rate_limit?: Record<string, unknown>;
        rate_limits_by_limit_id?: { codex?: Record<string, unknown> };
      }
    | undefined;
  if (!data) return undefined;
  const rate = data.rate_limit ?? data.rate_limits_by_limit_id?.codex ?? {};
  const resources: Record<string, QuotaResource> = {};
  const session = percentageWindow(rate.primary_window ?? rate.primary);
  const weekly = percentageWindow(rate.secondary_window ?? rate.secondary);
  if (session) resources.Session = session;
  if (weekly) resources.Weekly = weekly;
  if (Object.keys(resources).length === 0) return undefined;
  return { source: 'provider', plan: data.plan_type, resources };
}

async function clineQuota(
  credential: NonNullable<ReturnType<typeof connectionCredential>>,
  providerId: string,
): Promise<QuotaReading | undefined> {
  const headers =
    providerId === 'cline' || providerId === 'clinepass' ? clineHeaders(credential.accessToken) : undefined;
  if (!headers) return undefined;
  const response = await providerFetch('https://api.cline.bot/api/v1/users/me/plan/usage-limits', {
    headers,
  }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const body = (await response.json().catch(() => undefined)) as
    | { data?: { limits?: Array<{ type?: string; percentUsed?: number; resetsAt?: string }> } }
    | undefined;
  const limits = body?.data?.limits;
  if (!Array.isArray(limits) || limits.length === 0) return undefined;
  const labels: Record<string, string> = {
    five_hour: 'Session (5h)',
    weekly: 'Weekly',
    monthly: 'Monthly',
  };
  const resources: Record<string, QuotaResource> = {};
  for (const item of limits) {
    const used = Number(item.percentUsed);
    if (!Number.isFinite(used)) continue;
    const label = (item.type && labels[item.type]) || item.type || 'Usage';
    resources[label] = {
      used: Math.max(0, Math.min(100, used)),
      limit: 100,
      remaining: Math.max(0, 100 - used),
      ...(iso(item.resetsAt) ? { resetsAt: iso(item.resetsAt) } : {}),
      unit: '%',
    };
  }
  return Object.keys(resources).length > 0 ? { source: 'provider', plan: 'ClinePass', resources } : undefined;
}

async function kiroQuota(
  credential: NonNullable<ReturnType<typeof connectionCredential>>,
): Promise<QuotaReading | undefined> {
  const query = new URLSearchParams({
    isEmailRequired: 'true',
    origin: 'AI_EDITOR',
    resourceType: 'AGENTIC_REQUEST',
  });
  const response = await providerFetch(
    `https://codewhisperer.us-east-1.amazonaws.com/getUsageLimits?${query.toString()}`,
    {
      headers: {
        authorization: `Bearer ${credential.accessToken}`,
        accept: 'application/json',
        'x-amz-user-agent': 'aws-sdk-js/1.0.0 KiroIDE',
        'user-agent': 'aws-sdk-js/1.0.0 KiroIDE',
        ...(credential.authMethod === 'api_key' ? { tokentype: 'API_KEY' } : {}),
      },
    },
  ).catch(() => undefined);
  if (!response?.ok) return undefined;
  const data = (await response.json().catch(() => undefined)) as
    | {
        usageBreakdownList?: Array<{
          resourceType?: string;
          currentUsageWithPrecision?: number;
          usageLimitWithPrecision?: number;
        }>;
        nextDateReset?: number;
        subscriptionInfo?: { subscriptionTitle?: string };
      }
    | undefined;
  if (!Array.isArray(data?.usageBreakdownList) || data.usageBreakdownList.length === 0) return undefined;
  const reset = iso(data.nextDateReset);
  const resources: Record<string, QuotaResource> = {};
  for (const item of data.usageBreakdownList) {
    const used = Number(item.currentUsageWithPrecision) || 0;
    const limit = Number(item.usageLimitWithPrecision) || 0;
    const name = item.resourceType || 'Usage';
    resources[name] = {
      used,
      ...(limit > 0 ? { limit, remaining: Math.max(0, limit - used) } : {}),
      ...(reset ? { resetsAt: reset } : {}),
    };
  }
  return {
    source: 'provider',
    ...(data.subscriptionInfo?.subscriptionTitle ? { plan: data.subscriptionInfo.subscriptionTitle } : {}),
    resources,
  };
}

async function kimiQuota(
  credential: NonNullable<ReturnType<typeof connectionCredential>>,
): Promise<QuotaReading | undefined> {
  const response = await providerFetch('https://api.kimi.com/coding/v1/usages', {
    headers: credential.accessToken
      ? { authorization: `Bearer ${credential.accessToken}`, accept: 'application/json' }
      : { 'x-api-key': credential.accessToken, accept: 'application/json' },
  }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const data = (await response.json().catch(() => undefined)) as
    | {
        usage?: { limit?: number; used?: number; remaining?: number; resetTime?: string };
        limits?: Array<{ detail?: { limit?: number; remaining?: number; resetTime?: string } }>;
        user?: { membership?: { level?: string } };
      }
    | undefined;
  if (!data) return undefined;
  const resources: Record<string, QuotaResource> = {};
  const weekly = data.usage;
  if (weekly && Number(weekly.limit) > 0) {
    const limit = Number(weekly.limit);
    const used = Number(weekly.used) || 0;
    resources.Weekly = {
      used,
      limit,
      remaining: Number.isFinite(Number(weekly.remaining)) ? Number(weekly.remaining) : Math.max(0, limit - used),
      ...(iso(weekly.resetTime) ? { resetsAt: iso(weekly.resetTime) } : {}),
    };
  }
  const first = Array.isArray(data.limits) ? data.limits[0]?.detail : undefined;
  if (first && Number(first.limit) > 0) {
    const limit = Number(first.limit);
    const remaining = Number.isFinite(Number(first.remaining)) ? Number(first.remaining) : limit;
    resources.RateLimit = {
      used: Math.max(0, limit - remaining),
      limit,
      remaining,
      ...(iso(first.resetTime) ? { resetsAt: iso(first.resetTime) } : {}),
    };
  }
  if (Object.keys(resources).length === 0) return undefined;
  const level = data.user?.membership?.level;
  return {
    source: 'provider',
    ...(typeof level === 'string' ? { plan: level.replace(/^LEVEL_/, '').toLowerCase() } : {}),
    resources,
  };
}

function localQuota(db: Database, connectionId: string): QuotaReading {
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens,
              COALESCE(SUM(cost_micro_usd), 0) AS cost_micro,
              SUM(CASE WHEN status >= 400 AND meta LIKE '%"errorCode":"quota"%' THEN 1 ELSE 0 END) AS refusals
         FROM usage
        WHERE connection_id = ? AND at >= ?`,
    )
    .get(connectionId, since) as
    | { requests: number; tokens: number; cost_micro: number; refusals: number | null }
    | undefined;
  const requests = Number(row?.requests ?? 0);
  const tokens = Number(row?.tokens ?? 0);
  const costMicro = Number(row?.cost_micro ?? 0);
  const refusals = Number(row?.refusals ?? 0);
  return {
    source: 'gateway',
    plan: 'measured by this gateway',
    resources: {
      'Requests (24h)': {
        used: requests,
        unit: 'requests',
        note: 'Recorded by the gateway; the provider publishes no allowance.',
      },
      'Tokens (24h)': { used: tokens, unit: 'tokens', note: 'Input + output, including cache.' },
      ...(costMicro > 0
        ? {
            'Cost (24h)': {
              used: Math.round((costMicro / 1_000_000) * 10000) / 10000,
              unit: 'USD',
              note: 'List-price estimate from the gateway usage records.',
            },
          }
        : {}),
      'Quota refusals (24h)': {
        used: refusals,
        unit: 'refusals',
        note:
          refusals > 0
            ? 'The provider limit was hit; the request was refused for quota.'
            : 'No quota refusal recorded.',
      },
    },
  };
}

export async function readConnectionQuota(
  db: Database,
  vault: CredentialVault | undefined,
  connection: Connection,
  manifest: ProviderManifest,
): Promise<QuotaReading> {
  const credential = connectionCredential(connection, vault);
  if (!credential) {
    throw new Error('This connection has no credential to read.');
  }
  try {
    if (manifest.id === 'codex') {
      const reading = await codexQuota(credential);
      if (reading) return reading;
    }
    if (manifest.id === 'cline' || manifest.id === 'clinepass') {
      const reading = await clineQuota(credential, manifest.id);
      if (reading) return reading;
    }
    if (manifest.id === 'kiro') {
      const reading = await kiroQuota(credential);
      if (reading) return reading;
    }
    if (manifest.id === 'kimi-code' || manifest.id === 'kimi-code-global') {
      const reading = await kimiQuota(credential);
      if (reading) return reading;
    }
  } catch {
    // A provider that refuses its usage endpoint falls back to measured use rather than failing the page.
  }
  return localQuota(db, connection.id);
}
