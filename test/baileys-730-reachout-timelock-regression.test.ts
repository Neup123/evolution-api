import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async fetchAccountReachoutTimelock(...args: unknown[]) {
      calls.push(args);
      if (failure) throw failure;
      return response;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { instance: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('active timelock preserves the native result and serializes its end date', async () => {
  const f = fixture({ isActive: true, timeEnforcementEnds: new Date('2026-01-02T03:04:05.000Z') });
  const body = {};
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchAccountReachoutTimelock')).valid, true);
  const result = await f.service.baileysInvoke('fetchAccountReachoutTimelock',
    mapBaileysNamedBodyToArgs('fetchAccountReachoutTimelock', body));
  assert.deepEqual(result, { method: 'fetchAccountReachoutTimelock', result: {
    isActive: true, timeEnforcementEnds: '2026-01-02T03:04:05.000Z',
  } });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('inactive timelock retains false and a null end date', async () => {
  const f = fixture({ isActive: false, timeEnforcementEnds: null });
  const result = await f.service.baileysInvoke('fetchAccountReachoutTimelock', []);
  assert.deepEqual(result, { method: 'fetchAccountReachoutTimelock', result: {
    isActive: false, timeEnforcementEnds: null,
  } });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not trigger a retry', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('fetchAccountReachoutTimelock', []),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'fetchAccountReachoutTimelock' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable timelock method fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).fetchAccountReachoutTimelock = undefined;
  await assert.rejects(f.service.baileysInvoke('fetchAccountReachoutTimelock', []),
    /Baileys method is unavailable on this connection: fetchAccountReachoutTimelock/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native account restrictions, persisted
// safety state, delivery decisions or a connected WhatsApp account.
