import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createProviderRegistry, ProviderRegistry } from '../src/index.ts';

describe('provider registry', () => {
  it('loads the starter catalog and resolves aliases', () => {
    const registry = createProviderRegistry();
    assert.ok(registry.list().length >= 8);
    assert.equal(registry.get('gpt')?.id, 'openai');
    assert.equal(registry.get('claude')?.id, 'anthropic');
    assert.equal(registry.get('openrouter')?.name, 'OpenRouter');
    // Manifests carry no model seeds; the catalog is fetched when a key is saved. The exception is
    // Codex: ChatGPT has no anonymous catalog endpoint, so its manifest carries the Codex CLI's
    // published list (variants map to an upstream id). Kiro reads ListAvailableModels live.
    for (const manifest of registry.list()) {
      if (manifest.id === 'codex') {
        assert.ok(manifest.models.length > 0);
        assert.equal(manifest.models.find((model) => model.id === 'gpt-6-sol[1m]')?.upstreamId, 'gpt-6-sol');
        continue;
      }
      // apmix documents a catalog but its /v1/models returns no rows.
      if (manifest.id === 'apmix') {
        assert.ok(manifest.models.length > 0);
        continue;
      }
      // The coding-tool OAuth descriptors also publish a fixed list: these providers expose no
      // anonymous catalog endpoint.
      if (
        [
          'cline',
          'clinepass',
          'codebuddy-cn',
          'codebuddy-intl',
          'minimax-code',
          'minimax-code-global',
          'kimi-code',
          'kimi-code-global',
          'claude-code',
          'zcode',
          'qoder',
        ].includes(manifest.id)
      ) {
        assert.ok(manifest.models.length > 0);
        continue;
      }
      assert.deepEqual(manifest.models, [], manifest.id);
    }
  });

  it('rejects duplicate ids and aliases', () => {
    const registry = new ProviderRegistry();
    const base = {
      id: 'x',
      name: 'X',
      group: 'hosted' as const,
      authType: 'api-key' as const,
      baseUrl: 'http://x',
      capabilities: ['chat' as const],
      models: [],
    };
    registry.register(base);
    assert.throws(() => registry.register(base), /duplicate provider id/);
    assert.throws(() => registry.register({ ...base, id: 'y', aliases: ['x'] }), /duplicate provider alias/);
  });
});
