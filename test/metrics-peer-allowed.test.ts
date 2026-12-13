import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metricsPeerAllowed } from '../src/utils/metrics-peer-allowed';

test('allowlisted metrics transport peer matches exact IPv4 and mapped IPv6', () => {
  assert.equal(metricsPeerAllowed('127.0.0.1', undefined), true);
  assert.equal(metricsPeerAllowed('::ffff:127.0.0.1', '127.0.0.1'), true);
  assert.equal(metricsPeerAllowed('::ffff:7f00:1', '127.0.0.1'), true);
  assert.equal(metricsPeerAllowed('10.0.0.100', '127.0.0.1, 10.0.0.100'), true);
  assert.equal(metricsPeerAllowed('2001:0db8:0:0:0:0:0:1', '2001:db8::1'), true);
});

test('missing, malformed and unlisted peers fail closed', () => {
  for (const peer of [undefined, '', 'not-an-ip', 'fe80::1%eth0', '10.0.0.10', '127.0.0.10', '127.0.0.1, 10.0.0.100']) {
    assert.equal(metricsPeerAllowed(peer, '127.0.0.1,10.0.0.100'), false);
  }
  assert.equal(metricsPeerAllowed('127.0.0.1', ''), false);
  assert.equal(metricsPeerAllowed('192.0.2.1', '*'), false);
  assert.equal(metricsPeerAllowed('10.0.0.100', '10.0.0.0/24'), false);
});
