import { createHash } from 'node:crypto';
import type { ChatCompletionRequest, ChatMessage } from '@omnihilbras/contract';
import type { ProviderAdapter } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import {
  type CavemanLevel,
  compressMessages,
  countMessageTokens,
  headroomCompress,
  injectCaveman,
  injectPonytail,
  injectSystemPrompt,
  MemoryCcrStore,
  type PonytailLevel,
  type SavableMessage,
  shortenToolResults,
  trimHistory,
} from '@omnihilbras/token-saver';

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

function envDefaults(): TokenSaverConfig {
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

function readStored(db: Database): Partial<TokenSaverConfig> {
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

function sanitize(config: Partial<TokenSaverConfig>, base: TokenSaverConfig): TokenSaverConfig {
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

const store = new MemoryCcrStore(500);
const sessions = new Map<
  string,
  { at: number; original: SavableMessage[]; forwarded: SavableMessage[]; bytes: number }
>();
const SESSION_LIMIT = 100;
const SESSION_BYTES_LIMIT = 64 * 1024 * 1024;
const SESSION_ENTRY_BYTES_LIMIT = 32 * 1024 * 1024;

function pruneSessions(ttlMs: number): void {
  const now = Date.now();
  for (const [key, entry] of sessions) {
    if (now - entry.at > ttlMs) sessions.delete(key);
  }
  while (sessions.size > SESSION_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
  let total = 0;
  for (const entry of sessions.values()) total += entry.bytes;
  while (total > SESSION_BYTES_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    total -= sessions.get(oldest)?.bytes ?? 0;
    sessions.delete(oldest);
  }
}

function storeSession(key: string, original: SavableMessage[], forwarded: SavableMessage[]): void {
  const bytes = bytesOf(original) + bytesOf(forwarded);
  if (bytes > SESSION_ENTRY_BYTES_LIMIT) {
    sessions.delete(key);
    return;
  }
  const previous = sessions.get(key);
  if (previous) sessions.delete(key);
  let total = bytes;
  for (const entry of sessions.values()) total += entry.bytes;
  while (total > SESSION_BYTES_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    total -= sessions.get(oldest)?.bytes ?? 0;
    sessions.delete(oldest);
  }
  sessions.set(key, { at: Date.now(), original, forwarded, bytes });
}

function bytesOf(messages: readonly SavableMessage[]): number {
  try {
    return Buffer.byteLength(JSON.stringify(messages), 'utf8');
  } catch {
    return 0;
  }
}

export function newCompressionTelemetry(): CompressionTelemetry {
  return { accounting: 2, totalTokensSaved: 0, totalBytesSaved: 0, savers: {} };
}

type Recorder = (
  id: string,
  kind: string,
  state: 'ran' | 'skipped',
  figure?: {
    tokensSaved?: number;
    bytesBefore?: number;
    bytesAfter?: number;
    detail?: string;
  },
) => void;

function recorder(telemetry: CompressionTelemetry): Recorder {
  return (id, kind, state, figure = {}) => {
    const entry = telemetry.savers[id] ?? {
      kind,
      state,
      tokensSaved: 0,
      bytesBefore: 0,
      bytesAfter: 0,
    };
    entry.state = state;
    entry.tokensSaved += Math.max(0, figure.tokensSaved ?? 0);
    if (figure.bytesBefore !== undefined) entry.bytesBefore += Math.max(0, figure.bytesBefore);
    if (figure.bytesAfter !== undefined) entry.bytesAfter += Math.max(0, figure.bytesAfter);
    if (figure.detail) entry.detail = figure.detail;
    telemetry.savers[id] = entry;
    telemetry.totalTokensSaved += Math.max(0, figure.tokensSaved ?? 0);
    telemetry.totalBytesSaved += Math.max(0, (figure.bytesBefore ?? 0) - (figure.bytesAfter ?? 0));
  };
}

/** One pass of the configured savers over a message list. No persistence of its own. */
function runPipeline(
  messages: readonly SavableMessage[],
  config: TokenSaverConfig,
  record: Recorder,
  options: { prompts: boolean; ccr?: MemoryCcrStore },
): SavableMessage[] {
  const ccr = options.ccr ?? store;
  let output: SavableMessage[] = [...messages];

  // 1. Always-on tool shortener.
  const shortened = shortenToolResults(output);
  if (shortened.changed > 0) {
    output = shortened.messages;
    // Both figures are tool-result bytes only. Using the whole conversation as `bytesBefore` would
    // count every untouched user/system byte as "saved" (accounting v1's defect).
    const savedTokens = Math.ceil((shortened.bytesBefore - shortened.bytesAfter) / 4);
    record('tool-shortener', 'tool', 'ran', {
      tokensSaved: savedTokens,
      bytesBefore: shortened.bytesBefore,
      bytesAfter: shortened.bytesAfter,
    });
  }

  // 2. RTK + generic content compression. Error results stay untouched.
  const compressed = compressMessages(output, {
    rtk: config.rtk,
    generic: config.generic,
    compressCode: config.code,
    protectRecent: config.protectRecent,
    targetRatio: config.targetRatio,
    compressSystem: config.compressSystem,
    compressUsers: config.compressUsers,
    reversible: config.reversible,
    ccr,
    ccrLimit: config.ccrLimit,
    minChars: config.minChars,
    maxStringChars: config.maxStringChars,
    maxArrayItems: config.maxArrayItems,
  });
  output = compressed.value as SavableMessage[];
  if (compressed.stats.savedTokens > 0) {
    for (const route of compressed.stats.routes) {
      const id =
        route.strategy.startsWith('git-') ||
        [
          'grep',
          'find',
          'ls',
          'tree',
          'dedup-log',
          'smart-truncate',
          'read-numbered',
          'search-list',
          'build-output',
        ].includes(route.strategy)
          ? `rtk:${route.strategy}`
          : route.strategy;
      // A saver reports its own content's bytes. Repeating the whole conversation's size per route
      // multiplied the byte total by the number of matches (accounting v1's second defect).
      record(id, route.kind, 'ran', {
        tokensSaved: Math.max(0, route.originalTokens - route.compressedTokens),
        ...(route.originalBytes === undefined ? {} : { bytesBefore: route.originalBytes }),
        ...(route.compressedBytes === undefined ? {} : { bytesAfter: route.compressedBytes }),
      });
    }
  }

  // 3. Optional whole-turn history trim. It only removes old turns, never a partial one.
  if (config.historyTrim) {
    const beforeTrim = bytesOf(output);
    const beforeTrimTokens = countMessageTokens(output);
    const trimmed = trimHistory(output, {
      maxInputTokens: config.historyTrim.maxInputTokens,
      keepRecent: config.historyTrim.keepRecent,
      ccr,
      reversible: config.reversible,
    });
    if (trimmed.trimmed > 0) {
      output = trimmed.messages;
      const afterTrim = bytesOf(output);
      record('history-trim', 'text', 'ran', {
        tokensSaved: Math.max(0, beforeTrimTokens - trimmed.trimmedTokens),
        bytesBefore: beforeTrim,
        bytesAfter: afterTrim,
      });
    }
  }

  // 4. Output-shaping prompts.
  if (options.prompts) {
    if (config.caveman?.enabled) {
      const beforePrompt = bytesOf(output);
      output = injectCaveman(output, config.caveman.level);
      record('caveman', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: config.caveman.level,
      });
    }
    if (config.ponytail?.enabled) {
      const beforePrompt = bytesOf(output);
      output = injectPonytail(output, config.ponytail.level);
      record('ponytail', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: config.ponytail.level,
      });
    }
    if (config.customPrompt?.enabled && config.customPrompt.text.trim()) {
      const beforePrompt = bytesOf(output);
      output = injectSystemPrompt(output, config.customPrompt.text);
      record('custom-prompt', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: `${config.customPrompt.text.trim().length} chars`,
      });
    }
  }

  return output;
}

type PrepareResult = {
  request: ChatCompletionRequest;
  telemetry: CompressionTelemetry;
};

/** Hosts that are never a compression service: cloud metadata endpoints. */
const HEADROOM_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
  '::ffff:169.254.169.254',
  '[::ffff:169.254.169.254]',
]);

function isLoopbackHostname(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * The Headroom URL must be loopback unless an owner explicitly enabled `allowRemote`. Remote URLs
 * must use https, and cloud metadata hosts are refused even with `allowRemote`.
 */
function headroomUrlAllowed(value: string, allowRemote: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (HEADROOM_METADATA_HOSTS.has(host)) return false;
    if (isLoopbackHostname(host)) return true;
    return allowRemote && url.protocol === 'https:';
  } catch {
    return false;
  }
}

function hasMedia(messages: readonly SavableMessage[]): boolean {
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type !== 'text') return true;
    }
  }
  return false;
}

function isPrefix(previous: readonly SavableMessage[], incoming: readonly SavableMessage[]): boolean {
  if (previous.length > incoming.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (JSON.stringify(previous[index]) !== JSON.stringify(incoming[index])) return false;
  }
  return true;
}

/**
 * A session key derived from the conversation's opening.
 *
 * Coding agents rarely send the conversation header; they just resend the whole history on every
 * tool round. The first two messages identify the conversation without hashing the growing history,
 * so the next round gets the byte-for-byte prefix replay — and with it the provider's prompt cache —
 * with no client change. A two-message opening is the system prompt plus the first user turn; two
 * unrelated conversations that share both are, for caching purposes, the same conversation.
 */
function autoSessionKey(messages: readonly SavableMessage[]): string | undefined {
  if (messages.length < 2) return undefined;
  const opening = messages.slice(0, 2).map((message) => ({ role: message.role, content: message.content }));
  const digest = createHash('sha256').update(JSON.stringify(opening)).digest('hex').slice(0, 32);
  return `auto:${digest}`;
}

/**
 * The conversation key a client did not send but the request shape implies.
 *
 * Exported for the virtual-model router: a coding agent resends the history on every tool round
 * without a conversation header, and the router must pin the specialist for that loop instead of
 * asking the brain on every tool result. Same opening → same key, deliberately.
 */
export function autoConversationKey(request: ChatCompletionRequest): string | undefined {
  return autoSessionKey(request.messages as SavableMessage[]);
}

async function prepare(
  request: ChatCompletionRequest,
  config: TokenSaverConfig,
  context: { conversationId?: string; providerId: string; model: string; requestId: string },
): Promise<PrepareResult> {
  const messages = request.messages as SavableMessage[];
  const telemetry = newCompressionTelemetry();
  if (!config.enabled) return { request, telemetry };
  const record = recorder(telemetry);
  store.setLimit(config.ccrLimit);

  const ttlMs = config.session.ttlMinutes * 60_000;
  pruneSessions(ttlMs);
  const sessionKey = config.session.cacheSafe ? (context.conversationId ?? autoSessionKey(messages)) : undefined;

  /*
   * A cache-safe session freezes what the previous turn forwarded: the prefix is replayed
   * byte-for-byte and only the new suffix is compressed. Headroom and the prompt injectors obey the
   * same boundary, or a provider prefix cache would be rewritten on every turn.
   */
  let frozenPrefix: SavableMessage[] = [];
  let body = [...messages];
  let prompts = true;
  if (sessionKey) {
    const previous = sessions.get(sessionKey);
    if (previous && isPrefix(previous.original, messages)) {
      frozenPrefix = previous.forwarded;
      body = messages.slice(previous.original.length);
      prompts = false;
    }
  }

  let processed = runPipeline(body, config, record, { prompts, ccr: store });

  // External Headroom runs on the text that is allowed to change. It is async, so the synchronous
  // pipeline above leaves it to this seam.
  if (config.headroom?.enabled) {
    const before = bytesOf(processed);
    const media = hasMedia(processed);
    if (!headroomUrlAllowed(config.headroom.url, config.headroom.allowRemote)) {
      record('headroom', 'text', 'skipped', { bytesBefore: before, bytesAfter: before, detail: 'URL is not loopback' });
    } else if (media) {
      record('headroom', 'text', 'skipped', { bytesBefore: before, bytesAfter: before, detail: 'media present' });
    } else {
      const result = await headroomCompress(processed, context.model || request.model, {
        url: config.headroom.url,
        timeoutMs: config.headroom.timeoutMs,
        compressUserMessages: config.headroom.compressUserMessages,
      });
      if (result.applied) {
        processed = result.messages;
        record('headroom', 'text', 'ran', {
          tokensSaved: Math.ceil((before - result.bytesAfter) / 4),
          bytesBefore: before,
          bytesAfter: result.bytesAfter,
          ...(result.reportedTokensSaved === undefined ? {} : { detail: `reported ${result.reportedTokensSaved}` }),
        });
      } else {
        record('headroom', 'text', 'skipped', {
          bytesBefore: before,
          bytesAfter: before,
          detail: result.detail ? `${result.reason}: ${result.detail}` : result.reason,
        });
      }
    }
  }

  const forwarded = [...frozenPrefix, ...processed];
  if (sessionKey) {
    storeSession(sessionKey, [...messages], [...forwarded]);
  }

  return {
    request: { ...request, messages: forwarded as ChatMessage[] },
    telemetry,
  };
}

export type TokenSaverOptions = {
  enabled: boolean;
  config: TokenSaverConfig;
  requestId: string;
  providerId: string;
  model: string;
  conversationId?: string;
};

/** Wrap one adapter for one request. `telemetry` is mutable and read by the route when recording usage. */
function mergeTelemetry(into: CompressionTelemetry, from: CompressionTelemetry): void {
  into.totalTokensSaved += from.totalTokensSaved;
  into.totalBytesSaved += from.totalBytesSaved;
  for (const [id, entry] of Object.entries(from.savers)) {
    const current = into.savers[id];
    if (!current) {
      into.savers[id] = { ...entry };
      continue;
    }
    current.state = entry.state;
    current.tokensSaved += entry.tokensSaved;
    current.bytesBefore += entry.bytesBefore;
    current.bytesAfter += entry.bytesAfter;
    if (entry.detail) current.detail = entry.detail;
  }
}

export function wrapAdapter(
  adapter: ProviderAdapter,
  options: TokenSaverOptions,
  telemetry: CompressionTelemetry,
): ProviderAdapter {
  if (!options.enabled) return adapter;
  const requested = options.config.overrides?.[options.providerId];
  const config = requested ? sanitize(requested, options.config) : options.config;
  return {
    id: adapter.id,
    async chat(request, target, upstreamModel, signal) {
      const prepared = await prepare(request, config, {
        requestId: options.requestId,
        providerId: options.providerId,
        model: options.model,
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      });
      mergeTelemetry(telemetry, prepared.telemetry);
      return adapter.chat(prepared.request, target, upstreamModel, signal);
    },
    async *streamChat(request, target, upstreamModel, signal) {
      const prepared = await prepare(request, config, {
        requestId: options.requestId,
        providerId: options.providerId,
        model: options.model,
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      });
      mergeTelemetry(telemetry, prepared.telemetry);
      yield* adapter.streamChat(prepared.request, target, upstreamModel, signal);
    },
  };
}

export function conversationIdFrom(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(trimmed) ? trimmed : undefined;
}

/** Analyse a conversation without storing it or calling a provider. */
export function analyzeTokenSaver(
  messages: ChatMessage[],
  config: TokenSaverConfig,
): {
  beforeBytes: number;
  afterBytes: number;
  tokensSaved: number;
  savers: Array<{
    id: string;
    kind: string;
    state: string;
    bytesBefore: number;
    bytesAfter: number;
    tokensSaved: number;
    detail?: string;
  }>;
} {
  const savable = messages as SavableMessage[];
  const telemetry = newCompressionTelemetry();
  const beforeBytes = bytesOf(savable);
  const storeForAnalysis = new MemoryCcrStore(config.ccrLimit);
  const output = config.enabled
    ? runPipeline(savable, { ...config, historyTrim: config.historyTrim, headroom: undefined }, recorder(telemetry), {
        prompts: true,
        ccr: storeForAnalysis,
      })
    : savable;
  const afterBytes = bytesOf(output);
  return {
    beforeBytes,
    afterBytes,
    tokensSaved: Math.max(0, Math.ceil((beforeBytes - afterBytes) / 4)),
    savers: Object.entries(telemetry.savers).map(([id, entry]) => ({
      id,
      kind: entry.kind,
      state: entry.state,
      bytesBefore: entry.bytesBefore,
      bytesAfter: entry.bytesAfter,
      tokensSaved: entry.tokensSaved,
      ...(entry.detail ? { detail: entry.detail } : {}),
    })),
  };
}

export function retrieveCompressed(id: string): string | undefined {
  return store.get(id)?.content;
}

const counters = {
  requests: 0,
  savedTokens: 0,
  savedBytes: 0,
  savers: new Map<string, { tokens: number; bytes: number; ran: number; skipped: number }>(),
};

/** Cumulative process counters for `/metrics`; the page uses the persisted per-request rows. */
export function observeTokenSaver(telemetry: CompressionTelemetry): void {
  if (Object.keys(telemetry.savers).length === 0) return;
  counters.requests += 1;
  if (telemetry.totalTokensSaved > 0) {
    const names = Object.entries(telemetry.savers)
      .filter(([, entry]) => entry.tokensSaved > 0)
      .map(([id]) => id)
      .join(',');
    console.log(`[token-saver] saved ~${telemetry.totalTokensSaved} tokens via ${names || 'none'}`);
  }
  counters.savedTokens += telemetry.totalTokensSaved;
  counters.savedBytes += telemetry.totalBytesSaved;
  for (const [id, entry] of Object.entries(telemetry.savers)) {
    const current = counters.savers.get(id) ?? { tokens: 0, bytes: 0, ran: 0, skipped: 0 };
    current.tokens += entry.tokensSaved;
    current.bytes += Math.max(0, entry.bytesBefore - entry.bytesAfter);
    if (entry.state === 'skipped') current.skipped += 1;
    else current.ran += 1;
    counters.savers.set(id, current);
  }
}

export function tokenSaverMetrics(): string {
  const lines = [
    '# HELP omnihilbras_token_saver_requests_total Requests where at least one saver reported.',
    '# TYPE omnihilbras_token_saver_requests_total counter',
    `omnihilbras_token_saver_requests_total ${counters.requests}`,
    '# HELP omnihilbras_token_saver_saved_tokens_total Estimated tokens removed.',
    '# TYPE omnihilbras_token_saver_saved_tokens_total counter',
    `omnihilbras_token_saver_saved_tokens_total ${counters.savedTokens}`,
    '# HELP omnihilbras_token_saver_saved_bytes_total Prompt bytes removed.',
    '# TYPE omnihilbras_token_saver_saved_bytes_total counter',
    `omnihilbras_token_saver_saved_bytes_total ${counters.savedBytes}`,
  ];
  for (const [id, entry] of counters.savers) {
    lines.push(
      `omnihilbras_token_saver_saver_tokens_total{saver="${id}"} ${entry.tokens}`,
      `omnihilbras_token_saver_saver_ran_total{saver="${id}"} ${entry.ran}`,
      `omnihilbras_token_saver_saver_skipped_total{saver="${id}"} ${entry.skipped}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export async function headroomHealth(
  config: TokenSaverConfig,
): Promise<{ ok: boolean; url?: string; status?: number; reason?: string }> {
  const headroom = config.headroom;
  if (!headroom?.enabled) return { ok: false, reason: 'disabled' };
  if (!headroomUrlAllowed(headroom.url, headroom.allowRemote)) {
    return { ok: false, reason: 'The headroom URL is not loopback.' };
  }
  try {
    const response = await fetch(new URL('/health', headroom.url), { signal: AbortSignal.timeout(1_500) });
    await response.body?.cancel().catch(() => undefined);
    return { ok: response.ok, url: headroom.url, status: response.status };
  } catch (error) {
    return {
      ok: false,
      url: headroom.url,
      reason: error instanceof Error ? error.message : 'Headroom did not answer.',
    };
  }
}

export function resetTokenSaverSessions(): void {
  sessions.clear();
}

export function retrievalStats(): { entries: number } {
  return { entries: store.size() };
}
