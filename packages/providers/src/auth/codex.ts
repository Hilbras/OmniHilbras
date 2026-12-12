import { createHash, randomBytes } from 'node:crypto';

/**
 * OpenAI Codex sign-in and identity.
 *
 * Codex is a ChatGPT subscription surface, not the metered OpenAI API. It uses the Codex CLI's own
 * OAuth client and a fixed loopback callback, then talks to ChatGPT's backend with `codex_cli_rs`
 * identity headers. The client id and callback are the installed CLI's public values.
 */
export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
export const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_SCOPE = 'openid profile email offline_access';
export const CODEX_CALLBACK_PORT = 1455;
export const CODEX_CALLBACK_PATH = '/auth/callback';
export const CODEX_CLIENT_VERSION = '0.167.1';

/** A custom OAuth client can be injected; the public CLI client is only the default. */
export function codexClientId(): string {
  const override = process.env.OMNIHILBRAS_CODEX_CLIENT_ID?.trim();
  return override || CODEX_CLIENT_ID;
}

export function codexRedirectUri(port = CODEX_CALLBACK_PORT): string {
  return `http://localhost:${port}${CODEX_CALLBACK_PATH}`;
}

export interface CodexSignInStart {
  authorizeUrl: string;
  codeVerifier: string;
  state: string;
  redirectUri: string;
}

/** PKCE plus state for one authorization-code sign-in. */
export function beginCodexSignIn(port = CODEX_CALLBACK_PORT): CodexSignInStart {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const redirectUri = codexRedirectUri(port);
  // Encode each value with %20 for the scope; URLSearchParams would emit `+` and the Codex client
  // builds this URL by hand for the same reason.
  const params: Array<[string, string]> = [
    ['response_type', 'code'],
    ['client_id', codexClientId()],
    ['redirect_uri', redirectUri],
    ['scope', CODEX_SCOPE],
    ['code_challenge', codeChallenge],
    ['code_challenge_method', 'S256'],
    ['id_token_add_organizations', 'true'],
    ['codex_cli_simplified_flow', 'true'],
    ['originator', 'codex_cli_rs'],
    ['state', state],
  ];
  const query = params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
  return { authorizeUrl: `${CODEX_AUTHORIZE_URL}?${query}`, codeVerifier, state, redirectUri };
}

export interface CodexTokens {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresIn?: number;
  accountId?: string;
  planType?: string;
  email?: string;
}

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function tokenRequest(
  url: string,
  body: string,
  contentType: string,
  fetchImpl: typeof fetch,
): Promise<RawTokenResponse> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': contentType, accept: 'application/json' },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Codex token request failed (${response.status}): ${text.slice(0, 300)}`);
  }
  const parsed = JSON.parse(text) as RawTokenResponse;
  if (!parsed.access_token) {
    throw new Error(`Codex token response had no access token: ${text.slice(0, 200)}`);
  }
  return parsed;
}

export function decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
  if (!token) return null;
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function codexAccountInfo(tokens: { idToken?: string; accessToken?: string }): {
  accountId?: string;
  planType?: string;
  email?: string;
} {
  const payload = decodeJwtPayload(tokens.idToken) ?? decodeJwtPayload(tokens.accessToken);
  if (!payload) return {};
  const auth = (payload['https://api.openai.com/auth'] ?? {}) as Record<string, unknown>;
  return {
    ...(typeof auth.chatgpt_account_id === 'string'
      ? { accountId: auth.chatgpt_account_id }
      : typeof payload.account_id === 'string'
        ? { accountId: payload.account_id }
        : {}),
    ...(typeof auth.chatgpt_plan_type === 'string'
      ? { planType: auth.chatgpt_plan_type }
      : typeof payload.plan_type === 'string'
        ? { planType: payload.plan_type }
        : {}),
    ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
  };
}

export async function exchangeCodexCode(
  code: string,
  codeVerifier: string,
  redirectUri: string,
  options: { fetchImpl?: typeof fetch; tokenUrl?: string } = {},
): Promise<CodexTokens> {
  const raw = await tokenRequest(
    options.tokenUrl ?? CODEX_TOKEN_URL,
    new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: codexClientId(),
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }).toString(),
    'application/x-www-form-urlencoded',
    options.fetchImpl ?? fetch,
  );
  const info = codexAccountInfo({ ...(raw.id_token ? { idToken: raw.id_token } : {}), accessToken: raw.access_token });
  return {
    accessToken: raw.access_token ?? '',
    ...(raw.refresh_token ? { refreshToken: raw.refresh_token } : {}),
    ...(raw.id_token ? { idToken: raw.id_token } : {}),
    ...(raw.expires_in === undefined ? {} : { expiresIn: raw.expires_in }),
    ...info,
  };
}

/**
 * Refresh uses JSON (the Codex CLI's shape), unlike the form-encoded code exchange. OpenAI rotates
 * the refresh token on every use; the new one must be persisted or the session is revoked.
 */
export async function refreshCodexToken(
  refreshToken: string,
  options: { fetchImpl?: typeof fetch; tokenUrl?: string } = {},
): Promise<CodexTokens | undefined> {
  if (!refreshToken) return undefined;
  const raw = await tokenRequest(
    options.tokenUrl ?? CODEX_TOKEN_URL,
    JSON.stringify({
      client_id: codexClientId(),
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
    'application/json',
    options.fetchImpl ?? fetch,
  );
  const info = codexAccountInfo({ ...(raw.id_token ? { idToken: raw.id_token } : {}), accessToken: raw.access_token });
  return {
    accessToken: raw.access_token ?? '',
    refreshToken: raw.refresh_token ?? refreshToken,
    ...(raw.id_token ? { idToken: raw.id_token } : {}),
    ...(raw.expires_in === undefined ? {} : { expiresIn: raw.expires_in }),
    ...info,
  };
}

/** Identity headers the ChatGPT Codex backend expects from the installed CLI. */
export function codexIdentityHeaders(version = CODEX_CLIENT_VERSION): Record<string, string> {
  return {
    originator: 'codex_cli_rs',
    'user-agent': `codex_cli_rs/${version}`,
    version,
  };
}
