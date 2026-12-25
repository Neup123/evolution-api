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
    async newsletterSubscribers(...args: unknown[]) {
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

test('named subscriber lookup preserves a zero count and the channel JID', async () => {
  const f = fixture({ subscribers: 0 });
  const body = { jid };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterSubscribers')).valid, true);
  const result = await f.service.baileysInvoke('newsletterSubscribers', mapBaileysNamedBodyToArgs('newsletterSubscribers', body));
  assert.deepEqual(result, { method: 'newsletterSubscribers', result: { subscribers: 0 } });
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('nonzero subscriber count remains unchanged', async () => {
  const f = fixture({ subscribers: 12345 });
  const result = await f.service.baileysInvoke('newsletterSubscribers', [jid]);
  assert.deepEqual(result, { method: 'newsletterSubscribers', result: { subscribers: 12345 } });
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not retry the read', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterSubscribers', [jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'newsletterSubscribers' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable subscriber method fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).newsletterSubscribers = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterSubscribers', [jid]),
    /Baileys method is unavailable on this connection: newsletterSubscribers/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native subscriber counts, permissions,
// persistent storage or a connected WhatsApp account.
