import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextProxy, proxyDispatcherFor, resetProxyDispatchers, usableProxyUrls } from '../src/proxy.ts';

describe('proxy pool entries', () => {
  it('keeps HTTP(S) entries and rejects SOCKS with a reason', () => {
    const mixed = usableProxyUrls(['http://proxy.example:8080', 'socks5://socks.example:1080']);
    assert.deepEqual(mixed.urls, ['http://proxy.example:8080']);
    assert.equal(mixed.error, undefined);

    const socksOnly = usableProxyUrls(['socks5://socks.example:1080']);
    assert.deepEqual(socksOnly.urls, []);
    assert.match(socksOnly.error ?? '', /no usable proxy entry/);

    const invalid = usableProxyUrls(['not a url']);
    assert.deepEqual(invalid.urls, []);
    assert.match(invalid.error ?? '', /no usable proxy entry/);
  });

  it('rotates per connection key', () => {
    resetProxyDispatchers();
    const urls = ['http://a.example:8080', 'http://b.example:8080'];
    assert.equal(nextProxy(urls, 'conn-1'), urls[0]);
    assert.equal(nextProxy(urls, 'conn-1'), urls[1]);
    assert.equal(nextProxy(urls, 'conn-1'), urls[0]);
    assert.equal(nextProxy(urls, 'conn-2'), urls[0]);
    assert.equal(nextProxy([], 'conn-1'), undefined);
  });

  it('creates one dispatcher per URL and refuses SOCKS explicitly', () => {
    resetProxyDispatchers();
    const first = proxyDispatcherFor('http://proxy.example:8080');
    const second = proxyDispatcherFor('http://proxy.example:8080');
    assert.ok(first.dispatcher);
    assert.equal(first.dispatcher, second.dispatcher, 'the agent is reused');

    const socks = proxyDispatcherFor('socks5://socks.example:1080');
    assert.equal(socks.dispatcher, undefined);
    assert.match(socks.error ?? '', /does not apply yet/);

    const broken = proxyDispatcherFor('not a url');
    assert.equal(broken.dispatcher, undefined);
    assert.match(broken.error ?? '', /not a valid URL/);
  });
});
