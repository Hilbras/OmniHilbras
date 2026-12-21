import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.ts';

const app = createApp({ logErrors: false });

describe('CORS for the desktop origin', () => {
  it('answers an allowlisted preflight with CORS headers', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      method: 'OPTIONS',
      headers: { origin: 'app://omnihilbras', 'access-control-request-method': 'POST' },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), 'app://omnihilbras');
    assert.match(response.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /x-omnihilbras-dashboard-token/);
  });

  it('allows the provider and connection selection headers on a desktop preflight', async () => {
    const response = await app.request('http://localhost/v1/chat/completions', {
      method: 'OPTIONS',
      headers: {
        origin: 'app://omnihilbras',
        'access-control-request-method': 'POST',
        'access-control-request-headers':
          'content-type,x-omnihilbras-dashboard-token,x-omnihilbras-provider,x-omnihilbras-connection,x-omnihilbras-phase,x-omnihilbras-conversation-id,x-omnihilbras-token-saver',
      },
    });
    assert.equal(response.status, 204);
    const allowed = (response.headers.get('access-control-allow-headers') ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase());
    for (const header of [
      'content-type',
      'x-omnihilbras-dashboard-token',
      'x-omnihilbras-provider',
      'x-omnihilbras-connection',
      'x-omnihilbras-phase',
      'x-omnihilbras-conversation-id',
      'x-omnihilbras-token-saver',
    ]) {
      assert.ok(allowed.includes(header), `preflight must allow ${header}`);
    }
  });

  it('rejects a preflight from an unknown origin', async () => {
    const response = await app.request('http://localhost/v1/keys', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(response.status, 403);
  });

  it('adds CORS headers to an allowed GET', async () => {
    const response = await app.request('http://localhost/health', {
      headers: { origin: 'app://omnihilbras' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), 'app://omnihilbras');
  });
});
