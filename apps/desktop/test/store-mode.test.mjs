import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectStore, storeUpdateReason } from '../src/store-mode.mjs';

describe('store-managed installs', () => {
  it('treats a direct download as self-updating', () => {
    const store = detectStore({}, false);
    assert.equal(store.kind, 'none');
    assert.equal(storeUpdateReason(store), '');
  });

  it('prefers the snap common directory across revisions', () => {
    const store = detectStore(
      {
        SNAP_NAME: 'omnihilbras',
        SNAP_USER_COMMON: '/home/gin/snap/omnihilbras/common',
        SNAP_USER_DATA: '/home/gin/snap/omnihilbras/42',
      },
      false,
    );
    assert.equal(store.kind, 'snap');
    assert.equal(store.name, 'omnihilbras');
    assert.equal(store.commonDir, '/home/gin/snap/omnihilbras/common');
    assert.match(storeUpdateReason(store), /Snap Store/);
  });

  it('falls back to the snap data directory when common is absent', () => {
    const store = detectStore({ SNAP_NAME: 'omnihilbras', SNAP_USER_DATA: '/home/gin/snap/omnihilbras/42' }, false);
    assert.equal(store.commonDir, '/home/gin/snap/omnihilbras/42');
  });

  it('detects a Microsoft Store package', () => {
    const store = detectStore({}, true);
    assert.equal(store.kind, 'microsoft');
    assert.match(storeUpdateReason(store), /Microsoft Store/);
  });
});
