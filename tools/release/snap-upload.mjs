#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Upload a snap to the Snap Store and refresh its *listing* metadata.
 *
 * Two separate uploads are required:
 *
 * - `snapcraft upload --release=stable <snap>` publishes the revision.
 * - `snapcraft upload-metadata <snap> --force` updates the store page (icon, title, summary).
 *   The snap package always carried `meta/gui/icon.png`, but the listing is a separate store
 *   record: without this step the store page showed the "missing icon" placeholder.
 *
 * Usage: node tools/release/snap-upload.mjs <snap> [--channel=stable]
 */

const args = process.argv.slice(2);
const snapArg = args.find((arg) => !arg.startsWith('--'));
if (!snapArg) {
  console.error('usage: node tools/release/snap-upload.mjs <snap> [--channel=stable]');
  process.exit(1);
}
const channel = args.find((arg) => arg.startsWith('--channel='))?.slice('--channel='.length) ?? 'stable';
const here = dirname(fileURLToPath(import.meta.url));
const snap = resolve(process.cwd(), snapArg);
if (!existsSync(snap)) {
  console.error(`missing snap file: ${snap}`);
  process.exit(1);
}

function run(args) {
  const result = spawnSync('snapcraft', args, { stdio: 'inherit' });
  if (result.error) {
    console.error(`could not run snapcraft: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(`uploading ${snap} to ${channel}…`);
run(['upload', `--release=${channel}`, snap]);
console.log('updating listing metadata (icon, title, summary)…');
run(['upload-metadata', snap, '--force']);
console.log('done: revision published and listing metadata updated');
