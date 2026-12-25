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

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async newsletterUpdateName(...args: unknown[]) {
      calls.push(['name', ...args]);
      if (failure) throw failure;
      return { tag: 'result', attrs: { id: 'NAME-1' } };
    },
    async newsletterUpdateDescription(...args: unknown[]) {
      calls.push(['description', ...args]);
      if (failure) throw failure;
      return { tag: 'result', attrs: { id: 'DESC-1' } };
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

test('named newsletter name and description updates preserve argument order and results', async () => {
  const f = fixture();
  const cases = [
    { method: 'newsletterUpdateName', body: { jid, name: 'Community news' }, resultId: 'NAME-1' },
    { method: 'newsletterUpdateDescription', body: { jid, description: 'Weekly updates' }, resultId: 'DESC-1' },
  ] as const;
  for (const { method, body, resultId } of cases) {
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: { tag: 'result', attrs: { id: resultId } } });
  }
  assert.deepEqual(f.calls, [['name', jid, 'Community news'], ['description', jid, 'Weekly updates']]);
  assert.deepEqual(f.storageCalls, []);
});

test('named update schemas reject missing and wrongly typed fields', () => {
  assert.equal(validate({ jid }, getBaileysNamedBodySchema('newsletterUpdateName')).valid, false);
  assert.equal(validate({ jid, name: 7 }, getBaileysNamedBodySchema('newsletterUpdateName')).valid, false);
  assert.equal(validate({ description: 'News' }, getBaileysNamedBodySchema('newsletterUpdateDescription')).valid, false);
  assert.equal(validate({ jid, description: false }, getBaileysNamedBodySchema('newsletterUpdateDescription')).valid, false);
});

test('native query conflict is projected without replaying the description update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterUpdateDescription', [jid, 'Weekly updates']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'newsletterUpdateDescription' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['description', jid, 'Weekly updates']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable newsletter name update fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).newsletterUpdateName = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterUpdateName', [jid, 'Community news']),
    /Baileys method is unavailable on this connection: newsletterUpdateName/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers the named adapter with mocked socket and storage; it does not
// exercise native channel permissions, persistence or a connected account.
