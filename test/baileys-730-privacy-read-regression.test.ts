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

function fixture(response: unknown) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async fetchPrivacySettings(...args: unknown[]) {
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
    prismaRepository: { instance: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('forced named privacy read forwards true and preserves observed settings', async () => {
  const response = { last: 'contacts', online: 'match_last_seen', readreceipts: 'none' };
  const f = fixture(response);
  const body = { force: true };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchPrivacySettings')).valid, true);
  const result = await f.service.baileysInvoke('fetchPrivacySettings',
    mapBaileysNamedBodyToArgs('fetchPrivacySettings', body));
  assert.deepEqual(result, { method: 'fetchPrivacySettings', result: response });
  assert.deepEqual(f.calls, [[true]]);
  assert.deepEqual(f.storageCalls, []);
});

test('false and omitted force values remain distinct socket arguments', async () => {
  const f = fixture({});
  for (const body of [{ force: false }, {}]) {
    assert.equal(validate(body, getBaileysNamedBodySchema('fetchPrivacySettings')).valid, true);
    const result = await f.service.baileysInvoke('fetchPrivacySettings',
      mapBaileysNamedBodyToArgs('fetchPrivacySettings', body));
    assert.deepEqual(result, { method: 'fetchPrivacySettings', result: {} });
  }
  assert.deepEqual(f.calls, [[false], [undefined]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the read', async () => {
  const f = fixture(null);
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('fetchPrivacySettings', [true]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'fetchPrivacySettings' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[true]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable privacy method fails before socket or storage work', async () => {
  const f = fixture(null);
  (f.socket as any).fetchPrivacySettings = undefined;
  await assert.rejects(f.service.baileysInvoke('fetchPrivacySettings', [true]),
    /Baileys method is unavailable on this connection: fetchPrivacySettings/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native privacy state, cache freshness,
// account-level enforcement or a connected WhatsApp account.
