import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryApiKeyStore, InMemoryConnectionStore, GatewayService, createGatewayServer } from '../dist/src/index.js';
import { InMemorySecretStore, ProviderRegistry } from '../dist/src/core/index.js';

/**
 * Phase 1 repairs: a route that no adapter can serve says so by name, and a key's route allowlist reaches the
 * paid video surface (which is not a management path and used to skip the check entirely).
 */

function provider(id) {
  return {
    id,
    name: id,
    capabilities: { chat: true, streaming: false, models: true },
    async listModels() { return [{ id: 'tts-1', providerId: id }]; },
    async healthCheck() { return { status: 'healthy', checkedAt: new Date().toISOString(), latencyMs: 1 }; },
  };
}

async function gateway() {
  const connections = new InMemoryConnectionStore();
  await connections.save(
    { id: 'conn-p', providerId: 'p', name: 'P', endpoint: 'https://p.example/v1', priority: 1, proxyPool: 'none', enabled: true, modelIds: ['tts-1'] },
    { type: 'api-key', value: 'k' },
  );
  const keys = new InMemoryApiKeyStore();
  const owner = await keys.create('owner');
  const restricted = await keys.create('restricted');
  await keys.setLimits(restricted.record.id, { allowedRoutes: ['/v1/chat/completions'] });
  const registry = new ProviderRegistry().register(provider('p'));
  const service = new GatewayService(registry, new InMemorySecretStore({ p: { type: 'api-key', value: 'k' } }), connections, keys);
  service.setHealthInterval(0);
  const server = createGatewayServer(service, { corsOrigins: ['http://localhost:5173'] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    owner: owner.key,
    restricted: restricted.key,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('audio routes answer NOT_SUPPORTED by name when no adapter declares audio', async (t) => {
  const gw = await gateway();
  t.after(() => gw.close());
  const response = await fetch(`${gw.base}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.owner}` },
    body: JSON.stringify({ model: 'tts-1', input: 'hello' }),
  });
  assert.equal(response.status, 501, 'the route pretended a provider could serve audio');
  const body = await response.json();
  assert.equal(body.error.code, 'NOT_SUPPORTED');
  assert.match(body.error.message, /audio/i);

  const transcription = await fetch(`${gw.base}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.owner}` },
    body: JSON.stringify({ model: 'tts-1', audio: 'AAAA' }),
  });
  assert.equal(transcription.status, 501);
  assert.equal((await transcription.json()).error.code, 'NOT_SUPPORTED');
});

test('a key restricted to chat cannot spend on the video surface', async (t) => {
  const gw = await gateway();
  t.after(() => gw.close());
  const response = await fetch(`${gw.base}/v1/videos/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.restricted}` },
    body: JSON.stringify({ model: 'xai/grok-video', prompt: 'a wave' }),
  });
  assert.equal(response.status, 403, 'the route allowlist did not reach the paid video surface');
  const body = await response.json();
  assert.equal(body.error.code, 'POLICY_DENIED');
  assert.match(body.error.message, /may not call/i);
});
