import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calculateUsageCost,
  catalogPricingFromPrice,
  isFreeModel,
  paidModelCandidates,
  priceForModel,
  priceFromCatalog,
} from '../src/pricing.ts';

test('free namespaces and suffixes are priced at zero', () => {
  for (const model of [
    'cline-free/deepseek-v4.1-flash',
    'kilo-auto/free',
    'deepseek-v4.1-flash-1017-free',
    'scaledown/toolcall:free',
  ]) {
    assert.equal(isFreeModel(model), true, model);
    assert.deepEqual(
      calculateUsageCost(model, { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 }),
      {
        priced: true,
        costMicroUsd: 0,
      },
    );
  }
  assert.equal(isFreeModel('gpt-5.1'), false);
});

test('a cache-inclusive prompt bills cache reads and writes at their own rates', () => {
  // claude-sonnet-4.6: $3 in / $15 out / $0.30 cache read / $3.75 cache write per 1M.
  // 1M prompt = 500k full rate + 400k cache read + 100k cache write; 10k output.
  const cost = calculateUsageCost('anthropic/claude-sonnet-4.6', {
    prompt_tokens: 1_000_000,
    completion_tokens: 10_000,
    total_tokens: 1_010_000,
    cached_tokens: 400_000,
    cache_creation_tokens: 100_000,
  });
  assert.equal(cost.priced, true);
  assert.equal(cost.costMicroUsd, 2_145_000); // $2.145
});

test('the provider prefix is stripped before lookup', () => {
  assert.ok(priceForModel('anthropic/claude-sonnet-4.6'));
  assert.ok(priceForModel('tkr/deepseek/deepseek-v4.1-flash'));
  assert.ok(priceForModel('gpt-5.6-sol'));
  assert.ok(priceForModel('gemini-3.8-flash'));
  assert.ok(priceForModel('kimi-k2.7-code-highspeed'));
});

test('an unpublished model stays unpriced rather than free', () => {
  assert.equal(priceForModel('unknown-model-xyz'), undefined);
  assert.deepEqual(
    calculateUsageCost('unknown-model-xyz', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
    {
      priced: false,
      costMicroUsd: 0,
    },
  );
});

test('reasoning tokens are not charged twice when completion already includes them', () => {
  // gpt-5.1: reasoning is a subset of completion_tokens, so only output is billed.
  const included = calculateUsageCost('gpt-5.1', {
    prompt_tokens: 0,
    completion_tokens: 1_000,
    total_tokens: 1_000,
    reasoning_tokens: 800,
  });
  assert.equal(included.costMicroUsd, 10_000); // 1k * $10 / 1M

  const extra = calculateUsageCost('gpt-5.1', {
    prompt_tokens: 0,
    completion_tokens: 1_000,
    total_tokens: 1_000,
    reasoning_tokens: 1_500,
  });
  assert.equal(extra.costMicroUsd, 15_000); // 500 extra reasoning at the output rate
});

test('a provider catalog quote is read per-token and beats the list table', () => {
  const quote = priceFromCatalog({ prompt: '0.0000003', completion: '0.0000012', input_cache_read: '0.00000003' });
  assert.deepEqual(quote, { input: 0.3, output: 1.2, cached: 0.03 });
  const rendered = catalogPricingFromPrice(quote);
  assert.equal(Number(rendered.prompt), 0.0000003);
  assert.equal(Number(rendered.completion), 0.0000012);
  assert.equal(Number(rendered.input_cache_read), 0.00000003);

  // The catalog says this "free"-named model costs money; the quote wins over the name heuristic.
  const priced = calculateUsageCost(
    'reseller/free-model',
    { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 },
    quote,
  );
  assert.equal(priced.priced, true);
  assert.equal(priced.costMicroUsd, 1_500_000); // $0.30 input + $1.20 output
});

test('a negative or incomplete catalog quote is not a price', () => {
  assert.equal(priceFromCatalog({ prompt: '-1', completion: '-1' }), undefined);
  assert.equal(priceFromCatalog({ prompt: '0.000001' }), undefined);
  assert.equal(priceFromCatalog({ prompt: 'nope', completion: '0.000001' }), undefined);
  assert.equal(priceFromCatalog(undefined), undefined);
});

test('a free id names its paid siblings', () => {
  assert.deepEqual(paidModelCandidates('deepseek-v4.1-flash-1017-free'), ['deepseek-v4.1-flash-1017']);
  assert.deepEqual(paidModelCandidates('muse-ember-1.1:free'), ['muse-ember-1.1']);
  assert.deepEqual(paidModelCandidates('kilo-auto/free'), ['kilo-auto']);
  assert.deepEqual(paidModelCandidates('free/model'), ['model']);
  assert.deepEqual(paidModelCandidates('cline-free/nemotron-3.5-super-vl'), ['cline/nemotron-3.5-super-vl']);
  assert.deepEqual(paidModelCandidates('gpt-5.1'), ['gpt-5.1']);
});
