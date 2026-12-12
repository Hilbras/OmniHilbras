import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveBaseUrl } from '../src/base-url.ts';

test('a saved origin on the manifest host is repaired to the manifest API prefix', () => {
  // The exact v4 values that produced APISIX 404s and Vercel HTML pages in v5.
  assert.equal(
    effectiveBaseUrl('https://api.kilo.ai/api/openrouter', 'https://api.kilo.ai'),
    'https://api.kilo.ai/api/openrouter',
  );
  assert.equal(
    effectiveBaseUrl('https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1', 'https://zcode.z.ai'),
    'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1',
  );
  assert.equal(
    effectiveBaseUrl('https://api.cline.bot/api/v1', 'https://api.cline.bot'),
    'https://api.cline.bot/api/v1',
  );
  assert.equal(
    effectiveBaseUrl('https://www.codebuddy.ai/v2', 'https://www.codebuddy.ai'),
    'https://www.codebuddy.ai/v2',
  );
});

test('a v4 path prefix that the manifest extends is repaired', () => {
  assert.equal(
    effectiveBaseUrl('https://api.kilo.ai/api/openrouter', 'https://api.kilo.ai/api'),
    'https://api.kilo.ai/api/openrouter',
  );
});

test('a custom endpoint on another origin is kept', () => {
  assert.equal(
    effectiveBaseUrl('https://api.kilo.ai/api/openrouter', 'https://proxy.example.com/api/openrouter'),
    'https://proxy.example.com/api/openrouter',
  );
  assert.equal(effectiveBaseUrl('http://127.0.0.1:8000/v1', 'https://my-host/v1'), 'https://my-host/v1');
});

test('a same-origin path the operator chose is kept', () => {
  assert.equal(
    effectiveBaseUrl('https://api.kilo.ai/api/openrouter', 'https://api.kilo.ai/other'),
    'https://api.kilo.ai/other',
  );
  assert.equal(
    effectiveBaseUrl('https://api.kilo.ai/api/openrouter', 'https://api.kilo.ai/api/openrouter/v2'),
    'https://api.kilo.ai/api/openrouter/v2',
  );
});

test('an endpoint already equal to the manifest is returned unchanged', () => {
  assert.equal(
    effectiveBaseUrl('https://openrouter.ai/api/v1', 'https://openrouter.ai/api/v1'),
    'https://openrouter.ai/api/v1',
  );
});

test('a missing or unparseable endpoint falls back to the manifest', () => {
  assert.equal(effectiveBaseUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1');
  assert.equal(effectiveBaseUrl('https://api.openai.com/v1', '   '), 'https://api.openai.com/v1');
  assert.equal(effectiveBaseUrl('https://api.openai.com/v1', 'not a url'), 'not a url');
});
