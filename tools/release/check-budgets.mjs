#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The static size gate.
 *
 * Lighthouse measures a page in a browser; this measures what the build actually ships, without one.
 * Every HTML page may reference only a bounded amount of local JavaScript and CSS, and the whole
 * deploy has a size ceiling. The docs subtree is a Starlight app and gets its own, larger budget.
 *
 * The numbers are uncompressed file sizes — deliberately conservative. Raising one is a decision,
 * not a formality: it changes what a first visit costs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const dist = join(repo, 'apps/site/dist');

const LIMITS = {
  site: { js: 100_000, css: 80_000 },
  docs: { js: 200_000, css: 200_000 },
  total: 6 * 1024 * 1024,
  singleAsset: 512 * 1024,
};

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}

if (!existsSync(dist)) {
  console.error(`missing ${dist}; run pnpm site:build`);
  process.exit(1);
}

function existsSync(path) {
  try {
    return statSync(path).isFile() || statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const errors = [];
const htmlPages = walk(dist).filter((file) => file.endsWith('.html'));
if (htmlPages.length === 0) errors.push('no built pages');

const assetSizes = new Map();
function assetSize(url) {
  if (assetSizes.has(url)) return assetSizes.get(url);
  const path = join(dist, url.replace(/^\//, ''));
  const size = existsSync(path) ? statSync(path).size : 0;
  assetSizes.set(url, size);
  return size;
}

let totalBytes = 0;
const rows = [];
for (const file of walk(dist)) {
  const size = statSync(file).size;
  totalBytes += size;
  if (size > LIMITS.singleAsset) {
    errors.push(`${relative(dist, file)} is ${size} bytes (limit ${LIMITS.singleAsset})`);
  }
}

for (const file of htmlPages) {
  const rel = relative(dist, file);
  const html = readFileSync(file, 'utf8');
  const urls = new Set(
    [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]),
  );
  let js = 0;
  let css = 0;
  for (const url of urls) {
    const size = assetSize(url);
    if (url.endsWith('.js')) js += size;
    else css += size;
  }
  const kind = rel.split(sep)[0] === 'docs' ? 'docs' : 'site';
  const limit = LIMITS[kind];
  if (js > limit.js) errors.push(`${rel}: js ${js} > ${limit.js}`);
  if (css > limit.css) errors.push(`${rel}: css ${css} > ${limit.css}`);
  rows.push({ rel, kind, js, css });
}

if (totalBytes > LIMITS.total) errors.push(`dist is ${totalBytes} bytes (limit ${LIMITS.total})`);

rows.sort((a, b) => b.js + b.css - (a.js + a.css));
for (const row of rows) {
  console.log(`${row.rel.padEnd(36)} ${row.kind.padEnd(4)} js ${String(row.js).padStart(7)}  css ${String(row.css).padStart(7)}`);
}
console.log(`dist total ${totalBytes} bytes; ${rows.length} pages`);

if (errors.length > 0) {
  console.error(`size gate failed (${errors.length} issue(s)):`);
  for (const error of errors) console.error(`  ${error}`);
  process.exit(1);
}
console.log('size gate passed');
