import { createHash } from 'node:crypto';
import { open as openEnvelope, type SealedValue, seal } from '@omnihilbras/crypto';

/**
 * Per-record envelope encryption for credentials. The caller supplies the KEK
 * (derived from a passphrase or loaded from a keyfile/keychain) and a record id;
 * the id is bound as AAD so ciphertext cannot be moved between records.
 */
export class CredentialVault {
  private readonly kek: Buffer;
  private readonly keyId?: string;

  constructor(kek: Buffer, keyId?: string) {
    this.kek = kek;
    this.keyId = keyId;
  }

  seal(recordId: string, value: unknown): string {
    const sealed = seal(JSON.stringify(value), this.kek, recordId, this.keyId);
    return JSON.stringify(sealed);
  }

  open<T = unknown>(recordId: string, sealedJson: string): T {
    const sealed = JSON.parse(sealedJson) as SealedValue;
    return JSON.parse(openEnvelope(sealed, this.kek, recordId).toString('utf8')) as T;
  }
}

/**
 * A stored credential is bound to the endpoint it was saved for (2026-12-24 audit finding 002).
 *
 * The hash is stored beside the sealed credential in the connection's `data`
 * (`credentialEndpointHash`). Opening checks the hash against the connection's current endpoint;
 * a mismatch means the ciphertext was moved to another endpoint and the credential is treated as
 * absent. Legacy rows without a hash keep working: the binding is written on the next save.
 */
export function credentialEndpointHash(endpoint: unknown): string | undefined {
  if (typeof endpoint !== 'string') return undefined;
  const normalized = endpoint.trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized) return undefined;
  return createHash('sha256').update(normalized).digest('hex');
}

/** The fields a connection's `data` needs to store a credential bound to `endpoint`. */
export function boundCredentialFields(
  vault: CredentialVault,
  connectionId: string,
  endpoint: unknown,
  credential: unknown,
): { credential: string; credentialEndpointHash?: string } {
  const hash = credentialEndpointHash(endpoint);
  return {
    credential: vault.seal(connectionId, credential),
    ...(hash ? { credentialEndpointHash: hash } : {}),
  };
}

/**
 * A stored credential, in the two shapes the gateway writes.
 *
 * An API-key connection carries `apiKey`; an OAuth connection carries `accessToken` (and whatever the
 * provider needs to renew or scope it). The bearer both travel as is `credentialBearer`, so the
 * router, the probe and the health route cannot disagree about which field authenticates.
 */
export type ConnectionCredential = {
  type?: 'api-key' | 'oauth';
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  orgId?: string;
  email?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  profileArn?: string;
  /** Kiro chooses its upstream surface from these; other providers ignore them. */
  authMethod?: string;
  region?: string;
  tokenEndpoint?: string;
  scope?: string;
  [key: string]: unknown;
};

export function openConnectionCredential(
  vault: CredentialVault,
  connectionId: string,
  sealed: string,
  binding?: { endpoint?: unknown; endpointHash?: unknown },
): ConnectionCredential | undefined {
  /**
   * A stored credential is valid only for the endpoint it was sealed for. A connection whose
   * saved `credentialEndpointHash` disagrees with its current `endpoint` has had one of the two
   * changed independently; treat the credential as absent rather than sending it to another host.
   * Rows without a hash predate the binding and keep working.
   */
  if (binding && typeof binding.endpointHash === 'string' && binding.endpointHash) {
    const current = credentialEndpointHash(binding.endpoint);
    if (!current || current !== binding.endpointHash) return undefined;
  }
  try {
    return vault.open<ConnectionCredential>(connectionId, sealed);
  } catch {
    return undefined;
  }
}

export function credentialBearer(credential: ConnectionCredential | undefined): string | undefined {
  if (!credential) return undefined;
  if (typeof credential.accessToken === 'string' && credential.accessToken) return credential.accessToken;
  if (typeof credential.apiKey === 'string' && credential.apiKey) return credential.apiKey;
  return undefined;
}
