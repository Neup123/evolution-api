import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const parent = '120363000000000000@g.us';
const participants = ['15550001@s.whatsapp.net', '15550002@s.whatsapp.net'];

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async communityCreate(...args: unknown[]) {
      assert.equal(this, socket);
      calls.push(['community', ...args]);
      if (failure) throw failure;
      return { id: parent, subject: args[0], isCommunity: true };
    },
    async communityCreateGroup(...args: unknown[]) {
      assert.equal(this, socket);
      calls.push(['group', ...args]);
      if (failure) throw failure;
      return { id: '120363000000000001@g.us', subject: args[0], linkedParent: parent };
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, queryFailureCode, BadRequestException, DeliveryUnknownError, SendBusyError });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
  });
  return { service, socket, calls, failWith: (error: unknown) => { failure = error; } };
}

test('named community creation forwards subject and description and preserves metadata', async () => {
  const f = fixture();
  const body = { subject: 'Fixture community', body: 'Synthetic description' };
  assert.equal(validate(body, getBaileysNamedBodySchema('communityCreate')).valid, true);
  assert.deepEqual(await f.service.baileysInvoke('communityCreate', mapBaileysNamedBodyToArgs('communityCreate', body)),
    { method: 'communityCreate', result: { id: parent, subject: body.subject, isCommunity: true } });
  assert.deepEqual(f.calls, [['community', body.subject, body.body]]);
});

test('named subgroup creation preserves participant order and parent JID', async () => {
  const f = fixture();
  const body = { subject: 'Fixture group', participants, parentCommunityJid: parent };
  assert.equal(validate(body, getBaileysNamedBodySchema('communityCreateGroup')).valid, true);
  assert.deepEqual(await f.service.baileysInvoke('communityCreateGroup', mapBaileysNamedBodyToArgs('communityCreateGroup', body)),
    { method: 'communityCreateGroup', result: { id: '120363000000000001@g.us', subject: body.subject, linkedParent: parent } });
  assert.deepEqual(f.calls, [['group', body.subject, participants, parent]]);
});

test('creation schemas reject missing and invalid parameters', () => {
  assert.equal(validate({ subject: 'Community' }, getBaileysNamedBodySchema('communityCreate')).valid, false);
  assert.equal(validate({ subject: 'Community', body: 42 }, getBaileysNamedBodySchema('communityCreate')).valid, false);
  assert.equal(validate({ subject: 'Group', participants, parentCommunityJid: parent, extra: true },
    getBaileysNamedBodySchema('communityCreateGroup')).valid, false);
  assert.equal(validate({ subject: 'Group', participants: [42], parentCommunityJid: parent },
    getBaileysNamedBodySchema('communityCreateGroup')).valid, false);
});

test('query conflict is projected without replaying subgroup creation', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('communityCreateGroup', ['Fixture group', participants, parent]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'communityCreateGroup' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [['group', 'Fixture group', participants, parent]]);
});

// Socket calls are synthetic; this does not create a real community or test
// provider-side permissions, persistence, or network delivery.
