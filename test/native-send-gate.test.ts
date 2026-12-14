import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeliveryUnknownError, isGatedApiTransport, NativeSendGate, nativeMediaIdleTimeout, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate.ts';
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

test('instance cooldown is independent of recipient, and failures release the same lease', async () => {
  const gate = new NativeSendGate();
  await gate.run(async () => 'recipient-a', 100);
  const started = performance.now();
  const next = gate.run(async () => 'recipient-b', 100, 25);
  await assert.rejects(gate.run(async () => 'overlap', 100), SendBusyError);
  assert.equal(await next, 'recipient-b');
  assert.ok(performance.now() - started >= 15);
  await assert.rejects(gate.run(async () => { throw Error('failed'); }, 100), /failed/);
  assert.equal(await gate.run(async () => 'after-failure', 100), 'after-failure');
});
test('different instance gates do not block one another', async () => {
  const a = new NativeSendGate(), b = new NativeSendGate();
  let resolve!: () => void;
  const pending = a.run(() => new Promise<void>(r => { resolve = r; }), 100);
  assert.equal(await b.run(async () => 42, 100), 42);
  resolve();
  await pending;
});

test('all explicit raw transports share the instance send lease, protocol ACKs do not', () => {
  for (const method of ['relayMessage', 'sendRawMessage', 'sendNode', 'query', 'newsletterReactMessage', 'sendPeerDataOperationMessage']) {
    assert.equal(isGatedApiTransport(method), true, method);
  }
  for (const method of ['sendMessageAck', 'sendReceipt', 'sendReceipts', 'readMessages', 'sendRetryRequest', 'groupMetadata']) {
    assert.equal(isGatedApiTransport(method), false, method);
  }
  // sendMessage has a separate content-policy path which calls the same lease.
  assert.equal(isGatedApiTransport('sendMessage'), false);
});
