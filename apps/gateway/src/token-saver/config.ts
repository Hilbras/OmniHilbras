import type { Database } from '@omnihilbras/state';
import type { CavemanLevel, PonytailLevel } from '@omnihilbras/token-saver';

/**
 * The token saver runtime.
 *
 * One wrapper sits outside every provider adapter, so a request is compressed once per attempt on all
 * client lanes and inside every MCP follow-up round. Every saver is fail-open: an error, a timeout,
 * a bad external response or a rewrite that does not shrink passes the original bytes through.
 */

export type HistoryTrimConfig = { maxInputTokens: number; keepRecent: number };

export type TokenSaverConfig = {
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
  historyTrim?: HistoryTrimConfig;
  caveman?: { enabled: boolean; level: CavemanLevel };
  ponytail?: { enabled: boolean; level: PonytailLevel };
  customPrompt?: { enabled: boolean; text: string };
  headroom?: { enabled: boolean; url: string; timeoutMs: number; compressUserMessages: boolean; allowRemote: boolean };
  session: { cacheSafe: boolean; ttlMinutes: number };
  /** Per-provider overrides, merged over the global config after validation. */
  overrides?: Record<string, Partial<Omit<TokenSaverConfig, 'overrides'>>>;
};

export type SaverEntry = {
  kind: string;
  state: 'ran' | 'skipped';
  tokensSaved: number;
  bytesBefore: number;
  bytesAfter: number;
  detail?: string;
};

export type CompressionTelemetry = {
  /**
   * Accounting version. Version 1 counted remaining non-tool bytes as "saved" for the tool
   * shortener and repeated whole-conversation byte figures per route; version 2 records each
   * saver's own content only. Rows without the marker are pre-release data and are reset by
   * migration 9.
   */
  accounting: 2;
  totalTokensSaved: number;
  totalBytesSaved: number;
  savers: Record<string, SaverEntry>;
};

const BOOLEAN = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value.trim() === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(value.trim().toLowerCase());
};

const NUMBER = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Defaults. RTK + shortener + generic are on; code, prompts and external services are opt-in. */
export const DEFAULT_TOKEN_SAVER: TokenSaverConfig = {
  enabled: true,
  rtk: true,
  generic: true,
  code: false,
  reversible: true,
  ccrLimit: 500,
  protectRecent: 4,
  targetRatio: 0.5,
  compressUsers: false,
  compressSystem: false,
  minChars: 600,
  maxStringChars: 1_000,
  maxArrayItems: 12,
  session: { cacheSafe: true, ttlMinutes: 15 },
};

const env = process.env;

export function envDefaults(): TokenSaverConfig {
  return {
    ...DEFAULT_TOKEN_SAVER,
    enabled: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER, DEFAULT_TOKEN_SAVER.enabled),
    rtk: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_RTK, DEFAULT_TOKEN_SAVER.rtk),
    generic: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_GENERIC, DEFAULT_TOKEN_SAVER.generic),
    code: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_CODE, DEFAULT_TOKEN_SAVER.code),
    reversible: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_REVERSIBLE, DEFAULT_TOKEN_SAVER.reversible),
    ccrLimit: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_CCR_LIMIT, DEFAULT_TOKEN_SAVER.ccrLimit), 1, 10_000),
    protectRecent: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_PROTECT_RECENT, DEFAULT_TOKEN_SAVER.protectRecent), 0, 100),
    targetRatio: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_RATIO, DEFAULT_TOKEN_SAVER.targetRatio), 0.05, 0.95),
    compressUsers: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_USERS, DEFAULT_TOKEN_SAVER.compressUsers),
    compressSystem: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_SYSTEM, DEFAULT_TOKEN_SAVER.compressSystem),
    ...(env.OMNIHILBRAS_TOKEN_SAVER_HEADROOM_URL
      ? {
          headroom: {
            enabled: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_HEADROOM, false),
            url: env.OMNIHILBRAS_TOKEN_SAVER_HEADROOM_URL,
            timeoutMs: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_HEADROOM_TIMEOUT_MS, 3_000), 100, 120_000),
            compressUserMessages: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_HEADROOM_USERS, false),
            allowRemote: false,
          },
        }
      : {}),
    ...(env.OMNIHILBRAS_TOKEN_SAVER_HISTORY_MAX_TOKENS
      ? {
          historyTrim: {
            maxInputTokens: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_HISTORY_MAX_TOKENS, 200_000), 1_000, 10_000_000),
            keepRecent: clamp(NUMBER(env.OMNIHILBRAS_TOKEN_SAVER_HISTORY_KEEP, 10), 1, 200),
          },
        }
      : {}),
    ...(env.OMNIHILBRAS_TOKEN_SAVER_CAVEMAN
      ? { caveman: { enabled: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_CAVEMAN, false), level: 'full' as CavemanLevel } }
      : {}),
    ...(env.OMNIHILBRAS_TOKEN_SAVER_PONYTAIL
      ? { ponytail: { enabled: BOOLEAN(env.OMNIHILBRAS_TOKEN_SAVER_PONYTAIL, false), level: 'full' as PonytailLevel } }
      : {}),
  };
}

export function readStored(db: Database): Partial<TokenSaverConfig> {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'tokenSaver'").get() as
      | { value?: string }
      | undefined;
    if (!row?.value) return {};
    const parsed: unknown = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Partial<TokenSaverConfig>) : {};
  } catch {
    return {};
  }
}

export function sanitize(config: Partial<TokenSaverConfig>, base: TokenSaverConfig): TokenSaverConfig {
  const merged = { ...base, ...config };
  const history = merged.historyTrim;
  const headroom = merged.headroom;
  const session = merged.session;
  const caveman = merged.caveman;
  const ponytail = merged.ponytail;
  return {
    enabled: merged.enabled !== false,
    rtk: merged.rtk !== false,
    generic: merged.generic !== false,
    code: merged.code === true,
    reversible: merged.reversible !== false,
    ccrLimit: clamp(Math.floor(Number(merged.ccrLimit) || base.ccrLimit), 1, 10_000),
    protectRecent: clamp(Math.floor(Number(merged.protectRecent) || 0), 0, 100),
    targetRatio: clamp(Number(merged.targetRatio) || base.targetRatio, 0.05, 0.95),
    compressUsers: merged.compressUsers === true,
    compressSystem: merged.compressSystem === true,
    minChars: clamp(Math.floor(Number(merged.minChars) || base.minChars), 100, 100_000),
    maxStringChars: clamp(Math.floor(Number(merged.maxStringChars) || base.maxStringChars), 100, 100_000),
    maxArrayItems: clamp(Math.floor(Number(merged.maxArrayItems) || base.maxArrayItems), 1, 10_000),
    ...(history && typeof history === 'object'
      ? {
          historyTrim: {
            maxInputTokens: clamp(Math.floor(Number(history.maxInputTokens) || 200_000), 1_000, 10_000_000),
            keepRecent: clamp(Math.floor(Number(history.keepRecent) || 10), 1, 200),
          },
        }
      : {}),
    ...(caveman && typeof caveman === 'object'
      ? {
          caveman: {
            enabled: caveman.enabled === true,
            level: (['lite', 'full', 'ultra', 'wenyan-lite', 'wenyan', 'wenyan-ultra'] as const).includes(
              caveman.level as CavemanLevel,
            )
              ? (caveman.level as CavemanLevel)
              : 'full',
          },
        }
      : {}),
    ...(ponytail && typeof ponytail === 'object'
      ? {
          ponytail: {
            enabled: ponytail.enabled === true,
            level: (['lite', 'full', 'ultra'] as const).includes(ponytail.level as PonytailLevel)
              ? (ponytail.level as PonytailLevel)
              : 'full',
          },
        }
      : {}),
    ...(merged.customPrompt && typeof merged.customPrompt === 'object'
      ? {
          customPrompt: { enabled: merged.customPrompt.enabled === true, text: String(merged.customPrompt.text ?? '') },
        }
      : {}),
    ...(headroom && typeof headroom === 'object' && typeof headroom.url === 'string' && headroom.url
      ? {
          headroom: {
            enabled: headroom.enabled === true,
            url: headroom.url,
            timeoutMs: clamp(Math.floor(Number(headroom.timeoutMs) || 3_000), 100, 120_000),
            compressUserMessages: headroom.compressUserMessages === true,
            allowRemote: headroom.allowRemote === true,
          },
        }
      : {}),
    session: {
      cacheSafe: session?.cacheSafe !== false,
      ttlMinutes: clamp(Math.floor(Number(session?.ttlMinutes) || 15), 1, 1_440),
    },
    ...(merged.overrides && typeof merged.overrides === 'object' && !Array.isArray(merged.overrides)
      ? {
          overrides: Object.fromEntries(
            Object.entries(merged.overrides)
              .filter(([id, value]) => /^[a-z0-9][a-z0-9._:-]{0,63}$/i.test(id) && value && typeof value === 'object')
              .map(([id, value]) => [id, value as Partial<TokenSaverConfig>]),
          ),
        }
      : {}),
  };
}

export function resolveTokenSaverConfig(db?: Database): TokenSaverConfig {
  const base = envDefaults();
  if (!db) return sanitize({}, base);
  return sanitize(readStored(db), base);
}

/** The settings value the dashboard writes; validated by the same function the request path uses. */
export function validateTokenSaverConfig(value: unknown): TokenSaverConfig | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return sanitize(value as Partial<TokenSaverConfig>, envDefaults());
}
