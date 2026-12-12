import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.ts';
import { VERSION } from '../src/config.ts';

const app = createApp({ logErrors: false });

describe('gateway skeleton', () => {
  it('serves health with a request id', async () => {
    const response = await app.request('http://localhost/health');
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      service: string;
      build: { version: string };
      status: string;
      uptimeMs: number;
    };
    assert.equal(body.service, 'omnihilbras-gateway');
    assert.equal(body.status, 'ok');
    assert.ok(body.uptimeMs >= 0);
    assert.ok(response.headers.get('x-request-id'));
  });

  it('rejects a non-loopback Host header', async () => {
    const response = await app.request('http://evil.example/health');
    assert.equal(response.status, 421);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'MISDIRECTED_REQUEST');
  });

  it('rejects a mutating request from an unknown Origin', async () => {
    const response = await app.request('http://localhost/v1/settings', {
      method: 'POST',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'FORBIDDEN');
  });

  it('allows an allowlisted Origin through to the router', async () => {
    const response = await app.request('http://localhost/v1/settings', {
      method: 'POST',
      headers: { origin: 'http://localhost:20137', 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 404);
  });

  it('returns the error envelope for unknown routes', async () => {
    const response = await app.request('http://localhost/nope');
    assert.equal(response.status, 404);
    const body = (await response.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.ok(body.error.message.length > 0);
  });

  it('serves metrics', async () => {
    const response = await app.request('http://localhost/metrics');
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /omnihilbras_up 1/);
    assert.match(body, new RegExp(`omnihilbras_build_info\\{version="${VERSION.replaceAll('.', '\\.')}"} 1`));
  });

  it('publishes the v4 route surface in OpenAPI', async () => {
    const response = await app.request('http://localhost/v1/openapi');
    assert.equal(response.status, 200);
    const body = (await response.json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(body.openapi, '3.1.0');
    assert.ok(body.paths['/v1/chat/completions']);
    assert.ok(Object.keys(body.paths).length >= 150);
  });
});
