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

function fixture(response: number) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async newsletterAdminCount(...args: unknown[]) {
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

test('named admin count preserves zero and the channel JID', async () => {
  const f = fixture(0);
  const body = { jid };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterAdminCount')).valid, true);
  const result = await f.service.baileysInvoke('newsletterAdminCount', mapBaileysNamedBodyToArgs('newsletterAdminCount', body));
  assert.deepEqual(result, { method: 'newsletterAdminCount', result: 0 });
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named admin count schema rejects a missing channel before dispatch', () => {
  const f = fixture(1);
  assert.equal(validate({}, getBaileysNamedBodySchema('newsletterAdminCount')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the read', async () => {
  const f = fixture(0);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterAdminCount', [jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'newsletterAdminCount' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable admin count method fails before socket or storage work', async () => {
  const f = fixture(0);
  (f.socket as any).newsletterAdminCount = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterAdminCount', [jid]),
    /Baileys method is unavailable on this connection: newsletterAdminCount/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native channel membership, permissions,
// persistent state or a connected WhatsApp account.
