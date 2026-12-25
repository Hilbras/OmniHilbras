import type { GatewayConnection } from './core.ts';
import { requestJson } from './core.ts';

export type GatewayOauthAuthorization = {
  authUrl: string;
  redirectUri: string;
};

export type GatewayOauthSignIn = GatewayOauthAuthorization & {
  sessionId: string;
  /** Echoed back on the callback so the gateway can recognise its own sign-in. */
  state: string;
};

export type GatewayOauthSignInStatus = {
  status: 'pending' | 'connected' | 'failed' | 'expired';
  connection?: GatewayConnection;
  error?: string;
  expiresAt?: string;
  verificationUrl?: string;
};

/**
 * Starts a sign-in and returns the URL to send the browser to.
 *
 * `addAccount` is not decoration: the gateway mints a fresh connection id only when it is set, so
 * omitting it made "Add account" overwrite the account already on the card. The device-flow and Codex
 * starts have always sent it; this one is the redirect flow shared by Cline and ClinePass.
 */
export function startGatewayOauthSignIn(
  providerId: string,
  signal?: AbortSignal,
  connectionId?: string,
  addAccount = false,
) {
  return requestJson<GatewayOauthSignIn>(`/v1/oauth/${encodeURIComponent(providerId)}/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(connectionId ? { connectionId } : {}), ...(addAccount ? { addAccount: true } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

/**
 * Whether a redirect-flow sign-in started earlier has finished, and how it went.
 *
 * `providerId` is the card that started it, not the route's owner. Cline and ClinePass used to share
 * one session store and one path; they are separate providers now, each with its own session route,
 * so polling Cline for a ClinePass session would answer `404 Unknown sign-in session` and the dialog
 * would wait out its timeout beside a sign-in that had already succeeded.
 */
export function getClineSignInStatus(sessionId: string, providerId = 'cline', signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus>(
    `/v1/oauth/${encodeURIComponent(providerId)}/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/**
 * ZCode's own OAuth server, the standalone sign-in the desktop app also uses for a CLI.
 *
 * The start answers a URL to open; the poll token stays on the gateway. `flowId` is the session, and
 * `ready` carries the saved connection.
 */
/**
 * Remove one saved account.
 *
 * The gateway route existed from the start and the dashboard had no way to reach it, so an account
 * added by mistake — or a second one added to the wrong provider — could only be removed by editing
 * the vault by hand. Deleting a connection is not the same as disabling it: the switch keeps an
 * account out of play, this forgets it, and the dialog says so before it does.
 */
export async function deleteGatewayConnection(connectionId: string, signal?: AbortSignal) {
  return requestJson<{ deleted: boolean }>(`/v1/connections/${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
    ...(signal ? { signal } : {}),
  });
}

export function startZcodeSignIn(
  provider: 'zai' | 'bigmodel' = 'zai',
  signal?: AbortSignal,
  addAccount = false,
  connectionId?: string,
) {
  return requestJson<{ authorizeUrl: string; flowId: string; expiresAt: number; pollIntervalSec: number }>(
    '/v1/oauth/zcode/start',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `connectionId` repairs that row the way every other sign-in does; without it a Reconnect saved a second
      // ZCode account beside the first.
      body: JSON.stringify({ provider, addAccount, ...(connectionId ? { connectionId } : {}) }),
      ...(signal ? { signal } : {}),
    },
  );
}

export function getZcodeSignInStatus(flowId: string, signal?: AbortSignal) {
  return requestJson<{
    status: 'pending' | 'ready' | 'failed' | 'expired';
    connection?: GatewayConnection;
    message?: string;
  }>(`/v1/oauth/zcode/session/${encodeURIComponent(flowId)}`, { signal });
}

/**
 * Claude Code — an authorization-code flow with PKCE, so the browser opens on Claude's page.
 *
 * `verificationUrl` is the URL to open, the same field the device flows use. There is deliberately no
 * `authUrl`/`state` pair here: the session id travels in the redirect path, so the callback can be tied
 * to its PKCE verifier without the provider echoing anything back.
 */
export function startClaudeCodeSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; verificationUrl: string; expiresAt: string }>('/v1/oauth/claude-code/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getClaudeCodeSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus & { verificationUrl?: string }>(
    `/v1/oauth/claude-code/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export function startCodexSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; verificationUrl: string; expiresAt: string }>('/v1/oauth/codex/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getCodexSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayOauthSignInStatus & { verificationUrl?: string }>(
    `/v1/oauth/codex/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/**
 * A device-flow sign-in. The provider hands back a code the user types into its own
 * page, so there is no authUrl to navigate to and nothing is echoed back on a callback.
 */
export type GatewayDeviceSignIn = {
  sessionId: string;
  userCode: string;
  verificationUrl: string;
  expiresAt: string;
};

export type GatewayDeviceSignInStatus = GatewayOauthSignInStatus & {
  userCode?: string;
  verificationUrl?: string;
};

/**
 * Starts a device-code sign-in for whichever provider is asking.
 *
 * Both OpenCode Console and Kiro are device flows with the same shape, so the dialog
 * keeps them in one set. These took no provider and sent every request to
 * `opencode-console`, which made the set a claim the code did not honour: a second
 * device provider added to it would silently sign into the first one's endpoint. The
 * Kiro branch in the dialog runs first today, so nothing was routed wrongly yet — this
 * is the state that made it impossible for that to stay true.
 */
export function startGatewayDeviceSignIn(
  providerId: string,
  addAccount?: boolean,
  signal?: AbortSignal,
  connectionId?: string,
) {
  return requestJson<GatewayDeviceSignIn>(`/v1/oauth/${encodeURIComponent(providerId)}/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Absent means repair the provider's one connection; `true` signs a second account in beside it.
    body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

export function getDeviceSignInStatus(providerId: string, sessionId: string, signal?: AbortSignal) {
  return requestJson<GatewayDeviceSignInStatus>(
    `/v1/oauth/${encodeURIComponent(providerId)}/session/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/** Kiro signs in through AWS's device flow, so there is a code and no auth URL. */
export function startKiroSignIn(addAccount?: boolean, signal?: AbortSignal, connectionId?: string) {
  return requestJson<{ sessionId: string; userCode: string; verificationUrl: string; expiresAt: string }>(
    '/v1/oauth/kiro/start',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The gateway has taken this flag since multi-account Kiro shipped; the dialog never sent it.
      // `connectionId` is the row being repaired: the sign-in then replaces that account's credential instead of
      // saving a second one beside it, which is what a Reconnect used to do.
      body: JSON.stringify({ ...(addAccount ? { addAccount: true } : {}), ...(connectionId ? { connectionId } : {}) }),
      ...(signal ? { signal } : {}),
    },
  );
}

export function getKiroSignInStatus(sessionId: string, signal?: AbortSignal) {
  return requestJson<{
    status: 'pending' | 'connected' | 'failed' | 'expired';
    connection?: GatewayConnection;
    error?: string;
    userCode?: string;
    verificationUrl?: string;
  }>(`/v1/oauth/kiro/session/${encodeURIComponent(sessionId)}`, { signal });
}

/** Exchanges what the user pasted for tokens, then saves the connection. */
export function connectGatewayOauthProvider(
  providerId: string,
  input: { code: string; redirectUri?: string; name?: string },
  signal?: AbortSignal,
) {
  return requestJson<{ connection: GatewayConnection }>(`/v1/oauth/${encodeURIComponent(providerId)}/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  }).then((body) => body.connection);
}
