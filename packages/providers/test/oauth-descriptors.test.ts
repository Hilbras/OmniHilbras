import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  beginDescriptorCallback,
  beginDescriptorSignIn,
  exchangeDescriptorCode,
  pollDescriptorSignIn,
} from '../src/auth/descriptors.ts';

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

describe('coding-tool OAuth descriptors', () => {
  it('builds the Cline callback URL and reads its base64 token blob', async () => {
    const callback = beginDescriptorCallback('cline', 'http://localhost:9999/callback');
    const url = new URL(callback.url);
    assert.equal(url.searchParams.get('client_type'), 'extension');
    assert.equal(url.searchParams.get('callback_url'), 'http://localhost:9999/callback');

    const encoded = Buffer.from(
      JSON.stringify({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: null }),
    ).toString('base64');
    const result = await exchangeDescriptorCode('cline', encoded, {
      redirectUri: 'http://localhost:9999/callback',
      state: '',
    });
    assert.equal(result.status, 'connected');
    if (result.status === 'connected') assert.equal(result.accessToken, 'access-1');
  });

  it('builds a PKCE callback for Claude Code and exchanges the code', async () => {
    const callback = beginDescriptorCallback('claude-code', 'http://localhost:9998/callback');
    const url = new URL(callback.url);
    assert.equal(url.searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(callback.codeVerifier);

    const result = await exchangeDescriptorCode(
      'claude-code',
      'code-1#state-1',
      { redirectUri: 'http://localhost:9998/callback', state: callback.state, codeVerifier: callback.codeVerifier },
      {
        fetchImpl: (async () =>
          json({ access_token: 'claude-access', refresh_token: 'claude-refresh', expires_in: 3600 })) as typeof fetch,
      },
    );
    assert.equal(result.status, 'connected');
    if (result.status === 'connected') {
      assert.equal(result.accessToken, 'claude-access');
      assert.equal(result.refreshToken, 'claude-refresh');
    }
  });

  it('starts and polls a CodeBuddy session', async () => {
    let tokenCalls = 0;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.includes('/auth/state')) {
        assert.equal(init?.method, 'POST');
        return json({ code: 0, data: { state: 'state-1', authUrl: 'https://codebuddy.test/approve' } });
      }
      if (url.includes('/auth/token')) {
        tokenCalls++;
        return tokenCalls === 1
          ? json({ code: 11217, msg: 'pending' })
          : json({ code: 0, data: { accessToken: 'cb-access', refreshToken: 'cb-refresh', expiresIn: 3600 } });
      }
      return json({}, 404);
    }) as typeof fetch;

    const start = await beginDescriptorSignIn('codebuddy-cn', { fetchImpl });
    assert.equal(start.verificationUrl, 'https://codebuddy.test/approve');
    assert.equal(start.data.state, 'state-1');
    assert.equal((await pollDescriptorSignIn('codebuddy-cn', start.data, { fetchImpl })).status, 'pending');
    const connected = await pollDescriptorSignIn('codebuddy-cn', start.data, { fetchImpl });
    assert.equal(connected.status, 'connected');
    if (connected.status === 'connected') assert.equal(connected.accessToken, 'cb-access');
  });

  it('starts a MiniMax device flow with PKCE and polls it', async () => {
    const fetchImpl = (async (url: string) => {
      if (url.includes('/device/code')) {
        return json({
          user_code: 'MINI-1',
          device_code: 'device-1',
          verification_uri: 'https://minimax.test/device',
          expires_in: 600,
        });
      }
      return json({ access_token: 'mini-access', refresh_token: 'mini-refresh', expires_in: 3600 });
    }) as typeof fetch;

    const start = await beginDescriptorSignIn('minimax-code', { fetchImpl });
    assert.equal(start.userCode, 'MINI-1');
    assert.equal(typeof start.data.codeVerifier, 'string');
    const connected = await pollDescriptorSignIn('minimax-code', start.data, { fetchImpl });
    assert.equal(connected.status, 'connected');
  });
});
