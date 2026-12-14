import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boundedMediaRead, hydrateMediaBytes } from '../src/utils/archive-media-recovery.ts';
test('archive binary representations produce identical bytes', () => {
  const b = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  for (const value of [b, b.toString('base64'), b.toJSON(), [...b], { ...b }]) {
    assert.deepEqual(Buffer.from(hydrateMediaBytes(value)), b);
  }
  for (const value of ['invalid', [0], Array(32).fill(256), { type: 'Buffer', data: Array(32).fill(-1) }]) {
    assert.throws(() => hydrateMediaBytes(value));
  }
});
test('bounded read propagates errors and never retries a stalled operation', async () => {
  let calls = 0;
  await assert.rejects(boundedMediaRead(() => { calls++; return new Promise(() => {}); }, 5), /deadline/);
  assert.equal(calls, 1);
  assert.equal(await boundedMediaRead(async () => 'ok'), 'ok');
  await assert.rejects(boundedMediaRead(async () => { throw new Error('refused'); }), /refused/);
});

test('media deadline cancels the underlying fetch signal', async () => {
  let aborted = false;
  await assert.rejects(boundedMediaRead(signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
  }), 5), /deadline/);
  assert.equal(aborted, true);
});
