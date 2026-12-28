#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Copy the canonical operator docs from the repository's `docs/` directory into the Starlight
 * content collection.
 *
 * The repository keeps one copy of each document; the site build derives its pages from them. The
 * transformation is deliberately small: add the frontmatter Starlight requires and drop the leading
 * `# heading`, because Starlight renders the title from frontmatter and a second `<h1>` would break
 * the site's own SEO gate.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const contentDir = join(here, '../src/content/docs');

const pages = [
  {
    source: 'token-saver.md',
    target: 'token-saver.md',
    title: 'Token saver',
    description:
      'What the gateway compresses before it sends a prompt, the per-request bypass, cache-safe sessions and the configuration surface.',
  },
  {
    source: 'provider-matrix.md',
    target: 'providers.md',
    title: 'Provider matrix',
    description:
      'Every provider manifest, its authentication, where its model catalog comes from and which chat and streaming lanes it supports.',
  },
  {
    source: 'oh-auto.md',
    target: 'auto-router.md',
    title: 'Auto router (oh/auto)',
    description:
      'How oh/auto spends one small, capped brain call to choose a specialist role, then streams the answer from the chosen target.',
  },
  {
    source: 'plan-execute.md',
    target: 'plan-execute.md',
    title: 'Plan and execute (oh/plan-exec)',
    description:
      'How oh/plan-exec routes a request deterministically to a plan or execute target, with no classifier call and no router tokens.',
  },
  {
    source: 'zcode-4-protocol.md',
    target: 'zcode-protocol.md',
    title: 'ZCode signing protocol',
    description:
      'Reference notes for the ZCode client-signing v4 handshake, proof of work and Ed25519 signed request headers used by ZCode API keys.',
  },
];

for (const page of pages) {
  const raw = readFileSync(join(repo, 'docs', page.source), 'utf8');
  const lines = raw.split('\n');
  const headingAt = lines.findIndex((line) => /^#\s+/.test(line));
  const body = lines
    .filter((_, index) => index !== headingAt)
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
  const frontmatter = [
    '---',
    `title: ${JSON.stringify(page.title)}`,
    `description: ${JSON.stringify(page.description)}`,
    '---',
    '',
  ];
  writeFileSync(join(contentDir, page.target), `${frontmatter.join('\n')}\n${body}\n`);
  console.log(`synced docs/${page.source} -> ${page.target}`);
}
