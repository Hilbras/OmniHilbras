import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { beginKiloCodeSignIn, listKiloCodeModels, pollKiloCodeSignIn } from '../src/auth/kilocode.ts';
import { beginKiroSignIn, pollKiroSignIn } from '../src/auth/kiro.ts';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Kilo Code device sign-in', () => {
  it('uses the code field as the poll key and reports the human code separately', async () => {
    let body = '';
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = String(init?.body ?? '');
      return json({
        code: 'poll-key',
        user_code: 'KJCN-QX4Q',
        device_code: 'not-the-poll-key',
        verificationUrl: 'https://app.kilo.ai/device-auth?code=KJCN-QX4Q',
        expiresIn: 599,
      });
    }) as unknown as typeof fetch;

    const signIn = await beginKiloCodeSignIn({ fetchImpl });
    assert.equal(body, '{}');
    assert.equal(signIn.deviceCode, 'poll-key');
    assert.equal(signIn.userCode, 'KJCN-QX4Q');
    assert.equal(signIn.verificationUrl, 'https://app.kilo.ai/device-auth?code=KJCN-QX4Q');
    assert.equal(signIn.expiresIn, 599);
  });

  it('reads the pending, denied and approved poll states', async () => {
    const pending = (async () => new Response('', { status: 202 })) as unknown as typeof fetch;
    assert.deepEqual(await pollKiloCodeSignIn('poll-key', { fetchImpl: pending }), { status: 'pending' });

    const expired = (async () => new Response('', { status: 410 })) as unknown as typeof fetch;
    assert.equal((await pollKiloCodeSignIn('poll-key', { fetchImpl: expired })).status, 'expired');

    const approved = (async (url: string | URL | Request) => {
      if (String(url).includes('/api/profile')) return json({ organizations: [{ id: 'org-1' }] });
      return json({ status: 'approved', token: 'access-token', userEmail: 'user@example.com' });
    }) as unknown as typeof fetch;
    const connected = await pollKiloCodeSignIn('poll-key', { fetchImpl: approved });
    assert.equal(connected.status, 'connected');
    if (connected.status !== 'connected') return;
    assert.equal(connected.accessToken, 'access-token');
    assert.equal(connected.orgId, 'org-1');
    assert.equal(connected.email, 'user@example.com');
  });

  it('parses the catalog with the token and organisation header', async () => {
    let headers: Record<string, string> = {};
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      headers = Object.fromEntries(new Headers(init?.headers).entries());
      return json({ data: [{ id: 'anthropic/claude' }, { id: 'openai/gpt' }, { nope: true }] });
    }) as unknown as typeof fetch;
    const models = await listKiloCodeModels('access-token', 'org-1', { fetchImpl });
    assert.deepEqual(models, ['anthropic/claude', 'openai/gpt']);
    assert.equal(headers.authorization, 'Bearer access-token');
    assert.equal(headers['x-kilocode-organizationid'], 'org-1');
  });
});

describe('Kiro AWS device sign-in', () => {
  it('registers a client, starts a grant and polls a pending grant', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      if (String(url).endsWith('/client/register')) return json({ clientId: 'cid', clientSecret: 'sec' });
      if (String(url).endsWith('/device_authorization')) {
        return json({
          deviceCode: 'device-code',
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://view.awsapps.com/start/#/device',
          interval: 5,
          expiresIn: 600,
        });
      }
      return json({ error: 'authorization_pending' }, 400);
    }) as unknown as typeof fetch;

    const authorization = await beginKiroSignIn('https://view.awsapps.com/start', { fetchImpl });
    assert.equal(authorization.deviceCode, 'device-code');
    assert.equal(authorization.userCode, 'ABCD-EFGH');
    assert.equal(authorization.clientId, 'cid');
    assert.equal(authorization.clientSecret, 'sec');
    assert.equal(calls.filter((url) => url.endsWith('/client/register')).length, 1);

    const pending = await pollKiroSignIn(authorization, { fetchImpl });
    assert.deepEqual(pending, { status: 'pending' });
  });

  it('returns the tokens once AWS approves the grant', async () => {
    const fetchImpl = (async () =>
      json({ accessToken: 'at', refreshToken: 'rt', expiresIn: 3600 })) as unknown as typeof fetch;
    const connected = await pollKiroSignIn(
      { deviceCode: 'device-code', clientId: 'cid', clientSecret: 'sec' },
      { fetchImpl },
    );
    assert.equal(connected.status, 'connected');
    if (connected.status !== 'connected') return;
    assert.equal(connected.accessToken, 'at');
    assert.equal(connected.refreshToken, 'rt');
    assert.equal(connected.expiresIn, 3600);
  });

  it('refuses a start URL that is not an AWS apps host', async () => {
    await assert.rejects(() => beginKiroSignIn('https://evil.example/start'), /not an AWS IAM Identity Center URL/);
  });
});
