import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from 'jsonschema';
import { getBaileysNamedBodySchema, mapBaileysNamedBodyToArgs } from '../src/api/integrations/channel/whatsapp/baileys.metadata';
import { isBaileysApiMethod } from '../src/api/integrations/channel/whatsapp/baileys.methods';
import { DeliveryUnknownError, isGatedApiTransport, queryFailureCode, SendBusyError } from '../src/utils/native-send-gate';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const community = '120363000000000001@g.us';

class BadRequestException extends Error {
  constructor(public readonly detail: any) {
    super(typeof detail === 'string' ? detail : detail.message);
  }
}

function fixture() {
  const calls: unknown[] = [], storageCalls: unknown[] = [];
  let failure: unknown;
  const socket = {
    async communityToggleEphemeral(...args: unknown[]) {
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

test('named community expiration updates preserve both nonzero and zero durations', async () => {
  const f = fixture();
  for (const ephemeralExpiration of [604800, 0]) {
    const body = { jid: community, ephemeralExpiration };
    assert.equal(validate(body, getBaileysNamedBodySchema('communityToggleEphemeral')).valid, true);
    const result = await f.service.baileysInvoke('communityToggleEphemeral',
      mapBaileysNamedBodyToArgs('communityToggleEphemeral', body));
    assert.deepEqual(result, { method: 'communityToggleEphemeral', result: null });
  }
  assert.deepEqual(f.calls, [[community, 604800], [community, 0]]);
  assert.deepEqual(f.storageCalls, []);
});

test('named community expiration schema rejects missing or non-numeric duration', () => {
  const f = fixture();
  assert.equal(validate({ jid: community }, getBaileysNamedBodySchema('communityToggleEphemeral')).valid, false);
  assert.equal(validate({ jid: community, ephemeralExpiration: '0' }, getBaileysNamedBodySchema('communityToggleEphemeral')).valid, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

test('native query timeout returns a distinct error without replaying the update', async () => {
  const f = fixture();
  f.failWith(Object.assign(new Error('synthetic timeout'), { output: { statusCode: 408 } }));
  await assert.rejects(f.service.baileysInvoke('communityToggleEphemeral', [community, 0]),
    (error: any) => error instanceof BadRequestException && error.detail.code === 'baileys_query_timeout' &&
      error.detail.method === 'communityToggleEphemeral' && error.detail.retryable === false);
  assert.deepEqual(f.calls, [[community, 0]]);
  assert.deepEqual(f.storageCalls, []);
});

test('unavailable community expiration method fails before socket or storage work', async () => {
  const f = fixture();
  (f.socket as any).communityToggleEphemeral = undefined;
  await assert.rejects(f.service.baileysInvoke('communityToggleEphemeral', [community, 0]),
    /Baileys method is unavailable on this connection: communityToggleEphemeral/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.storageCalls, []);
});

// This exercises the existing named adapter and error projection using mocked
// socket and storage. It does not test native community settings, persistence,
// message expiration or a connected WhatsApp account.
