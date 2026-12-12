import { createHash, randomBytes } from 'node:crypto';
import { clineAccessToken, clineHeaders } from '../cline/models.ts';
import { providerFetch } from '../http.ts';
import {
  beginOpencodeConsoleSignIn,
  pollOpencodeConsoleSignIn,
  refreshOpencodeConsoleToken,
} from '../opencode-console/console.ts';

/**
 * OAuth descriptors for the coding-tool providers.
 *
 * These are the same three shapes the reference router uses: a device/poll flow, a browser session
 * that is polled for a token (CodeBuddy), and an authorization code returned to a loopback callback
 * (Cline and Claude Code). Keeping the endpoints and token mapping here means one gateway route and
 * one refresh path serve every card.
 */
export type DescriptorWire = 'openai-compatible' | 'anthropic-messages';

export interface DescriptorModel {
  id: string;
  name: string;
}

export interface OAuthDescriptor {
  id: string;
  name: string;
  baseUrl: string;
  wire: DescriptorWire;
  headers?: Record<string, string>;
  models: DescriptorModel[];
  flow: 'device' | 'poll' | 'callback';
  /** PKCE is required by MiniMax and Claude Code. */
  pkce?: boolean;
  authModes?: Array<'oauth' | 'api-key'>;
  /** Live catalog reader kind, when the provider publishes one. */
  catalog?: 'cline' | 'opencode-console';
  deviceUrl?: string;
  tokenUrl?: string;
  refreshUrl?: string;
  authorizeUrl?: string;
  clientId?: string;
  scope?: string;
  audience?: string;
  /** CodeBuddy returns the approval URL and polls the token endpoint by state. */
  stateUrl?: string;
  pollHeaders?: Record<string, string>;
  deviceHeaders?: Record<string, string>;
}

const CLAUDE_CLI_HEADERS: Record<string, string> = {
  'anthropic-version': '2023-06-01',
  'anthropic-beta':
    'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,context-management-2025-06-27',
  'anthropic-dangerous-direct-browser-access': 'true',
  'user-agent': 'claude-cli/2.1.322 (external, sdk-cli)',
  'x-app': 'cli',
  'x-stainless-helper-method': 'stream',
  'x-stainless-lang': 'js',
  'x-stainless-runtime': 'node',
  'x-stainless-package-version': '0.80.0',
};

const CODEBUDDY_CN_POLL_HEADERS = {
  'X-Domain': 'copilot.tencent.com',
  'X-No-Authorization': 'true',
  'X-No-User-Id': 'true',
  'X-No-Enterprise-Id': 'true',
  'X-No-Department-Info': 'true',
  'X-Product': 'SaaS',
  'X-Requested-With': 'XMLHttpRequest',
};
const CODEBUDDY_INTL_POLL_HEADERS = { ...CODEBUDDY_CN_POLL_HEADERS, 'X-Domain': 'www.codebuddy.ai' };

const KIMI_DEVICE_ID = `omnihilbras-${randomBytes(8).toString('hex')}`;
const KIMI_DEVICE_HEADERS: Record<string, string> = {
  'X-Msh-Platform': 'omnihilbras',
  'X-Msh-Version': '5.0.0',
  'X-Msh-Device-Name': 'omnihilbras',
  'X-Msh-Device-Model': `${process.platform} ${process.arch}`,
  'X-Msh-Device-Id': KIMI_DEVICE_ID,
};

export const OAUTH_DESCRIPTORS: Record<string, OAuthDescriptor> = {
  cline: {
    id: 'cline',
    name: 'Cline',
    baseUrl: 'https://api.cline.bot/api/v1',
    wire: 'openai-compatible',
    headers: clineHeaders(undefined),
    flow: 'callback',
    authorizeUrl: 'https://api.cline.bot/api/v1/auth/authorize',
    tokenUrl: 'https://api.cline.bot/api/v1/auth/token',
    refreshUrl: 'https://api.cline.bot/api/v1/auth/refresh',
    authModes: ['oauth'],
    catalog: 'cline',
    models: [
      'anthropic/claude-opus-4.7',
      'anthropic/claude-sonnet-4.6',
      'anthropic/claude-opus-4.6',
      'openai/gpt-5.3-codex',
      'openai/gpt-5.4',
      'google/gemini-3.1-pro-preview',
      'google/gemini-3.1-flash-lite-preview',
      'kwaipilot/kat-coder-pro',
    ].map((id) => ({ id, name: id })),
  },
  clinepass: {
    id: 'clinepass',
    name: 'ClinePass',
    baseUrl: 'https://api.cline.bot/api/v1',
    wire: 'openai-compatible',
    headers: clineHeaders(undefined),
    flow: 'callback',
    authorizeUrl: 'https://api.cline.bot/api/v1/auth/authorize',
    tokenUrl: 'https://api.cline.bot/api/v1/auth/token',
    refreshUrl: 'https://api.cline.bot/api/v1/auth/refresh',
    authModes: ['oauth', 'api-key'],
    catalog: 'cline',
    models: [
      'cline-pass/glm-5.2',
      'cline-pass/kimi-k2.7-code',
      'cline-pass/kimi-k2.6',
      'cline-pass/deepseek-v4-pro',
      'cline-pass/deepseek-v4-flash',
      'cline-pass/mimo-v2.5',
      'cline-pass/mimo-v2.5-pro',
      'cline-pass/minimax-m3',
      'cline-pass/qwen3.7-max',
      'cline-pass/qwen3.7-plus',
    ].map((id) => ({ id, name: id })),
  },
  'codebuddy-cn': {
    id: 'codebuddy-cn',
    name: 'CodeBuddy (China)',
    baseUrl: 'https://copilot.tencent.com/v2',
    wire: 'openai-compatible',
    headers: {
      'User-Agent': 'CLI/2.108.1 CodeBuddy/2.108.1',
      'X-Product': 'SaaS',
      'X-IDE-Type': 'CLI',
      'X-IDE-Name': 'CLI',
      'x-requested-with': 'XMLHttpRequest',
      'x-codebuddy-request': '1',
    },
    flow: 'poll',
    stateUrl: 'https://copilot.tencent.com/v2/plugin/auth/state',
    tokenUrl: 'https://copilot.tencent.com/v2/plugin/auth/token',
    refreshUrl: 'https://copilot.tencent.com/v2/plugin/auth/token/refresh',
    pollHeaders: { ...CODEBUDDY_CN_POLL_HEADERS, 'User-Agent': 'CLI/2.63.2 CodeBuddy/2.63.2' },
    authModes: ['oauth', 'api-key'],
    models: [
      'glm-5.2',
      'glm-5.1',
      'minimax-m3',
      'kimi-k3-1',
      'kimi-k2.8-preview',
      'deepseek-v4-pro',
      'deepseek-v4.1-flash',
    ].map((id) => ({ id, name: id })),
  },
  'codebuddy-intl': {
    id: 'codebuddy-intl',
    name: 'CodeBuddy (Global)',
    baseUrl: 'https://www.codebuddy.ai/v2',
    wire: 'openai-compatible',
    headers: {
      'User-Agent': 'IDE/2.108.1 CodeBuddy/2.108.1',
      'X-Product': 'SaaS',
      'X-IDE-Type': 'IDE',
      'X-IDE-Name': 'IDE',
      'x-requested-with': 'XMLHttpRequest',
      'x-codebuddy-request': '1',
    },
    flow: 'poll',
    stateUrl: 'https://www.codebuddy.ai/v2/plugin/auth/state',
    tokenUrl: 'https://www.codebuddy.ai/v2/plugin/auth/token',
    refreshUrl: 'https://www.codebuddy.ai/v2/plugin/auth/token/refresh',
    pollHeaders: { ...CODEBUDDY_INTL_POLL_HEADERS, 'User-Agent': 'IDE/2.63.2 CodeBuddy/2.63.2' },
    authModes: ['oauth', 'api-key'],
    models: [
      'glm-5.2',
      'glm-5.1',
      'glm-5.0',
      'minimax-m3',
      'kimi-k2.7',
      'kimi-k2.6',
      'deepseek-v4-pro',
      'deepseek-v4.1-flash',
    ].map((id) => ({ id, name: id })),
  },
  'minimax-code': {
    id: 'minimax-code',
    name: 'MiniMax Code',
    baseUrl: 'https://agent.minimax.cn/mavis/api/v1/llm/v1',
    wire: 'anthropic-messages',
    headers: { 'User-Agent': 'MiniMaxAgent', 'X-Mavis-Agent-Id': 'main' },
    flow: 'device',
    pkce: true,
    deviceUrl: 'https://account.minimax.cn/oauth2/device/code',
    tokenUrl: 'https://account.minimax.cn/oauth2/token',
    clientId: 'mcode-public',
    scope: 'agent.default',
    audience: 'agent-backend',
    authModes: ['oauth'],
    models: ['MiniMax-M3.1-Flash-Preview', 'MiniMax-M3', 'MiniMax-M2.7', 'MiniMax-M2.7-highspeed'].map((id) => ({
      id,
      name: id,
    })),
  },
  'minimax-code-global': {
    id: 'minimax-code-global',
    name: 'MiniMax Code (Global)',
    baseUrl: 'https://agent.minimax.io/mavis/api/v1/llm/v1',
    wire: 'anthropic-messages',
    headers: { 'User-Agent': 'MiniMaxAgent', 'X-Mavis-Agent-Id': 'main' },
    flow: 'device',
    pkce: true,
    deviceUrl: 'https://account.minimax.io/oauth2/device/code',
    tokenUrl: 'https://account.minimax.io/oauth2/token',
    clientId: 'mcode-public',
    scope: 'agent.default',
    audience: 'agent-backend',
    authModes: ['oauth'],
    models: ['MiniMax-M3.1-Flash-Preview', 'MiniMax-M3', 'MiniMax-M2.7', 'MiniMax-M2.7-highspeed'].map((id) => ({
      id,
      name: id,
    })),
  },
  'kimi-code': {
    id: 'kimi-code',
    name: 'Kimi Code (China)',
    baseUrl: 'https://api.kimi.com/coding/v1',
    wire: 'anthropic-messages',
    headers: CLAUDE_CLI_HEADERS,
    flow: 'device',
    deviceUrl: 'https://auth.kimi.com/api/oauth/device_authorization',
    tokenUrl: 'https://auth.kimi.com/api/oauth/token',
    clientId: '17e5f671-d194-4dfb-9706-5516cb48c098',
    deviceHeaders: KIMI_DEVICE_HEADERS,
    authModes: ['oauth'],
    models: [
      'kimi-k3',
      'k3',
      'kimi-for-coding',
      'kimi-for-coding-highspeed',
      'kimi-k2.7-code',
      'kimi-k2.6',
      'kimi-k2.5',
    ].map((id) => ({ id, name: id })),
  },
  'kimi-code-global': {
    id: 'kimi-code-global',
    name: 'Kimi Code (Global)',
    baseUrl: 'https://api.kimi.ai/coding/v1',
    wire: 'anthropic-messages',
    headers: CLAUDE_CLI_HEADERS,
    flow: 'device',
    deviceUrl: 'https://auth.kimi.ai/api/oauth/device_authorization',
    tokenUrl: 'https://auth.kimi.ai/api/oauth/token',
    clientId: '17e5f671-d194-4dfb-9706-5516cb48c098',
    deviceHeaders: KIMI_DEVICE_HEADERS,
    authModes: ['oauth'],
    models: [
      'kimi-k3',
      'k3',
      'kimi-for-coding',
      'kimi-for-coding-highspeed',
      'kimi-k2.7-code',
      'kimi-k2.6',
      'kimi-k2.5',
    ].map((id) => ({ id, name: id })),
  },
  'opencode-console': {
    id: 'opencode-console',
    name: 'OpenCode Console',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    wire: 'openai-compatible',
    headers: { 'x-opencode-client': 'desktop' },
    flow: 'device',
    deviceUrl: 'https://console.opencode.ai/auth/device/code',
    tokenUrl: 'https://console.opencode.ai/auth/device/token',
    clientId: 'opencode-cli',
    authModes: ['oauth'],
    catalog: 'opencode-console',
    models: [],
  },
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    baseUrl: 'https://api.anthropic.com/v1',
    wire: 'anthropic-messages',
    headers: CLAUDE_CLI_HEADERS,
    flow: 'callback',
    pkce: true,
    authorizeUrl: 'https://claude.ai/oauth/authorize',
    tokenUrl: 'https://api.anthropic.com/v1/oauth/token',
    clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    scope: 'org:create_api_key user:profile user:inference',
    authModes: ['oauth'],
    models: [
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-haiku-4-5-20251001',
    ].map((id) => ({ id, name: id })),
  },
};

export function descriptor(id: string): OAuthDescriptor | undefined {
  return OAUTH_DESCRIPTORS[id];
}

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
