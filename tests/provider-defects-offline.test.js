import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The provider defect register, checked without the external 9router tree.
 *
 * The full regeneration test needs `open-sse/providers/registry/*.js` and skips when the tree is absent, which
 * left the committed register unguarded in CI: it was stale by one card and `--check` failed while the suite
 * stayed green. This half is self-contained — every card in the manifest must have a row, and the stated card
 * count must match the manifest — so adding a provider without a defect row fails on a plain checkout.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('every provider card has a row in the defect register, and the count agrees', () => {
  const manifest = read('Kernel/SDK/_shared/src/provider-manifests.ts');
  const ids = manifest
    .split('\n')
    .map((line) => /^\s*\{"id":"([^"]+)"/.exec(line)?.[1])
    .filter(Boolean);
  assert.ok(ids.length >= 50, `the manifest parser found ${ids.length} cards; the guard would pass vacuously`);

  const register = read('docs/architecture/provider-defects.md');
  const rows = new Set([...register.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((match) => match[1]));
  const missing = ids.filter((id) => !rows.has(id));
  assert.deepEqual(missing, [], `cards with no row in the defect register: ${missing.join(', ')}`);

  const count = /^\|\s*OmniHilbras cards\s*\|\s*(\d+)\s*\|/m.exec(register);
  assert.ok(count, 'the register no longer states a card count');
  assert.equal(Number(count[1]), ids.length, 'the register card count is stale');
});

test('a register row says what proves it, or says no defect was recorded', () => {
  const register = read('docs/architecture/provider-defects.md');
  for (const line of register.split('\n').filter((entry) => /^\|\s*`[^`]+`\s*\|/.test(entry))) {
    const cells = line.split('|').map((cell) => cell.trim());
    // | id | in OH | in 9R | failure | source | status | proving test |
    assert.ok(cells.length >= 8, `a malformed register row: ${line}`);
    assert.ok(cells[6], `a row has no status: ${line}`);
    assert.ok(cells[7], `a row has no proving-test cell: ${line}`);
  }
});
