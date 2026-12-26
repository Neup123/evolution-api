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

function fixture(response: unknown[]) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async getBotListV2(...args: unknown[]) {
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
    prismaRepository: { contact: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named bot-list read preserves observed JIDs, persona IDs and ordering', async () => {
  const response = [{ jid: '111@bot', personaId: 'persona-1' }, { jid: '222@bot', personaId: 'persona-2' }];
  const f = fixture(response);
  const body = {};
  assert.equal(validate(body, getBaileysNamedBodySchema('getBotListV2')).valid, true);
  const result = await f.service.baileysInvoke('getBotListV2', mapBaileysNamedBodyToArgs('getBotListV2', body));
  assert.deepEqual(result, { method: 'getBotListV2', result: response });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('empty native bot list remains empty', async () => {
  const f = fixture([]);
  const result = await f.service.baileysInvoke('getBotListV2', []);
  assert.deepEqual(result, { method: 'getBotListV2', result: [] });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not retry the read', async () => {
  const f = fixture([]);
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('getBotListV2', []),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'getBotListV2' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable bot-list method fails before socket or storage work', async () => {
  const f = fixture([]);
  (f.socket as any).getBotListV2 = undefined;
  await assert.rejects(f.service.baileysInvoke('getBotListV2', []),
    /Baileys method is unavailable on this connection: getBotListV2/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native bot discovery, account permissions,
// persisted contacts or a connected WhatsApp account.
