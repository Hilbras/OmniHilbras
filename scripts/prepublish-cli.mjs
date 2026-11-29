#!/usr/bin/env node
/**
 * The gate between a working tree and a published package.
 *
 * `prepack` compiles whatever is on disk. Without this, `npm publish` from a dirty tree ships code that
 * exists in no commit, and `--ignore-scripts` ships a stale or missing `server/` built from an older
 * commit. `pnpm verify` and the tag were prose in NPM-PUBLISH.md; this makes them conditions of the
 * publish itself. It runs before `prepack`, so a refusal costs nothing.
 *
 * The tree check ignores untracked files on purpose: `cli/server/` is build output, and the package's
 * `files` list decides what ships.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(root, 'cli', 'package.json'), 'utf8')).version;
const refuse = (message) => {
  console.error(`\nnpm publish refused: ${message}`);
  console.error('NPM-PUBLISH.md requires a clean tree, a passing version check and a tag for this exact version.\n');
  process.exit(1);
};

try {
  execFileSync(process.execPath, [join(root, 'scripts', 'check-version.mjs')], { cwd: root, stdio: 'inherit' });
} catch {
  refuse('the version check failed');
}

let dirty = '';
try {
  dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).trim();
} catch {
  refuse('git state could not be read, so the tree cannot be proved clean');
}
if (dirty) refuse('the working tree has uncommitted changes, so the tarball would contain code that is in no commit');

let tag = '';
try {
  tag = execFileSync('git', ['describe', '--tags', '--exact-match', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
} catch {
  refuse(`HEAD has no tag; expected v${version}`);
}
if (tag !== `v${version}`) refuse(`HEAD is tagged ${tag || '(none)'} but this package is ${version}`);

console.log(`publish gate passed: ${tag} on a clean tree`);
