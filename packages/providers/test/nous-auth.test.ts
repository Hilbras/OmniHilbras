import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { beginNousDeviceSignIn, pollNousDeviceSignIn, refreshNousCredential } from '../src/auth/nous.ts';

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

describe('Nous Portal auth', () => {
  it('starts a device sign-in with the public hermes-cli client', async () => {
    let body = '';
    const signIn = await beginNousDeviceSignIn({
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        body = String(init?.body ?? '');
        return json({
          device_code: 'device-1',
          user_code: 'ABCD-EFGH',
          verification_uri_complete: 'https://portal.nousresearch.com/device?code=ABCD-EFGH',
          expires_in: 600,
        });
      }) as typeof fetch,
    });
    assert.equal(signIn.deviceCode, 'device-1');
    assert.equal(signIn.userCode, 'ABCD-EFGH');
    assert.match(signIn.verificationUrl, /ABCD-EFGH/);
    assert.match(body, /client_id=hermes-cli/);
    assert.match(body, /inference%3Amint_agent_key/);
  });

  it('polls pending, then exchanges for an agent key', async () => {
    let tokenCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/oauth/token')) {
        tokenCalls++;
        if (tokenCalls === 1) return json({ error: 'authorization_pending' });
        return json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 });
      }
      if (url.endsWith('/agent-key')) return json({ api_key: 'agent-key-1', expires_at: '2026-12-11T00:00:00.000Z' });
      return json({}, 404);
    }) as typeof fetch;

    const pending = await pollNousDeviceSignIn('d', { fetchImpl });
    assert.equal(pending.status, 'pending');

    const connected = await pollNousDeviceSignIn('d', { fetchImpl });
    assert.equal(connected.status, 'connected');
    if (connected.status !== 'connected') return;
    assert.equal(connected.accessToken, 'access-1');
    assert.equal(connected.refreshToken, 'refresh-1');
    assert.equal(connected.agentKey, 'agent-key-1');
    assert.equal(connected.expiresAt, '2026-12-11T00:00:00.000Z');
  });

  it('refreshes the Portal token and mints a new agent key', async () => {
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/oauth/token')) return json({ access_token: 'access-2', expires_in: 3600 });
      if (url.endsWith('/agent-key')) return json({ api_key: 'agent-key-2', expires_at: '2026-12-11T01:00:00.000Z' });
      return json({}, 404);
    }) as typeof fetch;
    const next = await refreshNousCredential({ accessToken: 'agent-key-1', refreshToken: 'refresh-1' }, { fetchImpl });
    assert.equal(next?.accessToken, 'agent-key-2');
    assert.equal(next?.refreshToken, 'refresh-1');
    assert.equal(next?.expiresAt, '2026-12-11T01:00:00.000Z');
  });
});
