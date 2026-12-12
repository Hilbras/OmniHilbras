#!/usr/bin/env node
import { existsSync, mkdirSync, cpSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Put the built Starlight docs under the marketing site's `/docs/` path.
 *
 * The docs are their own Astro app (`apps/docs`) because Starlight owns the routes it generates;
 * its `base: '/docs'` already prefixes every asset and internal link, and its output paths are
 * relative to that base. Copying the output into `apps/site/dist/docs` therefore produces one static
 * tree that the existing Vercel deploy can serve, with no second deployment.
 *
 * Two post-processing steps are deliberate:
 *  - Starlight's 404 page is not `noindex`; the site's SEO gate (and search engines) want it to be.
 *  - The docs sitemap URLs are appended to the site's sitemap so every page is discoverable.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const docsDist = join(repo, 'apps/docs/dist');
const siteDist = join(repo, 'apps/site/dist');
const target = join(siteDist, 'docs');

if (!existsSync(docsDist)) {
  console.error(`missing ${docsDist}; run the docs build first`);
  process.exit(1);
}
if (!existsSync(siteDist)) {
  console.error(`missing ${siteDist}; run the site build first`);
  process.exit(1);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(docsDist, target, { recursive: true });

// The 404 page is served for any unknown path; it must not enter an index.
const notFound = join(target, '404.html');
if (existsSync(notFound)) {
  const html = readFileSync(notFound, 'utf8');
  if (!/name="robots" content="noindex"/.test(html)) {
    writeFileSync(
      notFound,
      html.includes('</head>')
        ? html.replace('</head>', '<meta name="robots" content="noindex"/></head>')
        : html,
    );
  }
}

// Append the docs pages to the site's sitemap. Astro's sitemap names the file `sitemap-0.xml`
// (indexed by `sitemap-index.xml`); both are static and both are ours to extend at build time.
const docsSitemap = join(docsDist, 'sitemap-0.xml');
const siteSitemap = join(siteDist, 'sitemap-0.xml');
if (existsSync(docsSitemap) && existsSync(siteSitemap)) {
  const xml = readFileSync(siteSitemap, 'utf8');
  const urls = [...readFileSync(docsSitemap, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  const missing = urls.filter((url) => !xml.includes(`<loc>${url}</loc>`));
  if (missing.length > 0) {
    const entries = missing.map((url) => `  <url><loc>${url}</loc></url>`).join('\n');
    writeFileSync(siteSitemap, xml.replace('</urlset>', `${entries}\n</urlset>`));
  }
}

const pages = readdirSync(target).filter((entry) => statSync(join(target, entry)).isDirectory());
console.log(`merged docs into site dist (${pages.length} directories: ${pages.join(', ')})`);
