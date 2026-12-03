import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GatewayService,
  InMemoryApiKeyStore,
  InMemoryConnectionStore,
  createGatewayServer,
} from '../dist/src/index.js';
import { InMemorySecretStore, ProviderRegistry } from '../dist/src/core/index.js';
import { ResponseCache } from '../dist/src/core/response-cache.js';
import { SemanticCache } from '../dist/src/core/semantic-cache.js';
import { handlePxpipeRoute } from '../dist/src/routes/pxpipe.js';
import { handleSettingsRoute } from '../dist/src/routes/settings.js';
import { loadGatewayConfig } from '../dist/src/core/config.js';
import { compressToolResults } from '../dist/src/core/tool-compress.js';
import { estimatePromptTokens } from '../dist/src/core/token-estimate.js';

/**
 * Phase 2 repairs: cache clearing tells the truth, the model list validates without rebuilding,
 * the state fingerprint is a counter rather than a serialized vault, and configuration routes
 * report what is loaded instead of a constant.
 */

function provider(id) {
  return {
    id,
    name: id,
    capabilities: { chat: true, streaming: false, models: true },
    async listModels() { return [{ id: 'm1', providerId: id }]; },
    async healthCheck() { return { status: 'healthy', checkedAt: new Date().toISOString(), latencyMs: 1 }; },
  };
}

async function gateway(options = {}) {
  const connections = new InMemoryConnectionStore();
  await connections.save(
    {
      id: 'conn-p', providerId: 'p', name: 'P', endpoint: 'https://p.example/v1', priority: 1,
      proxyPool: 'none', enabled: true, modelIds: ['m1'],
    },
    { type: 'api-key', value: 'k' },
  );
  const keys = new InMemoryApiKeyStore();
  const owner = await keys.create('owner');
  const registry = new ProviderRegistry().register(provider('p'));
  const service = new GatewayService(registry, new InMemorySecretStore({ p: { type: 'api-key', value: 'k' } }), connections, keys, options);
  service.setHealthInterval(0);
  const server = createGatewayServer(service, { corsOrigins: ['http://localhost:5173'] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    owner: owner.key,
    service,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** A request/response pair for a handler exercised without a listening server. */
function directContext(path, service, method = 'GET') {
  const written = [];
  const response = {
    statusCode: 0,
    writableEnded: true,
    headers: {},
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers ?? {}); return this; },
    end(body) { if (body !== undefined) written.push({ status: this.statusCode, body: String(body) }); this.writableEnded = true; },
  };
  return {
    written,
    ctx: {
      request: { method, url: path, headers: {} },
      response,
      url: new URL(path, 'http://localhost'),
      service,
      options: {},
      origin: undefined,
      signal: new AbortController().signal,
      trusted: false,
    },
  };
}

test('DELETE /v1/cache clears the exact and semantic caches and reports both counts', async (t) => {
  const exact = new ResponseCache({ ttlMs: 60_000 });
  const semantic = new SemanticCache({ ttlMs: 60_000 });
  exact.set('one', { answer: 1 });
  await semantic.set('summarize the quarterly report', { answer: 2 });
  const gw = await gateway({ responseCache: exact, semanticCache: semantic });
  t.after(() => gw.close());

  const response = await fetch(`${gw.base}/v1/cache`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${gw.owner}` },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.cleared, true);
  assert.equal(body.exact, 1, 'the exact cache count was not reported');
  assert.equal(body.semantic, 1, 'the semantic cache count was not reported');
  assert.equal(exact.get('one'), undefined, 'an exact entry survived the clear');
  assert.equal(await semantic.get('summarize the quarterly report'), undefined, 'a semantic entry survived the clear');

  const second = await (await fetch(`${gw.base}/v1/cache`, { method: 'DELETE', headers: { authorization: `Bearer ${gw.owner}` } })).json();
  assert.equal(second.exact, 0, 'a second clear reported entries that were already gone');
  assert.equal(second.semantic, 0);
});

test('GET /v1/models caches the projection and answers a matching If-None-Match with 304', async (t) => {
  const gw = await gateway();
  t.after(() => gw.close());

  const first = await fetch(`${gw.base}/v1/models`, { headers: { authorization: `Bearer ${gw.owner}` } });
  assert.equal(first.status, 200);
  const tag = first.headers.get('etag');
  assert.ok(tag, 'the model list carried no validator');
  const body = await first.json();
  assert.ok(body.data.some((model) => model.id.includes('m1')));

  const second = await fetch(`${gw.base}/v1/models`, {
    headers: { authorization: `Bearer ${gw.owner}`, 'if-none-match': tag },
  });
  assert.equal(second.status, 304, 'a matching validator rebuilt and resent the catalogue');
  assert.equal(await second.text(), '');

  // A connection write bumps the revision, so the same validator must no longer match.
  await gw.service.connections.setEnabled('conn-p', false);
  const third = await fetch(`${gw.base}/v1/models`, {
    headers: { authorization: `Bearer ${gw.owner}`, 'if-none-match': tag },
  });
  assert.equal(third.status, 200, 'a stale validator was accepted after the catalogue changed');
  assert.notEqual(third.headers.get('etag'), tag);
});

test('the state fingerprint is stable, changes on a write, and ignores a routine success', async (t) => {
  const gw = await gateway();
  t.after(() => gw.close());

  const first = await gw.service.stateFingerprint();
  assert.equal(await gw.service.stateFingerprint(), first, 'two reads of the same state disagreed');

  // A success with no prior failure changes nothing the page shows; it must not notify the channel.
  gw.service.healthManager.recordSuccess('p', 5, new Date().toISOString());
  assert.equal(await gw.service.stateFingerprint(), first, 'a routine success changed the fingerprint');

  gw.service.healthManager.recordFailure('p', 'PROVIDER_REQUEST_FAILED', 'down');
  assert.notEqual(await gw.service.stateFingerprint(), first, 'a failure did not change the fingerprint');

  const beforeWrite = await gw.service.stateFingerprint();
  await gw.service.connections.setEnabled('conn-p', false);
  assert.notEqual(await gw.service.stateFingerprint(), beforeWrite, 'a connection write did not change the fingerprint');
});

test('GET /v1/pxpipe reports configuration, not a health verdict', async () => {
  const unset = directContext('/v1/pxpipe', { config: () => ({}) });
  assert.equal(await handlePxpipeRoute(unset.ctx), true);
  const unsetBody = JSON.parse(unset.written.at(-1).body);
  assert.equal(unsetBody.pxpipe, 'not_configured');
  assert.equal(unsetBody.probed, false, 'an unconfigured pipe claimed to have been probed');

  const configured = directContext('/v1/pxpipe', { config: () => ({ pxpipe: { url: 'http://pipe.local', minChars: 2_000 } }) });
  await handlePxpipeRoute(configured.ctx);
  const configuredBody = JSON.parse(configured.written.at(-1).body);
  assert.equal(configuredBody.pxpipe, 'configured');
  assert.equal(configuredBody.minChars, 2_000);
  assert.equal(configuredBody.probed, false, 'the status read claimed a live probe');
});

test('GET /v1/settings computes localOnly from the bind host and states container mode', async () => {
  const local = directContext('/v1/settings', { config: () => loadGatewayConfig({}) });
  assert.equal(await handleSettingsRoute(local.ctx), true);
  const localSettings = JSON.parse(local.written.at(-1).body).settings;
  assert.equal(localSettings.host, '127.0.0.1');
  assert.equal(localSettings.localOnly, true);
  assert.equal(localSettings.container, false);

  const containerConfig = loadGatewayConfig({ OMNIHILBRAS_CONTAINER: '1', OMNIHILBRAS_HOST: '0.0.0.0' });
  const container = directContext('/v1/settings', { config: () => containerConfig });
  await handleSettingsRoute(container.ctx);
  const containerSettings = JSON.parse(container.written.at(-1).body).settings;
  assert.equal(containerSettings.host, '0.0.0.0');
  assert.equal(containerSettings.localOnly, false, 'a container bind was reported as local-only');
  assert.equal(containerSettings.container, true);
});

test('tool-result compression returns the original array when nothing is long', () => {
  const messages = [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', toolCallId: 'c1', content: 'short output' },
  ];
  assert.equal(compressToolResults(messages), messages, 'a short conversation was copied and rewritten');

  const long = [{ role: 'tool', toolCallId: 'c1', content: Array.from({ length: 400 }, (_, index) => `line ${index}`).join('\n') }];
  const compressed = compressToolResults(long);
  assert.notEqual(compressed, long, 'a long tool result was not compressed');
  assert.ok(compressed[0].content.length < long[0].content.length);
});

test('prompt tokens are summed without joining the conversation, and agree with the byte heuristic', () => {
  const messages = [
    { role: 'user', content: 'abcd' },
    { role: 'system', content: 'efgh' },
  ];
  // "abcd" + "\n" + "efgh" = 9 characters → ceil(9/4) = 3.
  assert.equal(estimatePromptTokens(messages), 3);
  assert.equal(estimatePromptTokens([]), undefined);
  assert.equal(estimatePromptTokens([{ role: 'user', content: '' }]), undefined);
});

test('advertised routes without their store name the refusal instead of answering 404', async (t) => {
  const gw = await gateway();
  t.after(() => gw.close());
  const auth = { authorization: `Bearer ${gw.owner}` };

  for (const path of ['/v1/prompts', '/v1/webhooks']) {
    const response = await fetch(`${gw.base}${path}`, { headers: auth });
    assert.equal(response.status, 200, `${path} did not answer`);
    const body = await response.json();
    assert.equal(body.available, false, `${path} implied a store this gateway does not have`);
    assert.match(body.reason ?? '', /without a (prompt|webhook) store/);
  }

  for (const path of ['/v1/workspaces', '/v1/provider-nodes']) {
    const response = await fetch(`${gw.base}${path}`, { headers: auth });
    assert.equal(response.status, 501, `${path} did not name its missing capability`);
    const body = await response.json();
    assert.equal(body.error.code, 'NOT_SUPPORTED');
  }

  const tested = await fetch(`${gw.base}/v1/webhooks/test`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'missing' }),
  });
  assert.equal(tested.status, 200, 'a webhook test without a webhook store did not say so');
  const testedBody = await tested.json();
  assert.equal(testedBody.available, false, 'a webhook test without a store pretended to run');
  assert.match(testedBody.reason ?? '', /without a webhook store/);
});
