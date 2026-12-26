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
    async newsletterMetadata(...args: unknown[]) {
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

test('named metadata lookup preserves channel JID and zero subscribers', async () => {
  const response = { id: jid, name: 'Synthetic channel', subscribers: 0 };
  const f = fixture(response);
  const body = { type: 'jid', key: jid };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterMetadata')).valid, true);
  const result = await f.service.baileysInvoke('newsletterMetadata', mapBaileysNamedBodyToArgs('newsletterMetadata', body));
  assert.deepEqual(result, { method: 'newsletterMetadata', result: response });
  assert.deepEqual(f.calls, [['jid', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named invite lookup preserves the opaque invite key and partial result', async () => {
  const response = { id: jid, invite: 'synthetic-invite' };
  const f = fixture(response);
  const body = { type: 'invite', key: 'synthetic-invite' };
  assert.equal(validate(body, getBaileysNamedBodySchema('newsletterMetadata')).valid, true);
  const result = await f.service.baileysInvoke('newsletterMetadata', mapBaileysNamedBodyToArgs('newsletterMetadata', body));
  assert.deepEqual(result, { method: 'newsletterMetadata', result: response });
  assert.deepEqual(f.calls, [['invite', 'synthetic-invite']]);
  assert.deepEqual(f.storageCalls, []);
});

test('metadata schema rejects an unsupported lookup type and a missing key', () => {
  const f = fixture(null);
  const schema = getBaileysNamedBodySchema('newsletterMetadata');
  assert.equal(validate({ type: 'unknown', key: jid }, schema).valid, false);
  assert.equal(validate({ type: 'jid' }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the lookup', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterMetadata', ['jid', jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'newsletterMetadata' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['jid', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native channel discovery, access rules,
// persistent storage or a connected WhatsApp account.
