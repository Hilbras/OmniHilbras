import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAdapterFor } from '../src/adapters/factory.ts';
import {
  beginOpencodeConsoleSignIn,
  isOpencodeFreeModel,
  listOpencodeConsoleModels,
  OPENCODE_CONSOLE,
  pollOpencodeConsoleSignIn,
  zenSessionId,
} from '../src/opencode-console/console.ts';

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as unknown as Response;
}

test('the device code page is on the web host, not the API host', async () => {
  const fetchImpl = (async (url: string) => {
    assert.equal(url, `${OPENCODE_CONSOLE.server}/auth/device/code`);
    return json({
      device_code: 'dev-1',
      user_code: 'ABCD-1234',
      verification_uri_complete: '/console/device?user_code=ABCD-1234',
      expires_in: 600,
    });
  }) as unknown as typeof fetch;
  const start = await beginOpencodeConsoleSignIn({ fetchImpl });
  assert.equal(start.deviceCode, 'dev-1');
  assert.equal(start.userCode, 'ABCD-1234');
  assert.equal(start.verificationUrl, 'https://opencode.ai/console/device?user_code=ABCD-1234');
  assert.equal(start.expiresIn, 600);
});

test('a pending poll stays pending; the connected poll resolves the first workspace', async () => {
  let tokenCalls = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/device/token')) {
      tokenCalls += 1;
      const body = JSON.parse(String(init?.body)) as { grant_type: string; device_code?: string };
      assert.equal(body.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
      if (tokenCalls === 1) return json({ error: 'authorization_pending' }, 400);
      return json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600 });
    }
    if (url.endsWith('/api/user')) return json({ id: 'user-1', email: 'dev@example.test' });
    if (url.endsWith('/api/orgs')) {
      return json([
        { id: 'org-b', name: 'Beta' },
        { id: 'org-a', name: 'Alpha' },
      ]);
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;

  assert.deepEqual(await pollOpencodeConsoleSignIn('dev-1', { fetchImpl }), { status: 'pending' });
  const poll = await pollOpencodeConsoleSignIn('dev-1', { fetchImpl });
  assert.equal(poll.status, 'connected');
  if (poll.status !== 'connected') return;
  assert.equal(poll.account, 'dev@example.test');
  assert.equal(poll.credential.accessToken, 'acc-1');
  assert.equal(poll.credential.orgId, 'org-a');
  assert.deepEqual(
    poll.workspaces.map((workspace) => workspace.id),
    ['org-a', 'org-b'],
  );
});

test('the catalog reads lanes from /api/config and drops models /api/v2 marks disabled', async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    if (url.endsWith('/api/config')) {
      assert.equal(headers['x-org-id'], 'org-a');
      return json({
        config: {
          provider: {
            opencode: {
              api: 'https://opencode.ai/inference/openai/v1/chat/completions',
              options: { headers: { 'x-opencode-org-id': 'org-a' } },
              models: {
                'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash', limit: { context: 200000 } },
                'claude-haiku-5-5': {
                  name: 'Claude Haiku 5.5',
                  provider: { api: 'https://opencode.ai/inference/anthropic/v1' },
                },
                'gpt-5.6-luna': {
                  name: 'GPT 5.6 Luna',
                  provider: { api: 'https://opencode.ai/inference/openai/v1/chat/completions' },
                },
              },
            },
          },
        },
      });
    }
    if (url.endsWith('/api/v2/config')) {
      return json({ providers: { opencode: { models: { 'gpt-5.6-luna': { disabled: true } } } } });
    }
    if (url.endsWith('/api/orgs')) return json([{ id: 'org-a', name: 'Alpha' }]);
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;

  const catalog = await listOpencodeConsoleModels({ accessToken: 'acc-1' }, { fetchImpl });
  assert.deepEqual(
    catalog.models.map((model) => model.id),
    ['claude-haiku-5-5', 'deepseek-v4.1-flash'],
  );
  const claude = catalog.models.find((model) => model.id === 'claude-haiku-5-5');
  assert.match(claude?.lane ?? '', /inference\/anthropic\/v1$/);
  assert.equal(catalog.orgId, 'org-a');
  assert.ok(calls.some((call) => call.url.endsWith('/api/config') && call.headers['x-org-id'] === 'org-a'));
});

test('free ids, session shape and the adapter factory', () => {
  assert.equal(isOpencodeFreeModel('deepseek-v4-flash-free'), true);
  assert.equal(isOpencodeFreeModel('opencode/deepseek-v4-flash-free'), true);
  assert.equal(isOpencodeFreeModel('deepseek-v4-flash'), false);
  assert.match(zenSessionId(), /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.equal(createAdapterFor('openai-compatible', 'opencode-console').id, 'opencode-console');
});
