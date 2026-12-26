import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const invite = 'synthetic-invite-code';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async groupGetInviteInfo(...args: unknown[]) {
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
    prismaRepository: { group: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named invite lookup preserves opaque code and observed group metadata', async () => {
  const response = {
    id: '120363000000000001@g.us', subject: 'Synthetic group', owner: '111@lid',
    ownerPn: '15550001@s.whatsapp.net', participants: [{ id: '222@lid' }],
  };
  const f = fixture(response);
  const body = { code: invite };
  assert.equal(validate(body, getBaileysNamedBodySchema('groupGetInviteInfo')).valid, true);
  const result = await f.service.baileysInvoke('groupGetInviteInfo', mapBaileysNamedBodyToArgs('groupGetInviteInfo', body));
  assert.deepEqual(result, { method: 'groupGetInviteInfo', result: response });
  assert.deepEqual(f.calls, [[invite]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named invite schema rejects a missing code before dispatch', () => {
  const f = fixture(null);
  assert.equal(validate({}, getBaileysNamedBodySchema('groupGetInviteInfo')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the lookup', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('groupGetInviteInfo', [invite]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'groupGetInviteInfo' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[invite]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable invite lookup fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).groupGetInviteInfo = undefined;
  await assert.rejects(f.service.baileysInvoke('groupGetInviteInfo', [invite]),
    /Baileys method is unavailable on this connection: groupGetInviteInfo/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native invite validation, joining,
// persistent groups or a connected WhatsApp account.
