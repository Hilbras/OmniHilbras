#!/usr/bin/env node
/**
 * Keeps the "small files" rule from drifting back.
 *
 * Every tracked source file over LIMIT lines has its line count recorded in
 * `file-size-baseline.json`. The gate fails when a file above the limit grows past its recorded
 * count, and when a new file above the limit appears without an entry. A file that shrinks (a
 * split) is always allowed; run with `--write` after a split to refresh the baseline. This does not
 * require every file to be under the limit tomorrow — it stops the backlog from growing while it
 * is worked down.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const baselinePath = join(root, 'tools/quality/file-size-baseline.json');
const LIMIT = 600;
const TRACKED = /\.(ts|tsx|mjs|cjs|js|css)$/;
const EXCLUDED = [
  /(^|\/)node_modules\//,
  /(^|\/)kernel-public\//,
  /^apps\/cli\/server\//,
  /^apps\/desktop\/release\//,
  /(^|\/)dist\//,
  /\.d\.ts$/,
  /\.generated\.ts$/,
];

function sourceFiles() {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
  return tracked.filter((file) => file && TRACKED.test(file) && !EXCLUDED.some((pattern) => pattern.test(file)));
}

/** Same count as `wc -l`: newline characters. */
function lineCount(content) {
  let lines = 0;
  for (const char of content) if (char === '\n') lines += 1;
  return lines;
}

const files = sourceFiles();
const sizes = new Map();
for (const file of files) sizes.set(file, lineCount(readFileSync(join(root, file), 'utf8')));

if (process.argv.includes('--write')) {
  const baseline = {};
  for (const [file, lines] of [...sizes].sort(([a], [b]) => a.localeCompare(b))) {
    if (lines > LIMIT) baseline[file] = lines;
  }
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`wrote ${Object.keys(baseline).length} files over ${LIMIT} lines to ${relative(root, baselinePath)}`);
  process.exit(0);
}

const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
const failures = [];
let overCount = 0;
for (const [file, lines] of sizes) {
  if (lines <= LIMIT) continue;
  overCount += 1;
  const allowed = baseline[file];
  if (typeof allowed !== 'number') {
    failures.push(`${file}: ${lines} lines — over the ${LIMIT}-line limit with no baseline entry; split it by concern`);
  } else if (lines > allowed) {
    failures.push(
      `${file}: ${lines} lines (baseline ${allowed}) — grew by ${lines - allowed}; split instead of growing it`,
    );
  }
}
if (failures.length > 0) {
  console.error('file-size gate failed:');
  for (const failure of failures) console.error(`  ${failure}`);
  console.error(
    'Split files by concern; after a split run `node tools/quality/check-file-sizes.mjs --write` to refresh the baseline.',
  );
  process.exit(1);
}
console.log(`file-size gate passed (${files.length} files checked, ${overCount} above ${LIMIT} lines on the baseline)`);
