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

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async createCallLink(...args: unknown[]) {
      calls.push(args);
      if (failure) throw failure;
      return 'https://example.test/synthetic-call';
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { instance: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named audio call link preserves event start time and timeout', async () => {
  const f = fixture();
  const body = { type: 'audio', event: { startTime: 1800000000 }, timeoutMs: 3000 };
  assert.equal(validate(body, getBaileysNamedBodySchema('createCallLink')).valid, true);
  const result = await f.service.baileysInvoke('createCallLink', mapBaileysNamedBodyToArgs('createCallLink', body));
  assert.deepEqual(result, { method: 'createCallLink', result: 'https://example.test/synthetic-call' });
  assert.deepEqual(f.calls, [['audio', { startTime: 1800000000 }, 3000]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named video call link preserves omitted optional arguments', async () => {
  const f = fixture();
  const body = { type: 'video' };
  assert.equal(validate(body, getBaileysNamedBodySchema('createCallLink')).valid, true);
  const result = await f.service.baileysInvoke('createCallLink', mapBaileysNamedBodyToArgs('createCallLink', body));
  assert.deepEqual(result, { method: 'createCallLink', result: 'https://example.test/synthetic-call' });
  assert.deepEqual(f.calls, [['video', undefined, undefined]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named call link schema rejects invalid type and event shape', () => {
  const f = fixture();
  const schema = getBaileysNamedBodySchema('createCallLink');
  assert.equal(validate({ type: 'unknown' }, schema).valid, false);
  assert.equal(validate({ type: 'audio', event: {} }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the request', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('createCallLink', ['audio']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'createCallLink' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['audio']]);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not create a real call link or test native calling,
// account permissions, persistence or a connected WhatsApp account.
