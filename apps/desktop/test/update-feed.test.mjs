import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { updateFeed } from '../src/update-feed.mjs';

describe('update feed override', () => {
  it('is unset by default', () => {
    assert.equal(updateFeed(undefined), undefined);
    assert.equal(updateFeed('   '), undefined);
  });

  it('accepts an https feed and drops trailing slashes', () => {
    assert.equal(updateFeed('https://updates.example.test/omnihilbras///'), 'https://updates.example.test/omnihilbras');
  });

  it('accepts plain http only for loopback', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      assert.equal(updateFeed(`http://${host}:20338`), `http://${host}:20338`);
    }
    assert.throws(() => updateFeed('http://updates.example.test'), /https|loopback/);
    assert.throws(() => updateFeed('http://192.168.1.20:8080'), /https|loopback/);
  });

  it('refuses protocols that are not http(s)', () => {
    assert.throws(() => updateFeed('file:///tmp/releases'), /https/);
    assert.throws(() => updateFeed('ftp://updates.example.test'), /https/);
  });

  it('refuses credentials and fragments', () => {
    assert.throws(() => updateFeed('https://user:secret@updates.example.test'), /credentials/);
    assert.throws(() => updateFeed('https://updates.example.test/#frag'), /fragment/);
  });

  it('names the variable in a malformed value', () => {
    assert.throws(() => updateFeed('not a url'), /OMNIHILBRAS_UPDATE_FEED_URL/);
  });
});
