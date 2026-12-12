import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { KEY_BYTES } from './kdf.ts';

export interface KeyfileResult {
  key: Buffer;
  created: boolean;
  path: string;
}

/**
 * Loads a 32-byte KEK from a keyfile, or creates one with 0600 permissions.
 * The 'wx' flag makes creation atomic so two launchers cannot clobber each other.
 */
export function loadOrCreateKeyfile(path: string): KeyfileResult {
  if (existsSync(path)) {
    const encoded = readFileSync(path, 'utf8').trim();
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== KEY_BYTES) throw new Error(`keyfile ${path} does not contain a 32-byte key`);
    chmodSync(path, 0o600);
    return { key, created: false, path };
  }
  const key = randomBytes(KEY_BYTES);
  writeFileSync(path, `${key.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return { key, created: true, path };
}
