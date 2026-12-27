import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BACKUP_SECTION_KEYS, presetOf, SECTION_PRESETS, sectionMeta } from '../src/components/backup/sections.ts';

describe('backup section picker helpers', () => {
  it('exposes every gateway section with a label and detail', () => {
    assert.equal(BACKUP_SECTION_KEYS.length, 13);
    for (const key of BACKUP_SECTION_KEYS) {
      const meta = sectionMeta(key);
      assert.ok(meta, `${key} has metadata`);
      assert.ok(meta.label.length > 0);
      assert.ok(meta.detail.length > 0);
    }
  });

  it('recognises the all, core and empty presets and calls anything else custom', () => {
    assert.equal(presetOf([...SECTION_PRESETS.all]), 'all');
    assert.equal(presetOf([...SECTION_PRESETS.core]), 'core');
    assert.equal(presetOf([]), 'none');
    assert.equal(presetOf(['connections', 'settings']), 'custom');
  });

  it('the core preset leaves the high-volume history tables out', () => {
    assert.deepEqual(
      SECTION_PRESETS.core,
      BACKUP_SECTION_KEYS.filter((key) => !['usage', 'spend_entries', 'cache_entries'].includes(key)),
    );
    assert.equal(SECTION_PRESETS.core.includes('connections'), true);
    assert.equal(SECTION_PRESETS.core.includes('usage'), false);
  });
});
