import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  configureInboundTimeouts,
  INBOUND_HEADERS_TIMEOUT_MS,
  INBOUND_KEEP_ALIVE_MS,
  INBOUND_REQUEST_TIMEOUT_MS,
} from '../src/http-timeouts.ts';

test('idle agent connections stay reusable for five minutes', () => {
  const server = { keepAliveTimeout: 5_000, headersTimeout: 60_000, requestTimeout: 300_000 };
  configureInboundTimeouts(server);
  assert.equal(server.keepAliveTimeout, INBOUND_KEEP_ALIVE_MS);
  assert.equal(server.headersTimeout, INBOUND_HEADERS_TIMEOUT_MS);
  assert.equal(server.requestTimeout, INBOUND_REQUEST_TIMEOUT_MS);
  assert.ok(server.headersTimeout > server.keepAliveTimeout);
});
