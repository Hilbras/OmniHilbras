#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Run Lighthouse CI against the built static site.
 *
 * LHCI needs a Chrome-family browser. It is not part of `pnpm verify` — the size gate
 * (`check-budgets.mjs`) is the always-on check — because a machine without Chrome cannot run it and
 * a gate that silently skips is worse than no gate. This wrapper finds a browser, says exactly what
 * to install when it cannot, and then hands over to `lhci autorun`.
 *
 * Set `CHROME_PATH` to override detection.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const dist = join(repo, 'apps/site/dist');

const candidates = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const chrome = candidates.find((path) => path && existsSync(path));
if (!chrome) {
  console.error('Lighthouse CI needs a Chrome or Chromium binary.');
  console.error('Install one, or set CHROME_PATH to an existing browser, then run `pnpm site:lighthouse`.');
  process.exit(1);
}

if (!existsSync(dist)) {
  console.error(`missing ${dist}; run pnpm site:build first.`);
  process.exit(1);
}

console.log(`using Chrome at ${chrome}`);
// Reports are timestamped; clear the directory so an artifact upload never mixes runs.
rmSync(join(repo, 'artifacts/lighthouse'), { recursive: true, force: true });
execFileSync('pnpm', ['exec', 'lhci', 'autorun', '--config=lighthouserc.json'], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env, CHROME_PATH: chrome },
});
