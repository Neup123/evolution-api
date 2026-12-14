import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const require = createRequire(import.meta.url);
const awsRequire = createRequire(require.resolve('@aws-sdk/xml-builder'));
const minioRequire = createRequire(require.resolve('minio'));
const proxy = require('proxy-addr');
const express = require('express');

test('patched proxy trust preserves correct IPv4 CIDR and rejects unrelated addresses', () => {
  const trust = proxy.compile('10.0.0.0/8');
  assert.equal(trust('10.1.2.3'), true);
  assert.equal(trust('192.0.2.1'), false);
  const mapped = proxy.compile('::ffff:10.0.0.0/104');
  assert.equal(mapped('10.1.2.3'), true);
  assert.equal(mapped('192.0.2.1'), false);
  const mixed = proxy.compile('::/1');
  assert.equal(mixed('192.0.2.1'), false);
  const app = express();
  app.set('trust proxy', '::/1');
  assert.equal(app.get('trust proxy fn')('192.0.2.1'), false);
});

test('both scoped parser releases preserve ordinary XML and escaped entity round trips', () => {
  for (const resolve of [awsRequire, minioRequire]) {
    const { XMLParser, XMLBuilder, XMLValidator } = resolve('fast-xml-parser');
    const xml = '<Result><Key>a&amp;b</Key><Count>2</Count></Result>';
    assert.equal(XMLValidator.validate(xml), true);
    const parsed = new XMLParser().parse(xml);
    assert.deepEqual(parsed, { Result: { Key: 'a&b', Count: 2 } });
    assert.deepEqual(new XMLParser().parse(new XMLBuilder().build(parsed)), parsed);
    assert.notEqual(XMLValidator.validate('<Result><Key></Result>'), true);
  }
  assert.ok(require('@aws-sdk/xml-builder'));
  const { Client } = require('minio');
  assert.ok(new Client({ endPoint: '127.0.0.1', port: 9000, useSSL: false, accessKey: 'fixture-only', secretKey: 'fixture-only-secret' }));
});
