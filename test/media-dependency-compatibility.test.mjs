import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
