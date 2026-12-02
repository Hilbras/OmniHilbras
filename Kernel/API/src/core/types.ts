export type ProviderId = string;

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error' | 'other';

export type TextContentPart = {
  type: 'text';
  text: string;
};

export type ImageContentPart = {
  type: 'image_url';
  imageUrl: {
    url: string;
    detail?: 'auto' | 'low' | 'high';
  };
};

export type MessageContentPart = TextContentPart | ImageContentPart;

export type MessageContent = string | readonly MessageContentPart[] | null;

export type ToolCall = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type ToolCallDelta = {
  index: number;
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    arguments?: string;
  };
};

export type ToolDefinition = {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
};

export type ChatMessage = {
  role: ChatRole;
  content: MessageContent;
  name?: string;
  toolCallId?: string;
  toolCalls?: readonly ToolCall[];
  /** A tool result that reports a failure, so the provider does not read it as success. */
  isError?: boolean;
  /**
   * The reasoning a thinking model produced on this assistant turn. Some providers refuse a tool round unless
   * it is sent back (DeepSeek answers 400 without it), so it is kept with the message and replayed to that provider.
   */
  reasoning?: string;
  /** A thinking block with the signature Anthropic issued for it, replayed to Anthropic with the turn. */
  thinking?: { text: string; signature: string };
};

export type ChatRequest = {
  model: string;
  messages: readonly ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  topP?: number;
  stop?: readonly string[];
  stream?: boolean;
  tools?: readonly ToolDefinition[];
  /** Whether the model may, must, or must not call a tool. Absent leaves the provider's default. */
  toolChoice?: 'auto' | 'none' | 'required';
  /** How much a thinking model reasons before answering. Absent leaves the provider's default. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Provider budget cap for thinking tokens, where the provider takes one. */
  maxThinkingTokens?: number;
  /** Anchor provider cache breakpoints on the final body. Only adapters that support it act on this. */
  cacheAnchor?: boolean;
  /**
   * A saved connection/account named by the caller. When present, routing is narrowed to it and does
   * not silently fall back to another account of the same provider.
   */
  connectionId?: string;
  providerOptions?: Record<string, unknown>;
  /**
   * Gateway-declared MCP tools for this request.
   *
   * Absent follows the gateway's registry: when the operator has enabled MCP servers, their tools are
   * offered to every tool-capable provider. `false` opts one request out (`x-omnihilbras-mcp: off`),
   * which is what a caller that already runs its own MCP client uses so the same tools are not
   * declared twice.
   */
  mcp?: boolean;
};

export type TokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Input tokens served from a provider cache. Billed at the cache-read rate. */
  cacheReadTokens?: number;
  /** Input tokens written to a provider cache. Billed at the cache-write rate. */
  cacheWriteTokens?: number;
  /** Provider-reported reasoning/thinking tokens, when separate from output. */
  reasoningTokens?: number;
  /** Whether `inputTokens` already includes cache read/write. Omitted means true. */
  cacheTokensIncluded?: boolean;
  /** True when the gateway had to estimate rather than receive a provider measurement. */
  estimated?: boolean;
};

/**
 * A cost the provider reports in something other than tokens.
 *
 * Kiro meters credits and publishes no token counts. Without a place to carry that, the
 * only options are dropping it — which makes a metered call look free — or reporting it
 * as zero tokens, which is a different and equally false claim.
 */
export type Meters = {
  unit: string;
  amount: number;
};

export type ChatResponse = {
  id: string;
  providerId: ProviderId;
  model: string;
  createdAt: string;
  message: ChatMessage;
  finishReason: FinishReason;
  usage?: TokenUsage;
  /** Set when the provider meters this call in something other than tokens. */
  meters?: Meters;
  /** Share of the context window the provider reports as used, 0–100. */
  contextUsagePercent?: number;
};

/**
 * One input, and the vector the provider returned for it.
 *
 * **`dimensions` is the provider's own answer, or absent — never a default.**
 *
 * This is the rule the whole embeddings surface turns on. A missing `dimensions` field used to be the
 * tempting place to write `1536`, because every OpenAI-shaped model returns 1536 and a client that
 * hardcodes it looks right until it talks to a provider that returns 3072. A caller cannot recover from
 * a wrong number after the fact: the vector is already built, and a caller who trusted `1536` has no
 * way to notice. So `undefined` means *the provider did not say*, and it is carried to the response
 * rather than resolved to a guess.
 */
export type EmbeddingVector = {
  index: number;
  embedding: readonly number[];
  /** What the provider reported, when it reported one. Absent means unknown, not zero. */
  dimensions?: number;
};

/**
 * A request for embeddings. The shape OpenAI's `/v1/embeddings` already uses.
 *
 * `input` is deliberately `string | readonly string[]` rather than token arrays: this SDK has never
 * tokenised, and an adapter that needs to will tokenise provider-side. Accepting an integer-token form
 * would imply a tokenizer this package does not have and silently produce different vectors than the
 * caller expects.
 */
export type EmbeddingRequest = {
  /** The model to embed with, named exactly as the provider names it. */
  readonly model: string;
  readonly input: string | readonly string[];
  /** Passed through as `dimensions` where the provider accepts one. */
  readonly dimensions?: number;
  /** The OpenAI `encoding_format`. Only `float` is supported; see the adapter. */
  readonly encodingFormat?: 'float';
  readonly user?: string;
  /** A saved connection/account named by the caller; no silent fallback to another account. */
  readonly connectionId?: string;
};

export type EmbeddingResponse = {
  id: string;
  providerId: ProviderId;
  model: string;
  createdAt: string;
  data: readonly EmbeddingVector[];
  usage?: TokenUsage;
};

export type ImageData = {
  url?: string;
  b64Json?: string;
  revisedPrompt?: string;
};

export type ImageRequest = {
  readonly model: string;
  readonly prompt: string;
  readonly n?: number;
  readonly size?: string;
  readonly quality?: string;
  readonly responseFormat?: 'url' | 'b64_json';
  readonly user?: string;
  readonly connectionId?: string;
};

export type ImageResponse = {
  id: string;
  providerId: ProviderId;
  model: string;
  createdAt: string;
  data: readonly ImageData[];
};

export type AudioSpeechRequest = {
  readonly model: string;
  readonly input: string;
  readonly voice?: string;
  readonly responseFormat?: 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm';
  readonly speed?: number;
  readonly user?: string;
  readonly connectionId?: string;
};

export type AudioSpeechResponse = {
  id: string;
  providerId: ProviderId;
  model: string;
  createdAt: string;
  audio: Uint8Array;
  contentType: string;
};

export type AudioTranscriptionRequest = {
  readonly model: string;
  readonly audio: string;
  readonly language?: string;
  readonly prompt?: string;
  readonly responseFormat?: 'json' | 'text' | 'srt' | 'verbose_json' | 'vtt';
  readonly temperature?: number;
  readonly connectionId?: string;
};

export type AudioTranscriptionResponse = {
  id: string;
  providerId: ProviderId;
  model: string;
  createdAt: string;
  text: string;
  language?: string;
  duration?: number;
};

/**
 * An annotation an upstream actually attached to a text part.
 *
 * The gateway never invents one: a citation is a claim about a source, and a fabricated URL is a lie
 * a client will follow. Individual vendors add fields beyond these; they ride in `extra` unchanged so
 * a new annotation shape does not have to be modelled before it can be forwarded.
 */
export type ChatChunkAnnotation = {
  type: string;
  url?: string;
  title?: string;
  snippet?: string;
  startIndex?: number;
  endIndex?: number;
  extra?: Readonly<Record<string, unknown>>;
};

/** A content part an upstream emitted inside a delta, e.g. a text part carrying citations. */
export type ChatChunkContentPart = {
  /** Zero-based position within the message; defaults to 0 when the upstream omits it. */
  index?: number;
  type: string;
  text?: string;
  annotations?: readonly ChatChunkAnnotation[];
};

/** A file-search tool call an upstream emitted inside a delta. */
export type ChatChunkFileSearchCall = {
  /** The upstream's own id for the call. The gateway does not mint one. */
  id: string;
  status?: 'in_progress' | 'searching' | 'completed' | 'failed';
  queries?: readonly string[];
  results?: readonly unknown[];
};

/** A code-interpreter tool call an upstream emitted inside a delta. */
export type ChatChunkCodeInterpreterCall = {
  /** The upstream's own id for the call. The gateway does not mint one. */
  id: string;
  status?: 'in_progress' | 'running' | 'completed' | 'incomplete' | 'failed';
  code?: string;
  codeDelta?: string;
  output?: string;
  outputDelta?: string;
};

export type ChatChunk = {
  id: string;
  providerId: ProviderId;
  model: string;
  delta: {
    role?: ChatRole;
    content?: string;
    /** Reasoning text when a thinking model emits it before the answer. */
    reasoning?: string;
    toolCalls?: readonly ToolCallDelta[];
    /** In-stream refusal text, when the upstream refuses in the answer rather than as a request error. */
    refusal?: string;
    /** Content parts and annotations the upstream actually supplied. Never synthesised here. */
    contentParts?: readonly ChatChunkContentPart[];
    annotations?: readonly ChatChunkAnnotation[];
    fileSearchCall?: ChatChunkFileSearchCall;
    codeInterpreterCall?: ChatChunkCodeInterpreterCall;
  };
  finishReason?: FinishReason;
  usage?: TokenUsage;
};

/**
 * Prices are normalised to **per 1M tokens** because that is the unit a person compares.
 * Providers disagree: OpenRouter quotes per-token strings (`"0.0000025"`), OpenCode
 * Zen quotes per-1M numbers (`2.5`). Converting at the edge means the dashboard never has
 * to know which provider it is looking at.
 */
export type ModelPricing = {
  inputPer1M?: number;
  outputPer1M?: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
  /** Reasoning-token price, when the provider publishes one. */
  reasoningPer1M?: number;
};

export type Model = {
  id: string;
  /** The provider's own wire id when it differs from the public catalog id. Absent means `id`. */
  upstreamModelId?: string;
  providerId: ProviderId;
  displayName?: string;
  ownedBy?: string;
  contextWindow?: number;
  /** Maximum output tokens the provider's catalog stated — never a gateway default. */
  maxOutputTokens?: number;
  description?: string;
  aliases?: readonly string[];
  createdAt?: string;
  knowledgeCutoff?: string;
  expiresAt?: string;
  /** The provider's own status string when published, e.g. `active` or `deprecated`. */
  status?: string;
  canonicalSlug?: string;
  /** Provider model_type when published, e.g. `vlm`. */
  modelType?: string;
  tokenizer?: string;
  /** Parameter names the provider says it accepts, e.g. `tools` or `temperature`. */
  supportedParameters?: readonly string[];
  reasoning?: {
    defaultEnabled?: boolean;
    mandatory?: boolean;
    defaultEffort?: string;
    supportedEfforts?: readonly string[];
  };
  capabilities?: ProviderCapabilities;
  /**
   * Declared modalities, e.g. `['text']` or `['text', 'image', 'pdf']`. Only present
   * when the provider's catalog states them; a minimal OpenAI-compatible catalog says
   * nothing, and an absent list must not be read as "text only".
   */
  inputModalities?: readonly string[];
  outputModalities?: readonly string[];
  pricing?: ModelPricing;
  /** Where these facts came from. A heuristic capability is labelled, never passed off as measured. */
  source?: 'provider' | 'static-catalog' | 'heuristic';
  /** True for an `oh/` virtual model; its provider list is the set of target accounts. */
  virtual?: boolean;
  providers?: string[];
};

export type ProviderCapability =
  | 'chat'
  | 'streaming'
  | 'models'
  | 'embeddings'
  | 'images'
  | 'audio'
  | 'search'
  | 'tools'
  | 'reasoning'
  | 'vision'
  | 'pdf'
  | 'audioInput'
  | 'videoInput'
  | 'imageOutput'
  | 'audioOutput';

export type ProviderCapabilities = Partial<Record<ProviderCapability, boolean>>;

export type ProviderCredential =
  | { type: 'api-key'; value: string }
  /**
   * A token obtained through an OAuth authorization-code flow. `value` is the
   * current access token; `refreshToken` and `expiresAt` let an adapter renew it
   * without asking the user to sign in again.
   */
  /**
   * `orgId` and `orgName` are set by providers that scope a session to an
   * organization and expect it echoed on every request, such as OpenCode Console.
   */
  /**
   * `oauthClientId` / `oauthClientSecret` are the dynamically registered client a grant was
   * issued to. AWS binds a refresh token to that client and answers `invalid_client` for any
   * other pair, so an adapter that renews by OAuth has to carry it.
   */
  | { type: 'oauth'; value: string; refreshToken?: string; expiresAt?: string; email?: string; orgId?: string; orgName?: string; accountId?: string; oauthClientId?: string; oauthClientSecret?: string; kiroLogin?: 'social'; kiroAuthMethod?: 'idc' | 'builder-id' | 'external_idp' | 'api-key' | 'social'; region?: string; machineId?: string; name?: string }
  | { type: 'none' };

export type ProviderRequestContext = {
  credential?: ProviderCredential;
  /** The connection's model import policy, so a provider can narrow its own list. */
  importPolicy?: ModelImportPolicy;
  signal?: AbortSignal;
  requestId?: string;
};

/**
 * What a health check actually established.
 *
 * ## Why this exists
 *
 * Two OpenCode connections both reported `healthy` while **no model on either could serve a single
 * request** — measured:
 *
 * ```
 * opencode (Zen API key)         free models  403  FreeTierError: free tier needs the OpenCode client
 *                                qwen3.8-max  402  Insufficient account funds
 * opencode-console (OAuth)       free models  403  FreeTierError
 *                                gpt-5-mini   400  Model is unavailable
 * ```
 *
 * Neither was lying about what it checked. Both asked "does this credential exist and can it read the
 * catalog?", got yes, and returned `healthy` — a word that means *this route can serve traffic*. The
 * check was cheap and correct; the **name of the answer** was the defect. This is the shape of the
 * Check button fixed in 1.35.0 and the health manager's own note in `Kernel/API/gateway/src/health.ts`
 * ("a check that proved nothing"): the question was not asked, and nothing said so.
 *
 * ## Why not simply send a real request
 *
 * Because it would be wrong in a different direction. A health poll runs every 60 seconds across every
 * adapter, so a real completion per poll is a real bill for every user, on every minute, to answer a
 * question that changes hourly at most. The SDK says so where the decision was made:
 *
 * > A signed-in probe would cost a billable request on every health poll, so the credential is checked
 * > for presence and shape only.
 *
 * And for these two providers it could not even work: every free model is refused outright and the paid
 * ones need account funds, so a probing request would report a working credential as a broken one.
 *
 * So the check stays free, and reports its own scope. `credential` means the credential is present and
 * the catalog is readable; `inference` means a request actually completed. Omitting the field is not
 * allowed — a health verdict that does not say what it established is the defect this type closes.
 */
export type HealthVerification = 'credential' | 'inference';

export type ProviderHealth = {
  status: 'healthy' | 'degraded' | 'unavailable';
  /**
   * What the check established. Required, because a verdict without it claims more than it knows.
   *
   * `healthy` with `credential` means "this route is authenticated", **not** "this route can serve".
   * A consumer that needs the stronger claim has to make a request.
   */
  verified: HealthVerification;
  latencyMs?: number;
  message?: string;
  checkedAt: string;
};

export type ModelImportPolicy = 'free' | 'all';

export type ModelImportOptions = {
  policy: ModelImportPolicy;
};

export type CredentialValidation = {
  status: 'valid';
  checkedAt: string;
  latencyMs?: number;
};

/**
 * One metered resource on a provider's account, as the provider reports it.
 *
 * `used`, `limit` and `remaining` are the provider's own figures. A provider that withholds either
 * figure omits the resource rather than reporting it as zero — a quota that was never read must not
 * read as an exhausted one, which is the same rule the usage page applies to token counts.
 */
export type ProviderResourceQuota = {
  used: number;
  limit: number;
  remaining: number;
  /** When the provider says this resource refills. Absent when it does not say. */
  resetsAt?: string;
};

/**
 * What a provider reports about the account's remaining allowance.
 *
 * Deliberately neutral: `plan` and a map of resources describe any provider's metering without naming
 * one, so the gateway can carry a reading without knowing which provider produced it. A provider with
 * no quota endpoint reports nothing at all — see `ProviderAdapter.quota`.
 */
export type ProviderQuota = {
  plan?: string;
  resources: Record<string, ProviderResourceQuota>;
};

export type ProviderAdapter = {
  readonly id: ProviderId;
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  /**
   * The model family this provider serves (`claude`, `gpt`, `gemini`), so a bare model name can be routed to it.
   * Absent means the provider claims no family, and a bare name is not routed to it on a guess.
   */
  readonly modelFamily?: string;
  /**
   * Whether this adapter accepts Anthropic-shaped image context. PXPIPE turns bulky text into images;
   * an adapter without this flag would receive a request it cannot carry, so the gateway asks the
   * adapter rather than naming a provider id in the core.
   */
  readonly imageContext?: boolean;
  listModels?: (context?: ProviderRequestContext) => Promise<readonly Model[]>;
  chat?: (request: ChatRequest, context?: ProviderRequestContext) => Promise<ChatResponse>;
  streamChat?: (request: ChatRequest, context?: ProviderRequestContext) => AsyncIterable<ChatChunk>;
  /**
   * Embeds text, when this adapter's provider can.
   *
   * **Optional, and optional is the point.** A published interface gains a member by adding it as
   * optional; adding it as required would break every adapter that cannot serve it, every consumer that
   * implements the interface, and would make "this provider has no embeddings endpoint" a *compile*
   * error rather than a truthful runtime one.
   *
   * An adapter without `embed` is not broken and must not be reported as unavailable. `notSupported()`
   * in `Kernel/API/gateway/src/capability.ts` produces `NOT_SUPPORTED` naming the adapter, which is the
   * message a user needs — the two situations look identical from outside and mean opposite things to
   * act on.
   */
  embed?: (request: EmbeddingRequest, context?: ProviderRequestContext) => Promise<EmbeddingResponse>;
  image?: (request: ImageRequest, context?: ProviderRequestContext) => Promise<ImageResponse>;
  audio?: (request: AudioSpeechRequest, context?: ProviderRequestContext) => Promise<AudioSpeechResponse>;
  transcribe?: (request: AudioTranscriptionRequest, context?: ProviderRequestContext) => Promise<AudioTranscriptionResponse>;
  /**
   * Reads what the account has left, when the provider meters its accounts.
   *
   * **Optional for the same reason `embed` is.** Most providers have no account-quota endpoint at
   * all — some decide entitlement per request and never expose a reading — so requiring this would
   * make "this provider does not publish a balance" a compile error on every adapter rather than a
   * truthful runtime `NOT_SUPPORTED`.
   *
   * An adapter without `quota` is not broken and must never be reported as having *no allowance left*.
   * The two states look identical from outside and mean opposite things, so consumers distinguish
   * them by the member's absence, never by an empty result.
   */
  quota?: (context?: ProviderRequestContext) => Promise<ProviderQuota>;
  /** Performs a provider-specific, side-effect-free credential check. */
  validateCredential?: (credential: ProviderCredential | undefined, context?: ProviderRequestContext) => Promise<CredentialValidation | void>;
  /** Discovers models for a connection import policy. */
  discoverModels?: (context: ProviderRequestContext | undefined, options: ModelImportOptions) => Promise<readonly Model[]>;
  healthCheck?: (context?: ProviderRequestContext) => Promise<ProviderHealth>;
  /**
   * Whether a stored credential is already known to have expired, answered **without a request**.
   *
   * Optional, and the point of it is cost. Every credential this SDK stores carries an expiry, and
   * before this, three of the five kinds discovered it by *asking the provider* — which for a
   * ChatGPT Web connection means launching a browser, on every health sweep, to be told something
   * the credential already said in writing.
   *
   * So: an adapter whose credential states when it ends implements this, and the gateway skips the
   * round trip. An adapter that cannot say — an API key with no expiry — leaves it out and behaves
   * exactly as before.
   *
   * It is a *pre*-check and not a replacement for `healthCheck`. A credential that is not expired may
   * still be revoked, so the network check still happens; this only answers the question that
   * needs no network.
   *
   * Three answers, not two, and the third is the load-bearing one. `true` means *definitely*
   * expired. `false` means definitely not. `undefined` means **the adapter cannot say** — no
   * expiry, an unreadable one, a credential shape it does not recognise — and the gateway then asks
   * the provider.
   *
   * It started as a plain boolean and that was wrong, because `false` from an adapter that does not
   * know is indistinguishable from `false` from one that does. Every uncertainty has to resolve
   * towards "go and ask", because the two ways of being wrong cost very differently: a needless
   * request, or a working connection ejected.
   */
  isCredentialExpired?: (credential: ProviderCredential | undefined, now?: number) => boolean | undefined;
  /**
   * Renews a stored OAuth credential and **returns the replacement**, so the vault receives the rotated
   * refresh token.
   *
   * Optional, and its absence is meaningful: a provider that cannot renew (a long-lived device token, a
   * refresh endpoint that refuses) leaves it out, and the honest answer for that connection is "sign in
   * again" rather than a renewal that spends a grant and changes nothing.
   *
   * It started as a cast at one call site — `service.ts` reached for it with
   * `as { renewCredential?: (…) => Promise<void> }`, which typed the result as `void`. A rotated refresh
   * token could then only reach the vault through the adapter's own `onTokensRefreshed` hook, so a
   * provider that forgot the hook kept a refresh token the provider had already replaced, and the next
   * renewal was refused with *"this refresh token was already rejected"*. The return value is the
   * contract: what the pass stores is what the adapter says the credential now is.
   */
  renewCredential?: (credential: ProviderCredential) => Promise<ProviderCredential | void>;
};
