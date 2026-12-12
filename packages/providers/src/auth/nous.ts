import type { ProviderOAuthCredential } from '../types.ts';

/**
 * Nous Portal sign-in.
 *
 * The free Portal account uses an OAuth device code (public client `hermes-cli`) and exchanges that
 * token for a short-lived inference agent key. Inference accepts either the agent key or the access
 * token; the refresh token keeps both renewable.
 */
export const NOUS_PORTAL = 'https://portal.nousresearch.com';
export const NOUS_CLIENT_ID = 'hermes-cli';
export const NOUS_SCOPE = 'inference:invoke inference:mint_agent_key';
export const NOUS_INFERENCE_BASE = 'https://inference-api.nousresearch.com/v1';

interface FetchOptions {
  fetchImpl?: typeof fetch;
}

async function postForm(
  url: string,
  body: URLSearchParams,
  fetchImpl: typeof fetch,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...headers },
    body: body.toString(),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { error: 'invalid_response', error_description: text.slice(0, 200) };
  }
  return { status: response.status, body: parsed };
}

export interface NousDeviceSignIn {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn?: number;
  interval?: number;
}

export async function beginNousDeviceSignIn(options: FetchOptions = {}): Promise<NousDeviceSignIn> {
  const { status, body } = await postForm(
    `${NOUS_PORTAL}/api/oauth/device/code`,
    new URLSearchParams({ client_id: NOUS_CLIENT_ID, scope: NOUS_SCOPE }),
    options.fetchImpl ?? fetch,
  );
  const deviceCode = typeof body.device_code === 'string' ? body.device_code : '';
  const userCode = typeof body.user_code === 'string' ? body.user_code : '';
  const verificationUrl =
    (typeof body.verification_uri_complete === 'string' && body.verification_uri_complete) ||
    (typeof body.verification_uri === 'string' && body.verification_uri) ||
    '';
  if (status >= 400 || !deviceCode || !userCode || !verificationUrl) {
    throw new Error(`Nous device-code request failed (${status}): ${JSON.stringify(body).slice(0, 300)}`);
  }
  return {
    deviceCode,
    userCode,
    verificationUrl,
    ...(typeof body.expires_in === 'number' ? { expiresIn: body.expires_in } : {}),
    ...(typeof body.interval === 'number' ? { interval: body.interval } : {}),
  };
}

export type NousPollResult =
  | { status: 'pending' }
  | { status: 'expired'; error: string }
  | { status: 'failed'; error: string }
  | {
      status: 'connected';
      accessToken: string;
      refreshToken?: string;
      expiresAt?: string;
      agentKey?: string;
      planType?: string;
    };

async function mintAgentKey(
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<{ agentKey?: string; expiresAt?: string }> {
  try {
    const response = await fetchImpl(`${NOUS_PORTAL}/api/oauth/agent-key`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ min_ttl_seconds: 7200 }),
    });
    if (!response.ok) return {};
    const data = (await response.json()) as { api_key?: unknown; expires_at?: unknown };
    return {
      ...(typeof data.api_key === 'string' && data.api_key ? { agentKey: data.api_key } : {}),
      ...(typeof data.expires_at === 'string' && data.expires_at ? { expiresAt: data.expires_at } : {}),
    };
  } catch {
    return {};
  }
}

export async function pollNousDeviceSignIn(deviceCode: string, options: FetchOptions = {}): Promise<NousPollResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { status, body } = await postForm(
    `${NOUS_PORTAL}/api/oauth/token`,
    new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: NOUS_CLIENT_ID,
      device_code: deviceCode,
    }),
    fetchImpl,
  );
  const error = typeof body.error === 'string' ? body.error : '';
  if (error === 'authorization_pending' || error === 'slow_down') return { status: 'pending' };
  if (error === 'expired_token') return { status: 'expired', error: 'The Nous device code expired.' };
  const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
  if (status >= 400 || !accessToken) {
    return {
      status: 'failed',
      error:
        (typeof body.error_description === 'string' && body.error_description) ||
        (typeof body.error === 'string' && body.error) ||
        `Nous returned ${status}.`,
    };
  }
  const minted = await mintAgentKey(accessToken, fetchImpl);
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : undefined;
  return {
    status: 'connected',
    accessToken,
    ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {}),
    ...(minted.expiresAt
      ? { expiresAt: minted.expiresAt }
      : expiresIn === undefined
        ? {}
        : { expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() }),
    ...(minted.agentKey ? { agentKey: minted.agentKey } : {}),
  };
}

export async function refreshNousCredential(
  credential: ProviderOAuthCredential,
  options: FetchOptions = {},
): Promise<ProviderOAuthCredential | undefined> {
  if (!credential.refreshToken) return undefined;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const { status, body } = await postForm(
      `${NOUS_PORTAL}/api/oauth/token`,
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: credential.refreshToken,
        client_id: NOUS_CLIENT_ID,
      }),
      fetchImpl,
      { 'x-nous-refresh-token': credential.refreshToken },
    );
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    if (status >= 400 || !accessToken) return undefined;
    const minted = await mintAgentKey(accessToken, fetchImpl);
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : undefined;
    return {
      ...credential,
      accessToken: minted.agentKey ?? accessToken,
      refreshToken:
        typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : credential.refreshToken,
      ...(minted.expiresAt
        ? { expiresAt: minted.expiresAt }
        : expiresIn === undefined
          ? {}
          : { expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() }),
    };
  } catch {
    return undefined;
  }
}
