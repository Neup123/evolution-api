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
    async updateCallPrivacy(...args: unknown[]) {
      calls.push(['call', ...args]);
      if (failure) throw failure;
    },
    async updateMessagesPrivacy(...args: unknown[]) {
      calls.push(['messages', ...args]);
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

test('call and message privacy named updates forward each supported value and project void', async () => {
  const f = fixture();
  const cases = [
    ['updateCallPrivacy', 'all'],
    ['updateCallPrivacy', 'known'],
    ['updateMessagesPrivacy', 'all'],
    ['updateMessagesPrivacy', 'contacts'],
  ] as const;
  for (const [method, value] of cases) {
    const body = { value };
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: null });
  }
  assert.deepEqual(f.calls, [['call', 'all'], ['call', 'known'], ['messages', 'all'], ['messages', 'contacts']]);
  assert.deepEqual(f.storageCalls, []);
});

test('call and message privacy schemas reject missing and cross-domain values', () => {
  for (const method of ['updateCallPrivacy', 'updateMessagesPrivacy'] as const) {
    assert.equal(validate({}, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ value: 1 }, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ value: 'all', extra: true }, getBaileysNamedBodySchema(method)).valid, false);
  }
  assert.equal(validate({ value: 'contacts' }, getBaileysNamedBodySchema('updateCallPrivacy')).valid, false);
  assert.equal(validate({ value: 'known' }, getBaileysNamedBodySchema('updateMessagesPrivacy')).valid, false);
});

test('native query conflict is projected without replaying a privacy update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('updateCallPrivacy', ['known']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'updateCallPrivacy' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['call', 'known']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable message privacy method fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).updateMessagesPrivacy = undefined;
  await assert.rejects(f.service.baileysInvoke('updateMessagesPrivacy', ['contacts']),
    /Baileys method is unavailable on this connection: updateMessagesPrivacy/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers named adapter behavior with mocked socket and storage; actual
// account privacy settings and live provider behavior are outside this test.
