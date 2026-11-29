import assert from 'node:assert/strict';
import test from 'node:test';
import { KimiCodeAdapter, KIMI_CODE, kimiCodeCredentialExpired, kimiCodeProviderId } from '../kimi-code/dist/adapter/index.js';
import { ProviderError } from '../_shared/dist/errors.js';
import { OWN_PROVIDER_ADAPTERS } from '../../API/dist/src/core/own-provider-adapters.js';
import { scriptedTransport } from './harness/scripted-transport.js';

/**
 * The Kimi Code adapter.
 *
 * The tests are mostly about what must be **refused rather than assumed**, because the failure modes
 * of a new adapter all look like a working integration:
 *
 * - a credential sent in the wrong header produces a 401 whose body names the header it wanted, and
 *   the fix is a two-line branch — so that branch is pinned rather than left to review;
 * - `dimensions` measured, never assumed;
 * - a pending poll is not a denial, and `slow_down` is not a refusal;
 * - an expiry the adapter cannot read resolves to "ask the provider", never to "expired".
 */

function createTransport(overrides = {}) {
  const calls = [];
  return {
    calls,
    async request(request) {
      calls.push(request);
      if (overrides.request) return overrides.request(request);
      return { status: 200, headers: new Headers(), data: { id: 'c1', model: 'kimi-latest', choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] } };
    },
    async *stream(request) {
      calls.push(request);
      yield* (overrides.stream ? overrides.stream(request) : ['data: {"id":"s1","model":"kimi-latest","choices":[{"delta":{"role":"assistant","content":"hi"}}]}\n\ndata: [DONE]\n\n']);
    },
  };
}

const OAUTH = { type: 'oauth', value: 'access-token', oauthClientId: KIMI_CODE.clientId };

test('an OAuth credential goes in Authorization: Bearer, not x-api-key', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await adapter.chat({ model: 'kimi-latest', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH });

  const headers = transport.calls[0].headers;
  assert.equal(headers.Authorization, 'Bearer access-token');
  assert.equal(headers['x-api-key'], undefined, 'the coding endpoint distinguishes the two modes by header');
});

test('an API-key credential goes in x-api-key, and the two modes are not confused', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await adapter.chat({ model: 'kimi-latest', messages: [{ role: 'user', content: 'hi' }] }, { credential: { type: 'api-key', value: 'sk-key' } });

  const headers = transport.calls[0].headers;
  assert.equal(headers['x-api-key'], 'sk-key');
  assert.equal(headers.Authorization, undefined);
});

test('no credential at all is refused before a request is sent', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(
    () => adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    (error) => error.code === 'AUTHENTICATION_FAILED',
  );
  assert.equal(transport.calls.length, 0, 'a request with nothing to authenticate it was sent anyway');
});

test('chat posts to the coding endpoint with the CLI client headers', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await adapter.chat({ model: 'kimi-latest', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 32, temperature: 0.3 }, { credential: OAUTH });

  const call = transport.calls[0];
  assert.equal(call.url, `${KIMI_CODE.server}/coding/v1/chat/completions`);
  assert.equal(call.headers['X-Msh-Version'], '1');
  assert.equal(call.headers['X-App'], 'cli');
  const body = JSON.parse(call.body);
  assert.equal(body.max_tokens, 32);
  assert.equal(body.temperature, 0.3);
  assert.equal(body.stream, false);
});

test('an absent option is not sent as undefined', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH });
  const body = JSON.parse(transport.calls[0].body);
  assert.equal('temperature' in body, false);
  assert.equal('max_tokens' in body, false);
  assert.equal('stop' in body, false);
  assert.equal('tools' in body, false);
});

test('empty content with tool calls is a real answer, not a missing one', async () => {
  const transport = createTransport({
    request: () => ({ status: 200, headers: new Headers(), data: { id: 'c1', model: 'm', choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"p":"a"}' } }] }, finish_reason: 'tool_calls' }] } }),
  });
  const adapter = new KimiCodeAdapter({ transport });
  const response = await adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH });

  assert.equal(response.message.content, null, 'empty string would be indistinguishable from an empty answer');
  assert.equal(response.message.toolCalls.length, 1);
  assert.equal(response.message.toolCalls[0].function.name, 'read');
  assert.equal(response.finishReason, 'tool_calls');
});

test('a response with no message is INVALID_RESPONSE, not an empty chat', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { id: 'c1', model: 'm', choices: [] } }) });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(() => adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH }), /no message/);
});

test('streaming yields chunks and requires a terminating [DONE]', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  const chunks = [];
  for await (const chunk of adapter.streamChat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH })) chunks.push(chunk);

  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].delta.content, 'hi');
  assert.equal(transport.calls[0].body.includes('"stream":true'), true);
});

test('a stream that ends without [DONE] is refused rather than returned as complete', async () => {
  const transport = createTransport({ stream: () => ['data: {"id":"s1","choices":[{"delta":{"content":"hi"}}]}\n\n'] });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(async () => {
    for await (const _ of adapter.streamChat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH })) { /* drain */ }
  }, /ended before completion/);
});

// ── the device flow ─────────────────────────────────────────────────────────

test('beginSignIn posts FORM-encoded to the device_authorization endpoint', async () => {
  // Both facts measured against the live host: the path is `device_authorization` (not
  // `device/code`, which 404s), and a JSON body is refused with "client_id is required" while the
  // same parameters form-encoded return 200 with a real code.
  const transport = createTransport({
    request: () => ({ status: 200, headers: new Headers(), data: { device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri: 'https://www.kimi.com/code/authorize_device', expires_in: 900 } }),
  });
  const adapter = new KimiCodeAdapter({ transport });
  const started = await adapter.beginSignIn();

  assert.equal(started.deviceCode, 'dev-1');
  assert.equal(started.userCode, 'ABCD-EFGH');
  assert.ok(started.deviceId, 'the device id the poll must present is minted here');
  assert.equal(started.verificationUrl, 'https://www.kimi.com/code/authorize_device', 'Kimi answers absolute; it is used as given');
  assert.equal(transport.calls[0].url, `${KIMI_CODE.authOrigin}/api/oauth/device_authorization`);
  assert.equal(transport.calls[0].headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(new URLSearchParams(transport.calls[0].body).get('client_id'), KIMI_CODE.clientId);
  assert.equal(transport.calls[0].headers['X-Msh-Device-Id'], started.deviceId);
});

test('a relative verification URI is still joined to the web origin, and an absolute one is not doubled', async () => {
  const relative = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { device_code: 'd', user_code: 'U', verification_uri: '/code' } }) });
  assert.equal((await new KimiCodeAdapter({ transport: relative }).beginSignIn()).verificationUrl, `${KIMI_CODE.webOrigin}/code`);

  const absolute = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { device_code: 'd', user_code: 'U', verification_uri: 'https://www.kimi.com/code/x' } }) });
  const url = (await new KimiCodeAdapter({ transport: absolute }).beginSignIn()).verificationUrl;
  assert.equal(url, 'https://www.kimi.com/code/x', 'joining an absolute URL to the origin would produce a nonsense link');
  assert.equal(url.includes('https://www.kimi.com/https'), false);
});

test('a device-code response missing its codes is refused, not half-returned', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { expires_in: 900 } }) });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(() => adapter.beginSignIn(), /did not return a device code/);
});

test('authorization_pending and slow_down are both pending, neither is a denial', async () => {
  // `slow_down` is the provider asking for a slower poll, not refusing the grant. Treating it as a
  // denial would fail a sign-in the user completed correctly.
  for (const code of ['authorization_pending', 'slow_down']) {
    const transport = createTransport({ request: () => ({ status: 400, data: { error: code } }) });
    const adapter = new KimiCodeAdapter({ transport });
    const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
    assert.deepEqual(outcome, { status: 'pending' }, `${code} must read as pending`);
  }
});

test('a pending poll arriving as HTTP 400 is pending, not a failure', async () => {
  // **Measured against the live host**, and the defect it caught was real: Kimi's token endpoint
  // answers a poll that is still waiting with `400 {"error":"authorization_pending"}`. The shared
  // transport turns any non-2xx into a thrown ProviderError *before* the body is read, so the flow
  // reported a failed sign-in for one the user had simply not approved yet — and the dashboard would
  // have shown an error for the whole wait.
  const transport = createTransport({ request: () => ({ status: 400, data: { error: 'authorization_pending', error_description: 'Authorization is pending' } }) });
  const adapter = new KimiCodeAdapter({ transport });

  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
  assert.deepEqual(outcome, { status: 'pending' });
  assert.equal(transport.calls.length, 1, 'and it read the body rather than throwing on the status');
});

test('a 5xx is not pending, however the body reads', async () => {
  // The other direction: reading the body must not turn every refusal into "keep waiting". A server
  // that is down must say so, or the dashboard polls a broken provider until the session expires.
  const transport = createTransport({ request: () => ({ status: 503, data: { error: 'authorization_pending' } }) });
  const adapter = new KimiCodeAdapter({ transport });
  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
  assert.equal(outcome.status, 'denied', 'a body cannot override a status that says the provider is down');
  assert.match(outcome.error, /503/);
});

test('a 4xx with no error field is a denial, not a silent pending', async () => {
  const transport = createTransport({ request: () => ({ status: 400, data: {} }) });
  const adapter = new KimiCodeAdapter({ transport });
  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
  assert.equal(outcome.status, 'denied');
  assert.match(outcome.error, /Start the sign-in again/);
});

test('a refused refresh reports Kimi\'s wording, not a generic refusal', async () => {
  // Same class on the renewal path: a dead refresh token is a 4xx whose `error_description` is the only
  // place Kimi says why, and the user is the one who can act on it.
  const transport = createTransport({ request: () => ({ status: 400, data: { error: 'invalid_grant', error_description: 'The refresh token has been revoked' } }) });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(
    () => adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, {
      credential: { type: 'oauth', value: 'stale', refreshToken: 'dead', expiresAt: '2020-01-01T00:00:00.000Z' },
    }),
    (error) => error.code === 'AUTHENTICATION_FAILED' && /revoked/.test(error.message),
  );
});

test('a refused grant reports the provider wording, redacted', async () => {
  const transport = createTransport({ request: () => ({ status: 400, headers: new Headers(), data: { error: 'access_denied', error_description: 'The user denied the request' } }) });
  const adapter = new KimiCodeAdapter({ transport });
  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
  assert.equal(outcome.status, 'denied');
  assert.match(outcome.error, /denied the request/);
});

test('a token response with no access_token is a denial naming the next action', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { expires_in: 900 } }) });
  const adapter = new KimiCodeAdapter({ transport });
  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');
  assert.equal(outcome.status, 'denied');
  assert.match(outcome.error, /Start the sign-in again/);
});

test('a completed grant yields an oauth credential carrying the refresh token and expiry', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { access_token: 'acc', refresh_token: 'ref', expires_in: 3600 } }) });
  const adapter = new KimiCodeAdapter({ transport });
  const outcome = await adapter.pollSignIn('dev-1', undefined, 'dev-id');

  assert.equal(outcome.status, 'connected');
  assert.equal(outcome.credential.type, 'oauth');
  assert.equal(outcome.credential.value, 'acc');
  assert.equal(outcome.credential.refreshToken, 'ref');
  assert.ok(outcome.credential.expiresAt, 'an expiry lets the gateway renew without asking again');
  assert.equal(outcome.credential.oauthClientId, KIMI_CODE.clientId, 'the client id the grant was issued to must travel with it');
});

// ── expiry, and the three answers ───────────────────────────────────────────

test('an expiry the adapter cannot read is undefined, so the gateway asks the provider', () => {
  // The load-bearing answer. `false` from an adapter that does not know is indistinguishable from
  // `false` from one that does, and the two ways of being wrong cost very differently.
  assert.equal(kimiCodeCredentialExpired({ type: 'oauth', value: 'a' }, Date.now()), undefined, 'no expiry');
  assert.equal(kimiCodeCredentialExpired({ type: 'oauth', value: 'a', expiresAt: 'not-a-date' }, Date.now()), undefined, 'unreadable');
  assert.equal(kimiCodeCredentialExpired(undefined, Date.now()), false, 'no credential is not an expired one');
  assert.equal(kimiCodeCredentialExpired({ type: 'api-key', value: 'k' }, Date.now()), false, 'an api key never expires here');
});

test('an expiry in the past is expired, and one in the future is not', () => {
  const now = Date.parse('2026-10-06T00:00:00.000Z');
  assert.equal(kimiCodeCredentialExpired({ type: 'oauth', value: 'a', expiresAt: '2026-10-05T23:59:00.000Z' }, now), true);
  assert.equal(kimiCodeCredentialExpired({ type: 'oauth', value: 'a', expiresAt: '2026-10-06T01:00:00.000Z' }, now), false);
});

test('a token about to expire is treated as expired, so it cannot die in flight', () => {
  const now = Date.parse('2026-10-06T00:00:00.000Z');
  assert.equal(kimiCodeCredentialExpired({ type: 'oauth', value: 'a', expiresAt: '2026-10-06T00:00:10.000Z' }, now), true, '10s left is not enough to send a request in');
});

test('an expired credential without a refresh token asks for a new sign-in rather than retrying', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(
    () => adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: { type: 'oauth', value: 'a', expiresAt: '2020-01-01T00:00:00.000Z' } }),
    (error) => error.code === 'AUTHENTICATION_FAILED' && /Sign in again/.test(error.message),
  );
  assert.equal(transport.calls.length, 0);
});

test('an expired credential with a refresh token is renewed once, and the caller is told', async () => {
  const refreshed = [];
  let renewals = 0;
  const transport = createTransport({
    request: (request) => {
      if (request.url === `${KIMI_CODE.authOrigin}${KIMI_CODE.deviceTokenPath}`) {
        renewals += 1;
        return { status: 200, headers: new Headers(), data: { access_token: 'fresh', refresh_token: 'ref-2', expires_in: 3600 } };
      }
      return { status: 200, headers: new Headers(), data: { id: 'c1', model: 'm', choices: [{ message: { role: 'assistant', content: 'hi' } }] } };
    },
  });
  const adapter = new KimiCodeAdapter({ transport, onTokensRefreshed: (c) => { refreshed.push(c); } });

  await adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, {
    credential: { type: 'oauth', value: 'stale', refreshToken: 'ref', expiresAt: '2020-01-01T00:00:00.000Z' },
  });

  assert.equal(renewals, 1);
  assert.equal(refreshed.length, 1, 'a renewal the caller cannot persist is a renewal that is lost');
  assert.equal(refreshed[0].value, 'fresh');
  assert.equal(refreshed[0].refreshToken, 'ref-2');
  const chat = transport.calls.find((c) => c.url.endsWith('/chat/completions'));
  assert.equal(chat.headers.Authorization, 'Bearer fresh', 'the renewed token is what gets sent');
});

test('a renewal that Kimi refuses asks for a sign-in, and does not retry forever', async () => {
  const transport = createTransport({
    request: (request) => (request.url === `${KIMI_CODE.authOrigin}${KIMI_CODE.deviceTokenPath}`
      ? { status: 400, headers: new Headers(), data: { error: 'invalid_grant' } }
      : { status: 200, headers: new Headers(), data: { id: 'c1', model: 'm', choices: [{ message: { role: 'assistant', content: 'hi' } }] } }),
  });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(
    () => adapter.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, {
      credential: { type: 'oauth', value: 'stale', refreshToken: 'dead', expiresAt: '2020-01-01T00:00:00.000Z' },
    }),
    (error) => error.code === 'AUTHENTICATION_FAILED',
  );
  assert.equal(transport.calls.filter((c) => c.url.endsWith('/chat/completions')).length, 0, 'a chat request was sent with a credential the provider had already refused');
});

// ── embeddings ──────────────────────────────────────────────────────────────

test('embed posts to the coding embeddings endpoint and measures dimensions per row', async () => {
  const transport = createTransport({
    request: () => ({ status: 200, headers: new Headers(), data: { id: 'e1', model: 'kimi-embed', data: [{ index: 0, embedding: [1, 2, 3] }, { index: 1, embedding: [4, 5] }], usage: { prompt_tokens: 6, total_tokens: 6 } } }),
  });
  const adapter = new KimiCodeAdapter({ transport });
  const response = await adapter.embed({ model: 'kimi-embed', input: ['a', 'b'] }, { credential: OAUTH });

  assert.equal(transport.calls[0].url, `${KIMI_CODE.server}/coding/v1/embeddings`);
  assert.deepEqual(response.data.map((row) => row.dimensions), [3, 2], 'per row, not one constant');
  assert.equal(response.usage.inputTokens, 6);
});

test('embed refuses a short result rather than returning fewer vectors than inputs', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { data: [{ index: 0, embedding: [1, 2, 3] }] } }) });
  const adapter = new KimiCodeAdapter({ transport });
  await assert.rejects(() => adapter.embed({ model: 'm', input: ['a', 'b'] }, { credential: OAUTH }), /1 embedding\(s\) for 2 input\(s\)/);
});

test('embed refuses an empty input before sending anything', async () => {
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  for (const input of ['', [], ['ok', '']]) {
    await assert.rejects(() => adapter.embed({ model: 'm', input }, { credential: OAUTH }), /non-empty/);
  }
  assert.equal(transport.calls.length, 0);
});

// ── identity and health ─────────────────────────────────────────────────────

test('the adapter declares its own identity and capabilities', () => {
  const adapter = new KimiCodeAdapter({ transport: createTransport() });
  assert.equal(adapter.id, kimiCodeProviderId);
  assert.equal(adapter.id, 'kimi-code');
  assert.equal(adapter.name, 'Kimi Code');
  // Declared because the endpoint serves them; it is not an inference from the vendor's name.
  assert.equal(adapter.capabilities.embeddings, true);
});

test('health is decided by whether the free model list answers, and reports which', async () => {
  const healthy = new KimiCodeAdapter({ transport: createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { data: [{ id: 'kimi-latest' }] } }) }) });
  const ok = await healthy.healthCheck({ credential: OAUTH });
  assert.equal(ok.status, 'healthy');
  assert.equal(ok.verified, 'credential');

  const broken = new KimiCodeAdapter({ transport: createTransport({ request: () => { throw new ProviderError('AUTHENTICATION_FAILED', 'no session', { providerId: 'kimi-code' }); } }) });
  const bad = await broken.healthCheck({ credential: OAUTH });
  assert.equal(bad.status, 'unavailable');
  assert.equal(bad.verified, 'credential', 'a credential verdict, not a guess about the provider being down');
});

test('the model list is read from the coding endpoint', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { data: [{ id: 'kimi-latest' }, { id: 'kimi-k2.5' }, {}] } }) });
  const adapter = new KimiCodeAdapter({ transport });
  const models = await adapter.listModels({ credential: OAUTH });

  assert.equal(transport.calls[0].url, `${KIMI_CODE.server}/coding/v1/models`);
  assert.deepEqual(models.map((m) => m.id), ['kimi-latest', 'kimi-k2.5'], 'an entry with no id is dropped, not rendered as undefined');
});
test('a tool result reaches Kimi with the id that ties it to the assistant\'s call', async () => {
  // Kimi dropped `tool_call_id`, so the result could not be matched to the call the model made. The id is
  // carried on the message and must be on the wire.
  const transport = createTransport();
  const adapter = new KimiCodeAdapter({ transport });
  await adapter.chat({
    model: 'kimi-latest',
    messages: [
      { role: 'user', content: 'list files' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] },
      { role: 'tool', content: 'a.txt', toolCallId: 'call_1' },
    ],
  }, { credential: OAUTH });
  const body = JSON.parse(transport.calls[0].body);
  const toolMessage = body.messages.find((message) => message.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'call_1', 'the tool result names the call it answers');
});

// ——— quota: GET /coding/v1/usages ———

// The body exactly as the live endpoint returned it for a real account (2026-11): three `usages`
// windows that carry only a ratio, and one rate limit with absolute figures beside a 300-minute
// window. The shape this file first parsed — a singular `usage` object — no longer exists on the wire.
const LIVE_USAGE = {
  limits: [
    {
      window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
      detail: { limit: '100', remaining: '100', resetTime: '2026-11-06T20:56:27.798705Z' },
    },
  ],
  usages: {
    limit_5h: { used_ratio: 0, reset_time: '2026-11-06T20:56:27Z' },
    limit_month_total: { used_ratio: 1, reset_time: '2026-12-02T00:00:00Z' },
    limit_month_code: { used_ratio: 1, reset_time: '2026-12-02T00:00:00Z' },
  },
};

test('quota reads /coding/v1/usages and reports the two windows the plan is sold with', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: LIVE_USAGE }) });
  const adapter = new KimiCodeAdapter({ transport });

  const quota = await adapter.quota({ credential: OAUTH });

  assert.equal(transport.calls[0].url, 'https://api.kimi.com/coding/v1/usages');
  assert.equal(transport.calls[0].headers.Authorization, 'Bearer access-token', 'the OAuth token rides Bearer on the usage read, as on chat');
  // Two rows, the two numbers the subscription is bound by. The per-feature monthly split and the
  // rate-limit windows are on the wire and deliberately not rendered.
  assert.deepEqual(Object.keys(quota.resources), ['5-hour window', 'Monthly']);
  // A ratio window is expressed against 100 — that is what a ratio is — so `used_ratio: 1` reads as
  // exhausted with its reset date, never as a healthy empty window.
  assert.deepEqual(quota.resources['5-hour window'], { used: 0, limit: 100, remaining: 100, resetsAt: '2026-11-06T20:56:27.000Z' });
  assert.deepEqual(quota.resources['Monthly'], { used: 100, limit: 100, remaining: 0, resetsAt: '2026-12-02T00:00:00.000Z' });
});

test('a response that omits the monthly total still gets a Monthly row, from the code split', async () => {
  const transport = createTransport({
    request: () => ({ status: 200, headers: new Headers(), data: { usages: { limit_5h: { used_ratio: 0.25, reset_time: '2026-11-06T20:56:27Z' }, limit_month_code: { used_ratio: 0.5, reset_time: '2026-12-02T00:00:00Z' } } } }),
  });

  const quota = await new KimiCodeAdapter({ transport }).quota({ credential: OAUTH });

  assert.deepEqual(quota.resources['5-hour window'], { used: 25, limit: 100, remaining: 75, resetsAt: '2026-11-06T20:56:27.000Z' });
  assert.deepEqual(quota.resources['Monthly'], { used: 50, limit: 100, remaining: 50, resetsAt: '2026-12-02T00:00:00.000Z' });
});

test('an API-key account gets the same reading over x-api-key', async () => {
  const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: LIVE_USAGE }) });
  const adapter = new KimiCodeAdapter({ transport });

  await adapter.quota({ credential: { type: 'api-key', value: 'sk-key' } });

  assert.equal(transport.calls[0].headers['x-api-key'], 'sk-key');
});

test('a ratio is clamped, not trusted: a negative or over-one reading cannot become a strange bar', async () => {
  const clamped = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { usages: { limit_5h: { used_ratio: 1.4 } } } }) });
  assert.deepEqual((await new KimiCodeAdapter({ transport: clamped }).quota({ credential: OAUTH })).resources['5-hour window'], { used: 100, limit: 100, remaining: 0 });

  const negative = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { usages: { limit_5h: { used_ratio: -0.2 } } } }) });
  assert.deepEqual((await new KimiCodeAdapter({ transport: negative }).quota({ credential: OAUTH })).resources['5-hour window'], { used: 0, limit: 100, remaining: 100 });
});

test('windows the card does not sell — unknown keys and rate limits — are not rendered', async () => {
  const transport = createTransport({
    request: () => ({
      status: 200,
      headers: new Headers(),
      data: {
        usages: { limit_weekend_bonus: { used_ratio: 0.5 } },
        limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', remaining: '100', resetTime: '2026-11-06T20:56:27.798705Z' } }],
      },
    }),
  });
  const quota = await new KimiCodeAdapter({ transport }).quota({ credential: OAUTH });
  assert.deepEqual(quota.resources, {}, 'the card shows the two windows the plan is sold with, and nothing else');
});

test('membership levels are named as Kimi names them, and an unknown level is not swallowed', async () => {
  const cases = [['LEVEL_BASIC', 'Moderato'], ['LEVEL_INTERMEDIATE', 'Allegretto'], ['LEVEL_ADVANCED', 'Allegro'], ['LEVEL_STANDARD', 'Vivace']];
  for (const [level, expected] of cases) {
    const transport = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { user: { membership: { level } } } }) });
    assert.equal((await new KimiCodeAdapter({ transport }).quota({ credential: OAUTH })).plan, expected);
  }
  const unknown = createTransport({ request: () => ({ status: 200, headers: new Headers(), data: { user: { membership: { level: 'LEVEL_PLASMA' } } } }) });
  assert.equal((await new KimiCodeAdapter({ transport: unknown }).quota({ credential: OAUTH })).plan, 'plasma');
});

test('a saved kimi key reaches the Moonshot platform host, never the coding subscription host', async () => {
  // The two ids are two products: `kimi` is the metered platform API whose card names
  // https://api.moonshot.ai/v1, and `kimi-code` is the device-flow subscription on api.kimi.com.
  // Pointing the platform adapter at the coding host would send a platform key to another product,
  // and reading the two as one account would merge separate bills. Scripted transport, no live key.
  const transport = scriptedTransport({ wireFormat: 'openai', catalog: ['kimi-k2.6'] });
  const adapter = OWN_PROVIDER_ADAPTERS.kimi.create({ transport });
  assert.equal(adapter.id, 'kimi');
  assert.equal(OWN_PROVIDER_ADAPTERS.kimi.validation, 'none');

  const response = await adapter.chat(
    { model: 'kimi-k2.6', messages: [{ role: 'user', content: 'ping' }] },
    { credential: { type: 'api-key', value: 'moonshot-platform-key' } },
  );
  assert.ok(response.message, 'the platform adapter did not answer a scripted turn');
  const chatCall = transport.seen.find((call) => /chat\/completions/.test(call.url));
  assert.ok(chatCall, 'no chat request was sent');
  const url = new URL(chatCall.url);
  assert.equal(url.hostname, 'api.moonshot.ai', 'a saved kimi key was sent to a different host');
  assert.equal(url.pathname, '/v1/chat/completions', 'the card names /v1, so the wire must use /v1');
  assert.equal(chatCall.headers?.authorization ?? chatCall.headers?.Authorization, 'Bearer moonshot-platform-key');
  assert.doesNotMatch(url.hostname, /kimi\.com$/, 'the coding subscription host must stay on the kimi-code id');
});

test('a usage refusal for a missing entitlement is not an expired sign-in', async () => {
  // Kimi answers a live token without the usage feature with 403 REASON_FEATURE_NO_PERMISSION. The
  // transport maps every 403 to PROVIDER_REQUEST_FAILED, which the panel reads as "sign in again" —
  // re-authenticating cannot help here, so the adapter re-states it as NOT_SUPPORTED carrying the
  // truth about what is missing.
  const transport = createTransport({
    request: () => { throw new ProviderError('PROVIDER_REQUEST_FAILED', 'The provider refused the request.', { providerId: 'kimi-code', details: { providerMessage: 'permission_denied REASON_FEATURE_NO_PERMISSION' } }); },
  });
  const adapter = new KimiCodeAdapter({ transport });

  await assert.rejects(
    () => adapter.quota({ credential: OAUTH }),
    (error) => {
      assert.equal(error.code, 'NOT_SUPPORTED', 'the account is connected; the feature is what is missing');
      assert.match(error.message, /Subscribe to Kimi Code/);
      return true;
    },
  );
});

test('a thinking Kimi model’s streamed reasoning is carried, not dropped', async () => {
  const transport = createTransport({
    stream: async function* () {
      yield 'data: {"id":"s1","model":"kimi-latest","choices":[{"delta":{"role":"assistant","reasoning_content":"The user"}}]}\n\n';
      yield 'data: {"id":"s1","choices":[{"delta":{"reasoning_content":" says hi."}}]}\n\n';
      yield 'data: {"id":"s1","choices":[{"delta":{"content":"hi"}}]}\n\n';
      yield 'data: [DONE]\n\n';
    },
  });
  const adapter = new KimiCodeAdapter({ transport });
  const chunks = [];
  for await (const chunk of adapter.streamChat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { credential: OAUTH })) chunks.push(chunk);
  assert.deepEqual(chunks.map((chunk) => chunk.delta.reasoning).filter(Boolean), ['The user', ' says hi.']);
  assert.equal(chunks.find((chunk) => chunk.delta.content)?.delta.content, 'hi');
});
