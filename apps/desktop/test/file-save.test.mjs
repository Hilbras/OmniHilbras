import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { safeFilename, uniquePath, writeExportFile } from '../src/file-save.mjs';

describe('desktop export file helpers', () => {
  it('reduces a suggested name to a safe base name', () => {
    assert.equal(safeFilename('omnihilbras-backup-2026-12-24.json'), 'omnihilbras-backup-2026-12-24.json');
    assert.equal(safeFilename('../../etc/passwd'), 'passwd');
    assert.equal(safeFilename('/tmp/x/../evil.json'), 'evil.json');
    assert.equal(safeFilename('a b:c*.json'), 'a_b_c_.json');
    assert.equal(safeFilename('...'), 'omnihilbras-export.json');
    assert.equal(safeFilename(''), 'omnihilbras-export.json');
    assert.equal(safeFilename(undefined, 'fallback.json'), 'fallback.json');
  });

  it('writes an owner-only export file and overwrites only the chosen path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-file-save-'));
    try {
      const target = join(dir, 'backup.json');
      writeExportFile(target, '{"a":1}');
      assert.equal(readFileSync(target, 'utf8'), '{"a":1}');
      assert.equal(statSync(target).mode & 0o777, 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('picks a free name instead of clobbering an earlier export', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-file-save-'));
    try {
      writeFileSync(join(dir, 'diag.json'), 'old');
      assert.equal(uniquePath(dir, 'diag.json'), join(dir, 'diag (2).json'));
      writeFileSync(join(dir, 'diag (2).json'), 'old2');
      assert.equal(uniquePath(dir, 'diag.json'), join(dir, 'diag (3).json'));
      assert.equal(uniquePath(dir, 'fresh.json'), join(dir, 'fresh.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
