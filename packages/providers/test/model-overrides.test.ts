import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyModelOverride, applyProviderModelOverrides, modelOverride } from '../src/model-overrides.ts';

/**
 * NVIDIA NIM's catalog states no facts for most models, so the generic defaults advertised
 * `tools` and a 1M context for chat-only 128k nemotron rows. A client then picked them for agent
 * loops and got plain chat. These tests pin the corrected rows.
 */
describe('per-model catalog overrides', () => {
  it('marks the nemotron chat-only rows without tools and at 128k', () => {
    const override = modelOverride('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b');
    assert.equal(override?.contextLength, 128_000);
    assert.ok(override?.supportedParameters && !override.supportedParameters.includes('tools'));
  });

  it('leaves a tool-capable NVIDIA model (qwen) to the published catalog', () => {
    assert.equal(modelOverride('nvidia', 'qwen/qwen4-35b-a3b'), undefined);
  });

  it('keeps the catalog price and modalities while replacing the overridden facts', () => {
    const meta = applyModelOverride('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', {
      pricing: { prompt: '0.000001' },
      inputModalities: ['text'],
      supportedParameters: ['tools', 'temperature'],
    });
    assert.deepEqual(meta?.pricing, { prompt: '0.000001' });
    assert.deepEqual(meta?.inputModalities, ['text']);
    assert.equal(meta?.contextLength, 128_000);
    const supported = meta?.supportedParameters;
    assert.ok(Array.isArray(supported));
    assert.ok(!supported.includes('tools'));
  });

  it('adds a row for an overridden model the catalog never described', () => {
    const all = applyProviderModelOverrides('nvidia', undefined);
    assert.equal((all?.['nvidia/nemotron-3-ultra-550b-a55b'] as { contextLength?: number })?.contextLength, 128_000);
  });

  it('returns the metadata untouched for a provider with no overrides', () => {
    const meta = { m: { contextLength: 8000 } };
    assert.equal(applyProviderModelOverrides('openai', meta), meta);
    assert.equal(applyModelOverride('openai', 'm', meta.m), meta.m);
  });
});
