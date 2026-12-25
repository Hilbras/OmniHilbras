import type { GatewayRoutingState } from './core.ts';
import { requestJson } from './core.ts';

export type GatewaySettings = {
  host: string;
  port: number;
  /** Always true: the gateway refuses to bind anything but loopback. Shown because a reader wants to know. */
  localOnly: boolean;
  timeoutMs: number;
  healthIntervalMs: number;
  failureThreshold: number;
  recoveryCooldownMs: number;
  corsOrigins: string[];
  dataDir: string;
  /** Opt-in standalone context saver, as loaded at startup. */
  compression?: {
    enabled: boolean;
    targetRatio: number;
    protectRecent: number;
    compressUsers: boolean;
    compressCode: boolean;
    reversible: boolean;
    ccrLimit: number;
  };
  maxOutputTokensCap?: number;
  thinkingBudgetCap?: number;
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  cacheAnchor?: boolean;
  caveman?: { level: string };
  ponytail?: { level: string };
  headroom?: { enabled: boolean; timeoutMs?: number };
  pxpipe?: { enabled: boolean; timeoutMs?: number; minChars?: number };
  endpoints: {
    openai: string;
    anthropic: string;
    gemini: string;
    openrouter: string;
    compatible: {
      id: string;
      name: string;
      baseUrl: string;
      modelsPath?: string;
      chatPath?: string;
      authRequired: boolean;
    };
  };
  /** The only setting changeable without a restart. */
  mutableAtRuntime: string[];
  mutableByRestart: string[];
};

export type GatewaySettingsResponse = { settings: GatewaySettings | null; reason?: string };

export type GatewayTokenSaverConfig = {
  enabled: boolean;
  rtk: boolean;
  generic: boolean;
  code: boolean;
  reversible: boolean;
  ccrLimit: number;
  protectRecent: number;
  targetRatio: number;
  compressUsers: boolean;
  compressSystem: boolean;
  minChars: number;
  maxStringChars: number;
  maxArrayItems: number;
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  caveman?: { enabled: boolean; level: string };
  ponytail?: { enabled: boolean; level: string };
  customPrompt?: { enabled: boolean; text: string };
  headroom?: { enabled: boolean; url: string; timeoutMs: number; compressUserMessages: boolean; allowRemote: boolean };
  session?: { cacheSafe: boolean; ttlMinutes: number };
};

export function getGatewayTokenSaverConfig(signal?: AbortSignal) {
  return requestJson<{ tokenSaver: GatewayTokenSaverConfig }>('/v1/settings', { signal });
}

export function saveGatewayTokenSaverConfig(config: GatewayTokenSaverConfig, signal?: AbortSignal) {
  return requestJson<{ ok: true; saved: string[] }>('/v1/settings/token-saver', {
    method: 'PUT',
    body: JSON.stringify(config),
    signal,
  });
}

export function checkGatewayHeadroom(signal?: AbortSignal) {
  return requestJson<{ ok: boolean; url?: string; status?: number; reason?: string }>(
    '/v1/token-saver/headroom/health',
    { signal },
  );
}

export function retrieveGatewayTokenSaver(id: string, signal?: AbortSignal) {
  return requestJson<{ id: string; content: string }>(`/v1/token-saver/${encodeURIComponent(id)}`, { signal });
}

export function getGatewaySettings(signal?: AbortSignal) {
  return requestJson<GatewaySettingsResponse>('/v1/settings', { signal });
}

export function getGatewayRoutingState(signal?: AbortSignal) {
  return requestJson<GatewayRoutingState>('/v1/routing', { signal });
}

export function removeGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}
