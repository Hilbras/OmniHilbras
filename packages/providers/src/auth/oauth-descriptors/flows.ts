import { createHash, randomBytes } from 'node:crypto';
import { clineAccessToken } from '../../cline/models.ts';
import { providerFetch } from '../../http.ts';
import {
  beginOpencodeConsoleSignIn,
  pollOpencodeConsoleSignIn,
  refreshOpencodeConsoleToken,
} from '../../opencode-console/console.ts';
import { descriptor } from './catalog.ts';

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export interface DescriptorStart {
  verificationUrl: string;
  userCode?: string;
  expiresIn?: number;
  data: Record<string, unknown>;
  codeVerifier?: string;
}

/** Device/poll start. Callback providers are started by the gateway with its redirect URI. */
export async function beginDescriptorSignIn(
  id: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<DescriptorStart> {
  const config = descriptor(id);
  if (!config) throw new Error(`No OAuth descriptor for ${id}.`);
  const fetchImpl = options.fetchImpl ?? providerFetch;
  if (id === 'opencode-console') {
    const start = await beginOpencodeConsoleSignIn({ fetchImpl });
    return {
      verificationUrl: start.verificationUrl,
      userCode: start.userCode,
      ...(start.expiresIn === undefined ? {} : { expiresIn: start.expiresIn }),
      data: { deviceCode: start.deviceCode },
    };
  }
  if (config.flow === 'poll') {
    const response = await fetchImpl(`${config.stateUrl}?platform=${id.endsWith('cn') ? 'CLI' : 'ide'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...config.pollHeaders },
      body: '{}',
    });
    const body = (await response.json()) as {
      code?: number;
      msg?: string;
      data?: { state?: string; authUrl?: string };
    };
    if (!response.ok || body.code !== 0 || !body.data?.state || !body.data.authUrl) {
      throw new Error(`CodeBuddy sign-in could not start: ${body.msg ?? response.status}`);
    }
    return {
      verificationUrl: body.data.authUrl,
      expiresIn: 300,
      data: { state: body.data.state },
    };
  }

  const verifier = config.pkce ? pkce() : undefined;
  const body = new URLSearchParams({
    client_id: config.clientId ?? '',
    ...(config.scope ? { scope: config.scope } : {}),
    ...(config.audience ? { audience: config.audience } : {}),
    ...(verifier ? { code_challenge: verifier.challenge, code_challenge_method: 'S256' } : {}),
  });
  const response = await fetchImpl(config.deviceUrl ?? '', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      ...config.deviceHeaders,
    },
    body: body.toString(),
  });
  const data = (await response.json()) as Record<string, unknown>;
  const userCode = typeof data.user_code === 'string' ? data.user_code : '';
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : userCode;
  const url =
    (typeof data.verification_uri_complete === 'string' && data.verification_uri_complete) ||
    (typeof data.verification_uri === 'string' && data.verification_uri) ||
    (typeof data.verification_url === 'string' && data.verification_url) ||
    '';
  if (!response.ok || !deviceCode || !url) {
    throw new Error(`${config.name} sign-in could not start: ${JSON.stringify(data).slice(0, 200)}`);
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 600;
  return {
    verificationUrl: url,
    ...(userCode ? { userCode } : {}),
    expiresIn,
    data: { deviceCode, pollByUser: !data.device_code, ...(verifier ? { codeVerifier: verifier.verifier } : {}) },
  };
}

export type DescriptorPoll =
  | { status: 'pending' }
  | { status: 'expired'; error: string }
  | { status: 'failed'; error: string }
  | {
      status: 'connected';
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      email?: string;
      /** OpenCode Console only: the workspace the session is scoped to. */
      orgId?: string;
      orgName?: string;
      accountId?: string;
      workspaces?: Array<{ id: string; name?: string }>;
    };

export async function pollDescriptorSignIn(
  id: string,
  data: Record<string, unknown>,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<DescriptorPoll> {
  const config = descriptor(id);
  if (!config) return { status: 'failed', error: `No OAuth descriptor for ${id}.` };
  const fetchImpl = options.fetchImpl ?? providerFetch;
  if (id === 'opencode-console') {
    const poll = await pollOpencodeConsoleSignIn(String(data.deviceCode ?? ''), { fetchImpl });
    if (poll.status === 'pending') return { status: 'pending' };
    if (poll.status === 'failed') return { status: 'failed', error: poll.error };
    const credential = poll.credential;
    const expiresIn =
      credential.expiresAt === undefined
        ? undefined
        : Math.max(1, Math.floor((Date.parse(credential.expiresAt) - Date.now()) / 1000));
    return {
      status: 'connected',
      accessToken: credential.accessToken,
      ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
      ...(expiresIn === undefined ? {} : { expiresIn }),
      ...(credential.email ? { email: credential.email } : {}),
      ...(credential.orgId ? { orgId: credential.orgId } : {}),
      ...(credential.orgName ? { orgName: credential.orgName } : {}),
      ...(credential.accountId ? { accountId: credential.accountId } : {}),
      workspaces: poll.workspaces,
    };
  }
  if (config.flow === 'poll') {
    const response = await fetchImpl(`${config.tokenUrl}?state=${encodeURIComponent(String(data.state ?? ''))}`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...config.pollHeaders },
    });
    if (!response.ok) return { status: 'pending' };
    const body = (await response.json()) as {
      code?: number;
      msg?: string;
      data?: { accessToken?: string; refreshToken?: string; expiresIn?: number };
    };
    if (body.code === 11217) return { status: 'pending' };
    if (body.code !== 0 || !body.data?.accessToken) {
      return { status: 'failed', error: body.msg ?? `CodeBuddy returned ${body.code ?? response.status}` };
    }
    return {
      status: 'connected',
      accessToken: body.data.accessToken,
      ...(body.data.refreshToken ? { refreshToken: body.data.refreshToken } : {}),
      expiresIn: body.data.expiresIn ?? 86400,
    };
  }

  const fields = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    client_id: config.clientId ?? '',
    [`${data.pollByUser ? 'user_code' : 'device_code'}`]: String(data.deviceCode ?? ''),
    ...(config.pkce ? { code_verifier: String(data.codeVerifier ?? '') } : {}),
  });
  const response = await fetchImpl(config.tokenUrl ?? '', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      ...config.deviceHeaders,
    },
    body: fields.toString(),
  });
  const body = (await response.json()) as Record<string, unknown>;
  const error = typeof body.error === 'string' ? body.error : typeof body.status === 'string' ? body.status : '';
  if (error === 'authorization_pending' || error === 'slow_down' || error === 'pending') return { status: 'pending' };
  if (error === 'expired_token' || error === 'expired') return { status: 'expired', error: 'The device code expired.' };
  const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
  if (!accessToken) return { status: 'failed', error: error || `Provider returned ${response.status}` };
  return {
    status: 'connected',
    accessToken,
    ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {}),
    ...(typeof body.expires_in === 'number' ? { expiresIn: body.expires_in } : {}),
  };
}

export interface DescriptorCallback {
  url: string;
  state: string;
  codeVerifier?: string;
}

export function beginDescriptorCallback(id: string, redirectUri: string): DescriptorCallback {
  const config = descriptor(id);
  if (!config?.authorizeUrl) throw new Error(`No callback OAuth descriptor for ${id}.`);
  const state = randomBytes(16).toString('base64url');
  const verifier = config.pkce ? pkce() : undefined;
  const params = new URLSearchParams();
  if (id === 'cline' || id === 'clinepass') {
    params.set('client_type', 'extension');
    params.set('callback_url', redirectUri);
    params.set('redirect_uri', redirectUri);
  } else {
    params.set('code', 'true');
    params.set('client_id', config.clientId ?? '');
    params.set('response_type', 'code');
    params.set('redirect_uri', redirectUri);
    params.set('scope', config.scope ?? '');
    if (verifier) {
      params.set('code_challenge', verifier.challenge);
      params.set('code_challenge_method', 'S256');
    }
    params.set('state', state);
  }
  return {
    url: `${config.authorizeUrl}?${params.toString()}`,
    state,
    ...(verifier ? { codeVerifier: verifier.verifier } : {}),
  };
}

export async function exchangeDescriptorCode(
  id: string,
  code: string,
  data: { redirectUri: string; state: string; codeVerifier?: string },
  options: { fetchImpl?: typeof fetch } = {},
): Promise<DescriptorPoll> {
  const config = descriptor(id);
  if (!config?.tokenUrl) return { status: 'failed', error: `No callback OAuth descriptor for ${id}.` };
  const fetchImpl = options.fetchImpl ?? providerFetch;

  if (id === 'cline' || id === 'clinepass') {
    // The extension returns a base64 JSON blob as the code; the HTTP exchange is the fallback.
    try {
      const decoded = Buffer.from(code, 'base64').toString('utf8');
      const tokenData = JSON.parse(decoded.slice(0, decoded.lastIndexOf('}') + 1)) as {
        accessToken?: string;
        refreshToken?: string;
        email?: string;
        expiresAt?: string;
      };
      if (tokenData.accessToken) {
        return {
          status: 'connected',
          accessToken: clineAccessToken(tokenData.accessToken),
          ...(tokenData.refreshToken ? { refreshToken: tokenData.refreshToken } : {}),
          ...(tokenData.email ? { email: tokenData.email } : {}),
          expiresIn: tokenData.expiresAt
            ? Math.max(1, Math.floor((Date.parse(tokenData.expiresAt) - Date.now()) / 1000))
            : 3600,
        };
      }
    } catch {
      // Not the base64 shape; use the token endpoint.
    }
    const response = await fetchImpl(config.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        client_type: 'extension',
        redirect_uri: data.redirectUri,
      }),
    });
    const body = (await response.json()) as {
      data?: { accessToken?: string; refreshToken?: string; expiresAt?: string; userInfo?: { email?: string } };
      accessToken?: string;
      refreshToken?: string;
      expiresAt?: string;
    };
    const token = body.data?.accessToken ?? body.accessToken;
    if (!response.ok || !token) return { status: 'failed', error: `Cline returned ${response.status}` };
    return {
      status: 'connected',
      accessToken: clineAccessToken(token),
      ...((body.data?.refreshToken ?? body.refreshToken)
        ? { refreshToken: body.data?.refreshToken ?? body.refreshToken }
        : {}),
      ...(body.data?.userInfo?.email ? { email: body.data.userInfo.email } : {}),
      expiresIn:
        (body.data?.expiresAt ?? body.expiresAt)
          ? Math.max(1, Math.floor((Date.parse(String(body.data?.expiresAt ?? body.expiresAt)) - Date.now()) / 1000))
          : 3600,
    };
  }

  const split = code.split('#');
  const response = await fetchImpl(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      code: split[0],
      state: split[1] || data.state,
      grant_type: 'authorization_code',
      client_id: config.clientId,
      redirect_uri: data.redirectUri,
      code_verifier: data.codeVerifier,
    }),
  });
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!response.ok || !body.access_token) return { status: 'failed', error: `Claude returned ${response.status}` };
  return {
    status: 'connected',
    accessToken: body.access_token,
    ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
    ...(body.expires_in === undefined ? {} : { expiresIn: body.expires_in }),
  };
}

export async function refreshDescriptorCredential(
  id: string,
  refreshToken: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number } | undefined> {
  const config = descriptor(id);
  if (!config?.refreshUrl && !config?.tokenUrl) return undefined;
  const fetchImpl = options.fetchImpl ?? providerFetch;
  try {
    if (id === 'opencode-console') {
      const next = await refreshOpencodeConsoleToken(refreshToken, { fetchImpl });
      return next;
    }
    if (id === 'cline' || id === 'clinepass') {
      const response = await fetchImpl(config.refreshUrl ?? '', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken, grantType: 'refresh_token', clientType: 'extension' }),
      });
      if (!response.ok) return undefined;
      const raw = (await response.json()) as {
        data?: { accessToken?: string; refreshToken?: string; expiresAt?: string };
        accessToken?: string;
        refreshToken?: string;
        expiresAt?: string;
      };
      const token = raw.data?.accessToken ?? raw.accessToken;
      if (!token) return undefined;
      const expiresAt = raw.data?.expiresAt ?? raw.expiresAt;
      return {
        accessToken: clineAccessToken(token),
        ...((raw.data?.refreshToken ?? raw.refreshToken)
          ? { refreshToken: raw.data?.refreshToken ?? raw.refreshToken }
          : {}),
        ...(expiresAt ? { expiresIn: Math.max(1, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)) } : {}),
      };
    }
    if (config.flow === 'poll') {
      const response = await fetchImpl(config.refreshUrl ?? '', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...config.pollHeaders,
          'X-Refresh-Token': refreshToken,
          'X-Auth-Refresh-Source': 'plugin',
        },
        body: '{}',
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as {
        code?: number;
        data?: { accessToken?: string; refreshToken?: string; expiresIn?: number };
      };
      if (body.code !== 0 || !body.data?.accessToken) return undefined;
      return {
        accessToken: body.data.accessToken,
        ...(body.data.refreshToken ? { refreshToken: body.data.refreshToken } : {}),
        ...(body.data.expiresIn === undefined ? {} : { expiresIn: body.data.expiresIn }),
      };
    }
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: config.clientId ?? '',
      refresh_token: refreshToken,
      ...(config.scope ? { scope: config.scope } : {}),
    });
    const response = await fetchImpl(config.tokenUrl ?? '', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form.toString(),
    });
    const body = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!response.ok || !body.access_token) return undefined;
    return {
      accessToken: body.access_token,
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.expires_in === undefined ? {} : { expiresIn: body.expires_in }),
    };
  } catch {
    return undefined;
  }
}
