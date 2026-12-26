import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async groupMemberAddMode(...args: unknown[]) {
      calls.push(args);
      if (failure) throw failure;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { group: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named member-add update forwards both supported modes without changing group identity', async () => {
  const f = fixture();
  for (const mode of ['admin_add', 'all_member_add']) {
    const body = { jid: group, mode };
    assert.equal(validate(body, getBaileysNamedBodySchema('groupMemberAddMode')).valid, true);
    const result = await f.service.baileysInvoke('groupMemberAddMode',
      mapBaileysNamedBodyToArgs('groupMemberAddMode', body));
    assert.deepEqual(result, { method: 'groupMemberAddMode', result: null });
  }
  assert.deepEqual(f.calls, [[group, 'admin_add'], [group, 'all_member_add']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named member-add schema rejects an unsupported mode and a missing group', () => {
  const f = fixture();
  const schema = getBaileysNamedBodySchema('groupMemberAddMode');
  assert.equal(validate({ jid: group, mode: 'unknown' }, schema).valid, false);
  assert.equal(validate({ mode: 'admin_add' }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not replay the update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupMemberAddMode', [group, 'admin_add']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupMemberAddMode' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[group, 'admin_add']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable member-add method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupMemberAddMode = undefined;
  await assert.rejects(f.service.baileysInvoke('groupMemberAddMode', [group, 'admin_add']),
    /Baileys method is unavailable on this connection: groupMemberAddMode/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native membership settings, permissions,
// persistence or a connected WhatsApp account.
