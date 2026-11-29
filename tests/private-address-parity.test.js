import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateHostname as gatewayGuard } from '../Kernel/API/dist/src/core/url.js';
import { isPrivateHostname as sharedGuard } from '../Kernel/SDK/_shared/dist/url.js';

/**
 * One address rule, two copies.
 *
 * The gateway and the shared SDK each carry the private-address check, and they had diverged: the SDK copy
 * missed `192.0.0.0/24`, `198.18.0.0/15` and `224.0.0.0/4`, and both judged IPv6 by string prefixes, so
 * NAT64-synthesised (`64:ff9b::a9fe:a9fe`), 6to4 (`2002:a9fe:a9fe::`), site-local (`fec0::1`) and multicast
 * (`ff02::1`) addresses read as public. A future route importing the weaker copy would inherit the hole.
 *
 * The table is the authority; both implementations must agree with it and with each other.
 */
const CASES = [
  ['127.0.0.1', true], ['10.0.0.1', true], ['172.16.0.1', true], ['172.32.0.1', false],
  ['192.168.1.1', true], ['192.0.0.192', true], ['169.254.169.254', true], ['100.64.0.1', true],
  ['198.18.0.1', true], ['224.0.0.1', true], ['240.0.0.1', true], ['8.8.8.8', false],
  ['::1', true], ['::', true], ['fe80::1', true], ['fec0::1', true], ['ff02::1', true],
  ['fc00::1', true], ['fd12:3456::1', true], ['::ffff:169.254.169.254', true],
  ['::ffff:8.8.8.8', false], ['::ffff:0:169.254.169.254', true],
  ['64:ff9b::a9fe:a9fe', true], ['64:ff9b::808:808', false], ['64:ff9b:1::1', true],
  ['2002:a9fe:a9fe::1', true], ['2002:808:808::1', false], ['2001:db8::1', true],
  ['2606:4700::1111', false],
];

test('the gateway and the shared SDK agree with the address table and with each other', () => {
  for (const [address, expected] of CASES) {
    assert.equal(gatewayGuard(address), expected, `gateway: ${address}`);
    assert.equal(sharedGuard(address), expected, `sdk: ${address}`);
    assert.equal(gatewayGuard(address), sharedGuard(address), `the two copies disagree about ${address}`);
  }
});
