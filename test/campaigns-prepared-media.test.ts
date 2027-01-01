import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CampaignMediaReference } from '../src/campaigns/model';
import { CampaignPreparedMediaCache, campaignPreparedMediaReuseLeaseMs } from '../src/campaigns/prepared-media';

const reference = (index: number): CampaignMediaReference => ({
  id: '00000000-0000-4000-8000-' + String(index).padStart(12, '0'),
  type: 'image',
  mimeType: 'image/png',
  fileName: 'fixture.png',
  sizeBytes: 3,
  sha256: 'a'.repeat(64),
});

function deferredUpload() {
  let finish!: (bytes: Uint8Array) => void;
  let calls = 0;
  return {
    upload: () => {
      calls++;
      return new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      });
    },
    complete: (bytes: number[]) => finish(Uint8Array.from(bytes)),
    calls: () => calls,
  };
}

test('campaign media preparation lease is bounded, single-flight and retires only successful generations', async () => {
  assert.equal(campaignPreparedMediaReuseLeaseMs, 600_000, 'local bound, not a provider TTL');
  assert.throws(() => new CampaignPreparedMediaCache(2, 8, campaignPreparedMediaReuseLeaseMs + 1));
  let now = 0;
  const cache = new CampaignPreparedMediaCache(2, 8, 10, () => now);
  const scope = {
    socket: {},
    instanceId: 'fixture-instance',
    socketAccount: 'sender-a',
    instanceAccount: 'sender-a',
  };
  const ref = reference(1);
  const other = reference(2);
  const first = deferredUpload();
  const a = cache.prepare(scope, ref, first.upload);
  const b = cache.prepare(scope, ref, first.upload);
  await Promise.resolve();
  assert.equal(first.calls(), 1);
  first.complete([1, 2, 3]);
  const [one, two] = await Promise.all([a, b]);
  assert.deepEqual(one, two);
  assert.notEqual(one, two, 'each recipient receives a private copy');
  one[0] = 9;
  assert.deepEqual(two, Uint8Array.from([1, 2, 3]));
  assert.equal(cache.isCurrent(scope, ref, two), true);
  assert.equal(cache.isCurrent(scope, ref, Uint8Array.from(two)), false, 'no fabricated physical lease');
  assert.equal(cache.isCurrent(scope, other, two), false, 'no different reference');
  assert.equal(cache.isCurrent({ ...scope, socket: {} }, ref, two), false, 'no different socket');
  now = 9;
  assert.deepEqual(
    await cache.prepare(scope, ref, async () => {
      throw new Error('must not re-upload within lease');
    }),
    two,
  );
  assert.equal(cache.isCurrent(scope, ref, two), true);

  now = 10;
  assert.equal(cache.isCurrent(scope, ref, two), false, 'expiry holds before native invocation');
  const refresh = deferredUpload();
  const c = cache.prepare(scope, ref, refresh.upload);
  const d = cache.prepare(scope, ref, refresh.upload);
  await Promise.resolve();
  assert.equal(refresh.calls(), 1, 'one fresh generation for new recipients');
  assert.equal(cache.isCurrent(scope, ref, two), false, 'old generation stays retired');
  refresh.complete([4, 5]);
  const [three, four] = await Promise.all([c, d]);
  assert.deepEqual(three, four);
  assert.equal(cache.isCurrent(scope, ref, four), true);
  assert.equal(cache.isCurrent(scope, ref, two), false);

  // A backwards observation cannot extend or resurrect a lease.
  now = 9;
  assert.equal(cache.isCurrent(scope, ref, four), false);
  await assert.rejects(cache.prepare(scope, ref, refresh.upload));
  now = 20;
  let failures = 0;
  const fail = async () => {
    failures++;
    throw new Error('synthetic unavailable provider preparation');
  };
  await assert.rejects(cache.prepare(scope, ref, fail));
  now = 100;
  await assert.rejects(cache.prepare(scope, ref, fail));
  assert.equal(failures, 1, 'failed refresh never becomes an automatic retry');

  // A stalled preparation cannot cause concurrent refresh at its deadline.
  // Its too-late result is not a successful reusable generation.
  const slow = deferredUpload();
  const lateOne = cache.prepare(scope, other, slow.upload);
  await Promise.resolve();
  now = 110;
  const lateTwo = cache.prepare(scope, other, slow.upload);
  assert.equal(slow.calls(), 1);
  slow.complete([6, 7]);
  const stalled = await Promise.allSettled([lateOne, lateTwo]);
  assert.deepEqual(
    stalled.map((outcome) => outcome.status),
    ['rejected', 'rejected'],
  );
  now = 120;
  await assert.rejects(cache.prepare(scope, other, slow.upload));
  assert.equal(slow.calls(), 1, 'too-late preparation is not refreshed automatically');
  await assert.rejects(cache.prepare(scope, reference(3), fail));
  assert.equal(failures, 1, 'bounded capacity never evicts into an upload loop');

  // New exact socket may start one new generation. Observed ownership
  // rotation permanently retires that socket, not merely the mismatched call.
  const nextScope = { ...scope, socket: {} };
  const fresh = await cache.prepare(nextScope, ref, async () => Uint8Array.from([8]));
  assert.equal(cache.isCurrent(nextScope, ref, fresh), true);
  await assert.rejects(cache.prepare({ ...nextScope, socketAccount: 'sender-b' }, ref, fail));
  assert.equal(cache.isCurrent(nextScope, ref, fresh), false);
  await assert.rejects(cache.prepare(nextScope, ref, fail));
  assert.equal(failures, 1);
  const lastScope = { ...scope, socket: {} };
  const pending = deferredUpload();
  const interrupted = cache.prepare(lastScope, ref, pending.upload);
  await Promise.resolve();
  cache.retireSocket(lastScope.socket);
  pending.complete([9]);
  await assert.rejects(interrupted);
  await assert.rejects(cache.prepare(lastScope, ref, fail));
  assert.equal(failures, 1, 'stopped socket cannot acquire media again');
  const stoppedBeforeUpload = { ...scope, socket: {} };
  const neverStarted = deferredUpload();
  const blocked = cache.prepare(stoppedBeforeUpload, ref, neverStarted.upload);
  cache.retireSocket(stoppedBeforeUpload.socket);
  await assert.rejects(blocked);
  assert.equal(neverStarted.calls(), 0, 'retirement before preparation microtask prevents upload');
});
