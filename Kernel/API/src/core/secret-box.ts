import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Field-level encryption for the small stores that carry a credential but are not the vault.
 *
 * A tunnel token, a webhook signing secret and a proxy URL with `user:pass@` were stored in plain
 * JSON. They are encrypted here with the installation master key (`secrets.key`, the same key the
 * connection vault uses), under a domain-separated HKDF label, so a file copied without that key is
 * unreadable. The envelope is self-describing: `obx1:` plus base64 JSON, which makes migration
 * observable — a legacy plaintext value simply does not carry the prefix.
 */

const prefix = 'obx1:';
const aad = Buffer.from('omnihilbras-subsecret-v1');

type Envelope = { v: 1; salt: string; iv: string; tag: string; data: string };

function deriveKey(masterKey: Uint8Array, salt: Buffer): Buffer {
  // HKDF, not one scrypt per field: the master key already carries the work factor, and a proxy pool
  // may hold dozens of entries whose save must not cost a second each.
  return Buffer.from(hkdfSync('sha256', Buffer.from(masterKey), salt, Buffer.from('omnihilbras-subsecret-field'), 32));
}

export function isSealedSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(prefix);
}

export function sealSecret(plaintext: string, masterKey: Uint8Array): string {
  if (!plaintext) return plaintext;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(masterKey, salt), iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const envelope: Envelope = {
    v: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
  return `${prefix}${Buffer.from(JSON.stringify(envelope)).toString('base64')}`;
}

export function openSecret(value: string, masterKey: Uint8Array): string {
  if (!isSealedSecret(value)) return value;
  const envelope = JSON.parse(Buffer.from(value.slice(prefix.length), 'base64').toString('utf8')) as Envelope;
  if (envelope?.v !== 1) throw new Error('The stored secret envelope has an unsupported version.');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(masterKey, Buffer.from(envelope.salt, 'base64')), Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
}
