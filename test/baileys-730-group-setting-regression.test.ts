import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const group = '120363000000000001@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async groupSettingUpdate(...args: unknown[]) {
      calls.push(args);
      if (failure) throw failure;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    prismaRepository: { group: { update: async (...args: unknown[]) => { storageCalls.push(args); } } },
  });
  return { service, socket, calls, storageCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named group setting updates forward each supported setting unchanged', async () => {
  const f = fixture();
  const settings = ['announcement', 'not_announcement', 'locked', 'unlocked'];
  for (const setting of settings) {
    const body = { jid: group, setting };
    assert.equal(validate(body, getBaileysNamedBodySchema('groupSettingUpdate')).valid, true);
    const result = await f.service.baileysInvoke('groupSettingUpdate',
      mapBaileysNamedBodyToArgs('groupSettingUpdate', body));
    assert.deepEqual(result, { method: 'groupSettingUpdate', result: null });
  }
  assert.deepEqual(f.calls, settings.map(setting => [group, setting]));
  assert.deepEqual(f.storageCalls, []);
});

test('named group setting schema rejects unknown settings and missing group', () => {
  const f = fixture();
  const schema = getBaileysNamedBodySchema('groupSettingUpdate');
  assert.equal(validate({ jid: group, setting: 'unknown' }, schema).valid, false);
  assert.equal(validate({ setting: 'locked' }, schema).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query conflict is distinct and does not replay the update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('groupSettingUpdate', [group, 'locked']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'groupSettingUpdate' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[group, 'locked']]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable group setting method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).groupSettingUpdate = undefined;
  await assert.rejects(f.service.baileysInvoke('groupSettingUpdate', [group, 'locked']),
    /Baileys method is unavailable on this connection: groupSettingUpdate/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native group settings, permission checks,
// persistence or a connected WhatsApp account.
