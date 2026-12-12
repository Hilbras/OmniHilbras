import { createCipheriv, createHash, constants as cryptoConstants, publicEncrypt, randomUUID } from 'node:crypto';

/** Qoder's COSY request signing, rebuilt from the Qoder CLI's public wire behaviour. */
const RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`;

const IDE_VERSION = '1.0.0';
const CLIENT_TYPE = '5';
const DATA_POLICY = 'disagree';
const LOGIN_VERSION = 'v2';
const MACHINE_OS = 'x86_64_windows';
const MACHINE_TYPE = '5';

function md5(input: Buffer | string): string {
  return createHash('md5').update(input).digest('hex');
}

function encryptAes(plaintext: string, key: string): string {
  const iv = Buffer.from(key, 'utf8').subarray(0, 16);
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), iv);
  cipher.setAutoPadding(false);
  const data = Buffer.from(plaintext, 'utf8');
  const padding = 16 - (data.length % 16);
  const padded = Buffer.concat([data, Buffer.alloc(padding, padding)]);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

function encryptRsa(value: string): string {
  return publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: cryptoConstants.RSA_PKCS1_PADDING },
    Buffer.from(value, 'utf8'),
  ).toString('base64');
}

function sigPath(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    return pathname.startsWith('/algo') ? pathname.slice('/algo'.length) : pathname;
  } catch {
    return '';
  }
}

/** Stable machine id derived from the Qoder user id (a random one rejoins the model queue). */
export function deriveMachineId(seed: string): string {
  if (!seed) return randomUUID();
  const digest = createHash('sha256').update(`qoder-machine\0${seed}`).digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `a${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

export type QoderCosyCredentials = {
  userId: string;
  authToken: string;
  name?: string;
  email?: string;
  machineId?: string;
};

/** Build the Cosy-* headers for one request, over the exact bytes being sent. */
export function cosyHeaders(body: Buffer, url: string, credentials: QoderCosyCredentials): Record<string, string> {
  if (!credentials.userId) throw new Error('Qoder user id is empty');
  if (!credentials.authToken) throw new Error('Qoder access token is empty');
  const aesKey = randomUUID().slice(0, 16);
  const info = encryptAes(
    JSON.stringify({
      uid: credentials.userId,
      security_oauth_token: credentials.authToken,
      name: credentials.name ?? '',
      aid: '',
      email: credentials.email ?? '',
    }),
    aesKey,
  );
  const cosyKey = encryptRsa(aesKey);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const requestId = randomUUID();
  const payload = Buffer.from(
    JSON.stringify({ version: 'v1', requestId, info, cosyVersion: IDE_VERSION, ideVersion: '' }),
    'utf8',
  ).toString('base64');
  const signature = md5(
    Buffer.from(`${payload}\n${cosyKey}\n${timestamp}\n${body.toString('latin1')}\n${sigPath(url)}`, 'latin1'),
  );
  const machineId = credentials.machineId || deriveMachineId(credentials.userId);
  return {
    Authorization: `Bearer COSY.${payload}.${signature}`,
    'Cosy-Key': cosyKey,
    'Cosy-User': credentials.userId,
    'Cosy-Date': timestamp,
    'Cosy-Version': IDE_VERSION,
    'Cosy-Machineid': machineId,
    'Cosy-Machinetoken': machineId,
    'Cosy-Machinetype': MACHINE_TYPE,
    'Cosy-Machineos': MACHINE_OS,
    'Cosy-Clienttype': CLIENT_TYPE,
    'Cosy-Clientip': '127.0.0.1',
    'Cosy-Bodyhash': md5(body),
    'Cosy-Bodylength': String(body.length),
    'Cosy-Sigpath': sigPath(url),
    'Cosy-Data-Policy': DATA_POLICY,
    'Cosy-Organization-Id': '',
    'Cosy-Organization-Tags': '',
    'Login-Version': LOGIN_VERSION,
    'X-Request-Id': randomUUID(),
  };
}
