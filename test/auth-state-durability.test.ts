import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicAuthWrite, boundedAuthOperations, decodeStoredCredentials, readAuthFile, serializeAuthWrites } from '../src/utils/auth-state-durability.ts';
const fixture = { noiseKey: { private: 'synthetic' }, signedIdentityKey: {}, signedPreKey: {}, registered: true };
test('legacy double-wrapped Prisma credentials decode without a format migration', () => {
  assert.deepEqual(decodeStoredCredentials(JSON.stringify(JSON.stringify(fixture)), JSON.parse), fixture);
  assert.deepEqual(decodeStoredCredentials(JSON.stringify(fixture), JSON.parse), fixture);
  assert.throws(() => decodeStoredCredentials('{"bad":1}', JSON.parse), /corrupt/);
});
test('missing file is distinct from corruption and atomic writes preserve data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auth-fixture-'));
  try {
    const file = join(dir, 'key.json');
    assert.equal(await readAuthFile(file, JSON.parse), null);
    await writeFile(file, 'invalid');
    await assert.rejects(readAuthFile(file, JSON.parse), /decode failed/);
    await atomicAuthWrite(file, JSON.stringify(fixture));
    assert.deepEqual(await readAuthFile(file, JSON.parse), fixture);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('812 operations are bounded, errors wait for in-flight chunk settlement', async () => {
  let active = 0, peak = 0, completed = 0;
  const ops = Array.from({ length: 812 }, (_, i) => async () => {
    peak = Math.max(peak, ++active); await new Promise(r => setImmediate(r)); active--; completed++; return i;
  });
  assert.equal((await boundedAuthOperations(ops, 32)).length, 812);
  assert.equal(completed, 812); assert.equal(peak, 32);
  let settled = false;
  await assert.rejects(boundedAuthOperations([async () => { throw Error('fixture'); }, async () => { await new Promise(r => setImmediate(r)); settled = true; }], 2));
  assert.equal(settled, true);
});
test('credential saves serialize and recover after failure', async () => {
  const serialize = serializeAuthWrites();
  const order: number[] = [];
  const first = serialize(async () => { await new Promise(r => setImmediate(r)); order.push(1); throw Error('fixture'); });
  const second = serialize(async () => { order.push(2); });
  await assert.rejects(first); await second;
  assert.deepEqual(order, [1, 2]);
});
