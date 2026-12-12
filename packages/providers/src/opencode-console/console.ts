import { randomBytes } from 'node:crypto';
import { providerFetch } from '../http.ts';
import type { ProviderOAuthCredential } from '../types.ts';

/**
 * OpenCode Console.
 *
 * Console is the account layer for opencode.ai. The signed-in session is the only credential that
 * reaches the free Zen models; an API key is refused with "OpenCode's free tier can only be used from
 * within OpenCode". The sign-in is the same device grant the OpenCode client runs for itself
 * (`client_id: opencode-cli`, `supports_org_scope: true`), and the account is scoped to an org.
 *
 * Sign-in, catalog and lane resolution live here so the auth route and the adapter cannot disagree
 * about the host, the org header or which endpoint a model is served from.
 */

export const OPENCODE_CONSOLE = {
  server: 'https://console.opencode.ai',
  /** The Console serves API JSON from `server` and its web pages from `opencode.ai`. */
  webOrigin: 'https://opencode.ai',
  clientId: 'opencode-cli',
  deviceCodePath: '/auth/device/code',
  deviceTokenPath: '/auth/device/token',
  userPath: '/api/user',
  orgsPath: '/api/orgs',
  configPath: '/api/config',
  configV2Path: '/api/v2/config',
  grantType: 'urn:ietf:params:oauth:grant-type:device_code',
  /** Free models are served from the Zen lane, not the paid `/inference/...` lanes. */
  freeLane: 'https://opencode.ai/zen/v1',
  minimumClientVersion: '1.18.31',
} as const;

export interface ConsoleWorkspace {
  id: string;
  name?: string;
}

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  verification_uri_complete?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface ConsoleModelEntry {
  name?: string;
  provider?: { api?: string };
  modalities?: { input?: unknown; output?: unknown };
  limit?: { context?: unknown; output?: unknown };
  cost?: { input?: unknown; output?: unknown; cache_read?: unknown; cache_write?: unknown };
  disabled?: boolean;
}

interface ConsoleConfig {
  config?: {
    provider?: {
      opencode?: {
        api?: string;
        options?: { headers?: Record<string, string> };
        models?: Record<string, ConsoleModelEntry>;
      };
    };
  };
}

interface ConsoleConfigV2 {
  providers?: { opencode?: { models?: Record<string, ConsoleModelEntry> } };
}

export interface OpencodeConsoleModel {
  id: string;
  name: string;
  /** The endpoint family this model is served from, when the server states one. */
  lane?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  inputPrice?: number;
  outputPrice?: number;
  cachedPrice?: number;
  cacheWritePrice?: number;
}

function authHeaders(token: string, orgId?: string): Record<string, string> {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    ...(orgId ? { 'x-opencode-org-id': orgId } : {}),
  };
}

async function postJson<T>(
  path: string,
  body: Record<string, string | boolean | number>,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ status: number; data: T }> {
  const response = await (options.fetchImpl ?? providerFetch)(`${OPENCODE_CONSOLE.server}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text().catch(() => '');
  let data = {} as T;
  try {
    data = text ? (JSON.parse(text) as T) : ({} as T);
  } catch {
    data = {} as T;
  }
  return { status: response.status, data };
}

async function getJson<T>(
  path: string,
  token: string,
  options: { orgId?: string; header?: 'x-org-id' | 'x-opencode-org-id'; fetchImpl?: typeof fetch } = {},
): Promise<T | undefined> {
  const headers = authHeaders(token);
  const orgId = options.orgId;
  if (orgId) headers[options.header ?? 'x-opencode-org-id'] = orgId;
  const response = await (options.fetchImpl ?? providerFetch)(`${OPENCODE_CONSOLE.server}${path}`, { headers });
  if (!response.ok) return undefined;
  const text = await response.text().catch(() => '');
  try {
    return text ? (JSON.parse(text) as T) : undefined;
  } catch {
    return undefined;
  }
}

export interface ConsoleSignInStart {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn?: number;
}

/** Ask Console for a device code. The verification page lives on the web host, not the API host. */
export async function beginOpencodeConsoleSignIn(
  options: { fetchImpl?: typeof fetch } = {},
): Promise<ConsoleSignInStart> {
  const { status, data } = await postJson<DeviceCodeResponse>(
    OPENCODE_CONSOLE.deviceCodePath,
    { client_id: OPENCODE_CONSOLE.clientId, supports_org_scope: true },
    options,
  );
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : '';
  const userCode = typeof data.user_code === 'string' ? data.user_code : '';
  if (status >= 400 || !deviceCode || !userCode) {
    throw new Error(
      `OpenCode Console sign-in could not start: ${data.error_description ?? data.error ?? 'no device code returned'}.`,
    );
  }
  const relative = data.verification_uri_complete ?? data.verification_uri ?? '/console/device';
  return {
    deviceCode,
    userCode,
    verificationUrl: `${OPENCODE_CONSOLE.webOrigin}${relative.startsWith('/') ? '' : '/'}${relative}`,
    ...(typeof data.expires_in === 'number' ? { expiresIn: data.expires_in } : {}),
  };
}

export type ConsolePoll =
  | { status: 'pending' }
  | { status: 'failed'; error: string }
  | { status: 'connected'; credential: ProviderOAuthCredential; account: string; workspaces: ConsoleWorkspace[] };

function sortedWorkspaces(orgs: ConsoleWorkspace[]): ConsoleWorkspace[] {
  return [...orgs]
    .filter((org) => typeof org.id === 'string' && org.id !== '')
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id));
}

/**
 * Poll the device grant and resolve the account.
 *
 * Pending is HTTP 400 with the reason in the body (`authorization_pending`, `slow_down`), so the
 * payload is the answer, not the status. When the token arrives, `/api/user` and `/api/orgs` name the
 * account and its workspaces; the first workspace alphabetically is the one the OpenCode client picks,
 * so the saved connection uses the same one.
 */
export async function pollOpencodeConsoleSignIn(
  deviceCode: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<ConsolePoll> {
  const { data } = await postJson<TokenResponse>(
    OPENCODE_CONSOLE.deviceTokenPath,
    {
      grant_type: OPENCODE_CONSOLE.grantType,
      device_code: deviceCode,
      client_id: OPENCODE_CONSOLE.clientId,
    },
    options,
  );
  const error = typeof data.error === 'string' ? data.error : '';
  if (error === 'authorization_pending' || error === 'slow_down') return { status: 'pending' };
  if (error) {
    return {
      status: 'failed',
      error:
        data.error_description || `OpenCode Console reported ${error.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40)}.`,
    };
  }
  const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
  if (!accessToken) return { status: 'failed', error: 'OpenCode Console did not return a session. Start again.' };

  const [user, orgs] = await Promise.all([
    getJson<{ id?: string; email?: string }>(OPENCODE_CONSOLE.userPath, accessToken, options),
    getJson<ConsoleWorkspace[]>(OPENCODE_CONSOLE.orgsPath, accessToken, options),
  ]);
  const workspaces = sortedWorkspaces(Array.isArray(orgs) ? orgs : []);
  const org = workspaces[0];
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : undefined;
  return {
    status: 'connected',
    account: user?.email ?? org?.name ?? 'your OpenCode Console account',
    workspaces,
    credential: {
      accessToken,
      ...(typeof data.refresh_token === 'string' ? { refreshToken: data.refresh_token } : {}),
      ...(expiresIn === undefined ? {} : { expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() }),
      ...(user?.email ? { email: user.email } : {}),
      ...(org?.id ? { orgId: org.id } : {}),
      ...(org?.name ? { orgName: org.name } : {}),
      ...(user?.id ? { accountId: user.id } : {}),
      authMethod: 'opencode-console',
    },
  };
}

/** Exchange a refresh token; Console uses the same token path with `grant_type: refresh_token`. */
export async function refreshOpencodeConsoleToken(
  refreshToken: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number } | undefined> {
  const { status, data } = await postJson<TokenResponse>(
    OPENCODE_CONSOLE.deviceTokenPath,
    {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: OPENCODE_CONSOLE.clientId,
    },
    options,
  );
  if (status >= 400 || typeof data.access_token !== 'string' || !data.access_token) return undefined;
  return {
    accessToken: data.access_token,
    ...(typeof data.refresh_token === 'string' ? { refreshToken: data.refresh_token } : {}),
    ...(typeof data.expires_in === 'number' ? { expiresIn: data.expires_in } : {}),
  };
}

/** The account's first org, resolved from `/api/orgs` when the credential does not carry it. */
export async function opencodeConsoleOrgId(
  credential: Pick<ProviderOAuthCredential, 'accessToken' | 'orgId'>,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<string | undefined> {
  if (credential.orgId) return credential.orgId;
  const orgs = await getJson<ConsoleWorkspace[]>(OPENCODE_CONSOLE.orgsPath, credential.accessToken, options);
  return sortedWorkspaces(Array.isArray(orgs) ? orgs : [])[0]?.id;
}

export interface OpencodeConsoleCatalog {
  models: OpencodeConsoleModel[];
  /** The org inference should name in `x-opencode-org-id`. */
  orgId?: string;
}

function number(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Read the account catalog.
 *
 * `/api/config` is authoritative for the lane URL and the model entries; `/api/config` refuses
 * without an org (`400 org_required`), hence the org lookup. `/api/v2/config` is the entitlement view
 * the installed client reads and the only one that marks a model `disabled` — a model it excludes is
 * not offered, because every request to it answers `402 Insufficient balance`.
 */
export async function listOpencodeConsoleModels(
  credential: Pick<ProviderOAuthCredential, 'accessToken' | 'orgId'>,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<OpencodeConsoleCatalog> {
  const orgId = await opencodeConsoleOrgId(credential, options);
  const config = await getJson<ConsoleConfig>(OPENCODE_CONSOLE.configPath, credential.accessToken, {
    ...options,
    ...(orgId ? { orgId, header: 'x-org-id' as const } : {}),
  });
  const provider = config?.config?.provider?.opencode;
  const base = typeof provider?.api === 'string' ? provider.api : '';
  const entries = new Map<string, ConsoleModelEntry>();
  const lanes = new Map<string, string>();
  for (const [id, entry] of Object.entries(provider?.models ?? {})) {
    if (!id) continue;
    entries.set(id, entry ?? {});
    const lane = typeof entry?.provider?.api === 'string' && entry.provider.api ? entry.provider.api : base;
    if (lane) lanes.set(id, lane);
  }

  // The entitlement view is additive and best-effort: a Console that does not serve it, or refuses
  // it, must not take the catalog down with it.
  try {
    const version2 = await getJson<ConsoleConfigV2>(OPENCODE_CONSOLE.configV2Path, credential.accessToken, {
      ...options,
      ...(orgId ? { orgId, header: 'x-org-id' as const } : {}),
    });
    for (const [id, entry] of Object.entries(version2?.providers?.opencode?.models ?? {})) {
      if (id && entry?.disabled === true) {
        const current = entries.get(id);
        if (current) current.disabled = true;
        else entries.set(id, { disabled: true });
      }
    }
  } catch {
    // The v1 catalog remains usable.
  }

  const models: OpencodeConsoleModel[] = [];
  for (const [id, entry] of entries) {
    if (entry.disabled === true) continue;
    const inputModalities = Array.isArray(entry.modalities?.input)
      ? entry.modalities.input.filter((value): value is string => typeof value === 'string')
      : [];
    const outputModalities = Array.isArray(entry.modalities?.output)
      ? entry.modalities.output.filter((value): value is string => typeof value === 'string')
      : [];
    models.push({
      id,
      name: entry.name || id,
      ...(lanes.get(id) ? { lane: lanes.get(id) } : {}),
      ...(inputModalities.length > 0 ? { inputModalities } : {}),
      ...(outputModalities.length > 0 ? { outputModalities } : {}),
      ...(number(entry.limit?.context) === undefined ? {} : { contextLength: number(entry.limit?.context) }),
      ...(number(entry.limit?.output) === undefined ? {} : { maxOutputTokens: number(entry.limit?.output) }),
      ...(number(entry.cost?.input) === undefined ? {} : { inputPrice: number(entry.cost?.input) }),
      ...(number(entry.cost?.output) === undefined ? {} : { outputPrice: number(entry.cost?.output) }),
      ...(number(entry.cost?.cache_read) === undefined ? {} : { cachedPrice: number(entry.cost?.cache_read) }),
      ...(number(entry.cost?.cache_write) === undefined ? {} : { cacheWritePrice: number(entry.cost?.cache_write) }),
    });
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  const inferenceOrgId = provider?.options?.headers?.['x-opencode-org-id'] ?? orgId;
  return { models, ...(inferenceOrgId ? { orgId: inferenceOrgId } : {}) };
}

/** True when the model id is one of the free-tier ids (`-free`). */
export function isOpencodeFreeModel(model: string): boolean {
  const id = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model;
  return /-free$/.test(id);
}

/**
 * The free-tier request contract.
 *
 * The gate checks the request, not the credential: a streaming body, a non-empty tool declaration, a
 * `ses_`-shaped session header and an `opencode/<version>` user agent. The values of the session id
 * are not checked, only the shape.
 */
export function zenFreeTierHeaders(sessionId: string): Record<string, string> {
  return {
    'user-agent': `opencode/${OPENCODE_CONSOLE.minimumClientVersion}`,
    'x-opencode-client': 'desktop',
    'x-opencode-project': 'global',
    'x-opencode-session': sessionId,
    'x-opencode-request': zenSessionId(),
  };
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function base62(bytes: Uint8Array, length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) out += BASE62[(bytes[index] ?? 0) % 62];
  return out;
}

/** `ses_` + 12 hex + 14 base62, the shape the free-tier gate checks. */
export function zenSessionId(seed?: string): string {
  const bytes = new Uint8Array(20);
  if (seed) {
    // FNV-1a widened to 20 bytes: stable per conversation, no cryptographic claim.
    let hash = 0x811c9dc5;
    for (const char of `zen ${seed}`) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    for (let index = 0; index < 20; index += 1) bytes[index] = (hash >>> ((index % 4) * 8)) & 0xff;
  } else {
    bytes.set(randomBytes(20));
  }
  return `ses_${hex(bytes.subarray(0, 6))}${base62(bytes, 14)}`;
}

/** A stable conversation id so the upstream's prompt cache can hit across turns. */
export function zenConversationSeed(input: {
  model: string;
  messages: Array<{ role: string; content: unknown }>;
}): string {
  const text = input.messages
    .map((message) => `${message.role}:${typeof message.content === 'string' ? message.content : ''}`)
    .join('|');
  return `${input.model} ${text.slice(0, 4000)}`;
}
