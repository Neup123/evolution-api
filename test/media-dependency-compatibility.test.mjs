import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const minioRequire = createRequire(require.resolve('minio'));

test('installed image decoder converts a synthetic image to JPEG and WebP', async () => {
  const input = await sharp({
    create: { width: 16, height: 12, channels: 3, background: '#32668a' },
  }).png().toBuffer();
  const jpeg = await sharp(input).jpeg().toBuffer();
  const webp = await sharp(input).webp().toBuffer();
  for (const [buffer, format] of [[jpeg, 'jpeg'], [webp, 'webp']]) {
    const metadata = await sharp(buffer).metadata();
    assert.equal(metadata.format, format);
    assert.equal(metadata.width, 16);
    assert.equal(metadata.height, 12);
  }
  await assert.rejects(sharp(Buffer.from('not an image')).metadata());
});

test('MinIO resolves Lodash and retains client construction and signing behavior', async () => {
  const lodash = minioRequire('lodash');
  assert.deepEqual(lodash.chunk([1, 2, 3], 2), [[1, 2], [3]]);
  const { Client } = require('minio');
  const client = new Client({ endPoint: '127.0.0.1', port: 9000, useSSL: false, accessKey: 'fixture-only', secretKey: 'fixture-only-secret', region: 'us-east-1' });
  const signed = new URL(await client.presignedGetObject('fixture-bucket', 'fixture.txt', 60));
  assert.equal(signed.hostname, '127.0.0.1');
  assert.ok(signed.pathname.endsWith('/fixture-bucket/fixture.txt'));
  assert.ok(signed.searchParams.has('X-Amz-Signature'));
});

test('MinIO lists synthetic bucket objects using the actual encoded query path', { timeout: 10000 }, async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(new URL(req.url, 'http://127.0.0.1'));
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>fixture-bucket</Name><Prefix>prefix/</Prefix><KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>prefix/file.txt</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"fixture"</ETag><Size>3</Size><StorageClass>STANDARD</StorageClass></Contents></ListBucketResult>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const { Client } = require('minio');
  const client = new Client({ endPoint: '127.0.0.1', port: server.address().port, useSSL: false, accessKey: 'fixture-only', secretKey: 'fixture-only-secret', region: 'us-east-1' });
  const result = [];
  for await (const item of client.listObjectsV2('fixture-bucket', 'prefix/', true)) result.push(item);
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'prefix/file.txt');
  assert.equal(result[0].size, 3);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get('list-type'), '2');
  assert.equal(requests[0].searchParams.get('prefix'), 'prefix/');
});
