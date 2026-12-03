import type { ProviderAdapter, ProviderCredential, ProviderRequestContext } from './index.js';

/**
 * One contract for a credential's renewal, with the Core owning *when* and the adapter owning *how*.
 *
 * `CredentialLifecycle` already answers "has this expired?" without a request. This is the other
 * half: renew the credential through the adapter method the renewal pass already trusts, so the
 * first implementation changes no wire behavior and lifecycle providers can adopt it without each
 * one teaching the Core a new branch.
 *
 * **Only `refresh` remains.** `describe` and `revoke` were never called: describing a credential is
 * what `CredentialLifecycle` and `listConnectionsWithExpiry` already do, and no route revokes one
 * (removing the connection does that). A contract method with no caller is a promise the system does
 * not keep, so the seam is as wide as its one use.
 */
export interface CredentialProvisioner {
  refresh(credential: ProviderCredential, context?: ProviderRequestContext): Promise<ProviderCredential | undefined>;
}

export type ProvisionerAdapter = Pick<ProviderAdapter, 'renewCredential'> & { isCredentialExpired?: ProviderAdapter['isCredentialExpired'] };

export class AdapterCredentialProvisioner implements CredentialProvisioner {
  constructor(private readonly adapter: ProvisionerAdapter) {}

  async refresh(credential: ProviderCredential, _context?: ProviderRequestContext) {
    if (typeof this.adapter.renewCredential !== 'function') return undefined;
    const renewed = await this.adapter.renewCredential(credential);
    return renewed ?? undefined;
  }
}
