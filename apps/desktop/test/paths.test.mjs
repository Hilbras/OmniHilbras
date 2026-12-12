import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assetPath, dashboardDir, gatewayEntry, repoRoot } from '../src/paths.mjs';

describe('desktop paths', () => {
  it('resolves development paths from the repo', () => {
    assert.ok(repoRoot().endsWith('OmniHilbras'));
    assert.ok(dashboardDir().endsWith('apps/dashboard/dist'));
    assert.ok(gatewayEntry().includes('gateway'));
    assert.ok(assetPath('tray.png').endsWith('assets/tray.png'));
  });

  it('resolves packaged paths from resources', () => {
    assert.equal(dashboardDir({ packaged: true, resourcesPath: '/res' }), '/res/dashboard');
    assert.equal(gatewayEntry({ packaged: true, resourcesPath: '/res' }), '/res/gateway/gateway.mjs');
    assert.equal(assetPath('icon.png', { packaged: true, resourcesPath: '/res' }), '/res/assets/icon.png');
  });
});
