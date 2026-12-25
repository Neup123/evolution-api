import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const lid = '111@lid';
const pn = '15550001@s.whatsapp.net';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture(response: unknown[] = []) {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async fetchDisappearingDuration(...jids: string[]) {
      calls.push(jids);
      if (failure) throw failure;
      return response;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { contact: { findMany: async (...args: unknown[]) => { storageCalls.push(args); return []; } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named duration read spreads LID and PN arguments and preserves zero duration', async () => {
  const response = [
    { id: lid, disappearingMode: { duration: 0 } },
    { id: pn, disappearingMode: { duration: 86400 } },
  ];
  const f = fixture(response);
  const body = { jids: [lid, pn] };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchDisappearingDuration')).valid, true);
  const result = await f.service.baileysInvoke('fetchDisappearingDuration', mapBaileysNamedBodyToArgs('fetchDisappearingDuration', body));
  assert.deepEqual(result, { method: 'fetchDisappearingDuration', result: response });
  assert.deepEqual(f.calls, [[lid, pn]]);
  assert.deepEqual(f.storageCalls, []);
});

test('empty duration query and native result stay empty', async () => {
  const f = fixture();
  const body = { jids: [] };
  assert.equal(validate(body, getBaileysNamedBodySchema('fetchDisappearingDuration')).valid, true);
  const result = await f.service.baileysInvoke('fetchDisappearingDuration', mapBaileysNamedBodyToArgs('fetchDisappearingDuration', body));
  assert.deepEqual(result, { method: 'fetchDisappearingDuration', result: [] });
  assert.deepEqual(f.calls, [[]]);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the read', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('fetchDisappearingDuration', [lid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'fetchDisappearingDuration' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[lid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable duration method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).fetchDisappearingDuration = undefined;
  await assert.rejects(f.service.baileysInvoke('fetchDisappearingDuration', [lid]),
    /Baileys method is unavailable on this connection: fetchDisappearingDuration/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection with a mocked
// socket and storage. It does not test native privacy settings, cache behavior,
// server responses or a connected WhatsApp account.
