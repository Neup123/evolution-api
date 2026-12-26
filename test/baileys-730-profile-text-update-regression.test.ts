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

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async updateProfileName(...args: unknown[]) {
      calls.push(['name', ...args]);
      if (failure) throw failure;
    },
    async updateProfileStatus(...args: unknown[]) {
      calls.push(['status', ...args]);
      if (failure) throw failure;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { contact: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named profile name and status updates forward text and project void', async () => {
  const f = fixture();
  const cases = [
    { method: 'updateProfileName', body: { name: 'Synthetic account' } },
    { method: 'updateProfileStatus', body: { status: 'Away for now' } },
  ] as const;
  for (const { method, body } of cases) {
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: null });
  }
  assert.deepEqual(f.calls, [['name', 'Synthetic account'], ['status', 'Away for now']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named profile update schemas reject missing and misnamed fields', () => {
  assert.equal(validate({}, getBaileysNamedBodySchema('updateProfileName')).valid, false);
  assert.equal(validate({ status: 'Away' }, getBaileysNamedBodySchema('updateProfileName')).valid, false);
  assert.equal(validate({ name: 7 }, getBaileysNamedBodySchema('updateProfileName')).valid, false);
  assert.equal(validate({}, getBaileysNamedBodySchema('updateProfileStatus')).valid, false);
  assert.equal(validate({ name: 'Name' }, getBaileysNamedBodySchema('updateProfileStatus')).valid, false);
  assert.equal(validate({ status: false }, getBaileysNamedBodySchema('updateProfileStatus')).valid, false);
});

test('native query conflict is projected without replaying a profile update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('updateProfileName', ['Synthetic account']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'updateProfileName' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['name', 'Synthetic account']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable status update fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).updateProfileStatus = undefined;
  await assert.rejects(f.service.baileysInvoke('updateProfileStatus', ['Away for now']),
    /Baileys method is unavailable on this connection: updateProfileStatus/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers named adapter behavior with mocked socket and storage; actual
// account profile state and live provider behavior are outside this test.
