import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { canonicalLoopbackHost, isLoopbackHostname, loopbackBaseUrl, ProviderError } from './core/index.js';
import { assertLoopbackHost, createGatewayService, isContainerDeployment, loadGatewayConfig, type GatewayConfig } from './core/config.js';
import { isCrossSiteRequest, isJsonRequest, isOauthCallbackNavigation, getRequestOrigin, requestIdOf, resolveCorsOrigins, resolveInferenceBodyBytes, sendError, sendJson, setCors } from './core/http.js';
import { createDashboardToken, dashboardTokenHeader, publishDashboardToken, tokenMatches } from './core/dashboard-token.js';
import { isTrustedDashboard, type AuthContext } from './core/runtime.js';
import { principalFromAuth, runWithPrincipal } from './core/principal.js';
import { RateLimiter, resolveRequestsPerMinute } from './core/rate-limit.js';
import { handleApiKeysRoute } from './routes/api-keys.js';
import { handleMetricsRoute } from './routes/metrics.js';
import { handleConnectionsRoute } from './routes/connections.js';
import { handleBackupRoute } from './routes/backup.js';
import { handleTokenSaverRoute } from './routes/token-saver.js';
import { extractApiKey, handleInferenceRoute, isPublicLlmRoute, isVideoRoute } from './routes/inference.js';
import { isBillableRoute } from './core/route-policy.js';
import { handleVideoRoute } from './routes/video.js';
import { handleOauthRoute } from './routes/oauth.js';
import { handleStatusRoute } from './routes/status.js';
import { handleAuditRoute } from './routes/audit.js';
import { handleOpenApiRoute } from './routes/openapi.js';
import { handleJobsRoute } from './routes/jobs.js';
import { handleUsageRoute } from './routes/usage.js';
import { handleSpendRoute } from './routes/spend.js';
import { handleGuardrailsRoute } from './routes/guardrails.js';
import { handleBatchesRoute } from './routes/batches.js';
import { handleWebhooksRoute } from './routes/webhooks.js';
import { handleCacheRoute } from './routes/cache.js';
import { handlePromptsRoute } from './routes/prompts.js';
import { handleLogsRoute } from './routes/logs.js';
import { handleEventsRoute } from './routes/events.js';
import { handleSettingsRoute } from './routes/settings.js';
import { handleVirtualModelsRoute } from './routes/virtual-models.js';
import { handleSkillsRoute } from './routes/skills.js';
import { handleWorkspacesRoute } from './routes/workspaces.js';
import { handleTunnelsRoute } from './routes/tunnels.js';
import { handleMitmRoute } from './routes/mitm.js';
import { handleProxyPoolsRoute } from './routes/proxy-pools.js';
import { handleProviderNodesRoute } from './routes/provider-nodes.js';
import { handleObservabilityRoute } from './routes/observability.js';
import { handlePxpipeRoute } from './routes/pxpipe.js';
import { handleLocaleRoute } from './routes/locale.js';
import { handleRuntimeRoute } from './routes/runtime.js';
import { handleMediaRoute } from './routes/media.js';
import { handleMcpRoute } from './routes/mcp.js';
import { handleMcpPluginsRoute } from './routes/mcpPlugins.js';
import { handleMcpServersRoute, handleMcpServerTestRoute } from './routes/mcpServers.js';
import { handleFetchRoute } from './routes/fetch.js';
import { handleTranslatorsRoute } from './routes/translators.js';
import { handleSystemOneRoute } from './routes/systemone.js';
import type { RouteContext } from './routes/route-context.js';
import type { ApiKeyStore } from './core/api-keys.js';
import type { ConnectionStore } from './core/connections.js';
import type { GatewayService } from './core/service.js';
import { resolveCodexConfig } from './providers/codexOAuth.js';

export type GatewayServerOptions = {
  /**
   * Where the operator's MCP plugin registry lives. Defaults to the gateway service's own state
   * directory. Overridable so a test can register a local child fixture without touching a real
   * installation — the override names a directory of operator state, never a request-supplied path.
   */
  mcpPluginsDir?: string;
  /** Backwards-compatible single-origin option for tests and embedders. */
  corsOrigin?: string;
  /** Exact browser origins allowed to call the local gateway. */
  corsOrigins?: string[];
  maxBodyBytes?: number;
  /**
   * Where the gateway itself is reachable on loopback. Used to build the OAuth
   * callback the provider redirects the browser to.
   */
  publicBaseUrl?: string;
  /**
   * The per-launch dashboard token. When set, a management request is trusted as the dashboard only
   * if it presents this token. Without it, the Origin check alone decides, which is the weaker rule
   * tests and embedders still rely on.
   */
  dashboardToken?: string;
  /**
   * Whether a non-loopback Host header is expected. Only a container deployment, which has already
   * opted into a non-loopback bind, sets this; local mode keeps the DNS-rebinding refusal.
   */
  allowNonLoopbackHost?: boolean;
  /**
   * What to do when the dashboard asks this gateway to stop (`POST /v1/system/shutdown`).
   *
   * Absent for an embedder and in tests, and the route answers `503` when it is absent rather than claiming
   * a stop that will not happen. `main.ts` wires it to the same graceful shutdown a `SIGTERM` takes, so the
   * opencode instance is stopped and the stores drain either way.
   */
  onShutdownRequest?: () => void;
  /**
   * Inbound requests per minute per caller on the LLM surface.
   *
   * Defaults to `OMNIHILBRAS_REQUESTS_PER_MINUTE`, and to 600 when that is unset. `0` disables the
   * limit; a value that is not a non-negative integer is ignored, because a typo in an environment
   * variable must not leave a gateway that refuses every request.
   */
  requestsPerMinute?: number;
  /**
   * Where this gateway's dashboard is, when something started one alongside it.
   *
   * The gateway's `/` redirects a browser here, so the URL the launcher prints as "Gateway" is not a
   * dead end. Deliberately absent rather than defaulted: a desktop app or container gateway has no
   * dashboard on a known port, and sending a browser to a guessed `:20137` would be a 404 one step
   * removed from the one this fixes. `GET /` answers a JSON index when it is unset.
   */
  dashboardUrl?: string;
  env?: Readonly<Record<string, string | undefined>>;
};

/**
 * The routes, in the order they are tried.
 *
 * **Order is load-bearing and this is the one place it is written down.** The chain below is the
 * same order the old 373-line `if` statement used, and it has to stay that way: the connection
 * routes match on `startsWith('/v1/connections/')`, so a `POST /v1/connections/x/check` is only
 * reached because the specific `/check` and `/models/refresh` branches were tried first.
 *
 * Grouping into modules did not make these independent. It made the *order* a five-line list
 * instead of a 373-line chain, which is the difference between a reader being able to check it
 * and having to trust it.
 */
const routes = [
  handleStatusRoute,
  handleMetricsRoute,
  handleConnectionsRoute,
  handleBackupRoute,
  handleTokenSaverRoute,
  handleOauthRoute,
  handleApiKeysRoute,
  handleAuditRoute,
  handleOpenApiRoute,
  handleJobsRoute,
  handleUsageRoute,
  handleSpendRoute,
  handleGuardrailsRoute,
  handleBatchesRoute,
  handleWebhooksRoute,
  handleCacheRoute,
  handlePromptsRoute,
  handleLogsRoute,
  handleEventsRoute,
  handleSettingsRoute,
  handleVirtualModelsRoute,
  handleSkillsRoute,
  handleWorkspacesRoute,
  handleTunnelsRoute,
  handleMitmRoute,
  handleProxyPoolsRoute,
  handleProviderNodesRoute,
  handleObservabilityRoute,
  handlePxpipeRoute,
  handleLocaleRoute,
  handleRuntimeRoute,
  handleMediaRoute,
  handleMcpRoute,
  handleMcpPluginsRoute,
  // The outbound registry: configuration CRUD, and a real connection test. The test handler is registered
  // first so `/v1/mcp/servers/:id/test` is never read as a server id.
  handleMcpServerTestRoute,
  handleMcpServersRoute,
  handleFetchRoute,
  // Static capability inventory: no bodies, no writes, no credentials.
  handleTranslatorsRoute,
  // Billable video jobs. Registered before inference so the route table has one owner for the
  // `/v1/videos/*` paths; the fast path below skips inference for them too.
  handleVideoRoute,
  // Native decision-model JSON. Registered before the generic inference surface because its body is
  // not a chat body and must not be translated into one.
  handleSystemOneRoute,
  // Last, because it carries the authentication gate for the LLM surface and must not shadow
  // anything above.
  handleInferenceRoute,
];

/** The handle callers use to stop a gateway they started. */
export type GatewayServer = Server;

/**
 * Refuses a request whose `Host` names something other than loopback.
 *
 * Origin checks do not stop DNS rebinding: a page on an attacker's domain, once its DNS is re-pointed at
 * 127.0.0.1, is same-origin to itself and sends a valid-looking request. The `Host` header still carries
 * the attacker's name, so requiring a loopback name here closes that path. The port is ignored because it
 * varies between runs.
 */
function isLoopbackHostHeader(host: string | undefined) {
  if (!host) return false;
  const name = host.trim().toLowerCase();
  const hostname = name.startsWith('[')
    ? name.slice(0, name.indexOf(']') + 1)
    : name.replace(/:\d+$/, '');
  return isLoopbackHostname(hostname);
}

/**
 * The bucket a request counts against.
 *
 * The **presented** credential, hashed — not the resolved one. `extractApiKey` answers `undefined` for a
 * key the store does not recognise, which collapsed every such caller into one shared bucket: one
 * client's loop refused another client's first request. Hashing keeps raw keys out of a long-lived map.
 * A caller with no credential counts as `local`, which is what a gateway without enforcement sees.
 */
function rateLimitCaller(request: IncomingMessage): string {
  /**
   * The **canonical** credential, not the raw header.
   *
   * Authentication trims the Bearer value and is case-insensitive on the scheme; this bucket used to hash
   * whatever string arrived, so `Bearer KEY`, `bearer KEY`, `Bearer   KEY` and `BEARER KEY` created four
   * buckets that all authenticated as one key — one valid key bypassed the limit by varying whitespace.
   * A missing or unrecognised credential shares the `local` bucket instead of getting one per unique string.
   */
  const value = extractApiKey(request);
  if (!value) return 'local';
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/**
 * The idle window both local servers keep for a pooled client.
 *
 * Node's default is **5 s**, and the clients this gateway serves pool sockets and reuse them seconds later:
 * undici (what a coding agent calls `fetch` with) drops an idle socket at about 4 s, but a request already
 * written into a socket the server is closing is answered with a reset — the caller sees `EPIPE`, not this
 * gateway's error. Measured on this machine: three `Cannot connect to API: write EPIPE` failures in one day
 * of agent turns through the shipped proxy, each `errno -32` / `syscall: write`, clustered while TokenRouter
 * was slow and the agent's iterations were seconds apart. The race itself is a race and is not reproduced
 * deterministically; the 5 s idle close it needs is, and it is what these numbers remove. 65 s is longer than
 * any of those clients keeps a free socket, so the client always closes first — and a client is the side that
 * can retry transparently.
 *
 * `headersTimeout` must stay above `keepAliveTimeout` (Node warns otherwise). The shipped dashboard server
 * sets the same pair; `tests/cli-dashboard-proxy.test.js` holds both.
 */
const serverKeepAliveMs = 65_000;
const serverHeadersMs = 75_000;

/** The one place the gateway's inbound server is constructed, so both numbers cannot drift apart. */
function createServerWithKeepAlive(handler: (request: IncomingMessage, response: ServerResponse) => void): Server {
  const server = createServer(handler);
  server.keepAliveTimeout = serverKeepAliveMs;
  server.headersTimeout = serverHeadersMs;
  return server;
}

export function createGatewayServer(service: GatewayService, options: GatewayServerOptions = {}) {
  const corsOrigins = resolveCorsOrigins(options);
  /**
   * The inbound ceiling, per caller.
   *
   * The gateway already had a limit on what it sends to a provider; it had none on what arrives, so a
   * retrying agent could spend the operator's quota at line speed and the provider's own limiter became
   * the thing that stopped it. `0` disables it deliberately, and a value that is not a number falls back
   * to the default rather than refusing everything.
   */
  const limiter = new RateLimiter({ perMinute: options.requestsPerMinute ?? resolveRequestsPerMinute(options.env) });
  let prunedAt = 0;
  return createServerWithKeepAlive((request, response) => {
    /**
     * One id per request, announced before anything else can answer.
     *
     * It is generated here rather than in each route because a 401, a 403, a 404 and a cached model list all need an
     * id a user can quote, and the routes that never reach an inference handler have no scope to take one from. The
     * inference handlers read it back off the request so the id in the response header, the id in the error envelope
     * and the id on the usage record are the same string rather than three that look alike.
     */
    const requestId = randomUUID().replace(/-/g, '');
    response.setHeader('x-request-id', requestId);
    (request as IncomingMessage & { requestId?: string }).requestId = requestId;
    if (!options.allowNonLoopbackHost && !isLoopbackHostHeader(request.headers.host)) {
      sendJson(response, 421, { error: { code: 'MISDIRECTED_REQUEST', message: 'This gateway only answers on a loopback host name.', requestId } });
      return;
    }
    const requestOrigin = getRequestOrigin(request);
    if (requestOrigin && !corsOrigins.includes(requestOrigin)) {
      sendJson(response, 403, { error: { code: 'CORS_ORIGIN_DENIED', message: 'This browser origin is not allowed.', requestId } });
      return;
    }
    // Chromium may classify loopback host aliases (localhost -> 127.0.0.1)
    // as cross-site. The exact Origin allowlist is the authorization check;
    // an allowlisted dashboard origin is safe to accept here.
    // OAuth callback navigations carry no Origin. Each exemption is an exact callback path that
    // renders an outcome page; all other management paths remain gated.
    if (!isOauthCallbackNavigation(request) && isCrossSiteRequest(request) && (!requestOrigin || !corsOrigins.includes(requestOrigin))) {
      sendJson(response, 403, { error: { code: 'CROSS_SITE_REQUEST_DENIED', message: 'Cross-site requests are not allowed.', requestId } });
      return;
    }

    // Who is asking, decided once here because this is the only place that understands the
    // request. `dashboard` is an allowlisted browser origin on this machine; anything else is
    // unauthenticated until a key says otherwise, which the LLM surface's gate checks for itself.
    const allowedOrigin = requestOrigin && corsOrigins.includes(requestOrigin);
    const presentedToken = request.headers[dashboardTokenHeader];
    const tokenOk = options.dashboardToken === undefined
      || tokenMatches(typeof presentedToken === 'string' ? presentedToken : undefined, options.dashboardToken);
    const auth: AuthContext = {
      kind: allowedOrigin && tokenOk ? 'dashboard' : 'system',
      tenant: service.deployment().tenant,
    };
    const responseOrigin = allowedOrigin ? requestOrigin : undefined;
    setCors(response, responseOrigin);
    if (request.url?.startsWith('/v1/mcp') || request.url?.startsWith('/v1/connections') || request.url?.startsWith('/v1/keys') || request.url?.startsWith('/v1/settings') || request.url?.startsWith('/v1/usage') || request.url?.startsWith('/v1/oauth') || request.url?.startsWith('/v1/virtual-models') || request.url?.startsWith('/v1/skills') || request.url?.startsWith('/v1/workspaces') || request.url?.startsWith('/v1/tunnels') || request.url?.startsWith('/v1/mitm') || request.url?.startsWith('/v1/proxy-pools') || request.url?.startsWith('/v1/provider-nodes') || request.url?.startsWith('/v1/observability') || request.url?.startsWith('/v1/pxpipe') || request.url?.startsWith('/v1/locale') || request.url?.startsWith('/v1/runtime') || request.url?.startsWith('/v1/fetch') || request.url?.startsWith('/v1/audio') || request.url?.startsWith('/v1/search') || request.url?.startsWith('/v1/token-saver') || request.url?.startsWith('/v1/backup') || request.url?.startsWith('/v1/translators')) response.setHeader('cache-control', 'no-store');
    /**
     * The LLM surface, counted per caller.
     *
     * Only the public routes: management calls are a person clicking, and refusing those would be the
     * dashboard breaking rather than a loop being caught.
     */
    // Generating calls only. `GET /v1/models` is part of the same surface but it is discovery, not
    // spend: throttling it breaks the startup of the agents this gateway exists to serve while bounding
    // nothing that costs money.
    if (limiter.enabled && isBillableRoute(request.method, new URL(request.url ?? '/', 'http://localhost').pathname)) {
      const now = Date.now();
      if (now - prunedAt > 60_000) {
        limiter.prune();
        prunedAt = now;
      }
      const decision = limiter.check(rateLimitCaller(request));
      if (!decision.allowed) {
        const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
        response.setHeader('retry-after', String(seconds));
        sendJson(response, 429, {
          error: {
            code: 'RATE_LIMITED',
            message: `Too many requests: the gateway allows ${decision.limit} per minute per caller. Try again in ${seconds}s. Set OMNIHILBRAS_REQUESTS_PER_MINUTE to change it, or 0 to turn the limit off.`,
            requestId,
          },
        }, responseOrigin);
        return;
      }
    }

    if ((request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH') && !isJsonRequest(request)) {
      sendJson(response, 415, { error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'JSON requests must use application/json.', requestId } }, responseOrigin);
      return;
    }
    void handleRequest(request, response, service, options, responseOrigin, auth).catch((error) => {
      sendError(response, error, isTrustedDashboard(auth));
    });
  });
}

export async function startGatewayServer(options: {
  config?: GatewayConfig;
  env?: Readonly<Record<string, string | undefined>>;
  corsOrigin?: string;
  corsOrigins?: string[];
  connectionStore?: ConnectionStore;
  apiKeyStore?: ApiKeyStore;
  healthIntervalMs?: number;
  onShutdownRequest?: () => void;
  /** Where this gateway's dashboard is, for the `/` redirect. See `GatewayServerOptions.dashboardUrl`. */
  dashboardUrl?: string;
} = {}) {
  const config = options.config ?? loadGatewayConfig(options.env);
  if (!isContainerDeployment(options.env)) assertLoopbackHost(config.host);
  // A container bind is already the operator's explicit opt-in; local mode keeps the canonical name.
  const bindHost = isContainerDeployment(options.env) ? config.host : canonicalLoopbackHost(config.host);
  const publicBaseUrl = loopbackBaseUrl(config.host, config.port);
  // A partial override is a configuration error worth refusing at startup rather than at the click:
  // the client and its registered redirect URI only make sense as a pair.
  if (config.codex.clientId || config.codex.redirectUri) {
    resolveCodexConfig({ clientId: config.codex.clientId, redirectUri: config.codex.redirectUri, publicBaseUrl });
  }
  const service = createGatewayService(config, options.env, options.connectionStore, options.apiKeyStore);
  // The documented first-run escape hatch. A container with no mounted key store otherwise has no
  // authenticated way to mint its first key; `0` deliberately opens management and inference while
  // the operator bootstraps one, and is never the default.
  if ((options.env ?? process.env).OMNIHILBRAS_REQUIRE_API_KEY?.trim() === '0') await service.setRequireApiKey(false);
  service.setHealthInterval(options.healthIntervalMs ?? config.healthIntervalMs);
  service.startTokenRenewal();
  /**
   * Minted here so the auth closure can compare against it, **published only once this process is listening**
   * (below). Writing it before a successful bind is how a gateway that lost the port race clobbered the
   * running one's token and turned every dashboard call into a 401 for as long as the winner stayed up.
   */
  const dashboardToken = createDashboardToken();
  const server = createGatewayServer(service, {
    ...(options.corsOrigin ? { corsOrigin: options.corsOrigin } : {}),
    ...(options.corsOrigins ? { corsOrigins: options.corsOrigins } : options.corsOrigin ? {} : { corsOrigins: config.corsOrigins }),
    // A coding agent's turn is a conversation, and the old 1 MB cap refused it at the edge — before
    // any provider saw it, so the failure read as "the provider failed".
    maxBodyBytes: resolveInferenceBodyBytes(options.env),
    publicBaseUrl,
    dashboardToken,
    allowNonLoopbackHost: isContainerDeployment(options.env),
    ...(options.dashboardUrl ? { dashboardUrl: options.dashboardUrl } : {}),
    ...(options.onShutdownRequest ? { onShutdownRequest: options.onShutdownRequest } : {}),
  });

  await service.loadProviderStrategies();
  await service.loadModelAliases();
  // The first sweep is delayed so a gateway that just started listening answers its first requests
  // before spending a dozen provider probes alongside them. The timer is owned by the manager, so
  // `close()` cancels it rather than leaving a probe to run against a closed service.
  service.startHealthMonitor(undefined, { delayMs: 2_000 });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(config.port, bindHost);
  });

  // The port is ours: now the token file may say which token the running gateway accepts.
  await publishDashboardToken(dashboardToken, options.env, config.port);

  return { config, server, service };
}

/**
 * The management surface: everything that is not an LLM inference call.
 *
 * ## Why this exists (1.46.0)
 *
 * `handleInferenceRoute` was the **only** consumer of `ctx.auth` in the whole route layer. It gated
 * `/v1/models` and `/v1/chat/completions` on `authorizePublicRequest`, and nothing else checked anything.
 * So the routes that mint credentials and turn the gate off sat entirely outside it. Measured against a
 * running gateway with no `Origin` and no `Authorization` — a plain local process, nothing more:
 *
 * ```
 * 200  GET  /v1/connections          → every configured connection and its endpoint
 * 201  POST /v1/keys                 → {"key":"ohk_..."}   the full secret, minted
 * 200  PUT  /v1/settings/require-api-key {"requireApiKey":false}   → the gate, switched off
 * ```
 *
 * The key it mints is accepted by the one gate that does exist, so step one alone is a full bypass of
 * the LLM surface. And step two is worse: it is permanent, and it needs no credential at all.
 *
 * `docs/SPEC-SDK.md` says "no authentication in local mode", which is a fair statement about
 * `/v1/chat/completions`. What is not fair is a gateway that has since grown an API-key system whose
 * *toggle* and *mint route* are unprotected. The key is the control; the switch that disables it was not
 * behind it.
 *
 * ## The rule
 *
 * When key enforcement is on, the management surface requires the same key the LLM surface requires. When
 * it is off — the documented local-mode default — nothing changes, because there is no key to present.
 *
 * `isTrustedDashboard` is what keeps the dashboard working: it is an allowlisted browser origin, and
 * `authorize()` returns early when enforcement is off anyway. The honest limitation is recorded rather than
 * papered over: `kind: 'dashboard'` is derived from the `Origin` **header**, which a non-browser client sets
 * freely, so a local process can claim to be the dashboard. Closing that needs a per-launch secret the
 * browser presents, which is a design change and not a patch. Until then this gate raises the bar from
 * "any local process" to "a local process that also knows the key", which is the difference between an
 * accidental postinstall script and a deliberate attacker.
 */
/**
 * Routes that require the admin key when enforcement is on.
 *
 * `/v1/web-cookie` was missing from this list at first, and the test that checks the list against the
 * router is what said so — it found a route serving a whole-account session cookie that an
 * unauthenticated local process could write. `/v1/routing` is included because it enumerates every
 * configured connection, its endpoint, and its health.
 *
 * `/v1/usage` is on the same footing as `/v1/routing` and for the same reason: a usage record names
 * providers, connections, models and latencies, which describes what this machine talks to. It holds no
 * credential and no prompt, so it is not as sensitive as `/v1/keys`.
 *
 * ## The one carve-out, and why it is safe (1.75.2)
 *
 * `/v1/oauth` is on this list, and the provider's callback lives under it — which meant the Cline
 * callback answered a browser that could not present a key with the gate's own message and no page at
 * all:
 *
 * ```
 * 401  GET /v1/oauth/cline/callback/<id>?code=…
 *      {"error":{"code":"AUTHENTICATION_FAILED","message":"This gateway requires an API key…"}}
 * ```
 *
 * The callback is the one request in the whole product that **cannot** carry an `Authorization` header:
 * it is a top-level navigation the provider sends the browser to, so the key was never on the table and
 * enforcement made the feature unreachable rather than secure. It is exempted here with the *same*
 * predicate that already exempts it from the cross-site guard, so the two exemptions cannot drift apart
 * and leave a path open to one and not the other.
 *
 * What the exemption costs, stated rather than assumed: those two GET paths are reachable by an
 * unauthenticated local process. They render an HTML status page whose only content is a short message,
 * and the callback can only act on a session this gateway minted — 256 random bits in the path for Cline,
 * 122 for Claude Code — and on a code the provider issued. The token never appears in the response and never
 * leaves the vault; the route that carries the resulting connection, `/v1/oauth/cline/session/*`, is still
 * gated, as are `/v1/oauth/cline/start` and `/v1/oauth/cline/exchange`. The predicate is GET-only and
 * path-exact, so a POST to the callback path is refused like any other management route.
 *
 * This is parity, not a new opening: with enforcement off — the documented local-mode default — these paths
 * were already reachable, because `authorize()` returns before it can refuse anything. What changed is that
 * a gateway *with* keys enforced now answers the navigation the same way a gateway without them does.
 */
const MANAGEMENT_PREFIXES = ['/metrics', '/v1/mcp', '/v1/connections', '/v1/keys', '/v1/audit', '/v1/openapi', '/v1/jobs', '/v1/oauth', '/v1/settings', '/v1/web-cookie', '/v1/routing', '/v1/usage', '/v1/spend', '/v1/guardrails', '/v1/batches', '/v1/webhooks', '/v1/cache', '/v1/rerank', '/v1/prompts', '/v1/providers', '/v1/logs', '/v1/events', '/v1/health', '/v1/system', '/v1/backup', '/v1/token-saver', '/v1/virtual-models', '/v1/skills', '/v1/workspaces', '/v1/tunnels', '/v1/mitm', '/v1/proxy-pools', '/v1/provider-nodes', '/v1/observability', '/v1/pxpipe', '/v1/locale', '/v1/audio/speech', '/v1/audio/transcriptions', '/v1/search', '/v1/runtime', '/v1/fetch', '/v1/translators', '/v1/systemone'] as const;

function isManagementPath(pathname: string) {
  return MANAGEMENT_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * What a read-only key may read.
 *
 * The exclusion list is the point: `GET /v1/keys`, `/v1/backup`, `/v1/oauth`, `/v1/mitm` and `/v1/settings`
 * are read methods that expose key prefixes, the encrypted vault, sign-in flows, the CA and gateway policy.
 * A viewer gets the observation surfaces — connections without credentials, providers, usage, logs, events,
 * health, routing, observability, token-saver, virtual models, skills, workspaces, tunnels and pool metadata —
 * and nothing that can mint, export or change a credential.
 */
const VIEWER_READ_PREFIXES = ['/metrics', '/v1/connections', '/v1/providers', '/v1/usage', '/v1/logs', '/v1/events', '/v1/health', '/v1/system', '/v1/routing', '/v1/observability', '/v1/virtual-models', '/v1/skills', '/v1/workspaces', '/v1/tunnels', '/v1/proxy-pools', '/v1/provider-nodes', '/v1/translators', '/v1/locale'] as const;

function viewerMayRead(method: string, pathname: string) {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return VIEWER_READ_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * A route allowlist confines a key **everywhere**, not only at inference dispatch.
 *
 * `allowedRoutes` is documented as "Route paths this key may call"; it used to be checked in
 * `reserveBudget` alone, which only LLM handlers reach. A key minted with
 * `allowedRoutes: ['/v1/chat/completions']` could therefore `POST /v1/keys` and receive an unrestricted
 * owner key, or `POST /v1/backup/export` and take the whole credential vault. An absent or empty list is
 * the unrestricted owner the dashboard creates, so existing keys keep working.
 */
function restrictedKeyMayManage(principal: { allowedRoutes?: string[] }, pathname: string) {
  const allowed = principal.allowedRoutes;
  if (!allowed || allowed.length === 0) return true;
  return allowed.includes(pathname);
}

async function handleRequest(request: IncomingMessage, response: ServerResponse, service: GatewayService, options: GatewayServerOptions, origin: string | undefined, auth: AuthContext) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const onResponseClose = () => {
    if (!response.writableEnded) controller.abort();
  };
  request.once('aborted', abort);
  response.once('close', onResponseClose);
  const requestUrl = new URL(request.url ?? '/', 'http://localhost');
  let requestAuth = auth;

  try {
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    // The management surface is gated here rather than in each handler, so a route added later cannot
    // forget it. `authorize()` returns immediately when enforcement is off, which is what keeps local
    // mode and every test that builds a gateway without a key store working unchanged.
    if (isManagementPath(requestUrl.pathname) && !isTrustedDashboard(auth) && !isOauthCallbackNavigation(request)) {
      try {
        const principal = await service.authorizePublicRequest(extractApiKey(request));
        if (principal?.role === 'viewer' && !viewerMayRead(request.method ?? 'GET', requestUrl.pathname)) {
          throw new ProviderError('FORBIDDEN', 'This API key is read-only.', { publicMessage: 'This API key is read-only.' });
        }
        if (principal && !restrictedKeyMayManage(principal, requestUrl.pathname)) {
          throw new ProviderError('FORBIDDEN', 'This API key is not allowed to manage the gateway.', { publicMessage: 'This API key is not allowed to manage the gateway.' });
        }
        // The routes read `auth.apiKey.workspaceId` for scope; the gate is the one place that knows
        // which key survived authentication.
        if (principal) requestAuth = { ...auth, kind: 'api-key', apiKey: principal };
      } catch (error) {
        sendError(response, error, false);
        return;
      }
    }

    // The LLM surface authenticates here rather than in its handler, so the principal is known
    // before the ambient identity for usage records is set. The handler still accepts a direct call
    // (its own gate remains), but a served request is attributed to the key that reached this line.
    if (isPublicLlmRoute(request.method, requestUrl.pathname) && !isTrustedDashboard(requestAuth)) {
      try {
        const principal = await service.authorizePublicRequest(extractApiKey(request));
        /**
         * A read-only key reads. It does not spend: inference, images, video, embeddings and count_tokens
         * all reach a provider and cost money, and the viewer check used to exist only inside the
         * management branch, so a viewer key could run paid turns all day. `GET /v1/models` stays open
         * because discovery is not spend and an agent needs it to start.
         */
        if (principal?.role === 'viewer' && !(request.method === 'GET' && requestUrl.pathname === '/v1/models')) {
          throw new ProviderError('FORBIDDEN', 'This API key is read-only.', { publicMessage: 'This API key is read-only.' });
        }
        if (principal) requestAuth = { ...requestAuth, kind: 'api-key', apiKey: principal };
      } catch (error) {
        sendError(response, error, false);
        return;
      }
    }

    const ctx: RouteContext = {
      request,
      response,
      url: requestUrl,
      service,
      options,
      origin,
      signal: controller.signal,
      auth: requestAuth,
    };

    // The ambient identity for everything this request writes. Set once, after the gate has decided
    // which key survived, so a usage record cannot attribute itself to a key that was refused, and a
    // stream cannot inherit the principal of the request that happened to run beside it.
    await runWithPrincipal(principalFromAuth(requestAuth), async () => {
      // Fast path for the LLM surface. The 23 handlers before `handleInferenceRoute` all decline these paths;
      // trying each one costs time that shows up at high concurrency (measured at 400 clients: p50 979 ms with
      // the full loop, 748 ms going straight to inference). `handleInferenceRoute` carries its own auth gate
      // for exactly these paths, so skipping the loop skips no check. The ordered list above remains the single
      // source of truth for what the gateway serves and what the spec/test guards inspect; this is a dispatch
      // shortcut for paths that list ends with, not a second route table.
      if (isPublicLlmRoute(request.method, ctx.url.pathname) && !isVideoRoute(request.method, ctx.url.pathname)) {
        await handleInferenceRoute(ctx);
        return;
      }

      for (const route of routes) {
        if (await route(ctx)) return;
      }

      sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Route not found.', requestId: requestIdOf(request) } }, origin);
    });
  } finally {
    request.off('aborted', abort);
    response.off('close', onResponseClose);
    if (isManagementPath(requestUrl.pathname) && request.method !== 'GET' && request.method !== 'HEAD' && !isOauthCallbackNavigation(request)) {
      const actor = requestAuth.apiKey ? `key:${requestAuth.apiKey.id}` : requestAuth.kind === 'dashboard' ? 'dashboard' : 'system';
      await service.recordAudit({
        actor,
        action: request.method ?? 'UNKNOWN',
        target: requestUrl.pathname,
        outcome: response.statusCode,
        requestId: requestIdOf(request),
      }).catch(() => undefined);
    }
  }
}
