#!/usr/bin/env node
/**
 * Fails verify if the rebuild imports, vendors or depends on 9router.
 * 9router is a behavioral reference only: learn from behavior, rebuild clean-room.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const scanRoots = ['apps', 'packages', 'tools'].map((name) => join(root, name));
const extensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.css', '.yaml', '.yml']);
const skip = new Set([resolve(root, 'tools/oracle/guard-no-9router-imports.mjs')]);
const patterns = [
  { name: 'repo path', re: /projects\.old\/9router/ },
  { name: 'open-sse package', re: /\bopen-sse\b/ },
  { name: '9router import', re: /(?:from|require\()\s*['"]9router(?:\/|['"])/ },
  { name: '9router dependency', re: /"9router"\s*:/ },
  { name: '9router scope', re: /@9router\// },
];

function walk(dir, files = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.data' || entry === '.git') continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, files);
    else if (extensions.has(entry.slice(entry.lastIndexOf('.')))) files.push(path);
  }
  return files;
}

const failures = [];
let scanned = 0;
for (const scanRoot of scanRoots) {
  for (const file of walk(scanRoot)) {
    if (skip.has(resolve(file))) continue;
    scanned += 1;
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (const [index, line] of lines.entries()) {
      for (const pattern of patterns) {
        if (pattern.re.test(line)) {
          failures.push(`${relative(root, file)}:${index + 1} [${pattern.name}] ${line.trim()}`);
        }
      }
    }
  }
}

const lockfile = join(root, 'pnpm-lock.yaml');
if (existsSync(lockfile)) {
  const lock = readFileSync(lockfile, 'utf8');
  if (/^ {2}9router@/m.test(lock) || /^ {2}9router:/m.test(lock)) {
    failures.push('pnpm-lock.yaml: 9router dependency');
  }
}
if (scanned === 0) failures.push('guard scanned no files — check scan roots');

if (failures.length > 0) {
  console.error(`no-9router guard failed (${failures.length} hit(s), ${scanned} files scanned):`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(`no-9router guard passed (${scanned} files scanned)`);
