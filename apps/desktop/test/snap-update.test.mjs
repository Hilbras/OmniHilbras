import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, snapStableVersion } from '../src/snap-update.mjs';

const store = {
  'channel-map': [
    {
      channel: { name: 'stable', track: 'latest', architecture: 'amd64', risk: 'stable' },
      version: '5.2.0',
      revision: 3,
    },
    {
      channel: { name: 'candidate', track: 'latest', architecture: 'amd64', risk: 'candidate' },
      version: '5.3.0-rc.1',
      revision: 4,
    },
    {
      channel: { name: 'stable', track: 'latest', architecture: 'arm64', risk: 'stable' },
      version: '5.2.0',
      revision: 3,
    },
  ],
};

test('reads the stable revision for the machine architecture only', () => {
  assert.equal(snapStableVersion(store, 'x64'), '5.2.0');
  assert.equal(snapStableVersion(store, 'arm64'), '5.2.0');
  assert.equal(snapStableVersion(store, 'ia32'), undefined);
  assert.equal(snapStableVersion({}, 'x64'), undefined);
});

test('compares the versions the project publishes', () => {
  assert.equal(compareVersions('5.2.0', '5.1.0'), 1);
  assert.equal(compareVersions('5.1.0', '5.1.0'), 0);
  assert.equal(compareVersions('5.1.0', '5.2.0'), -1);
  assert.equal(compareVersions('v5.2.0', '5.2.0'), 0);
  assert.equal(compareVersions('5.2.0', '5.2.0-rc.1'), 1);
  assert.equal(compareVersions('5.2.0-rc.1', '5.2.0-rc.2'), -1);
  assert.equal(compareVersions('5.10.0', '5.9.9'), 1);
});
