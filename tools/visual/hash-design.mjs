#!/usr/bin/env node
/**
 * Pins the frozen design tokens. The hash covers packages/design/tokens.css;
 * required values are asserted separately so a numeric drift is visible even
 * if someone regenerates the hash.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tokensPath = join(root, 'packages/design/tokens.css');
const hashPath = join(root, 'packages/design/design.hash');

const required = [
  ['light gold', '--gold: #d4af37;'],
  ['light background', '--bg: #faf9f5;'],
  ['light text', '--text: #17150f;'],
  ['light line', '--line: #e7e1d1;'],
  ['dark gold', '--gold: #e2bd52;'],
  ['dark background', '--bg: #0c0b09;'],
  ['dark text', '--text: #f2efe6;'],
  ['dark line', '--line: #262117;'],
  ['sans family', "--font-sans: 'Geist',"],
  ['mono family', "--font-mono: 'Geist Mono',"],
];

function normalize(text) {
  return `${text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd()}\n`;
}

if (!existsSync(tokensPath)) {
  console.error(`missing ${tokensPath}`);
  process.exit(1);
}

const text = readFileSync(tokensPath, 'utf8');
const missing = required.filter(([, value]) => !text.includes(value)).map(([name]) => name);
if (missing.length > 0) {
  console.error(`frozen token values missing: ${missing.join(', ')}`);
  process.exit(1);
}

const hash = createHash('sha256').update(normalize(text)).digest('hex');
const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : 'print';

if (mode === 'write') {
  writeFileSync(hashPath, `${hash}\n`);
  console.log(`wrote ${hashPath} (sha256:${hash.slice(0, 16)})`);
} else if (mode === 'check') {
  if (!existsSync(hashPath)) {
    console.error(`missing ${hashPath}; run pnpm design:write`);
    process.exit(1);
  }
  const expected = readFileSync(hashPath, 'utf8').trim();
  if (expected !== hash) {
    console.error(`design tokens changed (expected ${expected.slice(0, 16)}, got ${hash.slice(0, 16)})`);
    process.exit(1);
  }
  console.log(`design tokens match the frozen hash (sha256:${hash.slice(0, 16)})`);
} else {
  console.log(hash);
}
