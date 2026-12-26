import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '123@newsletter';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async newsletterFetchMessages(...args: unknown[]) {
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
    prismaRepository: { message: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named newsletter fetch preserves pagination arguments and serializes native message values', async () => {
  const f = fixture([{ id: 'MESSAGE-1', server_id: '456', messageTimestamp: 1800000000n,
    thumbnail: Buffer.from([1, 2, 3]) }]);
  const body = { jid, count: 20, since: 0, after: 12 };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterFetchMessages')).valid, true);
  const result = await f.service.baileysInvoke('newsletterFetchMessages',
    mapBaileysNamedBodyToArgs('newsletterFetchMessages', body));
  assert.deepEqual(result, { method: 'newsletterFetchMessages', result: [{
    id: 'MESSAGE-1', server_id: '456', messageTimestamp: '1800000000', thumbnail: { $base64: 'AQID' },
  }] });
  assert.deepEqual(f.calls, [[jid, 20, 0, 12]]);
  assert.deepEqual(f.storageCalls, []);
});

test('zero pagination values and an empty native result remain unchanged', async () => {
  const f = fixture([]);
  const body = { jid, count: 0, since: 0, after: 0 };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterFetchMessages')).valid, true);
  const result = await f.service.baileysInvoke('newsletterFetchMessages',
    mapBaileysNamedBodyToArgs('newsletterFetchMessages', body));
  assert.deepEqual(result, { method: 'newsletterFetchMessages', result: [] });
  assert.deepEqual(f.calls, [[jid, 0, 0, 0]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not trigger a retry', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterFetchMessages', [jid, 20, 0, 12]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'newsletterFetchMessages' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[jid, 20, 0, 12]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable newsletter fetch fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).newsletterFetchMessages = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterFetchMessages', [jid, 20, 0, 12]),
    /Baileys method is unavailable on this connection: newsletterFetchMessages/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and serializer using mocked socket
// and storage. It does not test native newsletter pagination, persistent message
// storage, delivery or a connected WhatsApp account.
