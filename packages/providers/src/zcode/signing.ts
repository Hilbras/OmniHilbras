import {
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign as signData,
} from 'node:crypto';

/**
 * ZCode client-signing v4 (from the installed ZCode 4.2.1 app, described in docs/zcode-4-protocol.md).
 *
 * A coding-plan API key must sign every business request:
 *
 *   1. Handshake `POST /api/paas/c1f3a7e2/v2/client/get_sign_key` with an HMAC-SHA256 signature
 *      over (apiKeyId, ts, nonce) — the response carries an AES-GCM-encrypted Ed25519 private key.
 *   2. Sign `(apiKeyId, ts, clientVersion, sessionId, nonce)` with that Ed25519 key and attach
 *      `X-Client-Ts`, `X-Client-Version`, `X-Client-Sig`, `X-Session-Id`, `X-Client-Nonce`,
 *      `X-App-Id`, `X-Client-Pow` (a small proof-of-work over the same tuple).
 *
 * The account (Start Plan JWT) mode does not sign; its own endpoint is reached through the routing
 * map from `GET /api/v1/agent/configs` and a plain `Authorization: Bearer` header. Only the API-key
 * shape (`<apiKeyId>.<secret>`) or a `zcode.chatglm.site` / `api.chatglm.site` host signs.
 */

const HAND_SIGN_KEY = 'get_sign_key';
const KDF_SALT = 'WD_CLIENT_SIGN_KDF_SALT';
const HKDF_HANDSHAKE = 'getSignKey_hmac';
const HKDF_ED25519 = 'ed25519_priv';
const APP_ID = 'zcode';
const POW_BITS = 8;
const CLIENT_VERSION_FALLBACK = '4.0.0';
const HANDSHAKE_PATH = '/api/paas/c1f3a7e2/v2/client/get_sign_key';

export interface ZcodeSigningCredential {
  /** `api_key` from the JWT (or the part before the dot in `<apiKeyId>.<secret>`). */
  apiKeyId: string;
  /** The HMAC secret: the whole JWT for the JWT form, or the part after the dot for the API-key form. */
  secret: string;
  /** The raw credential string sent as the Authorization header on the handshake. */
  credential: string;
  /** Which body field the handshake expects: `apiKey` or `accessToken`. */
  handshakeField: 'apiKey' | 'accessToken';
}

/**
 * Parse a ZCode credential into the signing shape.
 *
 * - A JWT (`a.b.c`): the middle payload's `api_key` is the id, the whole token is the secret and
 *   the handshake field is `accessToken`.
 * - `<apiKeyId>.<secret>` (exactly one dot): the left part is the id, the right part the secret and
 *   the handshake field is `apiKey`.
 * Anything else has no signing credential and is returned undefined.
 */
export function parseZcodeSigningCredential(raw: string): ZcodeSigningCredential | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const parts = value.split('.');
  if (parts.length === 3 && parts[2]) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1]!.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
      const apiKey = typeof payload?.api_key === 'string' ? payload.api_key.trim() : '';
      if (apiKey) {
        return { apiKeyId: apiKey, secret: value, credential: value, handshakeField: 'accessToken' };
      }
    } catch {
      // Fall through to the API-key shape; a malformed JWT is not a JWT.
    }
  }
  const dot = value.indexOf('.');
  if (dot > 0 && dot === value.lastIndexOf('.') && value.slice(0, dot).trim() && value.slice(dot + 1).trim()) {
    return {
      apiKeyId: value.slice(0, dot),
      secret: value.slice(dot + 1),
      credential: value,
      handshakeField: 'apiKey',
    };
  }
  return undefined;
}

function hkdf(secret: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from(KDF_SALT, 'utf8'), Buffer.from(info, 'utf8'), 32),
  );
}

function sha256(data: string): Buffer {
  return createHash('sha256').update(data, 'utf8').digest();
}

function leadingZeroBits(bytes: Buffer, bits: number): boolean {
  const full = Math.floor(bits / 8);
  for (let i = 0; i < full; i += 1) if (bytes[i] !== 0) return false;
  const rest = bits % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return ((bytes[full] ?? 0xff) & mask) === 0;
}

/** The small proof-of-work the gateway verifies alongside the signature. */
export function solveZcodePow(input: {
  apiKeyId: string;
  appId: string;
  sessionId: string;
  ts: string;
  powBits: number;
  nonce?: string;
}): string {
  const prefix = sha256(`${input.apiKeyId}\n${input.appId}\n${input.sessionId}\n${input.ts}`)
    .toString('hex')
    .slice(0, 32);
  const nonce = input.nonce ?? randomBytes(12).toString('hex');
  for (let i = 0; i <= 0xffffffff; i += 1) {
    const candidate = `${nonce}${i.toString(16).padStart(8, '0')}`;
    if (leadingZeroBits(sha256(`${prefix}\n${candidate}`), input.powBits)) return candidate;
  }
  throw new Error('Unable to solve ZCode client request proof of work');
}

function handshakeSignature(secret: string, apiKeyId: string, ts: string, nonce: string): string {
  const key = hkdf(secret, HKDF_HANDSHAKE);
  return createHmac('sha256', key).update(`${HAND_SIGN_KEY}\n${apiKeyId}\n${ts}\n${nonce}`, 'utf8').digest('base64');
}

/** Decrypt `privateCipher` (base64 iv(12) || AES-256-GCM ciphertext+tag, AAD = apiKeyId) to the Ed25519 key. */
function decryptPrivateKey(apiKeyId: string, privateCipher: string): ReturnType<typeof createPrivateKey> {
  const raw = Buffer.from(privateCipher, 'base64');
  // iv (12) + tag (16) + at least one byte of ciphertext.
  if (raw.length <= 28) throw new Error('ZCode signing handshake returned a short private key');
  const key = hkdf(apiKeyId, HKDF_ED25519);
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(apiKeyId, 'utf8'));
  decipher.setAuthTag(tag);
  const der = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

export interface ZcodeSigningOptions {
  fetchImpl?: typeof fetch;
  clientVersion?: string;
  /** Override the handshake origin (tests). Defaults to the request origin. */
  handshakeUrl?: string;
}

interface CachedKey {
  privateKey: ReturnType<typeof createPrivateKey>;
  expiresAt: number;
}

const keyCache = new Map<string, CachedKey>();

/**
 * Build the signed headers for one ZCode business request.
 *
 * The key is fetched once per credential and cached; the session id is per request (the gateway
 * verifies it as part of the signature). Returns the headers to merge into the request.
 */
export async function buildZcodeSignedHeaders(
  credential: ZcodeSigningCredential,
  origin: string,
  options: ZcodeSigningOptions = {},
): Promise<Record<string, string>> {
  const clientVersion = options.clientVersion ?? CLIENT_VERSION_FALLBACK;
  const sessionId = randomBytes(16).toString('hex');
  const ts = String(Date.now());
  const nonce = randomBytes(16).toString('hex');

  const privateKey = await ensurePrivateKey(credential, origin, options);
  const signature = signData(
    null,
    Buffer.from(`${credential.apiKeyId}\n${ts}\n${clientVersion}\n${sessionId}\n${nonce}`, 'utf8'),
    privateKey,
  ).toString('base64');
  const pow = solveZcodePow({
    apiKeyId: credential.apiKeyId,
    appId: APP_ID,
    sessionId,
    ts,
    powBits: POW_BITS,
  });
  return {
    'X-Client-Ts': ts,
    'X-Client-Version': clientVersion,
    'X-Client-Sig': signature,
    'X-Session-Id': sessionId,
    'X-Client-Nonce': nonce,
    'X-App-Id': APP_ID,
    'X-Client-Pow': pow,
  };
}

async function ensurePrivateKey(
  credential: ZcodeSigningCredential,
  origin: string,
  options: ZcodeSigningOptions,
): Promise<ReturnType<typeof createPrivateKey>> {
  const cacheKey = `${origin}|${credential.apiKeyId}`;
  const cached = keyCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.privateKey;

  const url = options.handshakeUrl ?? new URL(HANDSHAKE_PATH, origin).toString();
  const ts = String(Date.now());
  const nonce = randomBytes(16).toString('hex');
  const sig = handshakeSignature(credential.secret, credential.apiKeyId, ts, nonce);
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(url, {
    method: 'POST',
    headers: {
      authorization: credential.credential,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      [credential.handshakeField]: credential.credential,
      nonce,
      sig,
      ts,
    }),
  });
  if (response.status !== 200) {
    throw new Error(`ZCode signing handshake failed (HTTP ${response.status}).`);
  }
  const body = (await response.json()) as { code?: number; msg?: string; data?: { privateCipher?: string } };
  if (body.code !== 200) {
    throw new Error(`ZCode signing handshake was rejected: ${body.msg ?? `code ${String(body.code)}`}`);
  }
  const privateCipher = body.data?.privateCipher;
  if (!privateCipher) throw new Error('ZCode signing handshake omitted privateCipher.');
  const privateKey = decryptPrivateKey(credential.apiKeyId, privateCipher);
  const expiresAt = Date.now() + 10 * 60_000;
  keyCache.set(cacheKey, { privateKey, expiresAt });
  return privateKey;
}

/** Clear the cached signing keys (tests, or after a verify-rejected response). */
export function clearZcodeSigningKeyCache(): void {
  keyCache.clear();
}

/**
 * Whether a ZCode connection must sign its requests: the API-key shape or a chatglm.site host.
 * The Start Plan account JWT does not sign.
 */
export function zcodeRequiresSigning(raw: string | undefined, baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'api.chatglm.site' || host === 'zcode.chatglm.site') return true;
  } catch {
    // Ignore an unparseable URL; fall through to the credential shape.
  }
  if (!raw) return false;
  // A three-part JWT is the account (Start Plan) shape; the two-part `id.secret` is an API key.
  return parseZcodeSigningCredential(raw)?.handshakeField === 'apiKey';
}

/** The Z.ai coding-plan Anthropic base (the app's `zai-api` template, `/v1` appended by our wire). */
export const ZCODE_ZAI_API_BASE = 'https://api.z.ai/api/anthropic/v1';
/** The BigModel coding-plan Anthropic base (the app's `bigmodel-api` template). */
export const ZCODE_BIGMODEL_API_BASE = 'https://open.bigmodel.cn/api/anthropic/v1';
/** The Start Plan account endpoint the card defaults to. */
export const ZCODE_START_PLAN_BASE = 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1';

/**
 * The base URL a ZCode connection should actually use.
 *
 * A coding-plan API key is signed by its own origin (`api.z.ai` or `open.bigmodel.cn`), not the
 * Start Plan endpoint. The card's default endpoint is the Start Plan one, so an API-key connection
 * left at that default is redirected to the Z.ai coding-plan base. A connection that names another
 * endpoint is respected as written (BigModel key holders point it at open.bigmodel.cn).
 */
export function zcodeEffectiveBaseUrl(raw: string | undefined, endpoint: string | undefined): string | undefined {
  if (!zcodeRequiresSigning(raw, endpoint ?? ZCODE_START_PLAN_BASE)) return undefined;
  const trimmed = endpoint?.trim();
  if (!trimmed) return ZCODE_ZAI_API_BASE;
  let host = '';
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return ZCODE_ZAI_API_BASE;
  }
  // The Start Plan host cannot serve a signed coding-plan key; use the Z.ai coding-plan base.
  if (host === 'zcode.z.ai') return ZCODE_ZAI_API_BASE;
  return undefined;
}
