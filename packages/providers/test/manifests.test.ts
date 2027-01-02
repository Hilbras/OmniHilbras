import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createProviderRegistry, INITIAL_MANIFESTS } from '../src/index.ts';

describe('manifest layout', () => {
  it('has a manifest source for every provider', () => {
    const files = readdirSync(new URL('../src/manifests/', import.meta.url))
      .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
      .map((name) => name.slice(0, -3))
      .sort();
    const ids = new Set(INITIAL_MANIFESTS.map((manifest) => manifest.id));
    // One shared file describes the coding-tool OAuth cards; every other provider owns a file.
    for (const file of files) {
      if (file === 'oauth-descriptors') continue;
      assert.ok(ids.has(file), `manifest file without a provider: ${file}`);
    }
    for (const id of ids) {
      assert.ok(files.includes(id) || files.includes('oauth-descriptors'), `missing manifest file: ${id}`);
    }
  });

  it('every manifest declares a base URL, capabilities and models', () => {
    for (const manifest of INITIAL_MANIFESTS) {
      assert.ok(manifest.baseUrl.startsWith('http'), manifest.id);
      assert.ok(manifest.capabilities.length > 0, manifest.id);
      assert.ok(
        manifest.models.length > 0 || manifest.acceptsAnyModel === true || manifest.catalog !== undefined,
        manifest.id,
      );
    }
  });

  it('builds a registry from the files', () => {
    const registry = createProviderRegistry();
    assert.equal(registry.list().length, INITIAL_MANIFESTS.length);
    assert.equal(registry.get('gpt')?.id, 'openai');
    assert.equal(registry.get('xai')?.id, 'grok');
  });
});
