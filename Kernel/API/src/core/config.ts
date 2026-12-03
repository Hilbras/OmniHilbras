import { FetchHttpTransport, ProviderRegistry, canonicalLoopbackHost, isLoopbackHostname, loopbackBaseUrl, type ProviderCredential, type SecretStore } from './index.js';
import { CAPACITY_CAPABILITIES, type CapacityAdapterConfig } from './routing.js';
import { AnthropicAdapter } from '@omnihilbras/sdk-anthropic';
import { OpenAICompatibleAdapter } from '@omnihilbras/sdk-openai';
import { GeminiAdapter } from '@omnihilbras/sdk-gemini';
import { OpenAIAdapter } from '@omnihilbras/sdk-openai';
import { OpenRouterAdapter } from '@omnihilbras/sdk-openrouter';
import { LocalApiKeyStore, type ApiKeyStore } from './api-keys.js';
import { assertPublicDestination } from './destination-check.js';
import { providerHttpFetchFor } from './provider-http.js';
import { createUsageStore, type UsageBackendSetting } from './usage-store-sqlite.js';
import { SpendLedger } from './spend-ledger.js';
import { LocalGuardrailStore } from './guardrails.js';
import { OtelExporter, otelConfigFromEnv } from './otel.js';
import { createStateDocument } from './state-document.js';
import { ResponseCache } from './response-cache.js';
import { SemanticCache } from './semantic-cache.js';
import { LocalWebhookStore } from './webhooks.js';
import { LocalBatchStore } from './batches.js';
import { LocalPromptStore } from './prompts.js';
import { LocalVirtualModelStore } from './virtual-models.js';
import { LocalSkillStore } from './skills.js';
import { LocalWorkspaceStore } from './workspaces.js';
import { LocalMcpServerStore } from './mcp-servers.js';
import { McpRegistry } from './mcp-registry.js';
import { LocalAuditStore } from './audit.js';
import { LocalJobStore } from './jobs.js';
import { LocalTunnelStore } from './tunnels.js';
import { LocalMitmStore } from './mitm.js';
import { LocalProxyPoolStore } from './proxy-pools.js';
import { LocalProviderNodeStore } from './provider-nodes.js';
import { LocalRequestDetailStore } from './request-details.js';
import { defaultConnectionDirectory, LocalConnectionStore, parseMasterKey, type ConnectionStore } from './connections.js';
import { GatewayService } from './service.js';
import { CAVEMAN_LEVELS, PONYTAIL_LEVELS, type CavemanLevel, type PonytailLevel } from '@omnihilbras/token-saver';
import { localDeployment, type DeploymentConfig } from './runtime.js';

export type GatewayConfig = {
  host: string;
  /**
   * Whether this configuration was loaded in container mode.
   *
   * Reported rather than re-derived from `process.env`: a config can be built from an explicit env
   * map (an embedder, a test, the desktop app), and reading the ambient environment in the settings
   * route made that config describe a different process than the one it was built for.
   */
  container: boolean;
  port: number;
  timeoutMs: number;
  /**
   * How long the transport waits for the next upstream byte on a stream, reset on every chunk.
   *
   * Separate from `timeoutMs` — and the separation is the point. `timeoutMs` is the header/connect
   * budget; a reasoning model can be silent for a long time after the headers while its prompt is
   * still being prefilled, and a stream that reuses the short connect budget aborts it as
   * `CANCELLED`. The reference implementation waits 200 s for the first byte and 360 s between
   * bytes; this single timer covers both, so it takes the larger value.
   */
  streamIdleTimeoutMs: number;
  /** Absolute ceiling for one upstream stream, measured from the request start. */
  maxStreamDurationMs: number;
  /** Background provider health polling interval. 0 disables polling. */
  healthIntervalMs: number;
  /** Consecutive failures before a connection stops receiving traffic. */
  failureThreshold: number;
  /** How long an ejected connection waits before one probe request. */
  recoveryCooldownMs: number;
  corsOrigins: string[];
  dataDir: string;
  /** Usage persistence backend. `auto` uses SQLite when the runtime has `node:sqlite`, JSON otherwise. */
  usageBackend: UsageBackendSetting;
  /** Records the usage store retains. Absent means the backend's own default (50k SQLite, 1k JSON). */
  usageMaxRecords?: number;
  tokenSaver: {
    enabled: boolean;
    targetRatio: number;
    protectRecent: number;
    compressUsers: boolean;
    compressCode: boolean;
    reversible: boolean;
    ccrLimit: number;
  };
  /** 0/undefined means no cap. Applied before every adapter. */
  maxOutputTokensCap?: number;
  /** 0/undefined means no cap. Applied to adapters that take a thinking budget. */
  thinkingBudgetCap?: number;
  /** Threshold history trimming in estimated input tokens. */
  historyTrim?: { maxInputTokens: number; keepRecent: number };
  /**
   * Total bytes all tool definitions may occupy on a request. Parsed from
   * `OMNIHILBRAS_TOOL_SCHEMA_BYTES`; 256 KB by default. A larger value forwards more of a
   * tool-heavy agent's definitions but costs input tokens on every turn — a value near 1 MB
   * can exceed a model's context window. Sanitisation of each definition still applies.
   */
  toolSchemaBytes: number;
  /** Re-anchor provider cache breakpoints on the final body. */
  cacheAnchor?: boolean;
  /**
   * Explicit fallback pools by hard input capability. There is no default model: an unconfigured
   * capability stays unconfigured, so a request that needs vision cannot be quietly sent to a model
   * nobody chose. Parsed from `OMNIHILBRAS_CAPACITY_ADAPTER` as JSON.
   */
  capacityAdapter?: CapacityAdapterConfig;
  /**
   * Explicit System One endpoints, keyed by connection id (or by provider id as a fallback).
   * A provider that has no entry declares no System One wire and is refused by name.
   */
  systemOne?: { endpoints: Record<string, string>; headers?: Record<string, string> };
  /** Output-shaping prompt levels. */
  caveman?: { level: CavemanLevel };
  ponytail?: { level: PonytailLevel };
  /** Optional external compressor. */
  headroom?: { url: string; timeoutMs?: number; compressUserMessages?: boolean };
  /** Optional Anthropic-only image-context hook. */
  pxpipe?: { url: string; timeoutMs?: number; minChars?: number };
  codex: {
    clientId?: string;
    redirectUri?: string;
    /**
     * The CLI version sent to the Codex catalog endpoint. Overridable because that value decides
     * how many model entries come back, and too low a value hides them silently.
     */
    clientVersion?: string;
  };
  openai: {
    baseUrl: string;
    organization?: string;
    project?: string;
  };
  anthropic: {
    baseUrl: string;
    apiVersion?: string;
  };
  gemini: {
    baseUrl: string;
  };
  openrouter: {
    baseUrl: string;
  };
  compatible: {
    id: string;
    name: string;
    baseUrl: string;
    authHeader?: string;
    authPrefix?: string;
    modelsPath?: string;
    chatPath?: string;
    authRequired: boolean;
  };
};

export class EnvironmentSecretStore implements SecretStore {
  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly compatibleProviderId = 'openai-compatible',
  ) {}

  async get(providerId: string) {
    const value = this.env[providerEnvKey(providerId)]
      ?? (providerId === this.compatibleProviderId ? this.env.OMNIHILBRAS_COMPATIBLE_API_KEY : undefined);
    return value ? { type: 'api-key' as const, value } satisfies ProviderCredential : undefined;
  }
}

/**
 * Whether this process is explicitly a container deployment.
 *
 * The gateway refuses a non-loopback listener in local mode, and that refusal is a security property.
 * A container is the one shape where the listener must be reachable from outside the container; the
 * operator opts in by setting `OMNIHILBRAS_CONTAINER=1`, so a typo in `OMNIHILBRAS_HOST` alone still
 * cannot widen the bind.
 */
export function isContainerDeployment(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return ['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_CONTAINER ?? '').trim().toLowerCase());
}

/**
 * Reads the capacity adapter pools from an environment JSON object.
 *
 * A typo is not a reason to refuse to start the gateway: the setting is an opt-in improvement to
 * routing, so an unreadable value simply leaves the adapter off. What is read is validated rather
 * than trusted — only the four hard capabilities exist, only explicit `provider/model` strings are
 * kept, and a pool with no models is dropped instead of acquiring an invented default.
 */
export function parseCapacityAdapterConfig(raw: string | undefined): CapacityAdapterConfig | undefined {
  if (!raw?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const source = parsed as Record<string, unknown>;
  const out: CapacityAdapterConfig = {};
  for (const capability of CAPACITY_CAPABILITIES) {
    const value = source[capability];
    // An array is accepted as an enabled pool; an object states `enabled` and `roundRobin` beside it.
    const pool: Record<string, unknown> | undefined = Array.isArray(value)
      ? { models: value }
      : (value && typeof value === 'object' ? value as Record<string, unknown> : undefined);
    if (!pool) continue;
    const models = Array.isArray(pool.models)
      ? pool.models.filter((model): model is string => typeof model === 'string' && model.trim().includes('/')).map((model) => model.trim())
      : [];
    if (models.length === 0) continue;
    out[capability] = {
      ...(pool.enabled === false ? { enabled: false } : {}),
      ...(pool.roundRobin === true ? { roundRobin: true } : {}),
      models,
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Reads an optional JSON string map, keeping only string values. A typo leaves the map absent. */
function parseStringMap(raw: string | undefined): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) out[key] = value.trim();
    }
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export function loadGatewayConfig(env: Readonly<Record<string, string | undefined>> = process.env): GatewayConfig {
  const container = isContainerDeployment(env);
  const requestedHost = (env.OMNIHILBRAS_HOST ?? (container ? '0.0.0.0' : '127.0.0.1')).trim();
  const host = container ? requestedHost : canonicalLoopbackHost(requestedHost);
  if (!container) assertLoopbackHost(host);
  else if (!host) throw new Error('OMNIHILBRAS_HOST must not be empty in container mode.');
  parseMasterKey(env.OMNIHILBRAS_MASTER_KEY);
  const compatibleId = env.OMNIHILBRAS_COMPATIBLE_PROVIDER_ID ?? 'openai-compatible';
  const compatibleCredential = env[providerEnvKey(compatibleId)]
    ?? env.OMNIHILBRAS_COMPATIBLE_API_KEY;
  const caveman = parseChoice(env.OMNIHILBRAS_CAVEMAN, CAVEMAN_LEVELS, 'OMNIHILBRAS_CAVEMAN');
  const ponytail = parseChoice(env.OMNIHILBRAS_PONYTAIL, PONYTAIL_LEVELS, 'OMNIHILBRAS_PONYTAIL');
  const headroomUrl = parseOptionalUrl(env.OMNIHILBRAS_HEADROOM_URL, 'OMNIHILBRAS_HEADROOM_URL');
  const pxpipeUrl = parseOptionalUrl(env.OMNIHILBRAS_PXPIPE_URL, 'OMNIHILBRAS_PXPIPE_URL');
  const capacityAdapter = parseCapacityAdapterConfig(env.OMNIHILBRAS_CAPACITY_ADAPTER);
  const systemOneEndpoints = parseStringMap(env.OMNIHILBRAS_SYSTEMONE_ENDPOINTS);
  const systemOneHeaders = parseStringMap(env.OMNIHILBRAS_SYSTEMONE_HEADERS);

  return {
    host,
    container,
    port: parseInteger(env.OMNIHILBRAS_PORT, 20138, 'OMNIHILBRAS_PORT'),
    timeoutMs: parseInteger(env.OMNIHILBRAS_TIMEOUT_MS, 120_000, 'OMNIHILBRAS_TIMEOUT_MS'),
    streamIdleTimeoutMs: parseInteger(env.OMNIHILBRAS_STREAM_IDLE_TIMEOUT_MS, 360_000, 'OMNIHILBRAS_STREAM_IDLE_TIMEOUT_MS'),
    maxStreamDurationMs: parseInteger(env.OMNIHILBRAS_STREAM_TOTAL_TIMEOUT_MS, 1_800_000, 'OMNIHILBRAS_STREAM_TOTAL_TIMEOUT_MS'),
    healthIntervalMs: parseNonNegativeInteger(env.OMNIHILBRAS_HEALTH_INTERVAL_MS, 60_000, 'OMNIHILBRAS_HEALTH_INTERVAL_MS', 3_600_000),
    failureThreshold: parseNonNegativeInteger(env.OMNIHILBRAS_FAILURE_THRESHOLD, 3, 'OMNIHILBRAS_FAILURE_THRESHOLD', 100),
    recoveryCooldownMs: parseNonNegativeInteger(env.OMNIHILBRAS_RECOVERY_COOLDOWN_MS, 30_000, 'OMNIHILBRAS_RECOVERY_COOLDOWN_MS', 3_600_000),
    corsOrigins: parseCorsOrigins(env.OMNIHILBRAS_CORS_ORIGINS),
    dataDir: env.OMNIHILBRAS_DATA_DIR?.trim() || defaultConnectionDirectory(env),
    usageBackend: parseUsageBackend(env.OMNIHILBRAS_USAGE_STORE),
    ...(parseOptionalLimit(env.OMNIHILBRAS_USAGE_MAX_RECORDS, 100, 1_000_000) !== undefined
      ? { usageMaxRecords: parseOptionalLimit(env.OMNIHILBRAS_USAGE_MAX_RECORDS, 100, 1_000_000)! }
      : {}),
    toolSchemaBytes: parseOptionalLimit(env.OMNIHILBRAS_TOOL_SCHEMA_BYTES, 32 * 1024, 8 * 1024 * 1024) ?? 256 * 1024,
    ...(parseOptionalLimit(env.OMNIHILBRAS_MAX_OUTPUT_TOKENS, 1, 1_000_000) !== undefined ? { maxOutputTokensCap: parseOptionalLimit(env.OMNIHILBRAS_MAX_OUTPUT_TOKENS, 1, 1_000_000) } : {}),
    ...(parseOptionalLimit(env.OMNIHILBRAS_THINKING_BUDGET, 1024, 1_000_000) !== undefined ? { thinkingBudgetCap: parseOptionalLimit(env.OMNIHILBRAS_THINKING_BUDGET, 1024, 1_000_000) } : {}),
    ...(parseOptionalLimit(env.OMNIHILBRAS_HISTORY_TRIM_TOKENS, 1_000, 10_000_000) !== undefined
      ? { historyTrim: { maxInputTokens: parseOptionalLimit(env.OMNIHILBRAS_HISTORY_TRIM_TOKENS, 1_000, 10_000_000)!, keepRecent: parseNonNegativeInteger(env.OMNIHILBRAS_HISTORY_TRIM_KEEP_RECENT, 8, 'OMNIHILBRAS_HISTORY_TRIM_KEEP_RECENT', 200) } }
      : {}),
    ...(['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_CACHE_ANCHOR ?? '').trim().toLowerCase()) ? { cacheAnchor: true } : {}),
    ...(capacityAdapter ? { capacityAdapter } : {}),
    ...(systemOneEndpoints
      ? { systemOne: { endpoints: systemOneEndpoints, ...(systemOneHeaders ? { headers: systemOneHeaders } : {}) } }
      : {}),
    ...(caveman ? { caveman: { level: caveman } } : {}),
    ...(ponytail ? { ponytail: { level: ponytail } } : {}),
    ...(headroomUrl ? {
      headroom: {
        url: headroomUrl,
        ...(parseOptionalLimit(env.OMNIHILBRAS_HEADROOM_TIMEOUT_MS, 100, 600_000) === undefined ? {} : { timeoutMs: parseOptionalLimit(env.OMNIHILBRAS_HEADROOM_TIMEOUT_MS, 100, 600_000)! }),
        ...(['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_HEADROOM_USERS ?? '').trim().toLowerCase()) ? { compressUserMessages: true } : {}),
      },
    } : {}),
    ...(pxpipeUrl ? {
      pxpipe: {
        url: pxpipeUrl,
        ...(parseOptionalLimit(env.OMNIHILBRAS_PXPIPE_TIMEOUT_MS, 100, 600_000) === undefined ? {} : { timeoutMs: parseOptionalLimit(env.OMNIHILBRAS_PXPIPE_TIMEOUT_MS, 100, 600_000)! }),
        ...(parseOptionalLimit(env.OMNIHILBRAS_PXPIPE_MIN_CHARS, 1_000, 10_000_000) === undefined ? {} : { minChars: parseOptionalLimit(env.OMNIHILBRAS_PXPIPE_MIN_CHARS, 1_000, 10_000_000)! }),
      },
    } : {}),
    tokenSaver: {
      enabled: ['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_TOKEN_SAVER ?? '').trim().toLowerCase()),
      targetRatio: parseRatio(env.OMNIHILBRAS_TOKEN_SAVER_RATIO, 0.5),
      protectRecent: parseNonNegativeInteger(env.OMNIHILBRAS_TOKEN_SAVER_PROTECT_RECENT, 4, 'OMNIHILBRAS_TOKEN_SAVER_PROTECT_RECENT', 100),
      compressUsers: ['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_TOKEN_SAVER_USERS ?? '').trim().toLowerCase()),
      compressCode: ['1', 'true', 'on', 'yes'].includes((env.OMNIHILBRAS_TOKEN_SAVER_CODE ?? '').trim().toLowerCase()),
      reversible: !['0', 'false', 'off', 'no'].includes((env.OMNIHILBRAS_TOKEN_SAVER_REVERSIBLE ?? 'true').trim().toLowerCase()),
      ccrLimit: parseNonNegativeInteger(env.OMNIHILBRAS_TOKEN_SAVER_CCR_LIMIT, 500, 'OMNIHILBRAS_TOKEN_SAVER_CCR_LIMIT', 10_000),
    },
    codex: {
      clientId: env.OMNIHILBRAS_CODEX_CLIENT_ID?.trim() || undefined,
      redirectUri: env.OMNIHILBRAS_CODEX_REDIRECT_URI?.trim() || undefined,
      clientVersion: env.OMNIHILBRAS_CODEX_CLIENT_VERSION?.trim() || undefined,
    },
    openai: {
      baseUrl: env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
      organization: env.OPENAI_ORGANIZATION,
      project: env.OPENAI_PROJECT,
    },
    anthropic: {
      baseUrl: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
      apiVersion: env.ANTHROPIC_VERSION,
    },
    gemini: {
      baseUrl: env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
    },
    openrouter: {
      baseUrl: 'https://openrouter.ai/api/v1',
    },
    compatible: {
      id: compatibleId,
      name: env.OMNIHILBRAS_COMPATIBLE_PROVIDER_NAME ?? 'OpenAI-compatible endpoint',
      baseUrl: env.OMNIHILBRAS_COMPATIBLE_BASE_URL ?? 'http://localhost:8000/v1',
      authHeader: env.OMNIHILBRAS_COMPATIBLE_AUTH_HEADER,
      authPrefix: env.OMNIHILBRAS_COMPATIBLE_AUTH_PREFIX,
      modelsPath: env.OMNIHILBRAS_COMPATIBLE_MODELS_PATH,
      chatPath: env.OMNIHILBRAS_COMPATIBLE_CHAT_PATH,
      authRequired: Boolean(compatibleCredential),
    },
  };
}

export function createProviderRegistry(config: GatewayConfig, transport = new FetchHttpTransport({ timeoutMs: config.timeoutMs, streamIdleTimeoutMs: config.streamIdleTimeoutMs, maxStreamDurationMs: config.maxStreamDurationMs, checkDestination: assertPublicDestination, refuseOwnPort: config.port, fetch: providerHttpFetchFor() })) {
  const registry = new ProviderRegistry();
  registry.register(new OpenAIAdapter({
    baseUrl: config.openai.baseUrl,
    organization: config.openai.organization,
    project: config.openai.project,
    transport,
  }));
  registry.register(new AnthropicAdapter({
    baseUrl: config.anthropic.baseUrl,
    apiVersion: config.anthropic.apiVersion,
    transport,
  }));
  registry.register(new GeminiAdapter({ baseUrl: config.gemini.baseUrl, transport }));
  registry.register(new OpenRouterAdapter({ baseUrl: config.openrouter.baseUrl }, { transport }));
  registry.register(new OpenAICompatibleAdapter({
    id: config.compatible.id,
    name: config.compatible.name,
    baseUrl: config.compatible.baseUrl,
    auth: {
      header: config.compatible.authHeader,
      prefix: config.compatible.authPrefix,
      required: config.compatible.authRequired,
    },
    ...(config.compatible.modelsPath ? { modelsPath: config.compatible.modelsPath } : {}),
    ...(config.compatible.chatPath ? { chatPath: config.compatible.chatPath } : {}),
  }, { transport }));
  return registry;
}

/**
 * The deployment described by a loaded configuration.
 *
 * Derived from the config rather than declared beside it, so the two cannot disagree about where
 * state lives or which origins are allowed — a config that said one thing and a deployment another
 * would be exactly the "local/cloud behavior diverges" risk the plan names.
 */
export function deploymentFrom(config: GatewayConfig): DeploymentConfig {
  return localDeployment({
    // The config knows the port; the deployment has to state the URL an OAuth callback is built
    // from, and deriving it here is what keeps those two from being set separately.
    publicBaseUrl: loopbackBaseUrl(config.host, config.port),
    dataDir: config.dataDir,
    corsOrigins: config.corsOrigins,
  });
}

export function createGatewayService(config: GatewayConfig = loadGatewayConfig(), env: Readonly<Record<string, string | undefined>> = process.env, connectionStore?: ConnectionStore, apiKeyStore?: ApiKeyStore) {
  const environmentSecretStore = new EnvironmentSecretStore(env, config.compatible.id);
  const store = connectionStore ?? new LocalConnectionStore({ directory: config.dataDir, fallback: environmentSecretStore, masterKey: parseMasterKey(env.OMNIHILBRAS_MASTER_KEY) });
  const keys = apiKeyStore ?? new LocalApiKeyStore({ directory: config.dataDir });
  return new GatewayService(createProviderRegistry(config), store, store, keys, {
    tokenSaver: config.tokenSaver,
    ...(config.maxOutputTokensCap ? { maxOutputTokensCap: config.maxOutputTokensCap } : {}),
    ...(config.thinkingBudgetCap ? { thinkingBudgetCap: config.thinkingBudgetCap } : {}),
    toolSchemaBytes: config.toolSchemaBytes,
    ...(config.historyTrim ? { historyTrim: config.historyTrim } : {}),
    ...(config.capacityAdapter ? { capacityAdapter: config.capacityAdapter } : {}),
    ...(config.systemOne ? { systemOne: config.systemOne } : {}),
    ...(config.cacheAnchor ? { cacheAnchor: config.cacheAnchor } : {}),
    ...(config.caveman ? { caveman: config.caveman } : {}),
    ...(config.ponytail ? { ponytail: config.ponytail } : {}),
    ...(config.headroom ? { headroom: config.headroom } : {}),
    ...(config.pxpipe ? { pxpipe: config.pxpipe } : {}),
    failureThreshold: config.failureThreshold,
    recoveryCooldownMs: config.recoveryCooldownMs,
    // **Wired here in 1.64.0, and it had never been.** `GatewayServiceOptions.usageStore` is optional by
    // design — "this gateway records nothing" is a state a caller chose, not an accident — but the only
    // caller that constructs a real gateway never passed one, so every deployed gateway answered
    // `recording: false` and the Usage page had nothing to read. An optional dependency with no production
    // caller is a feature that is off in every deployment, and no unit test noticed because every test
    // constructs the service itself.
    //
    // `LocalUsageStore` writes through `atomicWrite`, so `usage.json` lands at 0600 in the same 0700
    // directory as the credentials, and is bounded by `maxRecords` on write.
    usageStore: createUsageStore({
      directory: config.dataDir,
      backend: config.usageBackend,
      ...(config.usageMaxRecords ? { maxRecords: config.usageMaxRecords } : {}),
    }),
    // The ledger is a separate document on purpose: usage is bounded to the last thousand records,
    // and a monthly budget that read a rolling window would forget what was spent last week.
    spendLedger: new SpendLedger({ directory: config.dataDir, env }),
    guardrails: new LocalGuardrailStore({ directory: config.dataDir, env }),
    responseCache: new ResponseCache({
      ttlMs: positiveNumber(env.OMNIHILBRAS_RESPONSE_CACHE_TTL_MS, 30_000),
      maxEntries: positiveNumber(env.OMNIHILBRAS_RESPONSE_CACHE_ENTRIES, 256),
      ...(env.OMNIHILBRAS_RESPONSE_CACHE_PERSIST === '1'
        ? { document: createStateDocument({ name: 'response-cache', directory: config.dataDir, env }) }
        : {}),
    }),
    ...(env.OMNIHILBRAS_SEMANTIC_CACHE === '1'
      ? { semanticCache: new SemanticCache({ threshold: Number(env.OMNIHILBRAS_SEMANTIC_CACHE_THRESHOLD ?? 0.92) || 0.92, ttlMs: positiveNumber(env.OMNIHILBRAS_SEMANTIC_CACHE_TTL_MS, 300_000) }) }
      : {}),
    webhooks: new LocalWebhookStore({ directory: config.dataDir, env }),
    webhookAllowLocal: env.OMNIHILBRAS_WEBHOOK_ALLOW_LOCAL === '1',
    batches: new LocalBatchStore({ directory: config.dataDir, env }),
    prompts: new LocalPromptStore({ directory: config.dataDir, env }),
    ...(otelConfigFromEnv(env) ? { otel: new OtelExporter(otelConfigFromEnv(env)!) } : {}),
    auditStore: new LocalAuditStore({ directory: config.dataDir }),
    jobStore: new LocalJobStore({ directory: config.dataDir }),
    // Opt-in: a request-detail file is a deliberate trade of disk for diagnostics, so the default
    // remains "record nothing but usage". `OMNIHILBRAS_REQUEST_DETAILS=1` turns it on.
    ...(env.OMNIHILBRAS_REQUEST_DETAILS === '1' ? { requestDetails: new LocalRequestDetailStore({ directory: config.dataDir }) } : {}),
    virtualModels: new LocalVirtualModelStore({ directory: config.dataDir }),
    skills: new LocalSkillStore({ directory: config.dataDir }),
    workspaces: new LocalWorkspaceStore({ directory: config.dataDir }),
    // Outbound MCP servers. The registry starts nothing until a request needs a tool, and `OMNIHILBRAS_MCP=off`
    // keeps the whole surface dark without deleting the operator's registry.
    mcp: new McpRegistry({
      store: new LocalMcpServerStore({ directory: config.dataDir }),
      enabled: env.OMNIHILBRAS_MCP?.trim().toLowerCase() !== 'off',
      maxTools: positiveNumber(env.OMNIHILBRAS_MCP_MAX_TOOLS, 200),
      maxResultBytes: positiveNumber(env.OMNIHILBRAS_MCP_RESULT_BYTES, 64 * 1024),
    }),
    tunnels: new LocalTunnelStore({ directory: config.dataDir, env }),
    mitm: new LocalMitmStore({ directory: config.dataDir }),
    proxyPools: new LocalProxyPoolStore({ directory: config.dataDir, env }),
    providerNodes: new LocalProviderNodeStore({ directory: config.dataDir }),
    // Passed so `GET /v1/settings` can report what this process actually loaded. `service.ts` cannot import
    // `loadGatewayConfig` — this file already imports `service.ts`, for `deploymentFrom` — so the factory
    // hands the value over rather than the service reaching back for it.
    config,
  }, deploymentFrom(config));
}

function providerEnvKey(providerId: string) {
  return `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

/**
 * An optional positive limit. Absent or empty means "not configured"; malformed input is an error rather
 * than a silent fallback, because a cap that silently disappears is worse than no cap.
 */
function parseOptionalLimit(value: string | undefined, minimum: number, maximum: number): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Expected an integer between ${minimum} and ${maximum}, got "${value}".`);
  }
  return parsed;
}

function parseRatio(value: string | undefined, fallback: number) {  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Expected a ratio between 0.05 and 0.95, got "${value}".`);
  return Math.min(0.95, Math.max(0.05, parsed));
}

function parseInteger(value: string | undefined, fallback: number, name: string) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer.`);
  return parsed;
}

/** Like `parseInteger`, but 0 is a meaningful value: it disables polling. */
function parseNonNegativeInteger(value: string | undefined, fallback: number, name: string, maximum: number) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > maximum) throw new Error(`${name} must be an integer from 0 to ${maximum}.`);
  return parsed;
}

function parseChoice<T extends string>(value: string | undefined, choices: readonly T[], name: string): T | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const normalized = value.trim().toLowerCase() as T;
  if (!choices.includes(normalized)) throw new Error(`${name} must be one of ${choices.join(', ')}.`);
  return normalized;
}

/** An external saver URL. A malformed URL is a configuration error, not a request-time surprise. */
function parseOptionalUrl(value: string | undefined, name: string): string | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${name} must be an http:// or https:// URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${name} must be an http:// or https:// URL.`);
  return value.trim().replace(/\/$/, '');
}

/**
 * `auto` when the operator did not say. SQLite is used only when the runtime has it; the JSON file stays
 * readable and is migrated once. An unknown value fails to `auto` rather than being silently read as JSON,
 * because a typo in `OMNIHILBRAS_USAGE_STORE` should not quietly shrink retention by 50×.
 */
function parseUsageBackend(value: string | undefined): UsageBackendSetting {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return 'auto';
  if (normalized === 'json' || normalized === 'sqlite') return normalized;
  if (normalized === 'auto') return 'auto';
  throw new Error('OMNIHILBRAS_USAGE_STORE must be auto, json or sqlite.');
}

function parseCorsOrigins(value: string | undefined) {
  const origins = (value ?? 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,http://localhost:20137,http://127.0.0.1:20137,http://localhost:20138,http://127.0.0.1:20138,https://localhost,http://localhost')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (origins.includes('*')) throw new Error('OMNIHILBRAS_CORS_ORIGINS must not contain a wildcard.');
  return [...new Set(origins)];
}

export function assertLoopbackHost(host: string) {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!isLoopbackHostname(normalized)) {
    throw new Error('OMNIHILBRAS_HOST must be a loopback address in local mode.');
  }
}

/** A positive finite number from the environment, or the default. A zero or junk value is the default. */
function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
