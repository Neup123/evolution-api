import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, NativeSendGate, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '123@newsletter';

class TooManyRequestsException extends Error {
  constructor(public readonly detail: any) { super(detail.message); }
}

function fixture() {
  const calls: any[] = [], storageCalls: any[] = [];
  let operation = async () => {};
  const socket = {
    async newsletterReactMessage(...args: unknown[]) { calls.push(args); await operation(); },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue', 'runNativeTransport',
  ], {
    isBaileysApiMethod, isGatedApiTransport, DeliveryUnknownError, SendBusyError,
    TooManyRequestsException, BadRequestException: Error,
  });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    nativeSendGate: new NativeSendGate(), sendDeadlineMs: () => 1000, instanceMinimumGapMs: () => 0,
    prismaRepository: { message: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, calls, storageCalls, setOperation: (fn: () => Promise<void>) => { operation = fn; } };
}

test('named newsletter reaction preserves channel, server ID and emoji through the send gate', async () => {
  const f = fixture();
  const body = { jid, serverId: '456', reaction: '👍' };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterReactMessage')).valid, true);
  const result = await f.service.baileysInvoke('newsletterReactMessage', mapBaileysNamedBodyToArgs('newsletterReactMessage', body));
  assert.deepEqual(result, { method: 'newsletterReactMessage', result: null });
  assert.deepEqual(f.calls, [[jid, '456', '👍']]);
  assert.deepEqual(f.storageCalls, []);
});

test('empty reaction is forwarded without being replaced or omitted', async () => {
  const f = fixture();
  const body = { jid, serverId: '456', reaction: '' };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterReactMessage')).valid, true);
  await f.service.baileysInvoke('newsletterReactMessage', mapBaileysNamedBodyToArgs('newsletterReactMessage', body));
  assert.deepEqual(f.calls, [[jid, '456', '']]);
  assert.deepEqual(f.storageCalls, []);
});

test('an in-flight reaction rejects a concurrent reaction without a second socket call', async () => {
  const f = fixture();
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  f.setOperation(async () => { started(); await waiting; });
  const first = f.service.baileysInvoke('newsletterReactMessage', [jid, '456', '👍']);
  await entered;
  try {
    await assert.rejects(f.service.baileysInvoke('newsletterReactMessage', [jid, '457', '👍']),
      (error: any) => error instanceof TooManyRequestsException && error.detail.code === 'concurrency_limit');
    assert.deepEqual(f.calls, [[jid, '456', '👍']]);
  } finally {
    release();
    await first;
  }
  assert.deepEqual(f.storageCalls, []);
});

test('named reaction schema rejects a missing server ID before dispatch', () => {
  const f = fixture();
  assert.equal(validate({ jid, reaction: '👍' }, getBaileysNamedBodySchema('newsletterReactMessage')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and send gate with a mocked socket
// and storage. It does not test native newsletter delivery, server reaction
// state, persistent storage or a connected WhatsApp account.
