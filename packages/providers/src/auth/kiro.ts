import { providerFetch } from '../http.ts';
import type { ProviderOAuthCredential } from '../types.ts';

/**
 * Kiro sign-in and identity.
 *
 * Kiro is an AWS IAM Identity Center OIDC device flow plus a CodeWhisperer profile. The profile ARN
 * is the part the token response usually omits: every account-bound inference surface needs it, so a
 * sign-in that only stored the access token looks healthy and then fails with 403 "bearer token
 * invalid". `listKiroProfiles` resolves it before the connection is saved.
 *
 * Inference lives in `kiro/`, not here.
 */
export const KIRO = {
  region: 'us-east-1',
  clientName: 'kiro-oauth-client',
  clientType: 'public',
  scopes: ['codewhisperer:completions', 'codewhisperer:analysis', 'codewhisperer:conversations'],
  grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
  // One `6` more than the first v5 constant; this is the value the reference implementation uses.
  issuerUrl: 'https://identitycenter.amazonaws.com/ssoins-722374e8c3c8e6c6',
  startUrl: 'https://view.awsapps.com/start',
  socialAuthBase: 'https://prod.us-east-1.auth.desktop.kiro.dev',
  codewhisperer: 'https://codewhisperer.us-east-1.amazonaws.com',
  q: 'https://q.us-east-1.amazonaws.com',
} as const;

/**
 * Shared fallback profiles. They belong to the public Builder ID and social applications, so they are
 * only valid for those auth methods: an API key, an IAM Identity Center token or an external IdP
 * token presented with one of these ARNs is rejected with 403 "bearer token invalid".
 */
export const KIRO_DEFAULT_PROFILE_ARNS = {
  'builder-id': 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX',
  social: 'arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK',
} as const;

export function resolveDefaultProfileArn(authMethod: string | undefined): string {
  return authMethod === 'google' || authMethod === 'github'
    ? KIRO_DEFAULT_PROFILE_ARNS.social
    : KIRO_DEFAULT_PROFILE_ARNS['builder-id'];
}

export function isAccountBoundAuth(authMethod: string | undefined): boolean {
  return authMethod === 'api_key' || authMethod === 'idc' || authMethod === 'external_idp';
}

const AWS_REGION = /^[a-z]{2}-[a-z]+-\d{1,2}$/;

export function assertKiroRegion(region: string): string {
  if (!AWS_REGION.test(region)) throw new Error(`Invalid AWS region: ${region}`);
  return region;
}

function oidcBase(region: string): string {
  return `https://oidc.${assertKiroRegion(region)}.amazonaws.com`;
}

export function isKiroStartUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return host === 'awsapps.com' || host.endsWith('.awsapps.com');
}

type FetchImpl = typeof fetch;
type Json = Record<string, unknown>;

async function postJson<T extends Json>(
  url: string,
  body: Json,
  doFetch: FetchImpl,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; data: T }> {
  const response = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  try {
    return { status: response.status, data: (text ? JSON.parse(text) : {}) as T };
  } catch {
    return {
      status: response.status,
      data: { error: 'invalid_response', error_description: text.slice(0, 200) } as unknown as T,
    };
  }
}

export async function registerKiroClient(
  options: { fetchImpl?: FetchImpl; region?: string } = {},
): Promise<{ clientId: string; clientSecret: string }> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { data } = await postJson<Json>(
    `${oidcBase(options.region ?? KIRO.region)}/client/register`,
    {
      clientName: KIRO.clientName,
      clientType: KIRO.clientType,
      scopes: [...KIRO.scopes],
      grantTypes: [...KIRO.grantTypes],
      issuerUrl: KIRO.issuerUrl,
    },
    doFetch,
  );
  const clientId = typeof data.clientId === 'string' ? data.clientId : '';
  const clientSecret = typeof data.clientSecret === 'string' ? data.clientSecret : '';
  if (!clientId || !clientSecret) {
    throw new Error('AWS did not return a client registration for Kiro. Try again in a moment.');
  }
  return { clientId, clientSecret };
}

export type KiroDeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  intervalSeconds: number;
  expiresIn?: number;
  clientId: string;
  clientSecret: string;
  startUrl: string;
  region: string;
};

export async function beginKiroSignIn(
  startUrl: string = KIRO.startUrl,
  options: { fetchImpl?: FetchImpl; region?: string } = {},
): Promise<KiroDeviceAuthorization> {
  if (!isKiroStartUrl(startUrl)) {
    throw new Error(
      'That start URL is not an AWS IAM Identity Center URL. It should look like https://your-org.awsapps.com/start.',
    );
  }
  const region = options.region ?? KIRO.region;
  const doFetch = options.fetchImpl ?? providerFetch;
  const { clientId, clientSecret } = await registerKiroClient({ fetchImpl: doFetch, region });
  const { status, data } = await postJson<Json>(
    `${oidcBase(region)}/device_authorization`,
    { clientId, clientSecret, startUrl },
    doFetch,
  );
  const deviceCode = typeof data.deviceCode === 'string' ? data.deviceCode : '';
  const userCode = typeof data.userCode === 'string' ? data.userCode : '';
  if (!deviceCode || !userCode) {
    const detail = typeof data.error_description === 'string' ? data.error_description : '';
    throw new Error(detail || `AWS did not return a Kiro device code (HTTP ${status}).`);
  }
  const verificationUri = typeof data.verificationUri === 'string' ? data.verificationUri : startUrl;
  let verificationUrl = verificationUri;
  if (!verificationUri.startsWith('http')) {
    try {
      verificationUrl = new URL(verificationUri, startUrl).toString();
    } catch {
      verificationUrl = startUrl;
    }
  }
  return {
    deviceCode,
    userCode,
    verificationUrl,
    intervalSeconds: typeof data.interval === 'number' ? data.interval : 5,
    clientId,
    clientSecret,
    startUrl,
    region,
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
  };
}

export type KiroPoll =
  | { status: 'pending' }
  | { status: 'denied'; error: string }
  | { status: 'expired'; error: string }
  | {
      status: 'connected';
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      profileArn?: string;
    };

/**
 * Redeems a refresh token for an access token.
 *
 * An imported token carries no client, so one is registered beside it; AWS refuses a token from a
 * different client with `invalid_grant`.
 */
export async function refreshKiroToken(
  refreshToken: string,
  client: { clientId: string; clientSecret: string; region?: string },
  options: { fetchImpl?: FetchImpl } = {},
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; profileArn?: string }> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { data } = await postJson<Json>(
    `${oidcBase(client.region ?? KIRO.region)}/token`,
    {
      grantType: 'refresh_token',
      refreshToken,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
    },
    doFetch,
  );
  const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
  if (!accessToken) {
    const detail = typeof data.error_description === 'string' ? data.error_description : '';
    throw new Error(detail || 'AWS did not renew the Kiro session.');
  }
  return {
    accessToken,
    ...(typeof data.refreshToken === 'string' ? { refreshToken: data.refreshToken } : {}),
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
    ...(typeof data.profileArn === 'string' && data.profileArn ? { profileArn: data.profileArn } : {}),
  };
}

/** The social host; the environment override exists for tests, not for normal use. */
export function kiroSocialBase(): string {
  return process.env.OMNIHILBRAS_KIRO_SOCIAL_BASE || KIRO.socialAuthBase;
}

/**
 * Google/GitHub use Kiro's own device grant, not the `kiro://` authorization-code redirect. Nothing
 * has to come back to the gateway: the user approves a code on Kiro's page and the session polls this
 * endpoint. The public client id is Kiro CLI's, the one the provider recognizes for this flow.
 */
export const KIRO_SOCIAL_DEVICE_CLIENT_ID = 'kiro-cli';

export type KiroSocialDeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  intervalSeconds: number;
  expiresIn?: number;
};

export async function beginKiroSocialDeviceSignIn(
  provider: 'google' | 'github',
  options: { fetchImpl?: FetchImpl } = {},
): Promise<KiroSocialDeviceAuthorization> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { status, data } = await postJson<Json>(
    `${kiroSocialBase()}/oauth/device/authorization`,
    { clientId: KIRO_SOCIAL_DEVICE_CLIENT_ID, loginProvider: provider === 'google' ? 'Google' : 'Github' },
    doFetch,
  );
  const deviceCode = typeof data.deviceCode === 'string' ? data.deviceCode : '';
  const userCode = typeof data.userCode === 'string' ? data.userCode : '';
  const verificationUrl =
    typeof data.verificationUriComplete === 'string'
      ? data.verificationUriComplete
      : typeof data.verificationUri === 'string'
        ? data.verificationUri
        : '';
  if (!deviceCode || !userCode || !verificationUrl) {
    const detail =
      typeof data.error_description === 'string'
        ? data.error_description
        : typeof data.error === 'string'
          ? data.error
          : '';
    throw new Error(detail || `Kiro did not return a social device code (HTTP ${status}).`);
  }
  const intervalMs = Number(data.intervalInMilliseconds ?? data.interval);
  const expiresMs = Number(data.expiresInMilliseconds);
  const expiresSeconds = Number(data.expiresIn);
  return {
    deviceCode,
    userCode,
    verificationUrl,
    intervalSeconds: Number.isFinite(intervalMs) && intervalMs > 0 ? Math.max(1, Math.floor(intervalMs / 1000)) : 5,
    ...(Number.isFinite(expiresMs) && expiresMs > 0
      ? { expiresIn: Math.max(60, Math.floor(expiresMs / 1000)) }
      : Number.isFinite(expiresSeconds) && expiresSeconds > 0
        ? { expiresIn: expiresSeconds }
        : {}),
  };
}

export type KiroSocialDevicePoll =
  | { status: 'pending' }
  | { status: 'denied'; error: string }
  | { status: 'connected'; accessToken: string; refreshToken?: string; expiresIn?: number; profileArn?: string };

export async function pollKiroSocialDeviceSignIn(
  deviceCode: string,
  options: { fetchImpl?: FetchImpl } = {},
): Promise<KiroSocialDevicePoll> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { status, data } = await postJson<Json>(
    `${kiroSocialBase()}/oauth/device/poll`,
    { deviceCode, clientId: KIRO_SOCIAL_DEVICE_CLIENT_ID },
    doFetch,
  );
  const progress = data.error ?? data.status;
  if (progress === 'authorization_pending' || progress === 'slow_down') return { status: 'pending' };
  const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
  const refreshToken = typeof data.refreshToken === 'string' ? data.refreshToken : '';
  if (!accessToken && !refreshToken) {
    const detail =
      typeof data.error_description === 'string' && data.error_description
        ? data.error_description
        : typeof data.error === 'string' && data.error
          ? data.error
          : `HTTP ${status}`;
    return { status: 'denied', error: detail };
  }
  return {
    status: 'connected',
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
    ...(typeof data.profileArn === 'string' && data.profileArn ? { profileArn: data.profileArn } : {}),
  };
}

/** Social (Google/GitHub) and imported tokens renew through Kiro's own desktop service. */
export async function refreshKiroSocialToken(
  refreshToken: string,
  options: { fetchImpl?: FetchImpl } = {},
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; profileArn?: string }> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { data } = await postJson<Json>(`${kiroSocialBase()}/refreshToken`, { refreshToken }, doFetch, {
    'user-agent': 'kiro-cli/1.0.0',
  });
  const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
  if (!accessToken) {
    const detail = typeof data.error_description === 'string' ? data.error_description : '';
    throw new Error(detail || 'Kiro did not renew the session.');
  }
  return {
    accessToken,
    ...(typeof data.refreshToken === 'string' ? { refreshToken: data.refreshToken } : {}),
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
    ...(typeof data.profileArn === 'string' && data.profileArn ? { profileArn: data.profileArn } : {}),
  };
}

/**
 * The AWS profile every CodeWhisperer surface needs. The token response usually omits it; this is
 * the call that fills it in. Unreachable profiles return null rather than failing the sign-in.
 */
export async function listKiroProfiles(
  accessToken: string,
  options: { fetchImpl?: FetchImpl; region?: string; signal?: AbortSignal } = {},
): Promise<string | null> {
  if (!accessToken) return null;
  const doFetch = options.fetchImpl ?? providerFetch;
  const region = options.region ?? KIRO.region;
  try {
    const response = await doFetch(`https://codewhisperer.${assertKiroRegion(region)}.amazonaws.com`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.0',
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
        'x-amz-target': 'AmazonCodeWhispererService.ListAvailableProfiles',
      },
      body: JSON.stringify({ maxResults: 10 }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { profiles?: Array<{ arn?: string; profileArn?: string }> };
    const profiles = Array.isArray(data.profiles) ? data.profiles : [];
    const arnOf = (profile: { arn?: string; profileArn?: string }): string =>
      (profile.arn ?? profile.profileArn ?? '').trim();
    const match = profiles.find((profile) => arnOf(profile).split(':')[3] === region) ?? profiles[0];
    return match ? arnOf(match) || null : null;
  } catch {
    return null;
  }
}

/** An expiry even when the token response omits `expires_in`: read the JWT `exp` claim. */
export function kiroTokenExpiry(accessToken: string, expiresIn?: number): string | undefined {
  if (typeof expiresIn === 'number' && expiresIn > 0) {
    return new Date(Date.now() + expiresIn * 1000).toISOString();
  }
  const payload = accessToken.split('.')[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown };
    if (typeof claims.exp === 'number' && claims.exp > 0) return new Date(claims.exp * 1000).toISOString();
  } catch {
    // Not a JWT; the caller keeps whatever expiry it had.
  }
  return undefined;
}

/** Renew whichever credential shape the connection carries. */
export async function refreshKiroCredential(
  credential: ProviderOAuthCredential,
  options: { fetchImpl?: FetchImpl } = {},
): Promise<ProviderOAuthCredential | undefined> {
  if (!credential.refreshToken) return undefined;
  try {
    const tokens =
      credential.clientId && credential.clientSecret
        ? await refreshKiroToken(
            credential.refreshToken,
            {
              clientId: credential.clientId,
              clientSecret: credential.clientSecret,
              ...(credential.region ? { region: credential.region } : {}),
            },
            options,
          )
        : await refreshKiroSocialToken(credential.refreshToken, options);
    const profileArn =
      tokens.profileArn ??
      credential.profileArn ??
      (await listKiroProfiles(tokens.accessToken, {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(credential.region ? { region: credential.region } : {}),
      })) ??
      undefined;
    const expiresAt = kiroTokenExpiry(tokens.accessToken, tokens.expiresIn);
    return {
      ...credential,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? credential.refreshToken,
      ...(expiresAt ? { expiresAt } : {}),
      ...(profileArn ? { profileArn } : {}),
    };
  } catch {
    return undefined;
  }
}

export async function pollKiroSignIn(
  authorization: Pick<KiroDeviceAuthorization, 'deviceCode' | 'clientId' | 'clientSecret'> & { region?: string },
  options: { fetchImpl?: FetchImpl } = {},
): Promise<KiroPoll> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const { data } = await postJson<Json>(
    `${oidcBase(authorization.region ?? KIRO.region)}/token`,
    {
      grantType: 'urn:ietf:params:oauth:grant-type:device_code',
      deviceCode: authorization.deviceCode,
      clientId: authorization.clientId,
      clientSecret: authorization.clientSecret,
    },
    doFetch,
  );
  // A pending grant is HTTP 400 with the state in the body, so the body decides.
  const error = typeof data.error === 'string' ? data.error : '';
  if (error === 'authorization_pending' || error === 'slow_down') return { status: 'pending' };
  if (error === 'expired_token') return { status: 'expired', error: 'The Kiro device code expired.' };
  if (error) {
    const description = typeof data.error_description === 'string' ? data.error_description : '';
    return { status: 'denied', error: description || `AWS reported ${error.slice(0, 60)}.` };
  }
  const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
  if (!accessToken) return { status: 'denied', error: 'AWS returned a Kiro session with no access token.' };
  return {
    status: 'connected',
    accessToken,
    ...(typeof data.refreshToken === 'string' ? { refreshToken: data.refreshToken } : {}),
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
    ...(typeof data.profileArn === 'string' && data.profileArn ? { profileArn: data.profileArn } : {}),
  };
}
