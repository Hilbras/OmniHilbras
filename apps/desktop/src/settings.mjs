/**
 * Desktop preferences, stored beside the app in `config.json`.
 *
 * v4 kept these in the same file and read them before the first window was created; the v5 shell
 * briefly exposed the Settings toggles while keeping them in renderer memory, so every toggle
 * claimed "saved" and changed nothing. This module owns the file and normalisation so the UI and the
 * main process read one answer.
 *
 * The kernel settings (gateway model pipeline etc.) are not here: they live in the gateway's store.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * The desktop app has one fixed gateway port, separate from the development gateway (20138) and the
 * CLI's default. A stale OmniHilbras gateway on it is reclaimed at launch; a foreign listener is
 * reported and never killed.
 */
export const DESKTOP_GATEWAY_PORT = 20198;

export const DEFAULT_DESKTOP_SETTINGS = Object.freeze({
  closeToTray: true,
  autoStartGateway: true,
  checkUpdatesOnLaunch: true,
});

export function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    closeToTray: value.closeToTray !== false,
    autoStartGateway: value.autoStartGateway !== false,
    checkUpdatesOnLaunch: value.checkUpdatesOnLaunch !== false,
  };
}

export function readDesktopSettings(file) {
  try {
    return normalizeSettings(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
}

/**
 * Merge and persist one patch. A read-only home still gets the in-memory value for this session; the
 * caller reports the returned object, so the UI never shows a save that did not happen silently.
 */
export function writeDesktopSettings(file, current, patch) {
  const next = normalizeSettings({ ...current, ...patch });
  const body = `${JSON.stringify(next, null, 2)}\n`;
  const temporary = `${file}.tmp`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temporary, body, { mode: 0o600 });
  renameSync(temporary, file);
  return next;
}
