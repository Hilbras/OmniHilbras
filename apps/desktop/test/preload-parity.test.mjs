import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Every channel the preload calls must have a main-process handler.
 *
 * The v5.0 shell shipped `backup.save`, `diagnostics.export` and `appInfo` in the preload and the
 * dashboard adapter while `main.mjs` had no matching `ipcMain` handler: the renderer got
 * "No handler registered for 'desktop:backup-save'", and the stubbed adapter turned that into
 * "Export cancelled." — so the desktop app could not export a backup at all until 5.8.1. This test
 * reads both files and fails on any channel the preload calls that the main process does not handle.
 */

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../src');

function read(file) {
  return readFileSync(join(src, file), 'utf8');
}

/** Channels the preload asks for, with whether it expects a reply (invoke/sendSync) or a fire-and-forget send. */
function preloadChannels(text) {
  const channels = new Map();
  for (const match of text.matchAll(/ipcRenderer\.(invoke|sendSync|send)\('([^']+)'/g)) {
    channels.set(match[2], { reply: match[1] !== 'send', method: match[1] });
  }
  return channels;
}

/** Channels the main process answers, across every module that registers IPC. */
function handledChannels(files) {
  const handled = new Set();
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(/ipcMain\.(handle|on)\('([^']+)'/g)) {
      handled.add(match[2]);
    }
  }
  return handled;
}

describe('desktop ipc parity', () => {
  const mainFiles = ['main.mjs', 'ipc.mjs', 'updater.mjs'];

  it('registers a main-process handler for every channel the preload calls', () => {
    const preload = preloadChannels(read('preload.cjs'));
    assert.ok(preload.size > 0, 'preload exposes no channels — the scan is broken');
    const handled = handledChannels(mainFiles);
    const missing = [...preload.keys()].filter((channel) => !handled.has(channel));
    assert.deepEqual(missing, [], `preload calls channels no main handler answers: ${missing.join(', ')}`);
  });

  it('handles no channel the preload never calls', () => {
    const preload = preloadChannels(read('preload.cjs'));
    const handled = handledChannels(mainFiles);
    const orphaned = [...handled].filter((channel) => !preload.has(channel));
    assert.deepEqual(orphaned, [], `main handles channels no preload exposes: ${orphaned.join(', ')}`);
  });

  it('keeps the backup, diagnostics and app-info channels wired end to end', () => {
    const preload = read('preload.cjs');
    const main = read('ipc.mjs');
    for (const channel of ['desktop:backup-save', 'desktop:diagnostics-export', 'desktop:app-info']) {
      assert.ok(preload.includes(`'${channel}'`), `preload lost ${channel}`);
      assert.ok(main.includes(`ipcMain.handle('${channel}'`), `main lost an ipcMain.handle for ${channel}`);
    }
  });
});
