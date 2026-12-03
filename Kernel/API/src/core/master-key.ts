import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicCreateExclusive, ensureSecureDirectory, readOptionalFile } from './secure-store.js';

/**
 * The installation's 32-byte master key, shared by the credential vault and the smaller secret
 * stores (tunnel tokens, webhook signing secrets, proxy-pool credentials).
 *
 * `LocalConnectionStore` grew this logic first and owns `secrets.key`; this module is the same rule
 * read without a connection store in scope, so a tunnel saved before the first provider connection
 * creates the file the vault will later use. `atomicCreateExclusive` makes the create race safe:
 * exactly one generator wins and both readers get the winner's bytes.
 */

function decodeConfiguredMasterKey(value: string) {
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, 'hex');
  return Buffer.from(value, 'base64');
}

export function normalizeMasterKey(value: Uint8Array) {
  const key = Buffer.from(value);
  if (key.length !== 32) throw new Error('Local credential master key must be 32 bytes.');
  return key;
}

export function parseMasterKey(value: string | undefined) {
  const normalized = value?.trim();
  return normalized ? normalizeMasterKey(decodeConfiguredMasterKey(normalized)) : undefined;
}

/**
 * Reads `secrets.key` under the data directory, or creates it once.
 *
 * An operator-provided `OMNIHILBRAS_MASTER_KEY` wins over the file, exactly as it does for the vault.
 */
export async function loadOrCreateMasterKey(
  directory: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Buffer> {
  const configured = parseMasterKey(env.OMNIHILBRAS_MASTER_KEY);
  if (configured) return configured;
  await ensureSecureDirectory(directory);
  const keyPath = join(directory, 'secrets.key');
  const existing = await readOptionalFile(keyPath, 128);
  if (existing) {
    const text = existing.toString('utf8').trim();
    if (!text) throw new Error('Local credential key file is empty.');
    return normalizeMasterKey(Buffer.from(text, 'base64'));
  }
  const generated = randomBytes(32);
  await atomicCreateExclusive(keyPath, `${generated.toString('base64')}\n`);
  const created = await readFile(keyPath, 'utf8');
  return normalizeMasterKey(Buffer.from(created.trim(), 'base64'));
}
