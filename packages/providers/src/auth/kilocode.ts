import { providerFetch } from '../http.ts';

/**
 * Kilo Code sign-in and catalog, ported from v4's adapter.
 *
 * Kilo's device flow returns three identifiers and only one of them polls: `code`. Its `/codes/<code>`
 * answers 202 while pending, 403 when denied, 410 when expired and 200 with an approved token. The
 * `device_code` and `user_code` both answer 410 — measured in v4 against the live service — so the
 * poll key here is `code`, not the field whose name says "device".
 */
export const KILOCODE = {
  server: 'https://api.kilo.ai',
  deviceAuthUrl: 'https://api.kilo.ai/api/device-auth/codes',
  profileUrl: 'https://api.kilo.ai/api/profile',
  modelsUrl: 'https://api.kilo.ai/api/gateway/models',
  chatBaseUrl: 'https://api.kilo.ai/api/openrouter',
} as const;

type FetchImpl = typeof fetch;
type Json = Record<string, unknown>;

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}

export type KiloCodeSignIn = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn?: number;
};

export async function beginKiloCodeSignIn(options: { fetchImpl?: FetchImpl } = {}): Promise<KiloCodeSignIn> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const response = await doFetch(KILOCODE.deviceAuthUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: '{}',
  });
  if (response.status === 429) {
    throw new Error('Too many pending Kilo Code authorizations. Try again in a moment.');
  }
  const data = await readJson<Json>(response);
  const deviceCode = typeof data.code === 'string' ? data.code : '';
  if (!deviceCode) throw new Error(`Kilo Code did not return a device code (HTTP ${response.status}).`);
  const userCode = typeof data.user_code === 'string' ? data.user_code : '';
  const verificationUrl =
    typeof data.verificationUrl === 'string' && data.verificationUrl ? data.verificationUrl : 'https://kilocode.ai';
  return {
    deviceCode,
    userCode: userCode || deviceCode.slice(0, 8).toUpperCase(),
    verificationUrl: verificationUrl.trim(),
    ...(typeof data.expiresIn === 'number' ? { expiresIn: data.expiresIn } : {}),
  };
}

export type KiloCodePoll =
  | { status: 'pending' }
  | { status: 'denied'; error: string }
  | { status: 'expired'; error: string }
  | { status: 'connected'; accessToken: string; orgId?: string; email?: string };

export async function pollKiloCodeSignIn(
  deviceCode: string,
  options: { fetchImpl?: FetchImpl; signal?: AbortSignal } = {},
): Promise<KiloCodePoll> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const response = await doFetch(`${KILOCODE.deviceAuthUrl}/${encodeURIComponent(deviceCode)}`, {
    headers: { accept: 'application/json' },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (response.status === 202) return { status: 'pending' };
  if (response.status === 403) return { status: 'denied', error: 'Authorization was denied in Kilo Code.' };
  if (response.status === 410) return { status: 'expired', error: 'The device-auth code expired.' };
  if (response.status !== 200) {
    return { status: 'denied', error: `Kilo Code answered HTTP ${response.status} while polling.` };
  }
  const data = await readJson<Json>(response);
  const accessToken = typeof data.token === 'string' ? data.token : '';
  if (data.status !== 'approved' || !accessToken) {
    const detail =
      typeof data.error_description === 'string'
        ? data.error_description
        : typeof data.error === 'string'
          ? data.error
          : 'Kilo Code did not return an approved session.';
    return { status: 'denied', error: detail };
  }
  let orgId: string | undefined;
  try {
    const profile = await doFetch(KILOCODE.profileUrl, {
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    });
    if (profile.ok) {
      const body = await readJson<{ organizations?: Array<{ id?: string }> }>(profile);
      orgId = body.organizations?.[0]?.id;
    }
  } catch {
    // The profile only supplies the organisation header; the token still works without it.
  }
  return {
    status: 'connected',
    accessToken,
    ...(orgId ? { orgId } : {}),
    ...(typeof data.userEmail === 'string' && data.userEmail ? { email: data.userEmail } : {}),
  };
}

export function kiloCodeHeaders(accessToken: string, orgId?: string): Record<string, string> {
  return {
    accept: 'application/json',
    authorization: `Bearer ${accessToken}`,
    ...(orgId ? { 'x-kilocode-organizationid': orgId } : {}),
  };
}

/** The account's real catalog. A malformed answer throws rather than inventing model ids. */
export async function listKiloCodeModels(
  accessToken: string,
  orgId?: string,
  options: { fetchImpl?: FetchImpl; signal?: AbortSignal } = {},
): Promise<string[]> {
  const doFetch = options.fetchImpl ?? providerFetch;
  const response = await doFetch(KILOCODE.modelsUrl, {
    headers: kiloCodeHeaders(accessToken, orgId),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Kilo Code refused the model catalog (HTTP ${response.status})${body ? `: ${body.slice(0, 160)}` : ''}`,
    );
  }
  const body = await readJson<{ data?: Array<{ id?: string }> }>(response);
  if (!Array.isArray(body.data)) throw new Error('Kilo Code returned an unreadable model catalog.');
  return body.data.flatMap((row) => (typeof row.id === 'string' && row.id ? [row.id] : []));
}
