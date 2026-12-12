import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;
const DEK_BYTES = 32;

export interface AeadBox {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface SealedValue {
  v: 1;
  keyId?: string;
  dek: AeadBox;
  payload: AeadBox;
}

function encrypt(key: Buffer, plaintext: Buffer, aad: string): AeadBox {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function decrypt(key: Buffer, box: AeadBox, aad: string): Buffer {
  const iv = Buffer.from(box.iv, 'base64');
  const tag = Buffer.from(box.tag, 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('malformed AEAD box');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(box.ciphertext, 'base64')), decipher.final()]);
}

/**
 * Envelope encryption: a random DEK encrypts the payload; the KEK wraps the DEK.
 * The record id is bound as AAD to both layers, so a sealed value cannot be
 * transplanted onto another record.
 */
export function seal(plaintext: Buffer | string, kek: Buffer, recordId: string, keyId?: string): SealedValue {
  if (kek.length !== DEK_BYTES) throw new Error('KEK must be 32 bytes');
  if (!recordId) throw new Error('recordId is required');
  const dek = randomBytes(DEK_BYTES);
  const payload = encrypt(
    dek,
    Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8'),
    `payload:${recordId}:v1`,
  );
  const wrapped = encrypt(kek, dek, `dek:${recordId}:v1`);
  return { v: 1, ...(keyId ? { keyId } : {}), dek: wrapped, payload };
}

export function open(sealed: SealedValue, kek: Buffer, recordId: string): Buffer {
  if (kek.length !== DEK_BYTES) throw new Error('KEK must be 32 bytes');
  if (sealed.v !== 1) throw new Error(`unsupported sealed value version: ${String(sealed.v)}`);
  const dek = decrypt(kek, sealed.dek, `dek:${recordId}:v1`);
  if (dek.length !== DEK_BYTES) throw new Error('wrapped DEK has the wrong length');
  return decrypt(dek, sealed.payload, `payload:${recordId}:v1`);
}

export function openText(sealed: SealedValue, kek: Buffer, recordId: string): string {
  return open(sealed, kek, recordId).toString('utf8');
}

/** Re-wraps the DEK under a new KEK without re-encrypting the payload. */
export function rewrap(
  sealed: SealedValue,
  oldKek: Buffer,
  newKek: Buffer,
  recordId: string,
  keyId?: string,
): SealedValue {
  const dek = decrypt(oldKek, sealed.dek, `dek:${recordId}:v1`);
  const nextKeyId = keyId ?? sealed.keyId;
  return {
    ...sealed,
    ...(nextKeyId ? { keyId: nextKeyId } : {}),
    dek: encrypt(newKek, dek, `dek:${recordId}:v1`),
  };
}
