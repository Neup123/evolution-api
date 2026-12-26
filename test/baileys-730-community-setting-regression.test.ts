import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const community = '120363000000000000@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [];
  const gateCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async communitySettingUpdate(...args: unknown[]) {
      assert.equal(this, socket);
      calls.push(args);
      if (failure) throw failure;
    },
  };
  const Service = fixtureClass(path, 'BaileysStartupService', [
    'baileysInvoke', 'deserializeBaileysApiValue', 'serializeBaileysApiValue',
  ], { isBaileysApiMethod, isGatedApiTransport, BadRequestException, DeliveryUnknownError, SendBusyError, queryFailureCode });
  const service = Object.assign(new Service(), {
    client: socket, instanceId: 'fixture', endSession: false, nativeStopping: false,
    runNativeTransport: async (...args: unknown[]) => { gateCalls.push(args); throw new Error('unexpected send gate'); },
  });
  return { service, socket, calls, gateCalls, failWith: (error: unknown) => { failure = error; } };
}

test('named community setting updates preserve each supported value and return void', async () => {
  const f = fixture();
  const settings = ['announcement', 'not_announcement', 'locked', 'unlocked'];
  for (const setting of settings) {
    const body = { jid: community, setting };
    assert.equal(validate(body, getBaileysNamedBodySchema('communitySettingUpdate')).valid, true);
    assert.deepEqual(await f.service.baileysInvoke('communitySettingUpdate',
      mapBaileysNamedBodyToArgs('communitySettingUpdate', body)), { method: 'communitySettingUpdate', result: null });
  }
  assert.deepEqual(f.calls, settings.map(setting => [community, setting]));
  assert.deepEqual(f.gateCalls, []);
});

test('named community setting schema rejects invalid or missing values and extra fields', () => {
  const schema = getBaileysNamedBodySchema('communitySettingUpdate');
  assert.equal(validate({ jid: community, setting: 'unknown' }, schema).valid, false);
  assert.equal(validate({ jid: community }, schema).valid, false);
  assert.equal(validate({ setting: 'locked' }, schema).valid, false);
  assert.equal(validate({ jid: community, setting: 'locked', extra: true }, schema).valid, false);
});

test('query conflict is projected without replaying the community setting update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic conflict'), { output: { statusCode: 409 } }));
  await assert.rejects(f.service.baileysInvoke('communitySettingUpdate', [community, 'locked']),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_conflict' &&
      error.detail.method === 'communitySettingUpdate' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[community, 'locked']]);
  assert.deepEqual(f.gateCalls, []);
});

test('unavailable community setting method fails without a socket call or send gate', async () => {
  const f = fixture();
  (f.socket as any).communitySettingUpdate = undefined;
  await assert.rejects(f.service.baileysInvoke('communitySettingUpdate', [community, 'unlocked']),
    /Baileys method is unavailable on this connection: communitySettingUpdate/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.gateCalls, []);
});

// These tests use synthetic socket calls. They do not verify provider-side
// permissions, community settings, persistence, or a connected account.
