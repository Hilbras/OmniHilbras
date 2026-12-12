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
): ConnectionCredential | undefined {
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
