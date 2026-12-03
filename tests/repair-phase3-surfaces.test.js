import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Phase 3 guards whose failure is silent or remote.
 *
 * The destination checks and the rate-limit journal have behaviour tests; these two are properties a
 * reader must be able to see in source because the alternative is a browser instance and a clock.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('both web-session drivers serialize one account profile and release it on close', () => {
  for (const path of ['Kernel/API/src/providers/chatgptWeb.ts', 'Kernel/API/src/providers/geminiWeb.ts']) {
    const source = read(path);
    assert.match(source, /const profileLocks = new Map/, `${path} has no per-profile queue`);
    assert.match(source, /acquireProfile\(/, `${path} never acquires the profile lock`);
    // The release must be in close, not after the launch: a lock released when the page opens lets the
    // next turn start while the first browser still holds the profile.
    const closeBody = source.slice(source.indexOf('close: async () =>'), source.indexOf('close: async () =>') + 240);
    assert.match(closeBody, /release\(\)/, `${path} releases the profile before the page closes`);
  }
});

test('the file rate-limit store appends instead of rewriting on every set', () => {
  const source = read('Kernel/API/src/core/rate-limit.ts');
  assert.match(source, /appendFileSync\(this\.path/, 'the shared rate-limit store no longer appends');
  const fileClass = source.slice(source.indexOf('class FileRateLimitWindowStore'));
  const start = fileClass.indexOf('set(caller: string, window: RateWindow) {');
  assert.ok(start > 0, 'the file store has no concrete set method');
  const setBody = fileClass.slice(start, fileClass.indexOf('entries()', start));
  assert.doesNotMatch(setBody, /this\.persist\(\)/, 'a set still rewrites the whole journal');
  assert.match(setBody, /this\.append\(/, 'a set does not append its window');
});
