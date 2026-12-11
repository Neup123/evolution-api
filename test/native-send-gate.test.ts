import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeliveryUnknownError, NativeSendGate, nativeMediaIdleTimeout, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate.ts';
test('deadline does not release the native lease or start a duplicate', async () => {
  const gate = new NativeSendGate();
  let resolve!: (value: string) => void;
  let calls = 0;
  await assert.rejects(gate.run(() => { calls++; return new Promise<string>(r => { resolve = r; }); }, 5), DeliveryUnknownError);
  await assert.rejects(gate.run(async () => { calls++; }, 20), SendBusyError);
  assert.equal(calls, 1);
  resolve('late');
  await new Promise(r => setImmediate(r));
  assert.equal(await gate.run(async () => 'next', 20), 'next');
});
test('settled rejection releases gate and query failures are distinct', async () => {
  const gate = new NativeSendGate();
  await assert.rejects(gate.run(async () => { throw Error('refused'); }, 20), /refused/);
  assert.equal(await gate.run(async () => 1, 20), 1);
  assert.equal(queryFailureCode({ output: { statusCode: 408 } }), 'baileys_query_timeout');
  assert.equal(queryFailureCode({ output: { statusCode: 409 } }), 'baileys_query_conflict');
  assert.equal(queryFailureCode({ output: { statusCode: 500 } }), undefined);
  assert.equal(nativeMediaIdleTimeout(60_000), 20_000);
  assert.equal(nativeMediaIdleTimeout(3000), 1000);
});
