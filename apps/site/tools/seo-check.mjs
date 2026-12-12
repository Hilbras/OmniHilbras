#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const errors = [];

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}

function count(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

if (!existsSync(dist)) {
  console.error(`missing ${dist}; run pnpm site:build`);
  process.exit(1);
}

const pages = walk(dist).filter((file) => file.endsWith('.html'));
if (pages.length < 8) errors.push(`expected at least 8 pages, found ${pages.length}`);

for (const file of pages) {
  const rel = relative(dist, file);
  const html = readFileSync(file, 'utf8');
  const is404 = rel.includes('404');
  const canonical = count(html, /<link rel="canonical"/g);
  const h1 = count(html, /<h1[\s>]/g);
  const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() ?? '';
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
  const jsonLd = count(html, /application\/ld\+json/g);
  const noindex = /name="robots" content="noindex"/.test(html);

  /**
   * The docs are a Starlight app merged in at build time (`tools/release/merge-docs.mjs`). It emits
   * its own canonical, title, description and single h1, but no JSON-LD; the site's structured-data
   * rules stay for the marketing pages rather than being forced onto generated docs.
   */
  const isDocs = rel.split(sep)[0] === 'docs';
  if (isDocs) {
    if (is404) {
      if (!noindex) errors.push(`${rel}: docs 404 must be noindex`);
      continue;
    }
    if (canonical !== 1) errors.push(`${rel}: canonical count ${canonical}`);
    if (h1 !== 1) errors.push(`${rel}: h1 count ${h1}`);
    if (noindex) errors.push(`${rel}: unexpectedly noindex`);
    if (title.length < 15 || title.length > 65) errors.push(`${rel}: title length ${title.length}`);
    if (description.length < 50 || description.length > 165) {
      errors.push(`${rel}: description length ${description.length}`);
    }
    if (!html.includes('href="https://omnihilbras.hilbras.com')) {
      errors.push(`${rel}: canonical is not the production site`);
    }
    continue;
  }

  if (canonical !== 1) errors.push(`${rel}: canonical count ${canonical}`);
  if (h1 !== 1) errors.push(`${rel}: h1 count ${h1}`);
  if (jsonLd < 1) errors.push(`${rel}: missing JSON-LD`);
  if (!is404 && noindex) errors.push(`${rel}: unexpectedly noindex`);
  if (is404 && !noindex) errors.push(`${rel}: 404 must be noindex`);
  if (!is404 && title.length < 15) errors.push(`${rel}: title too short (${title.length})`);
  if (title.length > 65) errors.push(`${rel}: title too long (${title.length})`);
  if (description.length < 50) errors.push(`${rel}: description too short (${description.length})`);
  if (description.length > 165) errors.push(`${rel}: description too long (${description.length})`);
  if (!is404 && !html.includes('href="https://omnihilbras.hilbras.com')) {
    errors.push(`${rel}: canonical is not the production site`);
  }
}

const sitemap = existsSync(join(dist, 'sitemap-0.xml')) ? join(dist, 'sitemap-0.xml') : join(dist, 'sitemap.xml');
if (!existsSync(sitemap)) {
  errors.push('missing sitemap');
} else {
  const xml = readFileSync(sitemap, 'utf8');
  for (const path of ['/about/', '/docs/', '/download/', '/pricing/', '/security/', '/privacy/', '/changelog/']) {
    if (!xml.includes(path)) errors.push(`sitemap missing ${path}`);
  }
  if (xml.includes('/404')) errors.push('sitemap includes 404');
}

if (errors.length > 0) {
  console.error(`seo-check failed (${errors.length} issue(s)):`);
  for (const error of errors) console.error(`  ${error}`);
  process.exit(1);
}
console.log(`seo-check passed (${pages.length} pages)`);
