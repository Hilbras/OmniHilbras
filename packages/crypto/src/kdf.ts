import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number },
) => Promise<Buffer>;

export const KEY_BYTES = 32;
export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
export const ARGON2_PARAMS = { memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

export type KdfAlgorithm = 'scrypt' | 'argon2id';

export interface KdfDescriptor {
  algorithm: KdfAlgorithm;
  salt: string;
  params: Record<string, number>;
}

export interface Kek {
  key: Buffer;
  descriptor: KdfDescriptor;
}

function toBase64(value: Buffer): string {
  return value.toString('base64');
}

function fromBase64(value: string): Buffer {
  return Buffer.from(value, 'base64');
}

export async function deriveScryptKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return scrypt(passphrase, salt, KEY_BYTES, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: 64 * 1024 * 1024,
  });
}

async function deriveArgon2Key(passphrase: string, salt: Buffer): Promise<Buffer> {
  const module = (await import('@node-rs/argon2')) as unknown as {
    hashRaw?: (password: string, options: Record<string, unknown>) => Promise<Buffer>;
  };
  if (typeof module.hashRaw !== 'function') throw new Error('argon2 hashRaw is unavailable');
  return module.hashRaw(passphrase, {
    salt,
    ...ARGON2_PARAMS,
    outputLen: KEY_BYTES,
    // Argon2id = 2 in the reference implementation (d=0, i=1, id=2).
    algorithm: 2,
  });
}

/**
 * Derives a KEK. Argon2id is preferred; if the native addon cannot be loaded
 * (e.g. the zero-dependency CLI bundle), scrypt is used and recorded so the
 * vault can always re-derive the same key.
 */
export async function createKek(passphrase: string, options: { algorithm?: KdfAlgorithm } = {}): Promise<Kek> {
  const salt = randomBytes(16);
  if (options.algorithm !== 'scrypt') {
    try {
      const key = await deriveArgon2Key(passphrase, salt);
      return {
        key,
        descriptor: {
          algorithm: 'argon2id',
          salt: toBase64(salt),
          params: { ...ARGON2_PARAMS, outputLen: KEY_BYTES },
        },
      };
    } catch {
      // fall through to scrypt
    }
  }
  const key = await deriveScryptKey(passphrase, salt);
  return {
    key,
    descriptor: {
      algorithm: 'scrypt',
      salt: toBase64(salt),
      params: { ...SCRYPT_PARAMS, keylen: KEY_BYTES },
    },
  };
}

export async function deriveKek(passphrase: string, descriptor: KdfDescriptor): Promise<Buffer> {
  const salt = fromBase64(descriptor.salt);
  if (salt.length !== 16) throw new Error('invalid KDF salt');
  if (descriptor.algorithm === 'argon2id') {
    return deriveArgon2Key(passphrase, salt);
  }
  if (descriptor.algorithm === 'scrypt') {
    return deriveScryptKey(passphrase, salt);
  }
  throw new Error(`unsupported KDF algorithm: ${String(descriptor.algorithm)}`);
}
