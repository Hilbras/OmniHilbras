import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pollZcodeOAuth, startZcodeOAuth } from '../src/zcode/oauth.ts';

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

test('the ZCode CLI flow returns the server authorize URL and keeps the poll token server-side', async () => {
  let seen = '';
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seen = `${String(init?.method)} ${url} ${String(init?.headers && (init.headers as Record<string, string>).authorization)}`;
    return json({
      code: 0,
      data: {
        flow_id: 'flow-1',
        poll_token: 'poll-secret',
        authorize_url: 'https://zcode.z.ai/api/v1/oauth/cli/authorize?flow_id=flow-1',
        expires_at: 1796949999,
        poll_interval_sec: 2,
      },
    });
  }) as unknown as typeof fetch;
  const start = await startZcodeOAuth('zai', { fetchImpl });
  assert.equal(start.flowId, 'flow-1');
  assert.equal(start.pollToken, 'poll-secret');
  assert.match(start.authorizeUrl, /flow_id=flow-1$/);
  assert.equal(start.expiresAt, 1796949999);
  assert.match(seen, /^POST https:\/\/zcode\.z\.ai\/api\/v1\/oauth\/cli\/init Bearer [0-9a-f]{64}$/);
});

test('a poll reports pending, then the account token and user id', async () => {
  let calls = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    assert.match(url, /\/api\/v1\/oauth\/cli\/poll\/flow-1$/);
    assert.equal((init?.headers as Record<string, string> | undefined)?.authorization, 'Bearer poll-secret');
    calls += 1;
    if (calls === 1) return json({ code: 0, data: { status: 'pending' } });
    return json({
      code: 0,
      data: {
        status: 'ready',
        token: 'zcode-jwt',
        user: { user_id: 'user-1' },
        zai: { access_token: 'zai-access' },
        bigmodel: { refresh_token: 'refresh-1' },
      },
    });
  }) as unknown as typeof fetch;
  assert.deepEqual(await pollZcodeOAuth('flow-1', 'poll-secret', { fetchImpl }), { status: 'pending' });
  const ready = await pollZcodeOAuth('flow-1', 'poll-secret', { fetchImpl });
  assert.equal(ready.status, 'ready');
  if (ready.status !== 'ready') return;
  assert.equal(ready.token, 'zcode-jwt');
  assert.equal(ready.accountUuid, 'user-1');
  assert.equal(ready.accessToken, 'zai-access');
  assert.equal(ready.refreshToken, 'refresh-1');
});
