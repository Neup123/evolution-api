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
    async newsletterFollow(...args: unknown[]) {
      calls.push(['follow', ...args]);
      if (failure) throw failure;
      return { tag: 'result', attrs: { id: 'FOLLOW-1' } };
    },
    async newsletterUnfollow(...args: unknown[]) {
      calls.push(['unfollow', ...args]);
      if (failure) throw failure;
      return { tag: 'result', attrs: { id: 'UNFOLLOW-1' } };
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

test('named follow and unfollow preserve the channel JID and native results', async () => {
  const f = fixture();
  for (const [method, id] of [['newsletterFollow', 'FOLLOW-1'], ['newsletterUnfollow', 'UNFOLLOW-1']] as const) {
    const body = { jid };
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    const result = await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body));
    assert.deepEqual(result, { method, result: { tag: 'result', attrs: { id } } });
  }
  assert.deepEqual(f.calls, [['follow', jid], ['unfollow', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named follow and unfollow schemas reject a missing channel before dispatch', () => {
  const f = fixture();
  assert.equal(validate({}, getBaileysNamedBodySchema('newsletterFollow')).valid, false);
  assert.equal(validate({}, getBaileysNamedBodySchema('newsletterUnfollow')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying follow', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('newsletterFollow', [jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'newsletterFollow' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['follow', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable unfollow method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).newsletterUnfollow = undefined;
  await assert.rejects(f.service.baileysInvoke('newsletterUnfollow', [jid]),
    /Baileys method is unavailable on this connection: newsletterUnfollow/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native channel membership, permissions,
// persistent state or a connected WhatsApp account.
