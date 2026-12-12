import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enrichWithModelsDev, modelsDevPriceFor, parseModelsDevCatalog } from '../src/models-dev.ts';

const raw = {
  kilo: {
    models: {
      'z-ai/glm-5.3': { cost: { input: 0.75, output: 3, cache_read: 0.1 } },
      'z-ai/glm-5.2': { cost: { input: 0.5, output: 2 } },
      'vendor/renamed': { cost: { input: 1, output: 2 }, canonical_model_id: 'public-id' },
      'free/model': { cost: { input: 0, output: 0 } },
      'no/price': { id: 'no/price' },
    },
  },
  groq: {
    models: {
      'openai/gpt-oss-120b': { cost: { input: 0.15, output: 0.75 }, canonical_model_id: 'openai/gpt-oss-120b' },
      'openai/gpt-oss-safeguard-20b': {
        cost: { input: 0.1, output: 0.4 },
        canonical_model_id: 'openai/gpt-oss-safeguard-20b',
      },
    },
  },
  broken: { models: { thing: { cost: { input: -1, output: 2 } } } },
};

test('parses and trims the public catalog, keeping canonical ids', () => {
  const catalog = parseModelsDevCatalog(raw);
  assert.ok(catalog);
  assert.deepEqual(catalog.providers.groq?.models['openai/gpt-oss-120b'], { input: 0.15, output: 0.75 });
  assert.equal(catalog.providers.broken, undefined);
  assert.equal(catalog.providers.kilo?.models['no/price'], undefined);

  // `kilocode` is one of our ids; models.dev calls the provider `kilo`.
  const found = modelsDevPriceFor(catalog, 'kilocode', 'z-ai/glm-5.3');
  assert.deepEqual(found?.price, { input: 0.75, output: 3, cached: 0.1 });
});

test('a model is matched by exact id, canonical id or last path segment', () => {
  const catalog = parseModelsDevCatalog(raw);
  assert.ok(catalog);
  assert.ok(modelsDevPriceFor(catalog, 'groq', 'openai/gpt-oss-120b'));
  assert.ok(modelsDevPriceFor(catalog, 'kilo', 'public-id'), 'canonical id maps to the renamed row');

  // No provider row: no guess from another provider's catalog.
  assert.equal(modelsDevPriceFor(catalog, 'nvidia', 'openai/gpt-oss-120b'), undefined);
});

test('enrichment fills only unpriced rows and never replaces a provider quote', () => {
  const catalog = parseModelsDevCatalog(raw);
  assert.ok(catalog);
  const { meta, filled } = enrichWithModelsDev(catalog, 'kilocode', {
    'z-ai/glm-5.3': { pricing: { prompt: '0.000005', completion: '0.00002' } },
    'z-ai/glm-5.2': { pricing: { prompt: '-1', completion: '-1' } },
    'unknown/model': {},
  });
  assert.equal(filled, 1); // glm-5.3 keeps its provider quote, unknown has no public price
  assert.deepEqual(meta['z-ai/glm-5.3']?.pricing, { prompt: '0.000005', completion: '0.00002' });
  assert.equal(meta['z-ai/glm-5.3']?.pricingSource, undefined);
  assert.deepEqual(meta['z-ai/glm-5.2']?.pricing, { prompt: '0.0000005', completion: '0.000002' });
  assert.equal(meta['z-ai/glm-5.2']?.pricingSource, 'models.dev');
});

test('enrichment replaces our own list-price fill with the public rate', () => {
  const catalog = parseModelsDevCatalog(raw);
  assert.ok(catalog);
  const { meta } = enrichWithModelsDev(catalog, 'kilocode', {
    'z-ai/glm-5.3': { pricing: { prompt: '0.001', completion: '0.002' }, pricingSource: 'list-price' },
  });
  assert.equal(meta['z-ai/glm-5.3']?.pricingSource, 'models.dev');
  assert.deepEqual(meta['z-ai/glm-5.3']?.pricing, {
    prompt: '0.00000075',
    completion: '0.000003',
    input_cache_read: '0.0000001',
  });
});
