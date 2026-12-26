import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '123@newsletter';
const userJid = '15551234567@s.whatsapp.net';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async newsletterChangeOwner(...args: unknown[]) {
      calls.push(['owner', ...args]);
      if (failure) throw failure;
    },
    async newsletterDemote(...args: unknown[]) {
      calls.push(['demote', ...args]);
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

test('named owner change and demotion preserve parameter order and project void', async () => {
  const f = fixture();
  const cases = [
    { method: 'newsletterChangeOwner', body: { jid, newOwnerJid: userJid } },
    { method: 'newsletterDemote', body: { jid, userJid } },
  ] as const;
  for (const { method, body } of cases) {
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: null });
  }
  assert.deepEqual(f.calls, [['owner', jid, userJid], ['demote', jid, userJid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('owner change and demotion schemas reject missing and misnamed user fields', () => {
  assert.equal(validate({ jid }, getBaileysNamedBodySchema('newsletterChangeOwner')).valid, false);
  assert.equal(validate({ jid, userJid }, getBaileysNamedBodySchema('newsletterChangeOwner')).valid, false);
  assert.equal(validate({ jid, newOwnerJid: 42 }, getBaileysNamedBodySchema('newsletterChangeOwner')).valid, false);
  assert.equal(validate({ jid }, getBaileysNamedBodySchema('newsletterDemote')).valid, false);
  assert.equal(validate({ jid, newOwnerJid: userJid }, getBaileysNamedBodySchema('newsletterDemote')).valid, false);
  assert.equal(validate({ jid, userJid: 42 }, getBaileysNamedBodySchema('newsletterDemote')).valid, false);
});

test('native query conflict is projected without replaying owner change', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterChangeOwner', [jid, userJid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'newsletterChangeOwner' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['owner', jid, userJid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable newsletter demotion fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).newsletterDemote = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterDemote', [jid, userJid]),
    /Baileys method is unavailable on this connection: newsletterDemote/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers named adapter behavior with mocked socket and storage; actual
// newsletter roles, permissions and live provider behavior are outside this test.
