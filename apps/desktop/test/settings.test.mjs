import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_DESKTOP_SETTINGS,
  normalizeSettings,
  readDesktopSettings,
  writeDesktopSettings,
} from '../src/settings.mjs';

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-settings-'));
  return { dir, file: join(dir, 'config.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe('desktop settings', () => {
  it('defaults to the tray behaviour v4 shipped', () => {
    assert.deepEqual(normalizeSettings(undefined), DEFAULT_DESKTOP_SETTINGS);
    assert.equal(DEFAULT_DESKTOP_SETTINGS.closeToTray, true);
  });

  it('treats only explicit false as disabled', () => {
    const settings = normalizeSettings({ closeToTray: false, autoStartGateway: false, checkUpdatesOnLaunch: false });
    assert.equal(settings.closeToTray, false);
    assert.equal(settings.autoStartGateway, false);
    assert.equal(settings.checkUpdatesOnLaunch, false);
    assert.equal(normalizeSettings({ closeToTray: 0 }).closeToTray, true);
  });

  it('ignores a saved gateway port: the desktop port is fixed', () => {
    assert.deepEqual(normalizeSettings({ gatewayPort: 20138 }), DEFAULT_DESKTOP_SETTINGS);
    assert.deepEqual(normalizeSettings({ gatewayPort: 20200 }), DEFAULT_DESKTOP_SETTINGS);
  });

  it('reads defaults when the file is missing or corrupt', () => {
    const { file, cleanup } = workspace();
    try {
      assert.deepEqual(readDesktopSettings(file), DEFAULT_DESKTOP_SETTINGS);
      writeFileSync(file, '{not json');
      assert.deepEqual(readDesktopSettings(file), DEFAULT_DESKTOP_SETTINGS);
    } finally {
      cleanup();
    }
  });

  it('persists a patch with owner-only permissions', () => {
    const { file, cleanup } = workspace();
    try {
      const first = writeDesktopSettings(file, DEFAULT_DESKTOP_SETTINGS, { checkUpdatesOnLaunch: false });
      assert.equal(first.checkUpdatesOnLaunch, false);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const second = writeDesktopSettings(file, first, { closeToTray: false });
      assert.deepEqual(readDesktopSettings(file), {
        closeToTray: false,
        autoStartGateway: true,
        checkUpdatesOnLaunch: false,
      });
      assert.equal(second.closeToTray, false);
    } finally {
      cleanup();
    }
  });
});
