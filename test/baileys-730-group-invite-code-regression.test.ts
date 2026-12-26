import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const jid = '120363000000000000@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async groupInviteCode(...args: unknown[]) {
      calls.push(['read', ...args]);
      if (failure) throw failure;
      return 'SYNTHETIC_OLD_CODE';
    },
    async groupRevokeInvite(...args: unknown[]) {
      calls.push(['revoke', ...args]);
      if (failure) throw failure;
      return 'SYNTHETIC_NEW_CODE';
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

test('named invite code and revoke calls forward the group and return their distinct results', async () => {
  const f = fixture();
  for (const [method, code] of [
    ['groupInviteCode', 'SYNTHETIC_OLD_CODE'],
    ['groupRevokeInvite', 'SYNTHETIC_NEW_CODE'],
  ] as const) {
    const body = { jid };
    assert.equal(validate(body, getBaileysNamedBodySchema(method)).valid, true);
    assert.deepEqual(await f.service.baileysInvoke(method, mapBaileysNamedBodyToArgs(method, body)),
      { method, result: code });
  }
  assert.deepEqual(f.calls, [['read', jid], ['revoke', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named group invite schemas reject missing, non-string and extra fields', () => {
  for (const method of ['groupInviteCode', 'groupRevokeInvite'] as const) {
    assert.equal(validate({}, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ jid: 123 }, getBaileysNamedBodySchema(method)).valid, false);
    assert.equal(validate({ jid, extra: true }, getBaileysNamedBodySchema(method)).valid, false);
  }
});

test('native query conflict is projected without replaying invite revocation', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupRevokeInvite', [jid]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupRevokeInvite' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['revoke', jid]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable invite-code method fails without socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupInviteCode = undefined;
  await assert.rejects(f.service.baileysInvoke('groupInviteCode', [jid]),
    /Baileys method is unavailable on this connection: groupInviteCode/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This covers the named adapter with mocked socket and storage. It does not
// exercise actual invite links, group permissions or a connected account.
