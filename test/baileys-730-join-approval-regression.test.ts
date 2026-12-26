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
    async groupJoinApprovalMode(...args: unknown[]) {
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

test('named join approval update forwards on and off modes without changing group identity', async () => {
  const f = fixture();
  for (const mode of ['on', 'off']) {
    const body = { jid: group, mode };
    assert.equal(validate(body, getBaileysNamedBodySchema('groupJoinApprovalMode')).valid, true);
    const result = await f.service.baileysInvoke('groupJoinApprovalMode',
      mapBaileysNamedBodyToArgs('groupJoinApprovalMode', body));
    assert.deepEqual(result, { method: 'groupJoinApprovalMode', result: null });
  }
  assert.deepEqual(f.calls, [[group, 'on'], [group, 'off']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named join approval schema rejects an unsupported mode and a missing group', () => {
  const f = fixture();
  const schema = getBaileysNamedBodySchema('groupJoinApprovalMode');
  assert.equal(validate({ jid: group, mode: 'unknown' }, schema).valid, false);
  assert.equal(validate({ mode: 'on' }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not replay the update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupJoinApprovalMode', [group, 'on']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupJoinApprovalMode' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[group, 'on']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable join approval method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupJoinApprovalMode = undefined;
  await assert.rejects(f.service.baileysInvoke('groupJoinApprovalMode', [group, 'off']),
    /Baileys method is unavailable on this connection: groupJoinApprovalMode/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native approval settings, permissions,
// persistence or a connected WhatsApp account.
