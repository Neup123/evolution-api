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
    async groupAcceptInvite(...args: unknown[]) {
      calls.push(['group', ...args]);
      if (failure) throw failure;
      return '123@g.us';
    },
    async communityAcceptInvite(...args: unknown[]) {
      calls.push(['community', ...args]);
      if (failure) throw failure;
      return '456@g.us';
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

test('named group and community invite acceptance forward codes and return IDs', async () => {
  const f = fixture();
  for (const [method, code, id] of [
    ['groupAcceptInvite', 'SYNTHETIC_GROUP', '123@g.us'],
    ['communityAcceptInvite', 'SYNTHETIC_COMMUNITY', '456@g.us'],
  ] as const) {
    const body = { code };
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: id });
  }
  assert.deepEqual(f.calls, [['group', 'SYNTHETIC_GROUP'], ['community', 'SYNTHETIC_COMMUNITY']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named invite acceptance schemas reject missing, non-string and extra fields', () => {
  for (const method of ['groupAcceptInvite', 'communityAcceptInvite'] as const) {
    assert.equal(validate({}, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ code: 123 }, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ code: 'SYNTHETIC', extra: true }, getBaileysNamedBodySchema(method)).valid, false);
  }
});

test('native query conflict is projected without replaying group acceptance', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupAcceptInvite', ['SYNTHETIC_GROUP']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupAcceptInvite' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['group', 'SYNTHETIC_GROUP']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable community acceptance fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).communityAcceptInvite = undefined;
  await assert.rejects(f.service.baileysInvoke('communityAcceptInvite', ['SYNTHETIC_COMMUNITY']),
    /Baileys method is unavailable on this connection: communityAcceptInvite/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers the named adapter with mocked socket and storage; actual invite
// validity, group membership and live provider behavior are outside this test.
