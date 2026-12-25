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

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async updateProfilePicture(...args: unknown[]) {
      calls.push(args);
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

test('named profile picture update decodes binary content and preserves dimensions', async () => {
  const f = fixture();
  const body = { jid, content: { $base64: 'AQID' }, dimensions: { width: 64, height: 48 } };
  assert.equal(validate(body, getBaileysNamedBodySchema('updateProfilePicture')).valid, true);
  const result = await f.service.baileysInvoke('updateProfilePicture', mapBaileysNamedBodyToArgs('updateProfilePicture', body));
  assert.deepEqual(result, { method: 'updateProfilePicture', result: null });
  assert.deepEqual(f.calls, [[jid, Buffer.from([1, 2, 3]), { width: 64, height: 48 }]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named profile picture update preserves URL content and omitted dimensions', async () => {
  const f = fixture();
  const body = { jid, content: { url: 'https://example.test/synthetic.jpg' } };
  assert.equal(validate(body, getBaileysNamedBodySchema('updateProfilePicture')).valid, true);
  const result = await f.service.baileysInvoke('updateProfilePicture', mapBaileysNamedBodyToArgs('updateProfilePicture', body));
  assert.deepEqual(result, { method: 'updateProfilePicture', result: null });
  assert.deepEqual(f.calls, [[jid, { url: 'https://example.test/synthetic.jpg' }, undefined]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named profile picture schema rejects missing JID and incomplete dimensions', () => {
  const f = fixture();
  const schema = getBaileysNamedBodySchema('updateProfilePicture');
  assert.equal(validate({ content: { $base64: 'AQID' } }, schema).valid, false);
  assert.equal(validate({ jid, content: { $base64: 'AQID' }, dimensions: { width: 64 } }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('updateProfilePicture', [jid, { $base64: 'AQID' }]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'updateProfilePicture' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[jid, Buffer.from([1, 2, 3])]]);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not fetch the URL, process an image, update a
// native profile, persist contacts or connect to a WhatsApp account.
