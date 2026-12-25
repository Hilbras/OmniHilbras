import type {
  GatewayConnection,
  GatewayConnectionValidation,
  GatewayProviderHealth,
  GatewayResilience,
  OpenRouterConnectionInput,
} from './core.ts';
import { type GatewayProviderStrategy, requestJson } from './core.ts';

export async function listGatewayConnections(signal?: AbortSignal, options: { meta?: boolean } = {}) {
  const query = options.meta ? '?meta=1' : '';
  const body = await requestJson<{ object: 'list'; data: GatewayConnection[] }>(`/v1/connections${query}`, {
    signal,
  });
  return body.data;
}

/**
 * Health for one provider.
 *
 * Not a filter over `/health`: that endpoint probes every active adapter, so asking it about
 * a single card meant waiting for the whole registry. A dashboard card shows one provider, so
 * it asks about one provider.
 */
/**
 * Probes **one saved connection** with its own stored credential.
 *
 * `/v1/health/:providerId` answers about a provider, and a provider with several accounts has no
 * single answer — the resolver picks the first — so "Test provider" on the second row used to test
 * the first account. A row calls this and tests itself.
 */
export async function probeGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{
    providerId: string;
    valid: boolean;
    checkedAt: string;
    latencyMs?: number;
    /** The provider's own sentence when the credential was refused. */
    message?: string;
    error?: string;
    providerCode?: string;
    hint?: string;
    retryAfterMs?: number;
  }>(`/v1/connections/${encodeURIComponent(connectionId)}/probe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    ...(signal ? { signal } : {}),
  });
}

export type GatewayProbeResult = {
  connectionId: string;
  providerId: string;
  valid: boolean;
  checkedAt: string;
  latencyMs: number;
  models?: number;
  error?: string;
  message?: string;
  providerCode?: string;
  hint?: string;
  retryAfterMs?: number;
};

/**
 * Probes every saved connection in parallel on the gateway (eight at a time).
 *
 * Test all used to read `/health`, which carries no probes, so it reported "0 of 0" without
 * testing anything. One request now returns one result per account, and a slow provider no longer
 * sits in front of the others.
 */
export async function probeAllGatewayConnections(signal?: AbortSignal) {
  return requestJson<{ results: GatewayProbeResult[] }>('/v1/connections/probe-all', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    ...(signal ? { signal } : {}),
  });
}

export async function getGatewayProviderHealth(providerId: string, signal?: AbortSignal, force = false) {
  const query = force ? '?force=1' : '';
  const body = await requestJson<{ provider: GatewayProviderHealth }>(
    `/v1/health/${encodeURIComponent(providerId)}${query}`,
    { signal },
  );
  return body.provider;
}

/**
 * The OpenCode runtime: whether the server is here, and whether it answers.
 *
 * `opencode-console`'s free models are served only through that server, so "not installed" is the
 * reason a free model refuses on a device that has never seen OpenCode — which is why this is a fact
 * the provider page reads rather than something a user is expected to know.
 */
export type GatewayOpencodeRuntime = {
  installed: boolean;
  path?: string;
  serviceRunning: boolean;
  serviceUrl?: string;
  version?: string;
  installPath: string;
  install?: { version?: string; reportedVersion?: string; installedAt?: string };
  installedVersion?: string;
  /** Something answers on the service's port that the gateway did not start, so starting one cannot work. */
  portOccupied?: boolean;
  /** The gateway's own words for why nothing will start. Absent when there is nothing to explain. */
  message?: string;
};

export async function getOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode', { signal });
}

export async function installOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode/install', { method: 'POST', signal });
}

export async function startOpencodeRuntime(signal?: AbortSignal) {
  return requestJson<GatewayOpencodeRuntime>('/v1/runtime/opencode/start', { method: 'POST', signal });
}

/**
 * Asks the gateway to stop, for the update notice's manual path: copy the install command, stop the server,
 * run the command in a terminal, start again.
 *
 * It resolves only after the gateway has answered `{"stopping": true}` — the answer is sent *before* the stop
 * begins, so a `503 SHUTDOWN_UNAVAILABLE` (a gateway with no shutdown hook) is distinguishable from a stop
 * that is actually happening. The connection then drops, which is why callers must treat a failure *after*
 * this resolves as the server going away rather than as the request failing.
 */
export async function shutdownGateway(signal?: AbortSignal) {
  return requestJson<{ stopping: boolean }>('/v1/system/shutdown', { method: 'POST', signal });
}

/**
 * Asks the gateway to check a candidate key for **any** provider.
 *
 * This used to be `checkOpenRouterConnection`, and it posted to a hardcoded
 * `/v1/connections/openrouter/check` while the save beside it was already generic
 * (`putGatewayConnection(providerId, …)`). Two spellings of one decision, and the consequence was not
 * cosmetic: the dashboard could only test an OpenRouter key, because it had no way to name a different
 * provider — even though the gateway has served `POST /v1/connections/:providerId/check` for every
 * provider since the duplicate route was deleted.
 *
 * `endpoint` is passed when the card has one, because a self-hosted or proxied provider is checked
 * against the address it will actually be saved with. The gateway puts it through the same address
 * check a saved connection gets.
 */
export function checkConnectionCredential(
  providerId: string,
  input: { apiKey: string; endpoint?: string },
  signal?: AbortSignal,
) {
  return requestJson<GatewayConnectionValidation>(`/v1/connections/${encodeURIComponent(providerId)}/check`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: input.apiKey, ...(input.endpoint ? { endpoint: input.endpoint } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

/**
 * A connection to save: **a key, or no credential at all — never an empty string.**
 *
 * This was `{ apiKey: string; ... }`, and that one required field is why two shipped defects existed. A
 * caller with no key to send had to invent one, so `ProvidersPage` sent `apiKey: ''` — which the gateway
 * refuses — under a comment asserting that the gateway "stores nothing secret for it", and
 * `ProviderDetailPage` threw before asking at all. Ollama, the only `auth: 'No key'` card, could not be
 * connected from either page.
 *
 * As a union there is no third option to reach for: a caller that cannot produce a key must say
 * `credential: 'none'` out loud, and `pnpm typecheck` is what makes it do so.
 */
export type GatewayConnectionInput = {
  /**
   * The connection to write. Naming an existing row updates it; naming a new one inserts it. Omitting
   * it lets the gateway mint an id, which is what the first save for a provider does. The pages pass
   * an explicit id whenever the save is an edit or the provider already has an account.
   */
  id?: string;
  name?: string;
  endpoint: string;
  priority?: number;
  proxyPool?: string;
  quotaTier?: 'paid' | 'cheap' | 'free';
  modelPolicy?: 'free' | 'all';
} & ({ apiKey: string; credential?: never } | { credential: 'none'; apiKey?: never });

/**
 * Saves any OpenAI-compatible provider by id. The gateway builds an adapter for
 * the endpoint on demand, so a provider needs no code change to be connectable.
 */
export function putGatewayConnection(providerId: string, input: GatewayConnectionInput, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection; duplicate?: 'identical' | 'updated' }>(
    `/v1/connections/${encodeURIComponent(providerId)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/**
 * The same save, reporting whether the credential was already saved.
 *
 * `identical` wrote nothing — the key is already an account, and the caller should say which one
 * instead of implying it added a twin. `updated` renewed that account's credential in place.
 */
export async function saveGatewayConnectionDetailed(
  providerId: string,
  input: GatewayConnectionInput,
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection; duplicate?: 'identical' | 'updated' }>(
    `/v1/connections/${encodeURIComponent(providerId)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
}

export function saveOpenRouterConnection(input: OpenRouterConnectionInput, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>('/v1/connections/openrouter', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Big enough that a reasoning model finishes thinking and still answers.
 *
 * A small probe starves the answer: reasoning models spend their budget on
 * chain-of-thought first, so a tiny limit yields `finish_reason: length` with no
 * content at all and the model looks broken. Cost is bounded by what a model
 * actually generates, not by this cap, and a model that answers in five tokens
 * still costs five tokens.
 */

export function addGatewayConnectionModels(connectionId: string, modelIds: string[], signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/models`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelIds }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Forgets model ids this gateway added to a connection.
 *
 * The inverse of the call above, and the pair the add-model control needs: an id typed by hand was permanent,
 * because the route that writes one refuses an empty list. An empty array means "every model I added" — the
 * provider's own catalog is never touched, which is why this cannot clear a connection's whole list.
 *
 * The body and its media type are explicit rather than going through the client's write path, which covers
 * POST, PUT and PATCH: a DELETE with a body is legal, and the gateway parses one, but it is not the shape that
 * path was written for.
 */
export function removeGatewayConnectionModels(connectionId: string, modelIds: string[], signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/models`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelIds }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

/**
 * Ask the provider what models this connection can serve right now, and save the answer.
 *
 * A card's model list is what the provider said when the connection was saved, so it goes stale
 * whenever a provider adds or retires a model. This is the only way to find out — there is no
 * local list to re-read.
 */
export function refreshGatewayConnectionModels(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/models/refresh`,
    {
      // The JSON media type is required even though this call has nothing to say: the gateway
      // refuses a JSON-routed POST without it, so omitting the header answered 415 and the button
      // looked broken rather than mis-declared.
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/** How a provider's connections share traffic. `priority` is the default; `round-robin` takes turns across them. */
/** How a provider's connections share traffic: `fastest` orders same-priority accounts by measured round trip. */

export function updateGatewayProviderStrategy(
  providerId: string,
  strategy: GatewayProviderStrategy,
  signal?: AbortSignal,
) {
  return requestJson<{ providerId: string; strategy: GatewayProviderStrategy }>(
    `/v1/providers/${encodeURIComponent(providerId)}/strategy`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ strategy }),
      ...(signal ? { signal } : {}),
    },
  );
}

/**
 * Records who owns a connection and what it is for.
 *
 * A `PUT` on the connection itself rather than a side endpoint: responsibility is part of the record,
 * and a second table for it would have to be kept in step with the first.
 */
/**
 * Pauses or resumes one account.
 *
 * Its own call rather than a full connection PUT: that route re-validates the credential and re-reads
 * the catalog, and a switch must not spend a provider request to flip.
 */
export function setGatewayConnectionEnabled(connectionId: string, enabled: boolean, signal?: AbortSignal) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/connections/${encodeURIComponent(connectionId)}/enabled`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}

export function saveGatewayConnectionResponsibility(
  connectionId: string,
  responsibility: { owner?: string; purpose?: string },
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/responsibility`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(responsibility),
      ...(signal ? { signal } : {}),
    },
  );
}

export function updateGatewayConnectionResilience(
  connectionId: string,
  resilience: Partial<GatewayResilience>,
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(
    `/v1/connections/${encodeURIComponent(connectionId)}/resilience`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(resilience),
      ...(signal ? { signal } : {}),
    },
  ).then((body) => body.connection);
}

/**
 * One recorded request, as `GET /v1/usage` returns it.
 *
 * **`providerId` and `connectionId` are optional**, because a request can end before any route is tried: a
 * client that disconnects during startup, or a request nothing could serve. The page shows those as
 * unattributed rather than inventing a provider name — a request log that puts a provider on a request that
 * provider never saw is the one thing a usage page must not do.
 */
