import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '111@lid';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async getBusinessProfile(...args: unknown[]) {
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

test('named business profile read preserves the observed LID and nested hours', async () => {
  const response = {
    description: 'Synthetic shop', email: 'shop@example.test',
    business_hours: { timezone: 'Europe/Athens', config: [{ day_of_week: 'MONDAY', mode: 'open_24h' }] },
    website: ['https://example.test/'],
  };
  const f = fixture(response);
  const body = { jid };
  assert.equal(validate(body, getBaileysNamedBodySchema('getBusinessProfile')).valid, true);
  const result = await f.service.baileysInvoke('getBusinessProfile', mapBaileysNamedBodyToArgs('getBusinessProfile', body));
  assert.deepEqual(result, { method: 'getBusinessProfile', result: response });
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('missing native business profile is returned as null without inventing fields', async () => {
  const f = fixture(undefined);
  const result = await f.service.baileysInvoke('getBusinessProfile', [jid]);
  assert.deepEqual(result, { method: 'getBusinessProfile', result: null });
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not retry the read', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('getBusinessProfile', [jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'getBusinessProfile' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable business profile method fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).getBusinessProfile = undefined;
  await assert.rejects(f.service.baileysInvoke('getBusinessProfile', [jid]),
    /Baileys method is unavailable on this connection: getBusinessProfile/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection with mocked
// socket and storage. It does not test native business discovery, privacy,
// persisted contacts or a connected WhatsApp account.
