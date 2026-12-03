import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterCredentialProvisioner } from '../dist/src/core/credential-provisioner.js';

/**
 * The provisioner is the renewal seam around the method the renewal pass already trusts.
 *
 * It used to declare `describe` and `revoke` as well, and neither had a caller: describing a
 * credential is `CredentialLifecycle`/`listConnectionsWithExpiry`, and revoking is removing the
 * connection. Those methods and their tests were removed so the contract states exactly what the
 * system uses.
 */

test('refresh delegates to the adapter, and a provider that cannot renew says so', async () => {
  const calls = [];
  const renewing = new AdapterCredentialProvisioner({
    renewCredential: async (credential) => { calls.push(credential); return { ...credential, value: 'new-token', expiresAt: '2030-01-01T00:00:00.000Z' }; },
  });
  const oauth = { type: 'oauth', value: 'old-token', refreshToken: 'refresh', expiresAt: new Date(Date.now() + 30_000).toISOString() };
  const renewed = await renewing.refresh(oauth);
  assert.equal(renewed?.value, 'new-token');
  assert.equal(calls.length, 1);

  const unable = new AdapterCredentialProvisioner({});
  assert.equal(await unable.refresh(oauth), undefined, 'an adapter without renewal was asked anyway');
});
