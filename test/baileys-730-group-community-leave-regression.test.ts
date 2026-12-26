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
    async groupLeave(...args: unknown[]) {
      calls.push(['group', ...args]);
      if (failure) throw failure;
    },
    async communityLeave(...args: unknown[]) {
      calls.push(['community', ...args]);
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

test('named group and community leave forward their IDs and project void', async () => {
  const f = fixture();
  for (const [method, id] of [
    ['groupLeave', '123@g.us'],
    ['communityLeave', '456@g.us'],
  ] as const) {
    const body = { id };
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: null });
  }
  assert.deepEqual(f.calls, [['group', '123@g.us'], ['community', '456@g.us']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named leave schemas reject missing, non-string and misnamed IDs', () => {
  for (const method of ['groupLeave', 'communityLeave'] as const) {
    assert.equal(validate({}, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ id: 123 }, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ jid: '123@g.us' }, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ id: '123@g.us', extra: true }, getBaileysNamedBodySchema(method)).valid, false);
  }
});

test('native query conflict is projected without replaying group leave', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupLeave', ['123@g.us']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupLeave' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['group', '123@g.us']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable community leave fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).communityLeave = undefined;
  await assert.rejects(f.service.baileysInvoke('communityLeave', ['456@g.us']),
    /Baileys method is unavailable on this connection: communityLeave/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers the named adapter with mocked socket and storage; actual group
// membership and live provider behavior are outside this test.
