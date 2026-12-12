import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyProviderError, providerErrorMessage } from '../src/errors.ts';

test('classifies credential failures as auth and marks them not retryable', () => {
  const result = classifyProviderError(
    401,
    '{"error":{"code":"invalid_api_key","message":"Incorrect API key provided"}}',
  );
  assert.equal(result.code, 'auth');
  assert.equal(result.retryable, false);
  assert.equal(result.detail, 'invalid_api_key');
  assert.match(result.hint, /re-sign-in|credential/i);
});

test('a quota body wins over the status code', () => {
  const unauthorized = classifyProviderError(401, '{"error":{"code":"insufficient_quota"}}');
  assert.equal(unauthorized.code, 'quota');
  assert.equal(unauthorized.retryable, true);

  const forbidden = classifyProviderError(403, '{"error":{"message":"You exceeded your current quota"}}');
  assert.equal(forbidden.code, 'quota');
});

test('rate limits use the Retry-After header, then the body, then a default', () => {
  const header = classifyProviderError(429, 'rate', new Headers({ 'retry-after': '7' }));
  assert.equal(header.code, 'rate_limit');
  assert.equal(header.retryAfterMs, 7000);

  const body = classifyProviderError(429, '{"error":{"message":"slow down","retry_after":3}}');
  assert.equal(body.retryAfterMs, 3000);

  const fallback = classifyProviderError(429, 'rate');
  assert.equal(fallback.code, 'rate_limit');
  assert.equal(fallback.retryAfterMs, 5000);
});

test('recognizes context overflow and content policy rejections on a 400', () => {
  const context = classifyProviderError(
    400,
    '{"error":{"message":"This model\'s maximum context length is 8192 tokens"}}',
  );
  assert.equal(context.code, 'context_length');
  assert.equal(context.retryable, false);

  const filter = classifyProviderError(
    400,
    '{"error":{"code":"content_filter","message":"Blocked by the safety system"}}',
  );
  assert.equal(filter.code, 'content_filter');

  const generic = classifyProviderError(400, '{"error":{"message":"tools must be an array"}}');
  assert.equal(generic.code, 'bad_request');
});

test('a retired model (410 Gone) is model_not_found, not unknown', () => {
  const gone = classifyProviderError(410, "The model 'x' has reached its end of life.");
  assert.equal(gone.code, 'model_not_found');
  assert.equal(gone.retryable, false);
});

test('an RFC 7807 type is not treated as a provider code', () => {
  const result = classifyProviderError(
    410,
    '{"type":"about:blank","title":"Gone","detail":"The model reached end of life.","status":410}',
  );
  assert.equal(result.code, 'model_not_found');
  assert.equal(result.detail, 'Gone');
  assert.equal(result.message, 'The model reached end of life.');
  assert.equal(
    providerErrorMessage(410, '{"type":"about:blank","title":"Gone","detail":"The model reached end of life."}'),
    'The model reached end of life.',
  );
});

test('a 404 on a model path becomes model_not_found', () => {
  assert.equal(
    classifyProviderError(404, '{"error":{"message":"model gpt-9 does not exist"}}').code,
    'model_not_found',
  );
  assert.equal(classifyProviderError(404, 'no such upstrem route').code, 'not_found');
});

test('payload too large is a context problem when the body says so', () => {
  assert.equal(classifyProviderError(413, '{"error":{"message":"prompt is too long"}}').code, 'context_length');
  assert.equal(classifyProviderError(413, 'body too large').code, 'bad_request');
});

test('server-side failures stay retryable and overloaded is distinct', () => {
  const overloaded = classifyProviderError(503, '{"error":{"message":"overloaded"}}');
  assert.equal(overloaded.code, 'overloaded');
  assert.equal(overloaded.retryable, true);

  const server = classifyProviderError(500, 'boom');
  assert.equal(server.code, 'server');
  assert.equal(server.retryable, true);
});

test('a fetch-level failure is reported as network', () => {
  const network = classifyProviderError(0, 'fetch failed');
  assert.equal(network.code, 'network');
  assert.equal(network.retryable, true);
});

test('providerErrorMessage prefers the provider sentence and falls back to raw text', () => {
  assert.equal(providerErrorMessage(400, '{"error":{"message":"model is required"}}'), 'model is required');
  assert.equal(providerErrorMessage(500, 'plain failure'), 'plain failure');
  assert.equal(providerErrorMessage(502, ''), 'The provider responded 502.');
});
