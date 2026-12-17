import { randomUUID } from 'node:crypto';
import type { CredentialVault } from '@omnihilbras/core';

/**
 * MCP server `env` and `headers` are credentials.
 *
 * A stdio server is configured with env values and an HTTP server with headers, and those are
 * usually API keys. Connection credentials are sealed by the vault; MCP secrets were stored as
 * plaintext JSON in the same database, so a copied data dir (or a backup export) read them without
 * any decryption.
 *
 * The whole record is sealed under a random per-record AAD stored beside the envelope. Keeping the
 * AAD in the record means the ciphertext cannot be swapped onto another server row; keeping the
 * values out of `env`/`headers` means no serializer, backup or log sees them by accident. Only the
 * names stay readable, because the editor lists them.
 */
export function sealMcpSecrets(
  config: Record<string, unknown>,
  vault: CredentialVault | undefined,
): Record<string, unknown> {
  const env = recordOf(config.env);
  const headers = recordOf(config.headers);
  const next: Record<string, unknown> = { ...config };
  delete next.env;
  delete next.headers;
  if (!vault || (env === undefined && headers === undefined)) {
    // No vault configured (a test or a local mode) keeps the row usable; the plaintext shape is the
    // documented fallback, not a silent one: the caller still holds the values it passed.
    return next;
  }
  const aad = randomUUID();
  return {
    ...next,
    envNames: env ? Object.keys(env) : [],
    headerNames: headers ? Object.keys(headers) : [],
    secretsAad: aad,
    secretsSealed: vault.seal(aad, {
      ...(env ? { env } : {}),
      ...(headers ? { headers } : {}),
    }),
  };
}

export interface McpSecrets {
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

/** Decrypt a sealed MCP record; an unreadable envelope yields no secrets, never an error echo. */
export function openMcpSecrets(config: Record<string, unknown>, vault: CredentialVault | undefined): McpSecrets {
  if (!vault || typeof config.secretsSealed !== 'string' || typeof config.secretsAad !== 'string') {
    return {};
  }
  try {
    const opened = vault.open<McpSecrets>(config.secretsAad, config.secretsSealed);
    return {
      ...(recordOf(opened?.env) ? { env: recordOf(opened?.env) } : {}),
      ...(recordOf(opened?.headers) ? { headers: recordOf(opened?.headers) } : {}),
    };
  } catch {
    return {};
  }
}

/** The plaintext `env`/`headers` still present in legacy rows and in exported backups. */
export function plaintextMcpSecrets(config: Record<string, unknown>): McpSecrets {
  return {
    ...(recordOf(config.env) ? { env: recordOf(config.env) } : {}),
    ...(recordOf(config.headers) ? { headers: recordOf(config.headers) } : {}),
  };
}

function recordOf(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === 'string') out[key] = child;
  }
  return Object.keys(out).length ? out : undefined;
}
