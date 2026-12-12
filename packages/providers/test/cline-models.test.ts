import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clineAccessToken, clineHeaders, listClineModels } from '../src/cline/models.ts';

test('WorkOS JWTs get the workos: prefix exactly once; API keys stay verbatim', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature';
  assert.equal(clineAccessToken(jwt), `workos:${jwt}`);
  assert.equal(clineAccessToken(`workos:${jwt}`), `workos:${jwt}`);
  assert.equal(clineAccessToken('clp_abc123'), 'clp_abc123');
  assert.equal(clineAccessToken(undefined), '');
});

test('the inference fingerprint carries the Cline client headers without a credential', () => {
  const headers = clineHeaders(undefined);
  assert.equal(headers['X-CLIENT-TYPE'], 'omnihilbras');
  assert.equal(headers['HTTP-Referer'], 'https://cline.bot');
  assert.equal(headers['X-IS-MULTIROOT'], 'false');
  assert.equal(headers.authorization, undefined);
  assert.equal(clineHeaders('clp_abc').authorization, 'Bearer clp_abc');
});

function respond(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

test('Cline keeps the whole catalog and merges the free recommended tier', async () => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    if (url.endsWith('/api/v1/models')) {
      return respond({ success: true, data: [{ id: 'anthropic/claude-sonnet-4.6' }, { id: 'z-ai/glm-5.3-flash' }] });
    }
    return respond({
      free: [
        { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3 Flash' },
        { id: 'cline-free/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
      ],
    });
  }) as unknown as typeof fetch;

  const models = await listClineModels({ accessToken: 'clp_key' }, 'cline', { fetchImpl });
  const ids = models.map((model) => model.id);
  assert.deepEqual(ids, ['anthropic/claude-sonnet-4.6', 'z-ai/glm-5.3-flash', 'cline-free/deepseek-v4.1-flash']);
  assert.equal(urls.length, 2);
  // The free feed is unauthenticated; the catalog read is not.
  assert.equal(urls[0], 'https://api.cline.bot/api/v1/models');
  assert.equal(urls[1], 'https://api.cline.bot/api/v1/ai/cline/recommended-models');
});

test('ClinePass filters the catalog down to the cline-pass/ tier', async () => {
  const fetchImpl = (async () =>
    respond([
      { id: 'cline-pass/glm-5.2', name: 'GLM-5.2' },
      { id: 'cline-pass/kimi-k2.7-code' },
      { id: 'anthropic/claude-sonnet-4.6' },
    ])) as unknown as typeof fetch;

  const models = await listClineModels({ apiKey: 'clp_key' }, 'clinepass', { fetchImpl });
  assert.deepEqual(
    models.map((model) => model.id),
    ['cline-pass/glm-5.2', 'cline-pass/kimi-k2.7-code'],
  );
  assert.equal(models[0]?.name, 'GLM-5.2');
});

test('ClinePass merges the published clinePass tier when /models omits it', async () => {
  const fetchImpl = (async (url: string) => {
    if (url.endsWith('/api/v1/models')) return respond([{ id: 'anthropic/claude-sonnet-4.6' }]);
    return respond({
      free: [{ id: 'cline-free/deepseek-v4.1-flash' }],
      clinePass: [
        { id: 'cline-pass/glm-5.3', name: 'GLM-5.3' },
        { id: 'cline-pass/kimi-k2.7-code', name: 'Kimi K2.7 Code' },
        { id: 'other/not-a-pass-model' },
      ],
    });
  }) as unknown as typeof fetch;

  const models = await listClineModels({ accessToken: 'workos:jwt' }, 'clinepass', { fetchImpl });
  assert.deepEqual(
    models.map((model) => model.id),
    ['cline-pass/glm-5.3', 'cline-pass/kimi-k2.7-code'],
  );
});

test('a dead free feed never loses the account catalog', async () => {
  const fetchImpl = (async (url: string) => {
    if (url.endsWith('/api/v1/models')) return respond([{ id: 'z-ai/glm-5.3-flash' }]);
    return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
  }) as unknown as typeof fetch;

  const models = await listClineModels({ accessToken: 'clp_key' }, 'cline', { fetchImpl });
  assert.deepEqual(
    models.map((model) => model.id),
    ['z-ai/glm-5.3-flash'],
  );
});

test('a catalog refusal is reported, not silently emptied', async () => {
  const fetchImpl = (async () =>
    ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response) as unknown as typeof fetch;
  await assert.rejects(
    () => listClineModels({ accessToken: 'clp_key' }, 'cline', { fetchImpl }),
    /Cline catalog failed \(401\)/,
  );
});

test('no token means no request', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return respond([]);
  }) as unknown as typeof fetch;
  assert.deepEqual(await listClineModels({}, 'cline', { fetchImpl }), []);
  assert.equal(calls, 0);
});
