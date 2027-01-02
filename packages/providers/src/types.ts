import type { ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse } from '@omnihilbras/contract';
import type { Dispatcher } from 'undici';

/**
 * The OAuth half of a credential, for wires that need more than a bearer token.
 *
 * Kiro needs the refresh pair, the profile ARN and the auth method to choose an upstream surface and
 * to refresh after a 401. `accessToken` is always the current bearer (also for an API key, where
 * `authMethod` is `api_key`).
 */
export interface ProviderOAuthCredential {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  profileArn?: string;
  authMethod?: string;
  region?: string;
  clientId?: string;
  clientSecret?: string;
  tokenEndpoint?: string;
  scope?: string;
  /** Codex binds every request to the ChatGPT account the token was issued for. */
  chatgptAccountId?: string;
  /** OpenCode Console scopes a session to an org; the inference header is `x-opencode-org-id`. */
  orgId?: string;
  orgName?: string;
  accountId?: string;
  email?: string;
  planType?: string;
  idToken?: string;
}

export interface ProviderTarget {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  connectionId?: string;
  /** Per-model facts learned from the provider catalog (for example Codex's Lite flag). */
  modelMeta?: Record<string, Record<string, unknown>>;
  /** Present when the wire needs token refresh or provider-specific credential fields. */
  credential?: ProviderOAuthCredential;
  /**
   * Renew and persist a credential. The gateway supplies this; it seals the new pair and rebuilds
   * routing so the next request sees it. Returns undefined when renewal is impossible.
   */
  refresh?: (current: ProviderOAuthCredential) => Promise<ProviderOAuthCredential | undefined>;
  /** An egress dispatcher (an HTTP(S) proxy agent) when the route names a proxy pool. */
  dispatcher?: Dispatcher;
  /** The pool the route names, and why it could not be applied when that is the case. */
  proxyPool?: string;
  proxyError?: string;
  /*
   * Request metadata, filled by the gateway after `resolve`.
   *
   * A virtual-model adapter (oh/auto) uses these to attribute the internal specialist call and to
   * record its own brain call against the same client request. They are always optional so an
   * adapter can be unit-tested with a bare target.
   */
  requestId?: string;
  /** The client-facing endpoint, for the usage row of an internal call. */
  endpoint?: string;
  apiKeyId?: string;
  /** Conversation key for route pinning across tool loops. */
  conversationId?: string;
  upstreamModel?: string;
  model?: string;
  /** Set by a virtual-model adapter once it chose a specialist. */
  virtualModel?: string;
  role?: string;
  /** The explicit phase a client asked for (`opusplan`-style routing). */
  phase?: 'plan' | 'execute';
  /** Why the router fell back instead of using the brain's answer (`brain-failed`, …). */
  routerFallback?: string;
  /**
   * How many upstream attempts this request made (failover, or a single-account retry). The gateway
   * copies it to the usage row, where the v4 usage page counts a request with more than one attempt
   * as a failover.
   */
  attempts?: number;
  /** Each attempt in order: which account, whether it answered, and how long it took. */
  attemptPath?: Array<{
    providerId: string;
    connectionId?: string;
    outcome: 'ok' | 'error';
    errorCode?: string;
    latencyMs?: number;
  }>;
}

/**
 * How one provider's accounts are selected for a request.
 *
 * - `priority` (the default): the lowest priority number leads and the others are fallbacks;
 * - `round-robin`: accounts sharing a priority take turns as the first choice (higher priorities
 *   still lead);
 * - `fastest`: accounts sharing a priority are ordered by measured request round trip, unmeasured
 *   last.
 */
export type ProviderStrategy = 'priority' | 'round-robin' | 'fastest';

export interface ProviderAdapter {
  readonly id: string;
  chat(
    request: ChatCompletionRequest,
    target: ProviderTarget,
    upstreamModel: string,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse>;
  streamChat(
    request: ChatCompletionRequest,
    target: ProviderTarget,
    upstreamModel: string,
    signal?: AbortSignal,
  ): AsyncIterable<ChatCompletionChunk>;
}

export interface ChatTarget extends ProviderTarget {
  /** Public model id the client asked for. */
  model: string;
  /** Model id sent upstream. */
  upstreamModel: string;
  connectionId?: string;
  adapter: ProviderAdapter;
}

export interface ModelRouter {
  /**
   * Resolve a model to an account route.
   *
   * `options` narrows the candidates to one provider or account, which is what a provider-page
   * model test means by "test this row": several providers publish the same bare model id, and
   * without the filter the request went to whichever account claimed the id first.
   *
   * `preview` asks for the same target without consuming a round-robin turn: `/v1/models` reads
   * metadata through this path and must not advance the rotation between real requests.
   */
  resolve(
    model: string,
    options?: { providerId?: string; connectionId?: string; preview?: boolean },
  ): ChatTarget | undefined;
  models(): string[];
  /** Measured round-trip per account from successful requests (`fastest` ordering, routing state). */
  latencyFor?(connectionId: string): { latencyMs: number; samples: number; measuredAt: string } | undefined;
  /** Models currently cooling down (degraded or account cooldown), for the availability view. */
  availability?(now?: number): Array<{
    model: string;
    providerId?: string;
    connectionId?: string;
    reason: 'degraded' | 'cooldown';
    until: string;
  }>;
}

export interface RouteDefinition {
  providerId: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  connectionId?: string;
  /** The account's saved priority (lower serves first; equal-priority siblings follow). */
  priority?: number;
  /** Allowance tier imported from v4: paid accounts sort ahead of cheap and free. */
  quotaTier?: 'paid' | 'cheap' | 'free';
  /** Per-model facts learned from the provider catalog (for example Codex's Lite flag). */
  modelMeta?: Record<string, Record<string, unknown>>;
  upstreamModel?: string;
  adapter?: ProviderAdapter;
  credential?: ProviderOAuthCredential;
  refresh?: (current: ProviderOAuthCredential) => Promise<ProviderOAuthCredential | undefined>;
  /** Usable proxy entries for this connection; the router picks the next one per request. */
  proxyUrls?: string[];
  proxyPool?: string;
  /** Set when the named pool cannot be applied; every dispatch through the route fails with it. */
  proxyError?: string;
}
