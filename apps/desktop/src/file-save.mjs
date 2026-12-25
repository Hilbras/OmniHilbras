import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

/**
 * Export file helpers for the desktop shell.
 *
 * The renderer only names a suggested filename; the path is chosen by the native save dialog (or
 * by the Downloads directory for browser-style downloads). The filename must never traverse: it is
 * reduced to its base name and characters outside `[0-9A-Za-z._-]` become `_`.
 */
export function safeFilename(name, fallback = 'omnihilbras-export.json') {
  const base = basename(String(name ?? '').trim())
    .replace(/[^0-9A-Za-z._-]/g, '_')
    .replace(/^\.+/, '');
  return base && base !== '.' && base !== '..' ? base : fallback;
}

/** Write an exported file with owner-only permissions. Overwrites: the save dialog confirmed it. */
export function writeExportFile(target, content) {
  if (typeof target !== 'string' || !target) throw new Error('A destination path is required.');
  writeFileSync(target, content, { mode: 0o600 });
  return target;
}

/** `file (2).json` style free name in `directory` when `filename` already exists. */
export function uniquePath(directory, filename) {
  const name = safeFilename(filename);
  const first = join(directory, name);
  if (!existsSync(first)) return first;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = join(dirname(first), `${stem} (${index})${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
  return first;
}
