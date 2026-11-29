import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * The publish path is gated by a script, not by a paragraph.
 *
 * `prepack` builds from the working tree; before this, a dirty tree or `--ignore-scripts` could publish
 * code that exists in no commit, or no server at all. The gate runs before prepack and requires the version
 * check, a clean tree, and HEAD tagged for exactly this version.
 */
const ROOT = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

test('the publishable package refuses to pack from an untagged or dirty tree', () => {
  const manifest = JSON.parse(read('cli/package.json'));
  assert.equal(manifest.scripts?.prepublishOnly, 'node ../scripts/prepublish-cli.mjs', 'npm publish has no gate');
  const gate = read('scripts/prepublish-cli.mjs');
  assert.match(gate, /status', '--porcelain', '--untracked-files=no'/, 'the gate does not check for uncommitted changes');
  assert.match(gate, /describe', '--tags', '--exact-match'/, 'the gate does not require a tag on HEAD');
  assert.match(gate, /v\$\{version\}/, 'the gate does not compare the tag with the package version');
  assert.match(gate, /check-version\.mjs/, 'the gate does not run the version check');
});
